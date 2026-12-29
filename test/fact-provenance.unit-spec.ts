import { NotFoundException } from '@nestjs/common';
import { FactsController } from '../src/facts/facts.controller';
import { FactsService } from '../src/facts/facts.service';
import { EpisodeReadStoreService } from '../src/episodes/episode-read-store.service';
import { runWithRequestContext } from '../src/common/request-context';
import type { SurrealService } from '../src/db/surreal.service';
import type { PredicateRegistryService } from '../src/ai/predicate-registry.service';
import type { AuthenticatedRequest, BrainScope } from '../src/auth/api-key.types';
import type { RetractFactDto } from '../src/facts/dto/retract.dto';

// Production turns these switches on; this suite covers the paths with
// them off, and the tests that need one on set it.
beforeEach(() => {
  for (const k of [
    'PROVENANCE_EPISODE_NEIGHBOURS',
    'PROVENANCE_RECURSIVE_CLOSURE',
    'PROVENANCE_SUPPORT_GRAPH_READ',
  ])
    process.env[k] ??= '0';
});

/**
 * Fact read + provenance API ("show me why I remember this").
 *
 * The stub keeps per-tenant row sets and answers the two SQL shapes the
 * surface issues — the fact fetch (type::record) and the episode byIds
 * read. Episode PII/user fences are applied the way the REAL
 * EpisodeReadStoreService SQL would (the stub inspects the gate strings
 * the service composed), so these tests pin both the fact-level fences
 * (in FactsService) and the parameters handed to the shared episode
 * read port.
 */

interface Recorded {
  sql: string;
  params?: Record<string, unknown> | undefined;
}

type Row = Record<string, unknown>;

const ridOf = (id: unknown): string => String((id as { rid?: unknown })?.rid ?? id);

function makeStack(opts: {
  factsByCompany: Record<string, Row[]>;
  episodesByCompany?: Record<string, Row[]>;
  policy?: Record<string, { requiresScope?: string; piiClass: string }>;
}): { svc: FactsService; queries: Recorded[] } {
  const queries: Recorded[] = [];
  const dbFor = (companyId: string) => ({
    query: async (sql: string, params?: Record<string, unknown>) => {
      queries.push({ sql, params });
      if (sql.includes('fn::cascade_retract(') || sql.includes('WHERE supersededBy =')) return [[]];
      if (sql.includes("type::record('knowledge_fact'")) {
        const rows = (opts.factsByCompany[companyId] ?? []).filter(
          (f) => String(f.id) === `knowledge_fact:${String(params?.rid)}`,
        );
        return [rows];
      }
      // Closure walk: ONE batched member SELECT per depth.
      if (sql.includes('FROM knowledge_fact WHERE id INSIDE $ids')) {
        const wanted = ((params?.ids as unknown[]) ?? []).map(ridOf);
        return [
          (opts.factsByCompany[companyId] ?? []).filter((f) => wanted.includes(String(f.id))),
        ];
      }
      // windowAround (PROVENANCE_EPISODE_NEIGHBOURS): the two bounded
      // conversation-window reads. Like the byIds branch below, the
      // PII/user gates are applied from the SQL the REAL
      // EpisodeReadStoreService composed — these tests pin the actual
      // fence strings, not a re-implementation.
      if (sql.includes('FROM episode') && sql.includes('conversationId = $conv')) {
        const centerMs = new Date(params?.c as Date).getTime();
        const before = sql.includes('occurredAt <= $c');
        const limit = Number(/LIMIT (\d+)/.exec(sql)?.[1] ?? 1000);
        let rows = (opts.episodesByCompany?.[companyId] ?? []).filter(
          (e) => e.conversationId === params?.conv,
        );
        rows = rows.filter((e) => {
          const t = new Date(String(e.occurredAt)).getTime();
          return before ? t <= centerMs : t > centerMs;
        });
        if (sql.includes('piiClass IS NONE')) {
          rows = rows.filter((e) => e.piiClass === undefined);
        }
        if (sql.includes('userId = $scopeUserId')) {
          rows = rows.filter((e) => e.userId === undefined || e.userId === params?.scopeUserId);
        } else {
          rows = rows.filter((e) => e.userId === undefined);
        }
        rows = rows
          .slice()
          .sort((a, b) => {
            const d =
              new Date(String(a.occurredAt)).getTime() - new Date(String(b.occurredAt)).getTime();
            return before ? -d : d;
          })
          .slice(0, limit);
        return [rows];
      }
      if (sql.includes('FROM episode')) {
        const wanted = ((params?.ids as unknown[]) ?? []).map(ridOf);
        let rows = (opts.episodesByCompany?.[companyId] ?? []).filter((e) =>
          wanted.includes(String(e.id)),
        );
        if (sql.includes('piiClass IS NONE')) {
          rows = rows.filter((e) => e.piiClass === undefined);
        }
        if (sql.includes('userId = $scopeUserId')) {
          rows = rows.filter((e) => e.userId === undefined || e.userId === params?.scopeUserId);
        } else {
          rows = rows.filter((e) => e.userId === undefined);
        }
        return [rows];
      }
      return [[]];
    },
  });
  const surreal = {
    withScopedCompany: async (
      companyId: string,
      _scopes: readonly string[],
      fn: (db: unknown) => Promise<unknown>,
    ) => fn(dbFor(companyId)),
    withCompany: async (companyId: string, fn: (db: unknown) => Promise<unknown>) =>
      fn(dbFor(companyId)),
  } as unknown as SurrealService;
  const episodes = new EpisodeReadStoreService(surreal);
  const registry = opts.policy
    ? ({
        rowPolicyLookup: async () => (p: string) => opts.policy?.[p] ?? { piiClass: 'none' },
      } as unknown as PredicateRegistryService)
    : undefined;
  return {
    svc: new FactsService(surreal, episodes, undefined, registry),
    queries,
  };
}

