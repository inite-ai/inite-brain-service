/**
 * Per-run memory, release N+1 (#1043): acting in a run (request context,
 * per-call ALS, promotion outside it), the ownership check, promotion as a
 * copy, the run_retention sweep and the MCP run gate. The fence itself is
 * test/run-scope.unit-spec.ts; the user-visible walkthrough against a real
 * database is test/run-tools.e2e-spec.ts.
 */
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import {
  actingRun,
  actingRunFence,
  runInRun,
  runOutsideRun,
  runScopeForWrite,
  type RunAct,
} from '../src/auth/acting-run';
import { scopeFenceSql } from '../src/auth/scope-visibility';
import { pinUserScope, userReadFence } from '../src/auth/user-scope';
import { runWithRequestContext } from '../src/common/request-context';
import { RunRefSchema, StartRunRequestSchema } from '../src/contracts/runs/runs.schema';
import { assertRetractableInRun } from '../src/facts/retract-gates';
import { createEdgeBetween } from '../src/ingest/edge-writer';
import { EpisodeStoreService } from '../src/ingest/episode-store.service';
import { stampFactRun } from '../src/ingest/run-stamp';
import { applyRunContext } from '../src/mcp/run-context';
import { connectionRunRef, mergeRunRefs, runCallerOf } from '../src/runs/run-ref';
import { promotedSource, RunPromotionService } from '../src/runs/run-promotion.service';
import {
  RUN_RETENTION_BATCH,
  sweepExpiredRuns,
  type RunRetentionDb,
} from '../src/runs/run-retention.service';
import {
  layerOf,
  MAX_ROWS_PER_RUN,
  ownsRun,
  RunStoreService,
  type AgentRunRow,
  type RunCaller,
} from '../src/runs/run-store.service';
import type { SurrealService } from '../src/db/surreal.service';
import type { FactResolverService } from '../src/ingest/fact-resolver.service';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Surreal } from 'surrealdb';

const RUN = 'run_AAAAAAAAAAAAAAAAAAAAAA';
const OTHER = 'run_BBBBBBBBBBBBBBBBBBBBBB';
const act = (over: Partial<RunAct> = {}): RunAct => ({
  runId: RUN,
  agent: 'researcher-1',
  layer: 'private',
  ...over,
});

describe('acting in a run — where the run in force comes from', () => {
  it('no run: undefined, and every fence is durable only', () => {
    expect(actingRun()).toBeUndefined();
    expect(actingRunFence()).toEqual({ clause: 'AND runId IS NONE', params: {} });
    expect(runScopeForWrite()).toBeUndefined();
  });

  it('the connection run from the request context, overridden per call, and left by a promotion', () => {
    const conn = act({ agent: 'verifier', layer: 'run' });
    runWithRequestContext({ correlationId: 'c', actingRun: conn }, () => {
      expect(actingRun()).toBe(conn);
      runInRun(act(), () => expect(actingRun()?.agent).toBe('researcher-1'));
      runOutsideRun(() => {
        expect(actingRun()).toBeUndefined();
        expect(actingRunFence().clause).toBe('AND runId IS NONE');
      });
    });
  });

  it('scopeFenceSql and userReadFence carry the run in force', () => {
    runInRun(act(), () => {
      const fence = scopeFenceSql(undefined);
      expect(fence.clause).toContain('runId = $actingRunId');
      expect(fence.params).toMatchObject({ actingRunId: RUN, actingRunAgent: 'researcher-1' });
      expect(userReadFence(undefined).params).toMatchObject({ actingRunId: RUN });
    });
  });

  it("writes land in the slot's working memory or the run's shared layer", () => {
    runInRun(act(), () =>
      expect(runScopeForWrite()).toEqual({ runId: RUN, runAgent: 'researcher-1' }),
    );
    runInRun(act({ layer: 'run' }), () => expect(runScopeForWrite()).toEqual({ runId: RUN }));
    runInRun(act({ agent: undefined, layer: 'run' }), () =>
      expect(runScopeForWrite()).toEqual({ runId: RUN }),
    );
  });

  it('a closed run refuses the write rather than file it as durable memory', () => {
    runInRun(act({ closed: true }), () => expect(() => runScopeForWrite()).toThrow(/closed/));
  });

  it("an M2M caller acting in a user's run reads and writes as that user", () => {
    runInRun(act({ userId: 'u1' }), () => {
      expect(pinUserScope(undefined)).toBe('u1');
      expect(pinUserScope('u1')).toBe('u1');
      expect(() => pinUserScope('u2')).toThrow(ForbiddenException);
    });
    runInRun(act(), () => expect(pinUserScope('u2')).toBe('u2'));
  });
});

