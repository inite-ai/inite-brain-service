/**
 * Experience memory, release N of #1059 (migration 0205): the read fences
 * and the forget cascade, before anything writes a client row.
 *
 *  - The inward strategy lane (synthesize's strategyNotes) and the admin
 *    routes keep every row they read before 0205 (source NONE / 'admin',
 *    no owner) and never read a client row, personal or tenant-shared.
 *  - A client strategy is visible to its owner and, when tenant-shared, to
 *    every user; never to another user; never with no user in play.
 *  - agent_experience follows the user fence and the run fence.
 *  - forgetUser erases the user's agent_experience rows and the
 *    strategy_memory rows stamped with them.
 *
 * The fences are evaluated against rows with a small interpreter of the
 * SurrealQL subset they use (IS NONE, =, !=, AND, OR, parentheses), so each
 * test states a row set, not a string.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ConfigService } from '@nestjs/config';
import { ForbiddenException } from '@nestjs/common';
import {
  clientStrategyFence,
  experienceOwnerCondition,
  experienceReadFence,
  inwardStrategyFence,
} from '../src/auth/experience-scope';
import { runWithRequestContext } from '../src/common/request-context';
import { StrategyMemoryService } from '../src/strategy/strategy-memory.service';
import { UserForgetService } from '../src/entities/user-forget.service';
import type { SurrealService } from '../src/db/surreal.service';
import type { EmbedderService } from '../src/ai/embedder.service';
import { sweepExpiredRuns, type RunRetentionDb } from '../src/runs/run-retention.service';

// ── a tiny evaluator for the fence grammar ───────────────────────────

type Row = Record<string, unknown>;

function tokenize(sql: string): string[] {
  return sql.match(/\(|\)|'[^']*'|\$\w+|[A-Za-z_]\w*|!=|=/g) ?? [];
}

/** Evaluate a fence clause on one row: IS NONE, =, !=, AND, OR, parentheses. */
function evaluate(clause: string, row: Row, params: Record<string, unknown>): boolean {
  const toks = tokenize(clause);
  let i = 0;
  const value = (t: string): unknown => {
    if (t.startsWith("'")) return t.slice(1, -1);
    if (t.startsWith('$')) {
      const k = t.slice(1);
      if (!(k in params)) throw new Error(`unbound $${k}`);
      return params[k] ?? undefined;
    }
    return row[t] ?? undefined;
  };
  const primary = (): boolean => {
    const t = toks[i++]!;
    if (t === '(') {
      const v = or();
      if (toks[i++] !== ')') throw new Error('unbalanced');
      return v;
    }
    if (toks[i] === 'IS' && toks[i + 1] === 'NONE') {
      i += 2;
      return value(t) === undefined;
    }
    if (toks[i] === '!=') {
      i++;
      return value(t) !== value(toks[i++]!);
    }
    if (toks[i] === '=') {
      i++;
      const rhs = value(toks[i++]!);
      return value(t) !== undefined && value(t) === rhs;
    }
    throw new Error(`unexpected token ${t}`);
  };
  const and = (): boolean => {
    let v = primary();
    while (toks[i] === 'AND') {
      i++;
      v = primary() && v;
    }
    return v;
  };
  const or = (): boolean => {
    let v = and();
    while (toks[i] === 'OR') {
      i++;
      v = and() || v;
    }
    return v;
  };
  const out = or();
  if (i !== toks.length) throw new Error(`trailing tokens in ${clause}`);
  return out;
}

const visible = (fence: { clause: string; params: Record<string, unknown> }, rows: Row[]) =>
  rows.filter((r) => evaluate(fence.clause, r, fence.params)).map((r) => r.id);

// ── strategy_memory rows across the eras ─────────────────────────────

const STRATEGIES: Row[] = [
  // Every row before 0205: no source, no owner.
  { id: 'legacy' },
  { id: 'admin', source: 'admin' },
  { id: 'aliceCoder', source: 'client', userId: 'alice', agentRole: 'coder' },
  { id: 'aliceResearcher', source: 'client', userId: 'alice', agentRole: 'researcher' },
  { id: 'bobCoder', source: 'client', userId: 'bob', agentRole: 'coder' },
  { id: 'sharedCoder', source: 'client', agentRole: 'coder' },
];