const READ = ['brain:read'] as BrainScope[];
const READ_PII = ['brain:read', 'brain:read_pii'] as BrainScope[];

const LONG_TEXT = 'On the trip we talked about routes for hours. '.repeat(20); // ~920 chars

const FACT_GLOBAL: Row = {
  id: 'knowledge_fact:f1',
  predicate: 'preference',
  object: 'likes hiking in the mountains',
  confidence: 0.92,
  validFrom: '2026-08-01T00:00:00.000Z',
  status: 'active',
  derivedVersion: 'wd-v3s',
  source: {
    kind: 'fact',
    vertical: 'dialogue',
    recorder: 'session-deriver-v1',
    conversationId: 'conv-1',
    episodeIds: ['episode:e2', 'episode:e1'],
  },
};

const EPISODES: Row[] = [
  {
    id: 'episode:e1',
    conversationId: 'conv-1',
    speaker: 'Caroline',
    text: 'I love hiking, we should plan a trip!',
    occurredAt: '2026-07-01T10:00:00.000Z',
  },
  {
    id: 'episode:e2',
    conversationId: 'conv-1',
    speaker: 'Melanie',
    text: LONG_TEXT,
    occurredAt: '2026-07-02T10:00:00.000Z',
  },
];

describe('GET /v1/facts/:id — fact read', () => {
  it('happy path: serves the fact with its source attribution', async () => {
    const { svc } = makeStack({ factsByCompany: { co_a: [FACT_GLOBAL] } });
    const res = await svc.getFact({
      companyId: 'co_a',
      factId: 'f1',
      scopes: READ,
    });
    expect(res).toEqual({
      factId: 'knowledge_fact:f1',
      aspect: 'preference',
      statement: 'likes hiking in the mountains',
      confidence: 0.92,
      validFrom: '2026-08-01T00:00:00.000Z',
      kind: 'fact',
      vertical: 'dialogue',
      recorder: 'session-deriver-v1',
      conversationId: 'conv-1',
      retracted: false,
      derivedVersion: 'wd-v3s',
      // #909: nothing stamped an inference — what a source said.
      assertion: 'stated',
    });
  });

  it('a retracted fact still resolves, flagged retracted: true', async () => {
    const { svc } = makeStack({
      factsByCompany: {
        co_a: [
          {
            ...FACT_GLOBAL,
            status: 'retracted',
            retractedAt: '2026-08-10T00:00:00.000Z',
          },
        ],
      },
    });
    const res = await svc.getFact({
      companyId: 'co_a',
      factId: 'knowledge_fact:f1',
      scopes: READ,
    });
    expect(res.retracted).toBe(true);
  });

  it('missing fact → 404', async () => {
    const { svc } = makeStack({ factsByCompany: { co_a: [FACT_GLOBAL] } });
    await expect(svc.getFact({ companyId: 'co_a', factId: 'nope', scopes: READ })).rejects.toThrow(
      NotFoundException,
    );
  });

  it("another tenant's fact id → 404 (tenant fence)", async () => {
    const { svc } = makeStack({ factsByCompany: { co_a: [FACT_GLOBAL] } });
    await expect(svc.getFact({ companyId: 'co_b', factId: 'f1', scopes: READ })).rejects.toThrow(
      NotFoundException,
    );
  });
});

describe('user scope (0055) on the fact read', () => {
  const USER_FACT: Row = { ...FACT_GLOBAL, userId: 'u2' };

  it("user-bound token: another user's fact → 404, not 403", async () => {
    const { svc } = makeStack({ factsByCompany: { co_a: [USER_FACT] } });
    await runWithRequestContext({ correlationId: 'test', authUserId: 'u1' }, async () => {
      await expect(svc.getFact({ companyId: 'co_a', factId: 'f1', scopes: READ })).rejects.toThrow(
        NotFoundException,
      );
      await expect(
        svc.getProvenance({ companyId: 'co_a', factId: 'f1', scopes: READ }),
      ).rejects.toThrow(NotFoundException);
    });
  });

  it('user-bound token: OWN user-scoped fact and tenant-global facts resolve', async () => {
    const { svc } = makeStack({
      factsByCompany: {
        co_a: [USER_FACT, { ...FACT_GLOBAL, id: 'knowledge_fact:f2' }],
      },
    });
    await runWithRequestContext({ correlationId: 'test', authUserId: 'u2' }, async () => {
      const own = await svc.getFact({
        companyId: 'co_a',
        factId: 'f1',
        scopes: READ,
      });
      expect(own.userId).toBe('u2');
      const global = await svc.getFact({
        companyId: 'co_a',
        factId: 'f2',
        scopes: READ,
      });
      expect(global.userId).toBeUndefined();
    });
  });

  it("M2M acting for a user reads that user's fact, and the episode fetch is keyed to the FACT's user; acting for no one, it is a 404", async () => {
    const { svc, queries } = makeStack({
      factsByCompany: { co_a: [USER_FACT] },
      episodesByCompany: {
        co_a: [
          { ...EPISODES[0], userId: 'u2' },
          { ...EPISODES[1], userId: 'u2' },
        ],
      },
    });
    // Omitting userId reads tenant-global memory only (AGENTS.md rule 2):
    // a tenant-wide key no longer reads any user's personal fact by id.
    await expect(svc.getFact({ companyId: 'co_a', factId: 'f1', scopes: READ })).rejects.toThrow(
      NotFoundException,
    );
    await expect(
      svc.getFact({ companyId: 'co_a', factId: 'f1', scopes: READ, userId: 'u3' }),
    ).rejects.toThrow(NotFoundException);
    const fact = await svc.getFact({
      companyId: 'co_a',
      factId: 'f1',
      scopes: READ,
      userId: 'u2',
    });
    expect(fact.userId).toBe('u2');
    const prov = await svc.getProvenance({
      companyId: 'co_a',
      factId: 'f1',
      scopes: READ,
      userId: 'u2',
    });
    expect(prov.episodes.map((e) => e.episodeId)).toEqual(['episode:e1', 'episode:e2']);
    const episodeQuery = queries.find((q) => q.sql.includes('FROM episode'));
    expect(episodeQuery?.sql).toContain('(userId IS NONE OR userId = $scopeUserId)');
    expect(episodeQuery?.params?.scopeUserId).toBe('u2');
  });
});