describe('the connection run: ?run=&agent= and Brain-Run / Brain-Agent', () => {
  it('reads either spelling, and nothing when neither is given', () => {
    expect(connectionRunRef({ query: { run: RUN, agent: 'a1' } })).toEqual({
      id: RUN,
      agent: 'a1',
    });
    expect(connectionRunRef({ headers: { 'brain-run': RUN } })).toEqual({ id: RUN });
    expect(connectionRunRef({ headers: {}, query: {} })).toBeUndefined();
  });

  it('a disagreement between URL and header is a 400', () => {
    expect(() =>
      connectionRunRef({ query: { run: RUN }, headers: { 'brain-run': OTHER } }),
    ).toThrow(BadRequestException);
    expect(() =>
      connectionRunRef({ query: { run: RUN, agent: 'a1' }, headers: { 'brain-agent': 'a2' } }),
    ).toThrow(BadRequestException);
  });

  it('a malformed id, a bad slot or an agent without a run is a 400', () => {
    expect(() => connectionRunRef({ query: { run: 'run_x' } })).toThrow(BadRequestException);
    expect(() => connectionRunRef({ query: { run: RUN, agent: 'a b' } })).toThrow(
      BadRequestException,
    );
    expect(() => connectionRunRef({ headers: { 'brain-agent': 'a1' } })).toThrow(
      BadRequestException,
    );
  });

  it('a per-call run may name the slot the connection left open, never another run or slot', () => {
    expect(mergeRunRefs({ id: RUN }, { id: RUN, agent: 'a1' })).toEqual({ id: RUN, agent: 'a1' });
    expect(mergeRunRefs({ id: RUN, agent: 'a1' }, { id: RUN })).toEqual({ id: RUN, agent: 'a1' });
    expect(mergeRunRefs(undefined, undefined)).toBeUndefined();
    expect(() => mergeRunRefs({ id: RUN }, { id: OTHER })).toThrow(BadRequestException);
    expect(() => mergeRunRefs({ id: RUN, agent: 'a1' }, { id: RUN, agent: 'a2' })).toThrow(
      BadRequestException,
    );
  });

  it('the caller is the guarded credential', () => {
    expect(
      runCallerOf({ brainAuth: { keyHash: 'k', actorId: 'cli', userId: 'u1', circle: 'c1' } }),
    ).toEqual({ keyHash: 'k', actorId: 'cli', authUserId: 'u1', circle: 'c1' });
  });

  it('the wire contracts refuse what the service would', () => {
    expect(RunRefSchema.safeParse({ id: RUN, layer: 'private', agent: 'a' }).success).toBe(true);
    expect(RunRefSchema.safeParse({ id: 'r1' }).success).toBe(false);
    expect(StartRunRequestSchema.safeParse({ ttlHours: 169 }).success).toBe(false);
    expect(StartRunRequestSchema.safeParse({ ttlHours: 168 }).success).toBe(true);
  });
});

const row = (over: Partial<AgentRunRow> = {}): AgentRunRow => ({
  runId: RUN,
  ownerActorId: 'cli',
  ownerKeyHash: 'k1',
  status: 'open',
  createdAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  ...over,
});