describe('inward strategy fence (synthesize strategyNotes, admin routes)', () => {
  it('keeps every pre-0205 and admin row and no client row', () => {
    expect(visible(inwardStrategyFence(), STRATEGIES)).toEqual(['legacy', 'admin']);
  });

  it('is the same for a user-bound token: the inward lane is not a user surface', () => {
    runWithRequestContext({ correlationId: 'i1', authUserId: 'alice' }, () => {
      expect(visible(inwardStrategyFence(), STRATEGIES)).toEqual(['legacy', 'admin']);
    });
  });

  it('refuses an admin-sourced row that somehow carries an owner', () => {
    expect(
      visible(inwardStrategyFence(), [{ id: 'odd', source: 'admin', userId: 'alice' }]),
    ).toEqual([]);
  });
});

describe('client strategy fence (recall_strategies, N+1)', () => {
  it('a user sees their own and the tenant-shared, never another user’s', () => {
    expect(visible(clientStrategyFence('alice'), STRATEGIES)).toEqual([
      'aliceCoder',
      'aliceResearcher',
      'sharedCoder',
    ]);
    expect(visible(clientStrategyFence('bob'), STRATEGIES)).toEqual(['bobCoder', 'sharedCoder']);
  });

  it('no user in play: tenant-shared only, personal memory never mixed in', () => {
    expect(visible(clientStrategyFence(undefined), STRATEGIES)).toEqual(['sharedCoder']);
  });

  it('an agent role narrows', () => {
    expect(visible(clientStrategyFence('alice', 'coder'), STRATEGIES)).toEqual([
      'aliceCoder',
      'sharedCoder',
    ]);
  });

  it('never serves an admin row', () => {
    const ids = visible(clientStrategyFence('alice'), STRATEGIES);
    expect(ids).not.toContain('legacy');
    expect(ids).not.toContain('admin');
  });

  it('a user-bound token reads its own user, and naming another is a 403', () => {
    runWithRequestContext({ correlationId: 'c1', authUserId: 'bob' }, () => {
      expect(visible(clientStrategyFence(undefined), STRATEGIES)).toEqual([
        'bobCoder',
        'sharedCoder',
      ]);
      expect(() => clientStrategyFence('alice')).toThrow(ForbiddenException);
    });
  });
});

describe('agent_experience fence', () => {
  const EXPERIENCES: Row[] = [
    { id: 'anon' },
    { id: 'alicePrivate', userId: 'alice', share: 'private' },
    { id: 'aliceShared', userId: 'alice', share: 'tenant' },
    { id: 'bob', userId: 'bob' },
    { id: 'aliceInRun', userId: 'alice', runId: 'r1' },
    { id: 'aliceSlotA', userId: 'alice', runId: 'r1', runAgent: 'a' },
    { id: 'aliceSlotB', userId: 'alice', runId: 'r1', runAgent: 'b' },
  ];

  it('a user reads their own and the ownerless, outside any run', () => {
    expect(visible(experienceReadFence('alice'), EXPERIENCES)).toEqual([
      'anon',
      'alicePrivate',
      'aliceShared',
    ]);
  });

  it('sharing with the tenant does not make the raw record readable by another user', () => {
    expect(visible(experienceReadFence('bob'), EXPERIENCES)).toEqual(['anon', 'bob']);
  });

  it('no user in play: the ownerless only', () => {
    expect(visible(experienceReadFence(undefined), EXPERIENCES)).toEqual(['anon']);
  });

  it('acting in a run adds the run’s shared rows and the own slot’s, never another slot’s', () => {
    expect(visible(experienceReadFence('alice', { runId: 'r1', agent: 'a' }), EXPERIENCES)).toEqual(
      ['anon', 'alicePrivate', 'aliceShared', 'aliceInRun', 'aliceSlotA'],
    );
  });
});

// ── the inward lane's statements carry the fence ────────────────────

function stubConfig(env: Record<string, string>): ConfigService {
  return { get: (k: string) => env[k] } as unknown as ConfigService;
}