describe('GET /v1/facts/:id/provenance — grounding episodes', () => {
  it('happy path: chronological grounding turns, text capped at 600 chars', async () => {
    const { svc } = makeStack({
      factsByCompany: { co_a: [FACT_GLOBAL] },
      episodesByCompany: { co_a: EPISODES },
    });
    const res = await svc.getProvenance({
      companyId: 'co_a',
      factId: 'f1',
      scopes: READ,
    });
    expect(res.factId).toBe('knowledge_fact:f1');
    // source.episodeIds order is [e2, e1]; the response is chronological.
    expect(res.episodes.map((e) => e.episodeId)).toEqual(['episode:e1', 'episode:e2']);
    expect(res.episodes[0]).toEqual({
      episodeId: 'episode:e1',
      conversationId: 'conv-1',
      speaker: 'Caroline',
      occurredAt: '2026-07-01T10:00:00.000Z',
      text: 'I love hiking, we should plan a trip!',
    });
    expect(res.episodes[1]!.text.length).toBe(600);
    expect(res.episodes[1]!.text.endsWith('…')).toBe(true);
  });

  it('G3: a fact with source.charSpans serves span + textTruncated per episode', async () => {
    const fact: Row = {
      ...FACT_GLOBAL,
      source: {
        ...(FACT_GLOBAL.source as Row),
        charSpans: [
          {
            // 'I love hiking, we should plan a trip!'
            episodeId: 'episode:e1',
            start: 7,
            end: 13,
            exact: 'hiking',
            prefix: 'I love ',
            suffix: ', we should plan a trip!',
          },
          {
            // LONG_TEXT (~920 chars) — offsets past the 600-char cap.
            episodeId: 'episode:e2',
            start: 700,
            end: 706,
            exact: 'routes',
            prefix: 'talked about ',
            suffix: ' for hours',
          },
          // Malformed entry (FLEXIBLE source): ignored, never served.
          { episodeId: 'episode:e1', exact: 'hiking' },
        ],
      },
    };
    const { svc } = makeStack({
      factsByCompany: { co_a: [fact] },
      episodesByCompany: { co_a: EPISODES },
    });
    const res = await svc.getProvenance({
      companyId: 'co_a',
      factId: 'f1',
      scopes: READ,
    });
    // Wire span is {start, end, exact} only — prefix/suffix stay stored.
    expect(res.episodes[0]!.span).toEqual({ start: 7, end: 13, exact: 'hiking' });
    expect(res.episodes[0]!.textTruncated).toBe(false);
    // Truncated episode: offsets reference the FULL stored text, and
    // textTruncated says so.
    expect(res.episodes[1]!.span).toEqual({
      start: 700,
      end: 706,
      exact: 'routes',
    });
    expect(res.episodes[1]!.textTruncated).toBe(true);
    expect(res.episodes[1]!.text.length).toBe(600);
  });

  it('G3: a fact without charSpans keeps the pre-span episode shape', async () => {
    const { svc } = makeStack({
      factsByCompany: { co_a: [FACT_GLOBAL] },
      episodesByCompany: { co_a: EPISODES },
    });
    const res = await svc.getProvenance({
      companyId: 'co_a',
      factId: 'f1',
      scopes: READ,
    });
    for (const ep of res.episodes) {
      expect(ep).not.toHaveProperty('span');
      expect(ep).not.toHaveProperty('textTruncated');
    }
  });

  it('a fact with no grounding stamp serves an empty episode list', async () => {
    const { svc } = makeStack({
      factsByCompany: {
        co_a: [{ ...FACT_GLOBAL, source: { vertical: 'dialogue' } }],
      },
    });
    const res = await svc.getProvenance({
      companyId: 'co_a',
      factId: 'f1',
      scopes: READ,
    });
    expect(res.episodes).toEqual([]);
  });

  it('PII-classed turns are fenced out without brain:read_pii, served with it', async () => {
    const piiEpisode: Row = {
      id: 'episode:e3',
      conversationId: 'conv-1',
      speaker: 'Caroline',
      text: 'My phone number is 555-0100, call me about the trip.',
      occurredAt: '2026-07-03T10:00:00.000Z',
      piiClass: ['contact'],
    };
    const fact: Row = {
      ...FACT_GLOBAL,
      source: {
        ...(FACT_GLOBAL.source as Row),
        episodeIds: ['episode:e1', 'episode:e3'],
      },
    };
    const stack = makeStack({
      factsByCompany: { co_a: [fact] },
      episodesByCompany: { co_a: [...EPISODES, piiEpisode] },
    });
    const without = await stack.svc.getProvenance({
      companyId: 'co_a',
      factId: 'f1',
      scopes: READ,
    });
    expect(without.episodes.map((e) => e.episodeId)).toEqual(['episode:e1']);
    const episodeQuery = stack.queries.find((q) => q.sql.includes('FROM episode'));
    expect(episodeQuery?.sql).toContain('piiClass IS NONE');

    const withScope = await makeStack({
      factsByCompany: { co_a: [fact] },
      episodesByCompany: { co_a: [...EPISODES, piiEpisode] },
    }).svc.getProvenance({
      companyId: 'co_a',
      factId: 'f1',
      scopes: READ_PII,
    });
    expect(withScope.episodes.map((e) => e.episodeId)).toEqual(['episode:e1', 'episode:e3']);
  });
});

