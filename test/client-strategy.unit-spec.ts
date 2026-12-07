/**
 * Client strategies, release N+1 of #1059 (migration 0206): the fences,
 * the lifecycle, the clustering and the distill reply, the forget
 * recompute, the harness token, and the distill pass applied with a stub
 * model and an in-memory store.
 *
 * The fences are evaluated against rows with a small interpreter of the
 * SurrealQL subset they use (IS NONE, IS NOT NONE, =, !=, AND, OR,
 * parentheses), so each test states a row set, not a string.
 */
import { ForbiddenException } from '@nestjs/common';
import {
  clientStrategyOwnedBy,
  clientStrategyReadFence,
  distillableExperienceCondition,
  distillTakerCondition,
  experienceOwnerCondition,
  sharedStrategiesCiting,
} from '../src/auth/experience-scope';
import { runWithRequestContext } from '../src/common/request-context';
import {
  CLIENT_DISTILL_SCHEMA,
  activationStatus,
  clientShouldDeprecate,
  clusterExperiences,
  netHarmDeprecates,
  parseDistillReply,
  planSharedStrategyForget,
  renderClientStrategyNote,
  renderDistillPrompt,
  type DistillExperience,
  type MergeNeighbour,
} from '../src/strategy/client-strategy';
import {
  mintWorkToken,
  verifyWorkToken,
  type ExperienceTokenPayload,
} from '../src/common/harness-work-token';
import { ClientStrategyDistillService } from '../src/strategy/client-strategy-distill.service';
import type { ExperienceStoreService } from '../src/strategy/experience-store.service';
import type {
  ClientStrategyStoreService,
  NewClientStrategy,
} from '../src/strategy/client-strategy-store.service';
import type { ClientStrategyModelService } from '../src/strategy/client-strategy-model.service';
import { UserForgetService } from '../src/entities/user-forget.service';
import type { SurrealService } from '../src/db/surreal.service';
import { resetTenantModelState } from '../src/common/model-source';

// ── a tiny evaluator for the fence grammar ───────────────────────────

type Row = Record<string, unknown>;