describe('ownership: a run is honoured only for the caller that owns it', () => {
  it('the same acting client or the same key', () => {
    expect(ownsRun(row(), { actorId: 'cli', keyHash: 'other' })).toBe(true);
    expect(ownsRun(row(), { keyHash: 'k1' })).toBe(true);
    expect(ownsRun(row(), { actorId: 'other', keyHash: 'k2' })).toBe(false);
    expect(ownsRun(row({ ownerActorId: null }), { keyHash: 'k2' })).toBe(false);
  });

  it("a user-bound token only in its own user's runs; a circle key only in its circle's", () => {
    expect(ownsRun(row({ userId: 'u1' }), { actorId: 'cli', authUserId: 'u1' })).toBe(true);
    expect(ownsRun(row({ userId: 'u1' }), { actorId: 'cli', authUserId: 'u2' })).toBe(false);
    expect(ownsRun(row(), { actorId: 'cli', authUserId: 'u1' })).toBe(false);
    expect(ownsRun(row({ circle: 'c1' }), { actorId: 'cli' })).toBe(false);
    expect(ownsRun(row({ circle: 'c1' }), { actorId: 'cli', circle: 'c1' })).toBe(true);
  });

  it('a slot defaults to its own working memory; private without a slot is a 400', () => {
    expect(layerOf({ agent: 'a1' })).toBe('private');
    expect(layerOf({})).toBe('run');
    expect(layerOf({ agent: 'a1', layer: 'run' })).toBe('run');
    expect(() => layerOf({ layer: 'private' })).toThrow(BadRequestException);
  });
});

/** A fake tenant connection: each query answers with the next scripted result. */
function scriptedDb(answers: unknown[][]): { db: Surreal; sql: string[] } {
  const sql: string[] = [];
  const db = {
    query: jest.fn(async (q: string) => {
      sql.push(q);
      return answers.shift() ?? [[]];
    }),
  } as unknown as Surreal;
  return { db, sql };
}

function storeWith(db: Surreal): RunStoreService {
  const surreal = { withCompany: (_c: string, fn: (d: Surreal) => unknown) => fn(db) };
  return new RunStoreService(surreal as unknown as SurrealService);
}

const OWNER: RunCaller = { actorId: 'cli', keyHash: 'k1' };