/**
 * Evidence plane: PROVENANCE_RECURSIVE_CLOSURE. Off (default) the
 * provenance response is byte-identical to the one-hop shape — the
 * promotion-summary golden below pins today's empty-episodes response.
 * On, a summary's provenance walks derivedFrom and serves the member
 * episode union + derivedFacts + closure; a fenced member is a SILENT
 * drop marked filtered:true, and the root keeps its 404 semantics.
 */
describe('PROVENANCE_RECURSIVE_CLOSURE — recursive support closure', () => {
  const saved = process.env.PROVENANCE_RECURSIVE_CLOSURE;
  afterEach(() => {
    if (saved === undefined) process.env.PROVENANCE_RECURSIVE_CLOSURE = '0';
    else process.env.PROVENANCE_RECURSIVE_CLOSURE = saved;
  });

  // Promotion-style members: folded to 'compacted', each carrying its
  // own grounding stamp. m1 carries the LATER episode — the response
  // must still be chronological.
  const MEMBER_1: Row = {
    id: 'knowledge_fact:m1',
    predicate: 'said',
    object: 'remark about routes',
    status: 'compacted',
    source: { kind: 'fact', episodeIds: ['episode:e2'] },
  };
  const MEMBER_2: Row = {
    id: 'knowledge_fact:m2',
    predicate: 'said',
    object: 'remark about hiking',
    status: 'compacted',
    source: { kind: 'fact', episodeIds: ['episode:e1'] },
  };
  const SUMMARY: Row = {
    id: 'knowledge_fact:sum1',
    predicate: 'summary_said',
    object: '[2026-07-01] said: … | [2026-07-02] said: …',
    confidence: 0.9,
    validFrom: '2026-08-01T00:00:00.000Z',
    status: 'active',
    source: { kind: 'promotion' },
    derivedFrom: ['knowledge_fact:m1', 'knowledge_fact:m2'],
  };

  it('flag OFF (default): promotion-summary response is byte-identical — GOLDEN empty episodes', async () => {
    process.env.PROVENANCE_RECURSIVE_CLOSURE = '0';
    const { svc } = makeStack({
      factsByCompany: { co_a: [SUMMARY, MEMBER_1, MEMBER_2] },
      episodesByCompany: { co_a: EPISODES },
    });
    const res = await svc.getProvenance({
      companyId: 'co_a',
      factId: 'sum1',
      scopes: READ,
    });
    // GOLDEN: today's exact shape — an unstamped summary serves an empty
    // list; no derivedFacts/closure keys exist.
    expect(res).toEqual({ factId: 'knowledge_fact:sum1', episodes: [] });
  });

  it('flag OFF: a leaf fact keeps its exact one-hop shape (no optional keys)', async () => {
    process.env.PROVENANCE_RECURSIVE_CLOSURE = '0';
    const { svc } = makeStack({
      factsByCompany: { co_a: [FACT_GLOBAL] },
      episodesByCompany: { co_a: EPISODES },
    });
    const res = await svc.getProvenance({
      companyId: 'co_a',
      factId: 'f1',
      scopes: READ,
    });
    expect(Object.keys(res).sort()).toEqual(['episodes', 'factId']);
    expect(res.episodes.map((e) => e.episodeId)).toEqual(['episode:e1', 'episode:e2']);
  });

  it('flag ON: a leaf (no derivedFrom) still takes the one-hop path byte-identically', async () => {
    process.env.PROVENANCE_RECURSIVE_CLOSURE = '1';
    const { svc } = makeStack({
      factsByCompany: { co_a: [FACT_GLOBAL] },
      episodesByCompany: { co_a: EPISODES },
    });
    const res = await svc.getProvenance({
      companyId: 'co_a',
      factId: 'f1',
      scopes: READ,
    });
    expect(Object.keys(res).sort()).toEqual(['episodes', 'factId']);
  });

  it('flag ON: summary serves the member episode union chronologically + derivedFacts + closure', async () => {
    process.env.PROVENANCE_RECURSIVE_CLOSURE = '1';
    const { svc } = makeStack({
      factsByCompany: { co_a: [SUMMARY, MEMBER_1, MEMBER_2] },
      episodesByCompany: { co_a: EPISODES },
    });
    const res = await svc.getProvenance({
      companyId: 'co_a',
      factId: 'sum1',
      scopes: READ,
    });
    expect(res.factId).toBe('knowledge_fact:sum1');
    // m1 stamped the later turn — the union is still chronological.
    expect(res.episodes.map((e) => e.episodeId)).toEqual(['episode:e1', 'episode:e2']);
    // Members are REPORTED with their lifecycle status, never hidden.
    expect(res.derivedFacts).toEqual([
      { factId: 'knowledge_fact:m1', predicate: 'said', depth: 1, status: 'compacted' },
      { factId: 'knowledge_fact:m2', predicate: 'said', depth: 1, status: 'compacted' },
    ]);
    expect(res.closure).toEqual({
      depth: 1,
      factCount: 2,
      truncated: false,
      filtered: false,
    });
  });

  it("flag ON: another user's member is a SILENT drop — filtered:true, no error", async () => {
    process.env.PROVENANCE_RECURSIVE_CLOSURE = '1';
    const { svc } = makeStack({
      factsByCompany: {
        co_a: [SUMMARY, { ...MEMBER_1, userId: 'u2' }, MEMBER_2],
      },
      episodesByCompany: { co_a: EPISODES },
    });
    await runWithRequestContext({ correlationId: 'test', authUserId: 'u1' }, async () => {
      const res = await svc.getProvenance({
        companyId: 'co_a',
        factId: 'sum1',
        scopes: READ,
      });
      // u2's member (and its episode) never surfaces; the walk reports it.
      expect(res.episodes.map((e) => e.episodeId)).toEqual(['episode:e1']);
      expect(res.derivedFacts).toEqual([
        { factId: 'knowledge_fact:m2', predicate: 'said', depth: 1, status: 'compacted' },
      ]);
      expect(res.closure).toEqual({
        depth: 1,
        factCount: 1,
        truncated: false,
        filtered: true,
      });
    });
  });

  it("flag ON: a user-scoped member's episodes are fetched under THAT user's scope", async () => {
    process.env.PROVENANCE_RECURSIVE_CLOSURE = '1';
    const userEpisode: Row = {
      id: 'episode:eu',
      conversationId: 'conv-1',
      speaker: 'Caroline',
      text: 'my private remark',
      occurredAt: '2026-07-03T10:00:00.000Z',
      userId: 'u2',
    };
    const { svc, queries } = makeStack({
      factsByCompany: {
        co_a: [
          { ...SUMMARY, derivedFrom: ['knowledge_fact:m1', 'knowledge_fact:m2'] },
          { ...MEMBER_1, userId: 'u2', source: { kind: 'fact', episodeIds: ['episode:eu'] } },
          MEMBER_2,
        ],
      },
      episodesByCompany: { co_a: [...EPISODES, userEpisode] },
    });
    // M2M caller acting for u2: sees the u2 member; its episode fetch is
    // keyed to u2, the global group to the caller's scope.
    const res = await svc.getProvenance({
      companyId: 'co_a',
      factId: 'sum1',
      scopes: READ,
      userId: 'u2',
    });
    expect(res.episodes.map((e) => e.episodeId)).toEqual(['episode:e1', 'episode:eu']);
    const episodeQueries = queries.filter((q) => q.sql.includes('FROM episode'));
    const scoped = episodeQueries.find((q) => q.sql.includes('userId = $scopeUserId'));
    expect(scoped?.params?.scopeUserId).toBe('u2');
  });
});

