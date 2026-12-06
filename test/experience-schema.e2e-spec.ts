/**
 * Experience memory, release N of #1059 (migration 0205), against a real
 * SurrealDB. Nothing writes client rows yet, so they are stamped directly:
 *
 *   - Brain's own strategy lane (retrieve, findSimilar, list, the sweep)
 *     keeps serving the admin row and never a client row, even one with
 *     the admin row's exact embedding;
 *   - the client fence shows a user their own strategies and the
 *     tenant-shared ones, never another user's; the experience fence
 *     keeps one user's agent_experience from another;
 *   - forgetUser erases the user's agent_experience rows (run rows
 *     included) and client strategy rows, and leaves everyone else's.
 */
import type { AppFixture } from './app-fixture';
import { createApp } from './app-fixture';
import { SurrealService } from '../src/db/surreal.service';
import { StrategyMemoryService } from '../src/strategy/strategy-memory.service';
import {
  clientStrategyFence,
  experienceReadFence,
  inwardStrategyFence,
} from '../src/auth/experience-scope';

const ENV_KEYS = ['STRATEGY_MEMORY_ENABLED', 'STRATEGY_RETRIEVAL_ENABLED'] as const;

describe('experience memory schema, fences and forget (release N of #1059)', () => {
  let f: AppFixture;
  const saved: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
  const auth = () => ({ Authorization: `Bearer ${f.apiKey}` });
  const query = async <T>(sql: string, params: Record<string, unknown> = {}): Promise<T> =>
    f.app
      .get(SurrealService)
      .withCompany(f.companyId, async (conn) => (await conn.query<[T]>(sql, params))[0]);

  let adminId = '';
  const adminTail = () => adminId.replace(/^strategy_memory:/, '');

  beforeAll(async () => {
    for (const k of ENV_KEYS) saved[k] = process.env[k];
    process.env.STRATEGY_MEMORY_ENABLED = '1';
    process.env.STRATEGY_RETRIEVAL_ENABLED = '1';
    f = await createApp({ companyId: 'co_experience_schema_e2e' });

    const admin = await f.app.get(StrategyMemoryService).create(f.companyId, {
      title: 'date questions',
      situation: 'temporal question class',
      strategy: 'Compute intervals from the date table.',
      polarity: 'do',
      status: 'active',
    });
    adminId = admin.strategyId;
    // Client rows carry the admin row's exact vector: before the fence a
    // cosine read could not tell them apart.
    const [embedding] = await query<number[][]>(
      `SELECT VALUE embedding FROM type::record('strategy_memory', $tail)`,
      { tail: adminTail() },
    );
    const client = (title: string, extra: Record<string, unknown>) =>
      query('CREATE strategy_memory CONTENT $row', {
        row: {
          companyId: f.companyId,
          title,
          situation: 'temporal question class',
          strategy: 'Load .env.test before running jest.',
          polarity: 'do',
          status: 'active',
          evidence: {},
          scope: 'tenant',
          embedding,
          source: 'client',
          agentRole: 'coder',
          nHelpful: 0,
          nHarmful: 0,
          ...extra,
        },
      });
    await client('alice coder', { userId: 'alice' });
    await client('bob coder', { userId: 'bob' });
    await client('shared coder', {});

    const experience = (task: string, extra: Record<string, unknown>) =>
      query('CREATE agent_experience CONTENT $row', {
        row: {
          agentRole: 'coder',
          task,
          outcome: 'success',
          verifiedBy: 'tests',
          steps: [
            { tool: 'jest', ok: false, note: 'missing env' },
            { tool: 'jest', ok: true },
          ],
          ...extra,
        },
      });
    await experience('alice fixes the build', { userId: 'alice' });
    await experience('alice in a run', { userId: 'alice', runId: 'run_1', runAgent: 'coder' });
    await experience('bob fixes the build', { userId: 'bob', share: 'tenant' });
  });

  afterAll(async () => {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    if (f) await f.close();
  });

  it('the schema takes the new rows and their defaults', async () => {
    const rows = await query<Array<{ share: string; createdAt: unknown; steps: unknown[] }>>(
      `SELECT share, createdAt, steps FROM agent_experience WHERE task = 'alice fixes the build'`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.share).toBe('private');
    expect(rows[0]!.createdAt).toBeTruthy();
    expect(rows[0]!.steps).toHaveLength(2);
  });

  it('the schema rejects an unknown source, outcome or a negative counter', async () => {
    await expect(
      query(`UPDATE type::record('strategy_memory', $tail) SET source = 'robot'`, {
        tail: adminTail(),
      }),
    ).rejects.toThrow();
    await expect(
      query(
        `CREATE agent_experience CONTENT { agentRole: 'coder', task: 't', outcome: 'maybe', verifiedBy: 'tests' }`,
      ),
    ).rejects.toThrow();
    await expect(
      query(`UPDATE type::record('strategy_memory', $tail) SET nHarmful = -1`, {
        tail: adminTail(),
      }),
    ).rejects.toThrow();
  });

  it('the inward fence alone keeps the admin row and no client row', async () => {
    const fence = inwardStrategyFence();
    const ids = await query<unknown[]>(
      `SELECT VALUE id FROM strategy_memory WHERE companyId = $c AND ${fence.clause}`,
      { c: f.companyId, ...fence.params },
    );
    expect(ids.map(String)).toEqual([adminId]);
  });

  it('the inward fence keeps the admin row next to the serving predicates', async () => {
    const fence = inwardStrategyFence();
    const ids = await query<unknown[]>(
      `SELECT VALUE id FROM strategy_memory
         WHERE companyId = $c AND ${fence.clause}
           AND status INSIDE ['candidate', 'active'] AND embedding != NONE`,
      { c: f.companyId, ...fence.params },
    );
    expect(ids.map(String)).toEqual([adminId]);
  });

  it('the inward lane serves the admin row and never a client row', async () => {
    const svc = f.app.get(StrategyMemoryService);
    // The exact text create() embedded: cosine 1 to the admin row and to
    // every client row. The stub embedder's vectors are signed hashes, so
    // any other text scores ~0 and often below 0, under findSimilar's
    // floor of 0 (and retrieve's 0.4), and the read returns nothing for a
    // reason that has nothing to do with the fence.
    const text = 'date questions\ntemporal question class';
    const served = await svc.retrieve(f.companyId, text, 2);
    expect(served.map((s) => s.strategyId)).toEqual([adminId]);

    const neighbours = await svc.findSimilar(f.companyId, text, 3);
    expect(neighbours.map((n) => n.strategyId)).toEqual([adminId]);

    const listed = await svc.list(f.companyId);
    expect(listed.map((i) => i.strategyId)).toEqual([adminId]);

    const sweep = await svc.deprecateSweep(f.companyId);
    expect(sweep.scanned).toBe(1);
  });

  it('the admin route lists the admin row only', async () => {
    const r = await f.http.get('/v1/admin/strategy').set(auth());
    expect(r.status).toBe(200);
    const items = r.body.strategies as Array<{ strategyId: string }>;
    expect(items.map((i) => i.strategyId)).toEqual([adminId]);
  });

  it('a user sees their own client strategies and the shared ones, never another user’s', async () => {
    const titles = async (userId: string | undefined) => {
      const fence = clientStrategyFence(userId);
      const rows = await query<string[]>(
        `SELECT VALUE title FROM strategy_memory WHERE ${fence.clause} ORDER BY title`,
        fence.params,
      );
      return rows;
    };
    expect(await titles('alice')).toEqual(['alice coder', 'shared coder']);
    expect(await titles('bob')).toEqual(['bob coder', 'shared coder']);
    expect(await titles(undefined)).toEqual(['shared coder']);
  });

  it('one user’s experiences are invisible to another, and run rows stay in their run', async () => {
    const tasks = async (userId: string | undefined) => {
      const fence = experienceReadFence(userId);
      return query<string[]>(
        `SELECT VALUE task FROM agent_experience WHERE ${fence.clause} ORDER BY task`,
        fence.params,
      );
    };
    expect(await tasks('alice')).toEqual(['alice fixes the build']);
    // Shared with the tenant feeds distillation; it is not readable verbatim.
    expect(await tasks('alice')).not.toContain('bob fixes the build');
    expect(await tasks('bob')).toEqual(['bob fixes the build']);
    expect(await tasks(undefined)).toEqual([]);
  });

  it('forgetUser erases the user’s experiences and client strategies, and only theirs', async () => {
    const forget = await f.http.post('/v1/users/alice/forget').set(auth()).send({});
    expect([200, 201]).toContain(forget.status);
    expect(forget.body.experienceRowsDeleted).toBe(3);

    const left = await query<Array<{ userId?: string; runId?: string }>>(
      `SELECT userId, runId FROM agent_experience`,
    );
    expect(left.map((r) => r.userId)).toEqual(['bob']);
    const strategies = await query<string[]>(
      `SELECT VALUE title FROM strategy_memory ORDER BY title`,
    );
    expect(strategies).toEqual(['bob coder', 'date questions', 'shared coder']);
  });
});