describe('RunStoreService.actFor — what a call may act in', () => {
  it('an owned, open run under quota: the verified act', async () => {
    const { db } = scriptedDb([[[row({ userId: 'u1' })]], [[3]], [[4]]]);
    await expect(
      storeWith(db).actFor('co', OWNER, { ref: { id: RUN, agent: 'a1' }, write: true }),
    ).resolves.toEqual({ runId: RUN, agent: 'a1', layer: 'private', userId: 'u1' });
  });

  it("someone else's, expired or absent: the same 404", async () => {
    for (const r of [
      row({ ownerActorId: 'x', ownerKeyHash: 'y' }),
      row({ expiresAt: new Date(Date.now() - 1000).toISOString() }),
      undefined,
    ]) {
      const { db } = scriptedDb([[r ? [r] : []]]);
      await expect(
        storeWith(db).actFor('co', OWNER, { ref: { id: RUN }, write: false }),
      ).rejects.toBeInstanceOf(NotFoundException);
    }
  });

  it('a closed run reads until it expires and refuses writes', async () => {
    const closed = row({ status: 'closed' });
    const read = scriptedDb([[[closed]]]);
    await expect(
      storeWith(read.db).actFor('co', OWNER, { ref: { id: RUN }, write: false }),
    ).resolves.toMatchObject({ closed: true });
    const write = scriptedDb([[[closed]]]);
    await expect(
      storeWith(write.db).actFor('co', OWNER, { ref: { id: RUN }, write: true }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('a run at its row quota takes no more writes', async () => {
    const { db } = scriptedDb([[[row()]], [[MAX_ROWS_PER_RUN]], [[0]]]);
    await expect(
      storeWith(db).actFor('co', OWNER, { ref: { id: RUN }, write: true }),
    ).rejects.toMatchObject({ status: 429 });
  });

  it('close: no new writes, readable one more hour at most', async () => {
    const { db, sql } = scriptedDb([[[row()]], [[row({ status: 'closed' })]]]);
    const out = await storeWith(db).close('co', OWNER, RUN);
    expect(out.status).toBe('closed');
    expect(sql[1]).toContain("SET status = 'closed'");
  });
});

describe('promotion: a copy through the resolver, outside the run', () => {
  it('the copy is recorded by the promoting agent and drops pointers into the run', () => {
    const source = promotedSource({
      source: {
        vertical: 'research',
        recorder: 'mcp_agent:sub',
        episodeIds: ['episode:1'],
        conversationId: 'conv',
        evidence: [{ kind: 'url', ref: 'https://x' }],
        meta: { a: 1 },
      },
      factId: 'knowledge_fact:f1',
      runId: RUN,
      actorId: 'orch',
      note: 'checked',
    });
    expect(source).toEqual({
      vertical: 'research',
      recorder: 'mcp_agent:orch',
      evidence: [{ kind: 'url', ref: 'https://x' }],
      meta: {
        a: 1,
        promotedFrom: 'knowledge_fact:f1',
        promotedFromRun: RUN,
        promotedBy: 'mcp_agent:orch',
        promotionNote: 'checked',
      },
    });
  });

  function promotionWith(facts: Record<string, unknown>, runRow: AgentRunRow = row()) {
    const updates: unknown[] = [];
    const db = {
      query: jest.fn(async (q: string, p: Record<string, unknown>) => {
        if (q.startsWith('SELECT * FROM type::record')) return [[runRow]];
        if (q.includes("FROM type::record('knowledge_fact'")) {
          const f = facts[String(p.tail)];
          return [f ? [f] : []];
        }
        if (q.startsWith('UPDATE $id SET promotedAt')) updates.push(p.id);
        return [[]];
      }),
    } as unknown as Surreal;
    const seen: Array<{ run: unknown; userId: unknown; source: unknown }> = [];
    const resolver = {
      resolve: jest.fn(async (_db: unknown, p: { userId?: string; source: unknown }) => {
        seen.push({ run: actingRun(), userId: p.userId, source: p.source });
        return { result: { factId: 'knowledge_fact:copy', outcome: 'INSERTED' }, semantics: 'x' };
      }),
    };
    const svc = new RunPromotionService(storeWith(db), resolver as unknown as FactResolverService);
    return { svc, seen, updates, resolver };
  }

  const runFact = (over: Record<string, unknown> = {}) => ({
    id: 'knowledge_fact:f1',
    entityId: 'knowledge_entity:e1',
    predicate: 'risk',
    object: 'auto-renewal',
    confidence: 0.9,
    validFrom: '2026-12-01T00:00:00Z',
    source: { vertical: 'research' },
    userId: 'u1',
    embedding: [0.1, 0.2],
    status: 'active',
    runId: RUN,
    ...over,
  });

  it("promotes the run's own active facts, outside the run, keeping the user", async () => {
    const { svc, seen, updates } = promotionWith({
      f1: runFact(),
      f2: runFact({ runId: OTHER }),
      f3: runFact({ promotedAt: '2026-12-02T00:00:00Z' }),
      f4: runFact({ status: 'superseded' }),
    });
    const out = await runInRun(act(), () =>
      svc.promote('co', OWNER, {
        runId: RUN,
        body: { factIds: ['f1', 'f2', 'f3', 'f4', 'f5'] },
      }),
    );
    expect(out.promotions.map((p) => p.outcome)).toEqual([
      'promoted',
      'not_found',
      'already_promoted',
      'not_active',
      'not_found',
    ]);
    expect(out.promotions[0]).toMatchObject({ promotedFactId: 'knowledge_fact:copy' });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ run: undefined, userId: 'u1' });
    expect(updates).toEqual(['knowledge_fact:f1']);
  });

  it("target 'tenant' drops the user, and only for a credential that writes tenant-global", async () => {
    const { svc, seen } = promotionWith({ f1: runFact() });
    await svc.promote('co', OWNER, { runId: RUN, body: { factIds: ['f1'], target: 'tenant' } });
    expect(seen[0]?.userId).toBeUndefined();
    const user = promotionWith({ f1: runFact() }, row({ userId: 'u1' }));
    await expect(
      user.svc.promote(
        'co',
        { ...OWNER, authUserId: 'u1' },
        {
          runId: RUN,
          body: { factIds: ['f1'], target: 'tenant' },
        },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(user.resolver.resolve).not.toHaveBeenCalled();
  });
});

describe('run_retention: expired runs are hard-deleted, two-step, except what was promoted', () => {
  function retentionDb(perTable: Record<string, number>, runs = [RUN]) {
    const sql: string[] = [];
    const left = { ...perTable };
    const db: RunRetentionDb = {
      query: async <T>(q: string, p?: Record<string, unknown>): Promise<T> => {
        sql.push(q);
        if (q.includes('FROM agent_run')) return [runs] as unknown as T;
        const table = /FROM (\w+) WHERE runId/.exec(q)?.[1];
        if (table && q.startsWith('SELECT')) {
          const n = Math.min(left[table] ?? 0, Number(p?.k));
          left[table] = (left[table] ?? 0) - n;
          return [Array.from({ length: n }, (_, i) => `${table}:${i}`)] as unknown as T;
        }
        return [[]] as unknown as T;
      },
    };
    return { db, sql };
  }

  it('selects ids then deletes them by id, keeps promoted facts, then drops the run', async () => {
    const { db, sql } = retentionDb({ knowledge_fact: 3, episode: 2 });
    const sweep = await sweepExpiredRuns(db);
    expect(sweep).toEqual({ runs: 1, deleted: 5, finished: 1, more: false });
    expect(sql.find((q) => q.includes('FROM knowledge_fact'))).toContain('promotedAt IS NONE');
    expect(sql.filter((q) => q === 'DELETE $ids')).toHaveLength(2);
    expect(sql.some((q) => /^DELETE \w+ WHERE/.test(q))).toBe(false);
    expect(sql[sql.length - 1]).toContain("DELETE type::record('agent_run'");
  });

  it('stops at its row budget and leaves the run for the continuation', async () => {
    const { db, sql } = retentionDb({ knowledge_fact: RUN_RETENTION_BATCH * 3 });
    const sweep = await sweepExpiredRuns(db, RUN_RETENTION_BATCH * 2);
    expect(sweep).toMatchObject({ deleted: RUN_RETENTION_BATCH * 2, more: true, finished: 0 });
    expect(sql.some((q) => q.includes("DELETE type::record('agent_run'"))).toBe(false);
  });
});

describe('the writers stamp the run, and nothing else leaves it', () => {
  it('stamps run and slot on the settled facts; a failed stamp removes them', async () => {
    const ok = scriptedDb([[[]]]);
    await stampFactRun(ok.db, { runId: RUN, runAgent: 'a1' }, ['knowledge_fact:f1', undefined]);
    expect(ok.sql[0]).toBe('UPDATE $ids SET runId = $stampRunId, runAgent = $stampRunAgent');
    const failing = {
      query: jest.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce([[]]),
    };
    await expect(
      stampFactRun(failing as never, { runId: RUN }, ['knowledge_fact:f1']),
    ).rejects.toThrow('boom');
    expect(failing.query.mock.calls[1]?.[0]).toBe('DELETE $ids');
    const none = scriptedDb([]);
    await stampFactRun(none.db, undefined, ['knowledge_fact:f1']);
    expect(none.sql).toEqual([]);
  });

  it("a run's turn is keyed inside its run and slot", () => {
    const store = Object.create(EpisodeStoreService.prototype) as EpisodeStoreService;
    const dto = { contextRef: { vertical: 'chat', messageId: 'm1' }, emittedAt: 'x', text: 't' };
    expect(store.turnKey(dto as never)).toBe('m1');
    runInRun(act(), () => expect(store.turnKey(dto as never)).toBe(`run:${RUN}:researcher-1:m1`));
    runInRun(act({ layer: 'run' }), () =>
      expect(store.turnKey(dto as never)).toBe(`run:${RUN}:m1`),
    );
  });

  it('no edge is written in a run', async () => {
    const { db, sql } = scriptedDb([]);
    const out = await runInRun(act(), () =>
      createEdgeBetween(db, {
        fromEntityId: 'knowledge_entity:a',
        toEntityId: 'knowledge_entity:b',
        kind: 'worked_with',
        source: {},
      }),
    );
    expect(out).toBeNull();
    expect(sql).toEqual([]);
  });

  it("retract: a run's fact is a 404 outside it; inside a run only the run's facts", () => {
    expect(() => assertRetractableInRun({ runId: RUN }, 'f')).toThrow(NotFoundException);
    expect(() => assertRetractableInRun({}, 'f')).not.toThrow();
    runInRun(act(), () => {
      expect(() => assertRetractableInRun({ runId: RUN }, 'f')).not.toThrow();
      expect(() => assertRetractableInRun({}, 'f')).toThrow(ForbiddenException);
      expect(() => assertRetractableInRun({ runId: RUN, runAgent: 'other' }, 'f')).toThrow(
        NotFoundException,
      );
    });
  });
});

describe('the MCP run gate', () => {
  type Handler = (...args: unknown[]) => unknown;
  function gated(actFor: jest.Mock) {
    const tools = new Map<string, Handler>();
    const server = {
      registerTool: (name: string, _config: unknown, handler: Handler) => {
        tools.set(name, handler);
        return {};
      },
    } as unknown as McpServer;
    applyRunContext(server, {
      companyId: 'co',
      runs: { actFor } as never,
      actorId: 'cli',
      keyHash: 'k1',
    });
    const seen: Array<RunAct | undefined> = [];
    const handler = () => {
      seen.push(actingRun());
      return 'ok';
    };
    const { z } = jest.requireActual<typeof import('zod')>('zod');
    server.registerTool(
      'record_fact',
      { inputSchema: { run: z.any() } } as never,
      handler as never,
    );
    server.registerTool(
      'search_knowledge',
      { inputSchema: { run: z.any() } } as never,
      handler as never,
    );
    server.registerTool(
      'link_entities',
      { inputSchema: { kind: z.any() } } as never,
      handler as never,
    );
    server.registerTool('end_run', { inputSchema: { runId: z.any() } } as never, handler as never);
    return { tools, seen };
  }

  it('a call naming a run is verified and runs inside it', async () => {
    const actFor = jest.fn(async () => act());
    const { tools, seen } = gated(actFor);
    await tools.get('record_fact')!({ run: { id: RUN, agent: 'researcher-1' } });
    expect(actFor).toHaveBeenCalledWith('co', expect.objectContaining({ actorId: 'cli' }), {
      ref: { id: RUN, agent: 'researcher-1' },
      write: true,
    });
    expect(seen[0]).toMatchObject({ runId: RUN });
    await tools.get('search_knowledge')!({ run: { id: RUN } });
    expect(actFor).toHaveBeenLastCalledWith('co', expect.anything(), {
      ref: { id: RUN },
      write: false,
    });
  });

  it('no run anywhere: the handler runs as before, with no lookup', async () => {
    const actFor = jest.fn();
    const { tools, seen } = gated(actFor);
    await tools.get('record_fact')!({});
    await tools.get('link_entities')!({});
    expect(actFor).not.toHaveBeenCalled();
    expect(seen).toEqual([undefined, undefined]);
  });

  it('under a connection run: a write that cannot carry it is a 400, a disagreeing run too', async () => {
    const actFor = jest.fn(async () => act());
    const { tools } = gated(actFor);
    await runWithRequestContext({ correlationId: 'c', actingRun: act() }, async () => {
      await expect(tools.get('link_entities')!({})).rejects.toBeInstanceOf(BadRequestException);
      await expect(tools.get('record_fact')!({ run: { id: OTHER } })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      // A run-aware write under the connection run is re-checked (open, quota).
      await tools.get('record_fact')!({});
      expect(actFor).toHaveBeenLastCalledWith('co', expect.anything(), {
        ref: { id: RUN, agent: 'researcher-1', layer: 'private' },
        write: true,
      });
      // The run tools name their run themselves.
      await expect(tools.get('end_run')!({ runId: RUN })).resolves.toBe('ok');
    });
  });
});