describe('StrategyMemoryService: every read is fenced to admin rows', () => {
  const calls: string[] = [];
  const db = {
    query: async (sql: string) => {
      calls.push(sql);
      return sql.includes('UPDATE') ? [[{ id: 'strategy_memory:x', status: 'active' }]] : [[]];
    },
  };
  const surreal = {
    withCompany: async (_c: string, fn: (d: unknown) => unknown) => fn(db),
  } as unknown as SurrealService;
  const embedder = { embed: async () => [1, 0] } as unknown as EmbedderService;
  const svc = new StrategyMemoryService(
    surreal,
    embedder,
    stubConfig({ STRATEGY_MEMORY_ENABLED: '1', STRATEGY_RETRIEVAL_ENABLED: '1' }),
  );
  const inward = inwardStrategyFence().clause;

  it.each([
    ['retrieve (synthesize strategyNotes)', () => svc.retrieve('c1', 'q')],
    ['findSimilar (distill merge neighbours)', () => svc.findSimilar('c1', 'q')],
    ['list (admin)', () => svc.list('c1')],
    ['list by status (admin)', () => svc.list('c1', { status: 'active' })],
    ['updateStatus (admin)', () => svc.updateStatus('c1', 'x', 'deprecated')],
    ['mergeUpdate (distill)', () => svc.mergeUpdate('c1', 'x', { evidence: {} })],
    ['deprecateSweep (cron)', () => svc.deprecateSweep('c1')],
  ])('%s', async (_name, run) => {
    calls.length = 0;
    await run();
    const reads = calls.filter((s) => /strategy_memory/.test(s));
    expect(reads.length).toBeGreaterThan(0);
    for (const sql of reads) expect(sql).toContain(inward);
  });

  it('no statement in the service reads strategy_memory without the fence', () => {
    const src = readFileSync(join(__dirname, '../src/strategy/strategy-memory.service.ts'), 'utf8');
    const literals = src.match(/`[^`]*strategy_memory[^`]*WHERE[^`]*`/g) ?? [];
    expect(literals.length).toBeGreaterThan(0);
    for (const lit of literals) {
      // The sweep's per-id deprecation updates rows the fenced SELECT chose.
      if (/SET status = 'deprecated', updatedAt = time::now\(\)`$/.test(lit)) continue;
      expect(lit).toContain('${INWARD}');
    }
  });
});

// ── forget ───────────────────────────────────────────────────────────

describe('UserForgetService: experience memory', () => {
  it('erases the user’s agent_experience rows and the strategy rows stamped with them', async () => {
    const calls: Array<{ sql: string; params?: Record<string, unknown> | undefined }> = [];
    const db = {
      query: async (sql: string, params?: Record<string, unknown>) => {
        calls.push({ sql, params });
        if (sql.includes('FROM agent_experience')) {
          return [['agent_experience:e1', 'agent_experience:e2'], ['strategy_memory:s1']];
        }
        return [];
      },
    };
    const surreal = {
      withCompany: async (_c: string, fn: (d: unknown) => unknown) => fn(db),
    } as unknown as SurrealService;

    const result = await new UserForgetService(surreal).forgetUser('c1', 'alice');

    const select = calls.find((c) => c.sql.includes('FROM agent_experience'))!;
    expect(select.sql).toContain(`FROM agent_experience WHERE ${experienceOwnerCondition('u')}`);
    expect(select.sql).toContain(`FROM strategy_memory WHERE ${experienceOwnerCondition('u')}`);
    expect(select.params).toEqual({ u: 'alice' });
    const del = calls.find(
      (c) =>
        c.sql === 'DELETE $ids' &&
        Array.isArray(c.params?.ids) &&
        (c.params.ids as string[]).includes('agent_experience:e1'),
    )!;
    expect(del.params!.ids).toEqual([
      'agent_experience:e1',
      'agent_experience:e2',
      'strategy_memory:s1',
    ]);
    expect(result.experienceRowsDeleted).toBe(3);
  });

  it('the owner condition selects exactly the user’s rows, run rows and tenant-shared aside', () => {
    const rows: Row[] = [
      { id: 'mine', userId: 'alice' },
      { id: 'mineInRun', userId: 'alice', runId: 'r1' },
      { id: 'theirs', userId: 'bob' },
      { id: 'shared' },
    ];
    expect(
      visible({ clause: experienceOwnerCondition('u'), params: { u: 'alice' } }, rows),
    ).toEqual(['mine', 'mineInRun']);
  });
});

// ── run retention ────────────────────────────────────────────────────

describe('run_retention: an expired run takes its experiences with it', () => {
  it('selects the run’s agent_experience ids and deletes them by id', async () => {
    const sql: Array<{ q: string; p?: Record<string, unknown> | undefined }> = [];
    let left = 2;
    const db: RunRetentionDb = {
      query: async <T>(q: string, p?: Record<string, unknown>): Promise<T> => {
        sql.push({ q, p });
        if (q.includes('FROM agent_run')) return [['run_1']] as unknown as T;
        if (q.includes('FROM agent_experience WHERE runId = $runId')) {
          const ids = Array.from({ length: left }, (_, i) => `agent_experience:${i}`);
          left = 0;
          return [ids] as unknown as T;
        }
        return [[]] as unknown as T;
      },
    };
    const sweep = await sweepExpiredRuns(db);
    expect(sweep).toEqual({ runs: 1, deleted: 2, finished: 1, more: false });
    const del = sql.find((c) => c.q === 'DELETE $ids')!;
    expect(del.p).toEqual({ ids: ['agent_experience:0', 'agent_experience:1'] });
  });
});
