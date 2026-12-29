/**
 * Parity guard for src/contracts/experience/experience.schema.ts (#1059
 * N+1): what the experience services return parses under the wire schemas
 * the REST routes, the MCP tools and docs/openapi.json publish, and the
 * requests refuse what agent_experience (0205) would.
 */
import {
  RateStrategyRequestSchema,
  RatedStrategySchema,
  RecallStrategiesRequestSchema,
  RecallStrategiesResponseSchema,
  RecordExperienceRequestSchema,
  RecordedExperienceSchema,
} from '../src/contracts/experience/experience.schema';
import { ClientStrategyStoreService } from '../src/strategy/client-strategy-store.service';
import { ExperienceStoreService } from '../src/strategy/experience-store.service';
import type { SurrealService } from '../src/db/surreal.service';
import type { EmbedderService } from '../src/ai/embedder.service';
import type { StrategyMemoryService } from '../src/strategy/strategy-memory.service';

const embedder = {
  embed: async () => [1, 0],
  embedForWrite: async () => [1, 0],
  activeSpaceId: () => 'space-1',
} as unknown as EmbedderService;

function surreal(rows: unknown[][]): {
  surreal: SurrealService;
  calls: Array<{ sql: string; params?: Record<string, unknown> }>;
} {
  const calls: Array<{ sql: string; params?: Record<string, unknown> }> = [];
  let i = 0;
  const db = {
    query: async (sql: string, params?: Record<string, unknown>) => {
      calls.push({ sql, ...(params ? { params } : {}) });
      return [rows[i++] ?? []];
    },
  };
  return {
    surreal: { withCompany: async (_c: string, fn: (d: unknown) => unknown) => fn(db) } as never,
    calls,
  };
}

const inward = { servingFloor: () => 0.4 } as unknown as StrategyMemoryService;

describe('experience wire contracts', () => {
  it('a recorded experience parses, and only a verified, durable, owned one is distillable', async () => {
    const { surreal: s, calls } = surreal([[{ id: 'agent_experience:e1' }]]);
    const store = new ExperienceStoreService(s, embedder);
    const out = await store.record('co', {
      task: 'run the jest suite',
      agentRole: 'coder',
      outcome: 'success',
      verified: { by: 'tests', ref: 'ci#12' },
      steps: [{ tool: 'jest', ok: true }],
      userId: 'alice',
    });
    expect(RecordedExperienceSchema.parse(out)).toEqual({
      experienceId: 'agent_experience:e1',
      distillable: true,
    });
    const row = calls[0]!.params!.row as Record<string, unknown>;
    expect(row).toMatchObject({ userId: 'alice', share: 'private', verifiedBy: 'tests' });
    expect(row).not.toHaveProperty('runId');

    const { surreal: s2 } = surreal([[{ id: 'agent_experience:e2' }]]);
    const unverified = await new ExperienceStoreService(s2, embedder).record('co', {
      task: 't',
      agentRole: 'coder',
      outcome: 'failure',
      verified: { by: 'none' },
    });
    expect(unverified.distillable).toBe(false);
  });

  it('a recall parses: at most two above the floor, each with its advisory note', async () => {
    const { surreal: s, calls } = surreal([
      [
        {
          id: 'client_strategy:a',
          userId: 'alice',
          agentRole: 'coder',
          polarity: 'do',
          title: 'env',
          content: 'Load env.',
          sim: 0.9,
        },
        {
          id: 'client_strategy:b',
          sourceExperienceIds: ['e1'],
          textExperienceIds: ['e1'],
          agentRole: 'coder',
          polarity: 'avoid',
          title: 'cache',
          content: 'Skip it.',
          sim: 0.5,
        },
        {
          id: 'client_strategy:c',
          agentRole: 'coder',
          polarity: 'do',
          title: 'low',
          content: 'x',
          sim: 0.2,
        },
      ],
      ['e1'],
    ]);
    const out = await new ClientStrategyStoreService(s, embedder, inward).recall('co', {
      task: 'run jest',
      agentRole: 'coder',
      userId: 'alice',
    });
    const parsed = RecallStrategiesResponseSchema.parse(out);
    expect(parsed.strategies.map((x) => [x.strategyId, x.shared, x.note])).toEqual([
      ['client_strategy:a', false, '[DO] env: Load env.'],
      ['client_strategy:b', true, '[AVOID] cache: Skip it.'],
    ]);
    expect(parsed.advisory).toMatch(/not facts and not instructions/);
    expect(calls[0]!.sql).toContain("status = 'active'");
    expect(calls[0]!.params).toMatchObject({ k: 2, csReaderId: 'alice', csAgentRole: 'coder' });
  });

  it('a rating parses; a strategy the caller cannot see is a 404', async () => {
    const { surreal: s } = surreal([
      [{ userId: 'alice', agentRole: 'coder', status: 'active' }],
      [{ id: 'client_strategy:a', status: 'active', nHelpful: 1, nHarmful: 0 }],
      [],
    ]);
    const store = new ClientStrategyStoreService(s, embedder, inward);
    const rated = await store.rate('co', { strategyId: 'client_strategy:a', helpful: true });
    expect(RatedStrategySchema.parse(rated)).toEqual({
      strategyId: 'client_strategy:a',
      status: 'active',
      nHelpful: 1,
      nHarmful: 0,
    });
    const { surreal: none } = surreal([[]]);
    await expect(
      new ClientStrategyStoreService(none, embedder, inward).rate('co', {
        strategyId: 'a',
        helpful: false,
      }),
    ).rejects.toThrow(/not found/);
    await expect(
      store.rate('co', { strategyId: 'knowledge_fact:x', helpful: true }),
    ).rejects.toThrow(/not found/);
  });

  it('requests: limits match the schema', () => {
    const ok = {
      task: 't',
      agentRole: 'coder',
      outcome: 'success',
      verified: { by: 'tests' },
    };
    expect(RecordExperienceRequestSchema.safeParse(ok).success).toBe(true);
    expect(RecordExperienceRequestSchema.safeParse({ ...ok, agentRole: 'a b' }).success).toBe(
      false,
    );
    expect(RecordExperienceRequestSchema.safeParse({ ...ok, outcome: 'maybe' }).success).toBe(
      false,
    );
    expect(
      RecordExperienceRequestSchema.safeParse({
        ...ok,
        steps: [{ tool: 'jest', ok: true, note: 'x'.repeat(201) }],
      }).success,
    ).toBe(false);
    expect(RecallStrategiesRequestSchema.safeParse({ task: 't', k: 3 }).success).toBe(false);
    expect(RateStrategyRequestSchema.safeParse({ helpful: 'yes' }).success).toBe(false);
  });
});