function tokenize(sql: string): string[] {
  return sql.match(/\(|\)|'[^']*'|\$\w+|[A-Za-z_]\w*|!=|=/g) ?? [];
}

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
    if (toks[i] === 'IS' && toks[i + 1] === 'NOT' && toks[i + 2] === 'NONE') {
      i += 3;
      return value(t) !== undefined;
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

// ── fences ───────────────────────────────────────────────────────────

const STRATEGIES: Row[] = [
  { id: 'aliceCoder', userId: 'alice', agentRole: 'coder' },
  { id: 'aliceResearcher', userId: 'alice', agentRole: 'researcher' },
  { id: 'bobCoder', userId: 'bob', agentRole: 'coder' },
  { id: 'sharedCoder', agentRole: 'coder' },
];

describe('client_strategy read fence (recall_strategies, rate_strategy)', () => {
  it('a user sees their own strategies and the shared ones, never another user’s', () => {
    expect(visible(clientStrategyReadFence('alice'), STRATEGIES)).toEqual([
      'aliceCoder',
      'aliceResearcher',
      'sharedCoder',
    ]);
    expect(visible(clientStrategyReadFence('bob'), STRATEGIES)).toEqual([
      'bobCoder',
      'sharedCoder',
    ]);
  });

  it('with no user in play, the shared ones only', () => {
    expect(visible(clientStrategyReadFence(undefined), STRATEGIES)).toEqual(['sharedCoder']);
  });

  it('narrows to one agent role', () => {
    expect(visible(clientStrategyReadFence('alice', 'coder'), STRATEGIES)).toEqual([
      'aliceCoder',
      'sharedCoder',
    ]);
  });

  it('a user-bound token reads as its own user, whatever it asks for', () => {
    runWithRequestContext({ correlationId: 'c1', authUserId: 'bob' }, () => {
      expect(visible(clientStrategyReadFence(undefined), STRATEGIES)).toEqual([
        'bobCoder',
        'sharedCoder',
      ]);
      expect(() => clientStrategyReadFence('alice')).toThrow(ForbiddenException);
    });
  });
});

describe('client_strategy owner fence (the distiller’s merge neighbours)', () => {
  it('one user’s own rows, or the shared rows, and nothing else', () => {
    expect(visible(clientStrategyOwnedBy('alice'), STRATEGIES)).toEqual([
      'aliceCoder',
      'aliceResearcher',
    ]);
    expect(visible(clientStrategyOwnedBy(undefined), STRATEGIES)).toEqual(['sharedCoder']);
  });

  it('the forget condition names the shared rows by their experience columns', () => {
    const sql = sharedStrategiesCiting('xs');
    expect(sql).toContain('userId IS NONE');
    expect(sql).toContain('sourceExperienceIds CONTAINSANY $xs');
    expect(sql).toContain('textExperienceIds CONTAINSANY $xs');
    expect(experienceOwnerCondition('u')).toBe('userId = $u');
  });
});

const EXPERIENCES: Row[] = [
  { id: 'aliceTests', userId: 'alice', verifiedBy: 'tests', share: 'private' },
  { id: 'aliceUnverified', userId: 'alice', verifiedBy: 'none', share: 'private' },
  { id: 'aliceRun', userId: 'alice', verifiedBy: 'tests', share: 'private', runId: 'r1' },
  { id: 'aliceDone', userId: 'alice', verifiedBy: 'tests', share: 'private', distilledAt: 't' },
  { id: 'aliceShared', userId: 'alice', verifiedBy: 'user', share: 'tenant' },
  { id: 'bobChecker', userId: 'bob', verifiedBy: 'checker', share: 'private' },
  { id: 'nobodyPrivate', verifiedBy: 'tests', share: 'private' },
  { id: 'nobodyShared', verifiedBy: 'tests', share: 'tenant' },
];

describe('the experiences the distill pass reads', () => {
  const distillable = { clause: distillableExperienceCondition(), params: {} };

  it('verified, undistilled, durable, with an owner to learn', () => {
    expect(visible(distillable, EXPERIENCES)).toEqual([
      'aliceTests',
      'aliceShared',
      'bobChecker',
      'nobodyShared',
    ]);
  });

  it('a user-bound harness taker gets its own private ones; a tenant-wide one the shared ones', () => {
    const and = (t: { clause: string; params: Record<string, unknown> }) => ({
      clause: `${distillable.clause} AND ${t.clause}`,
      params: t.params,
    });
    expect(visible(and(distillTakerCondition('alice')), EXPERIENCES)).toEqual(['aliceTests']);
    expect(visible(and(distillTakerCondition('bob')), EXPERIENCES)).toEqual(['bobChecker']);
    expect(visible(and(distillTakerCondition(undefined)), EXPERIENCES)).toEqual([
      'aliceShared',
      'nobodyShared',
    ]);
  });
});

// ── lifecycle ────────────────────────────────────────────────────────

describe('lifecycle', () => {
  it('verified-one: a strategy is served from one supporting (verified) experience', () => {
    expect(activationStatus(0)).toBe('candidate');
    expect(activationStatus(1)).toBe('active');
    expect(activationStatus(2)).toBe('active');
    expect(activationStatus(5)).toBe('active');
  });

  it('harmful − helpful ≥ 2 deprecates', () => {
    expect(netHarmDeprecates({ nHelpful: 0, nHarmful: 1 })).toBe(false);
    expect(netHarmDeprecates({ nHelpful: 0, nHarmful: 2 })).toBe(true);
    expect(netHarmDeprecates({ nHelpful: 3, nHarmful: 4 })).toBe(false);
    expect(netHarmDeprecates({ nHelpful: 3, nHarmful: 5 })).toBe(true);
  });

  it('the sweep deprecates 90 days unvalidated, counting from the last validation', () => {
    const now = new Date('2026-12-06T00:00:00Z');
    const base = { nHelpful: 0, nHarmful: 0 };
    expect(clientShouldDeprecate({ ...base, createdAt: '2026-08-01T00:00:00Z' }, now)).toBe(true);
    expect(clientShouldDeprecate({ ...base, createdAt: '2026-10-01T00:00:00Z' }, now)).toBe(false);
    expect(
      clientShouldDeprecate(
        { ...base, createdAt: '2026-01-01T00:00:00Z', lastValidatedAt: '2026-11-30T00:00:00Z' },
        now,
      ),
    ).toBe(false);
    expect(
      clientShouldDeprecate({ nHelpful: 0, nHarmful: 2, createdAt: '2026-12-05T00:00:00Z' }, now),
    ).toBe(true);
  });
});

// ── clustering and the distill reply ─────────────────────────────────

const exp = (id: string, over: Partial<DistillExperience> = {}): DistillExperience => ({
  id: `agent_experience:${id}`,
  userId: 'alice',
  agentRole: 'coder',
  task: 'run the jest suite',
  outcome: 'success',
  verifiedBy: 'tests',
  share: 'private',
  ...over,
});

describe('clusterExperiences', () => {
  it('groups per owner and role, then by task similarity', () => {
    const clusters = clusterExperiences([
      exp('a1', { taskEmbedding: [1, 0] }),
      exp('a2', { task: 'other wording', taskEmbedding: [0.99, 0.05] }),
      exp('a3', { task: 'unrelated', taskEmbedding: [0, 1] }),
      exp('a4', { agentRole: 'researcher' }),
      exp('b1', { userId: 'bob' }),
      exp('s1', { share: 'tenant' }),
      exp('s2', { userId: 'bob', share: 'tenant' }),
    ]);
    const view = clusters.map((c) => [
      c.owner ?? '(shared)',
      c.agentRole,
      c.experiences.map((e) => e.id.replace('agent_experience:', '')),
    ]);
    expect(view).toEqual([
      ['alice', 'coder', ['a1', 'a2']],
      ['alice', 'coder', ['a3']],
      ['alice', 'researcher', ['a4']],
      ['bob', 'coder', ['b1']],
      // Shared experiences of two users feed one tenant-shared cluster.
      ['(shared)', 'coder', ['s1', 's2']],
    ]);
  });

  it('caps a cluster; the rest wait for the next pass', () => {
    const many = Array.from({ length: 12 }, (_, i) => exp(`e${i}`));
    expect(clusterExperiences(many)[0]!.experiences).toHaveLength(8);
  });
});

describe('the distill prompt and reply', () => {
  const neighbours: MergeNeighbour[] = [
    {
      id: 'client_strategy:n1',
      polarity: 'do',
      title: 'env',
      content: 'Load .env.test.',
      status: 'active',
      nSupport: 2,
    },
    {
      id: 'client_strategy:n2',
      polarity: 'avoid',
      title: 'x',
      content: 'y',
      status: 'candidate',
      nSupport: 1,
    },
  ];

  it('numbers records and merge targets, strips smuggled code points', () => {
    const text = renderDistillPrompt(
      {
        owner: 'alice',
        agentRole: 'coder',
        experiences: [
          exp('a1', {
            lesson: 'load env‮ first',
            steps: [
              { tool: 'jest', ok: false, note: 'missing env' },
              { tool: 'jest', ok: true },
            ],
          }),
        ],
      },
      neighbours,
    );
    expect(text).toContain('e1: task: run the jest suite');
    expect(text).toContain('steps: jest failed (missing env); jest ok');
    expect(text).toContain('lesson: load env first');
    expect(text).toContain('s1 [do] env: Load .env.test.');
    expect(text).not.toContain('‮');
  });

  it('resolves handles, never merges across polarity, reads at most two items', () => {
    const items = parseDistillReply(
      {
        items: [
          {
            title: 'env first',
            content: 'Load .env.test before jest.',
            polarity: 'do',
            support: ['e1', 'e2', 'e9'],
            contradict: ['e2', 'e3'],
            mergeInto: 's1',
          },
          {
            title: 'flip',
            content: 'Avoid y.',
            polarity: 'avoid',
            support: ['e3'],
            contradict: [],
            mergeInto: 's1',
          },
          {
            title: 'no support',
            content: 'x',
            polarity: 'do',
            support: [],
            contradict: [],
            mergeInto: null,
          },
        ],
      },
      { experiences: 3, neighbours },
    );
    expect(items).toEqual([
      {
        title: 'env first',
        content: 'Load .env.test before jest.',
        polarity: 'do',
        support: [0, 1],
        contradict: [2],
        mergeInto: 0,
      },
      {
        title: 'flip',
        content: 'Avoid y.',
        polarity: 'avoid',
        support: [2],
        contradict: [],
        mergeInto: undefined,
      },
    ]);
  });

  it('drops an item no record supports', () => {
    const items = parseDistillReply(
      {
        items: [
          {
            title: 't',
            content: 'c',
            polarity: 'do',
            support: ['e7'],
            contradict: [],
            mergeInto: null,
          },
        ],
      },
      { experiences: 2, neighbours: [] },
    );
    expect(items).toEqual([]);
  });

  it('garbage is no items', () => {
    expect(parseDistillReply(null, { experiences: 1, neighbours: [] })).toEqual([]);
    expect(parseDistillReply({ items: 'x' }, { experiences: 1, neighbours: [] })).toEqual([]);
  });

  it('the schema asks for the fields the parser reads', () => {
    const item = (
      CLIENT_DISTILL_SCHEMA.properties as Record<string, { items: { required: string[] } }>
    ).items!.items;
    expect(item.required.sort()).toEqual(
      ['content', 'contradict', 'mergeInto', 'polarity', 'support', 'title'].sort(),
    );
  });
});

describe('serving', () => {
  it('renders a lesson as advice, sanitized', () => {
    expect(
      renderClientStrategyNote({
        polarity: 'avoid',
        title: 'stale​ cache',
        content: 'Clear the cache‮ before\n\nrunning.',
      }),
    ).toBe('[AVOID] stale cache: Clear the cache before running.');
  });
});

// ── forget ───────────────────────────────────────────────────────────

describe('planSharedStrategyForget', () => {
  const row = (id: string, source: string[], text: string[]) => ({
    id,
    sourceExperienceIds: source,
    textExperienceIds: text,
  });

  it('retires a strategy whose text came from the forgotten user', () => {
    const plan = planSharedStrategyForget(
      [row('s1', ['a1', 'b1', 'c1'], ['a1', 'b1', 'c1'])],
      ['a1'],
    );
    expect(plan).toEqual({ retire: ['s1'], recount: [] });
  });

  it('recounts a strategy the user only supported, and retires one left with no supporter', () => {
    const plan = planSharedStrategyForget(
      [
        row('kept', ['b1', 'c1', 'a1', 'a2'], ['b1', 'c1']),
        row('single', ['b1', 'a1'], ['b1']),
        // Written from b1, which has since gone; only the user's support is left.
        row('empty', ['a1', 'a2'], ['b0']),
        row('untouched', ['b1', 'c1'], ['b1', 'c1']),
      ],
      ['a1', 'a2'],
    );
    expect(plan).toEqual({
      retire: ['empty'],
      recount: [
        { id: 'kept', sourceExperienceIds: ['b1', 'c1'], nSupport: 2 },
        { id: 'single', sourceExperienceIds: ['b1'], nSupport: 1 },
      ],
    });
  });
});

describe('UserForgetService: client strategies', () => {
  it('deletes the user’s own rows, retires and recounts the shared ones', async () => {
    const calls: Array<{ sql: string; params?: Record<string, unknown> | undefined }> = [];
    const db = {
      query: async (sql: string, params?: Record<string, unknown>) => {
        calls.push({ sql, params });
        if (sql.includes('FROM agent_experience')) {
          return [['agent_experience:a1'], []];
        }
        if (sql.includes('SELECT VALUE id FROM client_strategy')) {
          return [['client_strategy:own']];
        }
        if (sql.includes('FROM client_strategy')) {
          return [
            [
              {
                id: 'client_strategy:fromText',
                sourceExperienceIds: ['agent_experience:a1', 'agent_experience:b1'],
                textExperienceIds: ['agent_experience:a1', 'agent_experience:b1'],
              },
              {
                id: 'client_strategy:supported',
                sourceExperienceIds: [
                  'agent_experience:b1',
                  'agent_experience:c1',
                  'agent_experience:a1',
                ],
                textExperienceIds: ['agent_experience:b1', 'agent_experience:c1'],
              },
            ],
          ];
        }
        return [];
      },
    };
    const surreal = {
      withCompany: async (_c: string, fn: (d: unknown) => unknown) => fn(db),
    } as unknown as SurrealService;

    const result = await new UserForgetService(surreal).forgetUser('c1', 'alice');

    const own = calls.find((c) => c.sql.includes('SELECT VALUE id FROM client_strategy'))!;
    expect(own.sql).toContain(experienceOwnerCondition('u'));
    expect(own.params).toEqual({ u: 'alice' });
    const citing = calls.find((c) => c.sql.includes('sourceExperienceIds CONTAINSANY'))!;
    expect(citing.params).toEqual({ xs: ['agent_experience:a1'] });
    const recount = calls.find((c) => c.sql.includes('nSupport = $n'))!;
    expect(String(recount.params!.id)).toBe('client_strategy:supported');
    expect((recount.params!.keep as unknown[]).map(String)).toEqual([
      'agent_experience:b1',
      'agent_experience:c1',
    ]);
    expect(recount.params!.n).toBe(2);
    const deleted = calls
      .filter((c) => c.sql === 'DELETE $ids')
      .flatMap((c) => (c.params!.ids as unknown[]).map(String));
    expect(deleted).toEqual(
      expect.arrayContaining([
        'client_strategy:own',
        'client_strategy:fromText',
        'agent_experience:a1',
      ]),
    );
    expect(deleted).not.toContain('client_strategy:supported');
    // 1 experience + the own strategy + the retired shared one.
    expect(result.experienceRowsDeleted).toBe(3);
  });
});

// ── harness token ────────────────────────────────────────────────────

describe('experience_distill work token', () => {
  const base: ExperienceTokenPayload = {
    v: 2,
    t: 'experience_distill',
    c: 'co',
    u: 'alice',
    g: ['alice', 'coder'],
    x: ['agent_experience:a1'],
    s: [],
    n: 'nonce',
    exp: Math.floor(Date.now() / 1000) + 600,
  };

  it('round-trips', () => {
    expect(verifyWorkToken(mintWorkToken(base))).toEqual({ state: 'valid', payload: base });
  });

  it('refuses a batch with no experiences or a malformed group', () => {
    const forge = (p: object) => mintWorkToken(p as ExperienceTokenPayload);
    expect(verifyWorkToken(forge({ ...base, x: [] })).state).toBe('invalid');
    expect(verifyWorkToken(forge({ ...base, g: ['alice'] })).state).toBe('invalid');
  });
});

// ── the distill pass, with a stub model and in-memory stores ─────────

function harnessPass(reply: unknown) {
  const pending = [
    exp('a1', { taskEmbedding: [1, 0] }),
    exp('a2', { taskEmbedding: [1, 0] }),
    exp('s1', { userId: 'bob', share: 'tenant', taskEmbedding: [0, 1] }),
  ];
  const distilled: string[] = [];
  const created: NewClientStrategy[] = [];
  const merged: Array<{ strategyId: string; supportIds: string[] }> = [];
  const experiences = {
    distillable: jest.fn(async () => pending.filter((e) => !distilled.includes(e.id))),
    undistilledByIds: jest.fn(async (_c: string, ids: string[]) =>
      ids.some((id) => distilled.includes(id)) ? [] : pending.filter((e) => ids.includes(e.id)),
    ),
    markDistilled: jest.fn(async (_c: string, ids: string[]) => {
      distilled.push(...ids);
    }),
  };
  const neighbour: MergeNeighbour = {
    id: 'client_strategy:n1',
    polarity: 'do',
    title: 'env',
    content: 'Load env.',
    status: 'candidate',
    nSupport: 1,
  };
  const strategies = {
    neighbours: jest.fn(async (_c: string, a: { owner: string | undefined }) =>
      a.owner === 'alice' ? [neighbour] : [],
    ),
    neighboursByIds: jest.fn(async (_c: string, a: { ids: string[] }) =>
      a.ids.map((id) => (id === neighbour.id ? neighbour : undefined)),
    ),
    create: jest.fn(async (_c: string, s: NewClientStrategy) => {
      created.push(s);
      return 'client_strategy:new';
    }),
    merge: jest.fn(async (_c: string, a: { strategyId: string; supportIds: string[] }) => {
      merged.push(a);
    }),
    deprecateSweep: jest.fn(async () => ({ scanned: 0, deprecated: 0 })),
  };
  // The first cluster (alice's) gets the reply, the rest nothing.
  const model = {
    distill: jest.fn().mockResolvedValueOnce(reply).mockResolvedValue({ items: [] }),
  };
  const svc = new ClientStrategyDistillService(
    experiences as unknown as ExperienceStoreService,
    strategies as unknown as ClientStrategyStoreService,
    model as unknown as ClientStrategyModelService,
  );
  return { svc, created, merged, distilled, model };
}

describe('ClientStrategyDistillService', () => {
  const savedSource = process.env.EXTRACTION_SOURCE;
  const savedGate = process.env.MODEL_PLATFORM_GATE;
  beforeEach(() => {
    delete process.env.EXTRACTION_SOURCE;
    delete process.env.MODEL_PLATFORM_GATE;
    resetTenantModelState();
  });
  afterAll(() => {
    if (savedSource === undefined) delete process.env.EXTRACTION_SOURCE;
    else process.env.EXTRACTION_SOURCE = savedSource;
    if (savedGate === undefined) delete process.env.MODEL_PLATFORM_GATE;
    else process.env.MODEL_PLATFORM_GATE = savedGate;
  });

  const reply = {
    items: [
      {
        title: 'env first',
        content: 'Load .env.test before jest.',
        polarity: 'do',
        support: ['e1', 'e2'],
        contradict: [],
        mergeInto: null,
      },
    ],
  };

  it('server pass: one call per cluster, a new strategy per item, every experience stamped', async () => {
    const { svc, created, distilled, model } = harnessPass(reply);
    const stats = await svc.distillTenant('co');
    expect(model.distill).toHaveBeenCalledTimes(2);
    expect(stats).toMatchObject({ clusters: 2, experiences: 3, added: 1, harness: false });
    // The shared cluster has one record: e2 is not one of its handles.
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      owner: 'alice',
      agentRole: 'coder',
      supportIds: ['agent_experience:a1', 'agent_experience:a2'],
      textIds: ['agent_experience:a1', 'agent_experience:a2'],
      embedding: [1, 0],
    });
    expect(distilled.sort()).toEqual([
      'agent_experience:a1',
      'agent_experience:a2',
      'agent_experience:s1',
    ]);
  });

  it('merges into a neighbour of the same polarity instead of rewriting it', async () => {
    const { svc, created, merged } = harnessPass({
      items: [{ ...reply.items[0], mergeInto: 's1' }],
    });
    await svc.distillTenant('co');
    expect(merged).toEqual([
      {
        strategyId: 'client_strategy:n1',
        supportIds: ['agent_experience:a1', 'agent_experience:a2'],
        contradictions: 0,
      },
    ]);
    expect(created).toHaveLength(0);
  });

  it('a harness tenant is left to its agent: no model call', async () => {
    process.env.EXTRACTION_SOURCE = 'harness';
    const { svc, model } = harnessPass(reply);
    const stats = await svc.distillTenant('co');
    expect(stats.harness).toBe(true);
    expect(model.distill).not.toHaveBeenCalled();
  });

  it('harness: take hands out the prompt; submit applies it once, then it is stale', async () => {
    const { svc, created } = harnessPass(reply);
    const work = await svc.take('co', { userId: 'alice' });
    expect(work).toMatchObject({ kind: 'experience_distill', items: 2 });
    expect(work!.userContent).toContain('s1 [do] env: Load env.');
    const verdict = verifyWorkToken(work!.token);
    expect(verdict.state).toBe('valid');
    const payload = (verdict as { payload: ExperienceTokenPayload }).payload;
    expect(payload.g).toEqual(['alice', 'coder']);

    const first = await svc.submit('co', payload, reply);
    expect(first).toMatchObject({ added: 1, stale: 0 });
    const again = await svc.submit('co', payload, reply);
    expect(again).toMatchObject({ added: 0, stale: 2 });
    expect(created).toHaveLength(1);
  });
});