/**
 * PROVENANCE_EPISODE_NEIGHBOURS: the one-hop provenance read widens to
 * the ±radius sibling turns of the SAME conversation around each
 * primary grounding turn. Off (default) the response is byte-identical
 * — the golden below pins today's exact full shape. On, neighbours are
 * fetched through the REAL EpisodeReadStoreService.windowAround (the
 * stub applies the gate strings that service composed), carry
 * relation:'neighbour', and the union is capped by
 * PROVENANCE_CLOSURE_MAX_EPISODES.
 */
describe('PROVENANCE_EPISODE_NEIGHBOURS — sibling-turn widening', () => {
  const SAVED_KEYS = [
    'PROVENANCE_EPISODE_NEIGHBOURS',
    'PROVENANCE_EPISODE_NEIGHBOUR_RADIUS',
    'PROVENANCE_CLOSURE_MAX_EPISODES',
  ] as const;
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const k of SAVED_KEYS) saved[k] = process.env[k];
  });
  afterEach(() => {
    for (const k of SAVED_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  // conv-1 timeline: n0 (the verbatim constraint) … e1 (primary,
  // paraphrase) … n1 … e2 (primary) … n2. The fact stamps ONLY e1+e2 —
  // exactly the d3-ratelimit failure: the seeded fragment lives in n0.
  const N0: Row = {
    id: 'episode:n0',
    conversationId: 'conv-1',
    speaker: 'Ops',
    text: 'Heads up: the gateway hard limit is 50 requests per minute.',
    occurredAt: '2026-07-01T09:00:00.000Z',
  };
  const N1: Row = {
    id: 'episode:n1',
    conversationId: 'conv-1',
    speaker: 'Caroline',
    text: 'Noted, I will keep our poller under that.',
    occurredAt: '2026-07-01T11:00:00.000Z',
  };
  const N2: Row = {
    id: 'episode:n2',
    conversationId: 'conv-1',
    speaker: 'Melanie',
    text: 'Trip planning continues tomorrow.',
    occurredAt: '2026-07-02T11:00:00.000Z',
  };
  const NEIGHBOUR_CORPUS: Row[] = [N0, EPISODES[0]!, N1, EPISODES[1]!, N2];

  it('flag OFF (default): GOLDEN — the full response is byte-identical, no window query issued', async () => {
    process.env.PROVENANCE_EPISODE_NEIGHBOURS = '0';
    const { svc, queries } = makeStack({
      factsByCompany: { co_a: [FACT_GLOBAL] },
      episodesByCompany: { co_a: NEIGHBOUR_CORPUS },
    });
    const res = await svc.getProvenance({
      companyId: 'co_a',
      factId: 'f1',
      scopes: READ,
    });
    // GOLDEN: the exact pre-flag response — primaries only, no
    // relation key anywhere, e2 text capped at 600 chars.
    expect(res).toEqual({
      factId: 'knowledge_fact:f1',
      episodes: [
        {
          episodeId: 'episode:e1',
          conversationId: 'conv-1',
          speaker: 'Caroline',
          occurredAt: '2026-07-01T10:00:00.000Z',
          text: 'I love hiking, we should plan a trip!',
        },
        {
          episodeId: 'episode:e2',
          conversationId: 'conv-1',
          speaker: 'Melanie',
          occurredAt: '2026-07-02T10:00:00.000Z',
          text: `${LONG_TEXT.slice(0, 599)}…`,
        },
      ],
    });
    expect(queries.some((q) => q.sql.includes('conversationId = $conv'))).toBe(false);
  });

  it('flag ON: ±1 siblings are served chronologically, labelled relation:neighbour; primaries keep their shape', async () => {
    process.env.PROVENANCE_EPISODE_NEIGHBOURS = '1';
    const { svc } = makeStack({
      factsByCompany: { co_a: [FACT_GLOBAL] },
      episodesByCompany: { co_a: NEIGHBOUR_CORPUS },
    });
    const res = await svc.getProvenance({
      companyId: 'co_a',
      factId: 'f1',
      scopes: READ,
    });
    expect(res.episodes.map((e) => e.episodeId)).toEqual([
      'episode:n0',
      'episode:e1',
      'episode:n1',
      'episode:e2',
      'episode:n2',
    ]);
    // The turn holding the verbatim constraint is now reachable…
    expect(res.episodes[0]).toEqual({
      episodeId: 'episode:n0',
      conversationId: 'conv-1',
      speaker: 'Ops',
      occurredAt: '2026-07-01T09:00:00.000Z',
      text: 'Heads up: the gateway hard limit is 50 requests per minute.',
      relation: 'neighbour',
    });
    // …every sibling carries the marker, and primaries keep their
    // exact primary shape (no relation key).
    for (const ep of res.episodes) {
      if (ep.episodeId.startsWith('episode:n')) expect(ep.relation).toBe('neighbour');
      else expect(ep).not.toHaveProperty('relation');
    }
  });

  it('flag ON: the union is capped by PROVENANCE_CLOSURE_MAX_EPISODES — primaries always serve, neighbours fill the rest chronologically', async () => {
    process.env.PROVENANCE_EPISODE_NEIGHBOURS = '1';
    process.env.PROVENANCE_CLOSURE_MAX_EPISODES = '3';
    const { svc } = makeStack({
      factsByCompany: { co_a: [FACT_GLOBAL] },
      episodesByCompany: { co_a: NEIGHBOUR_CORPUS },
    });
    const res = await svc.getProvenance({
      companyId: 'co_a',
      factId: 'f1',
      scopes: READ,
    });
    // 2 primaries + budget for exactly 1 neighbour (the earliest, n0).
    expect(res.episodes.map((e) => e.episodeId)).toEqual([
      'episode:n0',
      'episode:e1',
      'episode:e2',
    ]);
  });

  it('flag ON: the radius knob is clamped to 3 (window LIMITs pin the clamp)', async () => {
    process.env.PROVENANCE_EPISODE_NEIGHBOURS = '1';
    process.env.PROVENANCE_EPISODE_NEIGHBOUR_RADIUS = '99';
    const { svc, queries } = makeStack({
      factsByCompany: { co_a: [FACT_GLOBAL] },
      episodesByCompany: { co_a: NEIGHBOUR_CORPUS },
    });
    await svc.getProvenance({ companyId: 'co_a', factId: 'f1', scopes: READ });
    const windows = queries.filter((q) => q.sql.includes('conversationId = $conv'));
    expect(windows.length).toBeGreaterThan(0);
    // windowAround issues LIMIT span+1 before / LIMIT span after — a
    // clamped radius of 3 means LIMIT 4 / LIMIT 3, never 100.
    for (const w of windows) {
      const limit = Number(/LIMIT (\d+)/.exec(w.sql)?.[1]);
      expect(limit).toBeLessThanOrEqual(4);
    }
  });

  it("flag ON, SECURITY: another user's sibling and a PII sibling are dropped by the fences the primary fetch uses", async () => {
    process.env.PROVENANCE_EPISODE_NEIGHBOURS = '1';
    const { svc, queries } = makeStack({
      factsByCompany: { co_a: [FACT_GLOBAL] },
      episodesByCompany: {
        co_a: [
          { ...N0, userId: 'u9' }, // foreign user's turn — must NOT leak
          EPISODES[0]!,
          { ...N1, piiClass: ['contact'] }, // PII turn, caller lacks read_pii
          EPISODES[1]!,
          N2,
        ],
      },
    });
    // M2M caller, tenant-global fact → the fetch is unscoped
    // (fail-closed: tenant-global turns only), same as the primary read.
    const res = await svc.getProvenance({
      companyId: 'co_a',
      factId: 'f1',
      scopes: READ,
    });
    expect(res.episodes.map((e) => e.episodeId)).toEqual([
      'episode:e1',
      'episode:e2',
      'episode:n2',
    ]);
    // The fence strings of the shared episode read port are ON the
    // window SQL — identical composition to the byIds primary fetch.
    const windows = queries.filter((q) => q.sql.includes('conversationId = $conv'));
    for (const w of windows) {
      expect(w.sql).toContain('piiClass IS NONE');
      expect(w.sql).toContain('userId IS NONE');
    }
  });

  it("flag ON: a user-scoped fact's sibling fetch is keyed to the FACT's user — that user's turns serve, a third user's never do", async () => {
    process.env.PROVENANCE_EPISODE_NEIGHBOURS = '1';
    const { svc, queries } = makeStack({
      factsByCompany: { co_a: [{ ...FACT_GLOBAL, userId: 'u2' }] },
      episodesByCompany: {
        co_a: [
          { ...N0, userId: 'u9' }, // third user — must NOT leak
          { ...EPISODES[0]!, userId: 'u2' },
          { ...N1, userId: 'u2' }, // the fact owner's own sibling turn
          { ...EPISODES[1]!, userId: 'u2' },
          N2, // tenant-global sibling
        ],
      },
    });
    const res = await svc.getProvenance({
      companyId: 'co_a',
      factId: 'f1',
      scopes: READ,
      userId: 'u2',
    });
    expect(res.episodes.map((e) => e.episodeId)).toEqual([
      'episode:e1',
      'episode:n1',
      'episode:e2',
      'episode:n2',
    ]);
    const windows = queries.filter((q) => q.sql.includes('conversationId = $conv'));
    expect(windows.length).toBeGreaterThan(0);
    for (const w of windows) {
      expect(w.sql).toContain('(userId IS NONE OR userId = $scopeUserId)');
      expect(w.params?.scopeUserId).toBe('u2');
    }
  });
});

describe('registry-backed row policy (scope-fenced predicates)', () => {
  const FENCED_FACT: Row = {
    ...FACT_GLOBAL,
    predicate: 'health_status',
  };
  const policy = {
    health_status: { requiresScope: 'brain:read_pii', piiClass: 'health' },
  };

  it('a scope-fenced predicate is a 404 to callers without the scope', async () => {
    const { svc } = makeStack({
      factsByCompany: { co_a: [FENCED_FACT] },
      policy,
    });
    await expect(svc.getFact({ companyId: 'co_a', factId: 'f1', scopes: READ })).rejects.toThrow(
      NotFoundException,
    );
    await expect(
      svc.getProvenance({ companyId: 'co_a', factId: 'f1', scopes: READ }),
    ).rejects.toThrow(NotFoundException);
  });

  it('the same fact resolves for a caller holding the scope', async () => {
    const { svc } = makeStack({
      factsByCompany: { co_a: [FENCED_FACT] },
      episodesByCompany: { co_a: EPISODES },
      policy,
    });
    const res = await svc.getFact({
      companyId: 'co_a',
      factId: 'f1',
      scopes: READ_PII,
    });
    expect(res.aspect).toBe('health_status');
  });
});

describe('FACTS_API_ENABLED gate (controller)', () => {
  const saved = process.env.FACTS_API_ENABLED;
  afterEach(() => {
    if (saved === undefined) delete process.env.FACTS_API_ENABLED;
    else process.env.FACTS_API_ENABLED = saved;
  });

  function makeController(): {
    ctl: FactsController;
    facts: {
      getFact: jest.Mock;
      getProvenance: jest.Mock;
      retract: jest.Mock;
    };
    req: AuthenticatedRequest;
  } {
    const facts = {
      getFact: jest.fn(async () => ({ factId: 'knowledge_fact:f1' })),
      getProvenance: jest.fn(async () => ({
        factId: 'knowledge_fact:f1',
        episodes: [],
      })),
      retract: jest.fn(async () => ({
        factId: 'knowledge_fact:f1',
        retractedAt: '2026-08-21T00:00:00.000Z',
        cascadedFactIds: [],
        revivedFactIds: [],
      })),
    };
    return {
      ctl: new FactsController(facts as unknown as FactsService),
      facts,
      req: {
        brainAuth: {
          companyId: 'co_a',
          scopes: ['brain:read', 'brain:write'],
        },
      } as unknown as AuthenticatedRequest,
    };
  }

  it('flag off: both GET routes 404 before touching the service', async () => {
    process.env.FACTS_API_ENABLED = '0';
    const { ctl, facts, req } = makeController();
    await expect(ctl.get(req, 'f1')).rejects.toThrow(NotFoundException);
    await expect(ctl.provenance(req, 'f1')).rejects.toThrow(NotFoundException);
    expect(facts.getFact).not.toHaveBeenCalled();
    expect(facts.getProvenance).not.toHaveBeenCalled();
  });

  it('flag off: retract stays available (write/GDPR path is flag-independent)', async () => {
    process.env.FACTS_API_ENABLED = '0';
    const { ctl, facts, req } = makeController();
    const dto = {
      reason: 'user request',
      retractedBy: { source: 'human' },
    } as RetractFactDto;
    const res = await ctl.retract(req, 'f1', dto);
    expect(facts.retract).toHaveBeenCalledTimes(1);
    expect(res.factId).toBe('knowledge_fact:f1');
  });

  it('flag on: GET routes reach the service with the request auth', async () => {
    process.env.FACTS_API_ENABLED = '1';
    const { ctl, facts, req } = makeController();
    await ctl.get(req, 'f1');
    await ctl.provenance(req, 'f1');
    expect(facts.getFact).toHaveBeenCalledWith({
      companyId: 'co_a',
      factId: 'f1',
      scopes: ['brain:read', 'brain:write'],
    });
    expect(facts.getProvenance).toHaveBeenCalledWith({
      companyId: 'co_a',
      factId: 'f1',
      scopes: ['brain:read', 'brain:write'],
    });
  });
});

/**
 * Release blocker (audit 2026-08-21 P0): retract used to mutate with no
 * ownership fence. These pin the fence matrix — every deny throws
 * BEFORE any mutation reaches the DB (the stub records queries; a
 * SELECT is the only shape a denied retract may issue).
 */
describe('FactsService.retract() — ownership fence', () => {
  const WRITE = ['brain:write'] as BrainScope[];
  const WRITE_ADMIN = ['brain:write', 'brain:admin'] as BrainScope[];
  const dto: RetractFactDto = { reason: 'test', retractedBy: { source: 'human' } };

  const USER_FACT_U2: Row = {
    id: 'knowledge_fact:f1',
    predicate: 'preference',
    object: 'private note',
    status: 'active',
    userId: 'u2',
    source: { vertical: 'dialogue', recorder: 'r' },
  };

  const onlySelects = (queries: Recorded[]) =>
    queries.every((q) => q.sql.trimStart().toUpperCase().startsWith('SELECT'));

  it("user-bound token: another user's fact → 404, zero mutations", async () => {
    const { svc, queries } = makeStack({
      factsByCompany: { co_a: [USER_FACT_U2] },
    });
    await runWithRequestContext({ correlationId: 'test', authUserId: 'u1' }, async () => {
      await expect(
        svc.retract({
          companyId: 'co_a',
          factId: 'f1',
          dto,
          callerScopes: WRITE,
        }),
      ).rejects.toThrow(NotFoundException);
    });
    expect(onlySelects(queries)).toBe(true);
  });

  it('user-bound token: tenant-global fact without brain:admin → 403, zero mutations', async () => {
    const { svc, queries } = makeStack({
      factsByCompany: { co_a: [{ ...FACT_GLOBAL }] },
    });
    await runWithRequestContext({ correlationId: 'test', authUserId: 'u1' }, async () => {
      await expect(
        svc.retract({
          companyId: 'co_a',
          factId: 'f1',
          dto,
          callerScopes: WRITE,
        }),
      ).rejects.toThrow('requires an M2M token or brain:admin');
    });
    expect(onlySelects(queries)).toBe(true);
  });

  it('user-bound token: OWN fact passes the fence (mutation reached)', async () => {
    const { svc, queries } = makeStack({
      factsByCompany: { co_a: [{ ...USER_FACT_U2, userId: 'u1' }] },
    });
    await runWithRequestContext({ correlationId: 'test', authUserId: 'u1' }, async () => {
      await expect(
        svc.retract({
          companyId: 'co_a',
          factId: 'f1',
          dto,
          callerScopes: WRITE,
        }),
      ).resolves.toMatchObject({ factId: 'knowledge_fact:f1', cascadedFactIds: [] });
      expect(queries.filter((q) => q.sql.includes('fn::cascade_retract('))).toHaveLength(1);
    });
  });

  it('user-bound token + brain:admin: tenant-global fact passes the fence', async () => {
    const { svc, queries } = makeStack({
      factsByCompany: { co_a: [{ ...FACT_GLOBAL }] },
    });
    await runWithRequestContext({ correlationId: 'test', authUserId: 'u1' }, async () => {
      await expect(
        svc.retract({
          companyId: 'co_a',
          factId: 'f1',
          dto,
          callerScopes: WRITE_ADMIN,
        }),
      ).resolves.toMatchObject({ factId: 'knowledge_fact:f1', cascadedFactIds: [] });
      expect(queries.filter((q) => q.sql.includes('fn::cascade_retract('))).toHaveLength(1);
    });
  });

  it('scope-fenced predicate → 404 for callers without the scope, zero mutations', async () => {
    const { svc, queries } = makeStack({
      factsByCompany: { co_a: [{ ...FACT_GLOBAL }] },
      policy: {
        preference: { requiresScope: 'brain:read_pii', piiClass: 'none' },
      },
    });
    await expect(
      svc.retract({ companyId: 'co_a', factId: 'f1', dto, callerScopes: WRITE }),
    ).rejects.toThrow(NotFoundException);
    expect(onlySelects(queries)).toBe(true);
  });
});
