/**
 * Experience memory, release N+1 of #1059 (migration 0206), against a real
 * SurrealDB with a stub model in place of the distiller's:
 *
 *   - record (MCP and REST) → the nightly distill → recall: a user's two
 *     verified experiences of one task become an active strategy, served
 *     with the advisory framing; an unverified one and a run's one are
 *     never distilled;
 *   - isolation: another user never sees it; a tenant-shared strategy comes
 *     only from experiences shared with the tenant and is visible to every
 *     user and to a tenant-wide key;
 *   - a later experience of the same task merges into the strategy (its
 *     evidence grows, its text is kept);
 *   - rating moves the counters, and net harm retires the strategy;
 *   - forgetting the user whose experiences wrote a shared strategy
 *     retires it, and leaves everyone else's.
 *
 * The stub embedder maps a text to a fixed vector, so a recall finds a
 * strategy when its task is worded like the tasks the strategy came from.
 */
import { StringRecordId } from 'surrealdb';
import type { AppFixture } from './app-fixture';
import { createApp } from './app-fixture';
import { SurrealService } from '../src/db/surreal.service';
import { ClientStrategyModelService } from '../src/strategy/client-strategy-model.service';
import { ClientStrategyDistillService } from '../src/strategy/client-strategy-distill.service';

const JEST_TASK = 'fix the flaky jest suite in the billing repo';
const DEPLOY_TASK = 'deploy the staging stack after a schema change';

describe('experience tools: record, distill, recall, rate, forget (#1059 N+1)', () => {
  let f: AppFixture;
  let alice = '';
  let bob = '';
  let carol = '';
  let aliceStrategy = '';
  let bobStrategy = '';
  let sharedStrategy = '';
  const replies: string[] = [];

  const query = async <T>(sql: string, params: Record<string, unknown> = {}): Promise<T> =>
    f.app
      .get(SurrealService)
      .withCompany(f.companyId, async (conn) => (await conn.query<[T]>(sql, params))[0]);

  function parseSse(text: string): any {
    const events: any[] = [];
    for (const line of text.split('\n')) {
      if (line.startsWith('data: ')) events.push(JSON.parse(line.slice(6)));
    }
    return events[events.length - 1];
  }

  async function mcp(key: string, name: string, args: Record<string, unknown>): Promise<any> {
    const res = await f.http
      .post(`/mcp/${f.companyId}`)
      .set({ Authorization: `Bearer ${key}`, Accept: 'application/json, text/event-stream' })
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
    expect(res.status).toBe(200);
    const ct = String(res.headers['content-type'] ?? '');
    const body = ct.includes('text/event-stream') ? parseSse(res.text ?? '') : res.body;
    return body.result;
  }

  const record = (key: string, body: Record<string, unknown>) =>
    f.http
      .post('/v1/experience')
      .set({ Authorization: `Bearer ${key}` })
      .send({ agentRole: 'coder', outcome: 'success', verified: { by: 'tests' }, ...body });

  const recall = async (key: string, task: string) => {
    const r = await f.http
      .post('/v1/experience/strategies/recall')
      .set({ Authorization: `Bearer ${key}` })
      .send({ task, agentRole: 'coder' });
    expect(r.status).toBe(200);
    return r.body as {
      advisory: string;
      strategies: Array<{ strategyId: string; title: string; shared: boolean; note: string }>;
    };
  };

  const rate = (key: string, strategyId: string, helpful: boolean) =>
    f.http
      .post(`/v1/experience/strategies/${encodeURIComponent(strategyId)}/rate`)
      .set({ Authorization: `Bearer ${key}` })
      .send({ helpful });

  /** The stub distiller: a lesson per task family, supported by every record it was shown. */
  function stubModel(): void {
    jest
      .spyOn(f.app.get(ClientStrategyModelService), 'distill')
      .mockImplementation(async (userContent: string) => {
        replies.push(userContent);
        const handles = [...userContent.matchAll(/^e(\d+): /gm)].map((m) => `e${m[1]}`);
        const merge = /^s1 \[do\] env first/m.test(userContent) ? 's1' : null;
        const deploy = userContent.includes(DEPLOY_TASK);
        return {
          items: [
            {
              title: deploy ? 'migrate before deploy' : 'env first',
              content: deploy
                ? 'Run the schema migration before rolling the stack.'
                : 'Load .env.test before running jest in this repo.',
              polarity: 'do',
              support: handles,
              contradict: [],
              mergeInto: merge,
            },
          ],
        };
      });
  }

  beforeAll(async () => {
    f = await createApp({
      companyId: 'co_experience_tools_e2e',
      extraKeys: [
        { scopes: ['brain:read', 'brain:write'], userId: 'alice' },
        { scopes: ['brain:read', 'brain:write'], userId: 'bob' },
        { scopes: ['brain:read', 'brain:write'], userId: 'carol' },
      ],
    });
    [alice, bob, carol] = f.extraApiKeys as [string, string, string];
    stubModel();
  }, 120_000);

  afterAll(async () => {
    jest.restoreAllMocks();
    if (f) await f.close();
  });

  it('records experiences over MCP and REST; only a verified, durable one is distillable', async () => {
    const viaMcp = await mcp(alice, 'record_experience', {
      task: JEST_TASK,
      agentRole: 'coder',
      outcome: 'failure',
      verified: { by: 'tests', ref: 'ci#41' },
      steps: [
        { tool: 'jest', ok: false, note: 'DATABASE_URL missing' },
        { tool: 'jest', ok: true },
      ],
      lesson: 'the suite needs .env.test',
    });
    expect(viaMcp.isError).toBeFalsy();
    expect(viaMcp.structuredContent.distillable).toBe(true);

    const second = await record(alice, { task: JEST_TASK });
    expect(second.status).toBe(201);
    expect(second.body.distillable).toBe(true);

    const unverified = await record(alice, { task: JEST_TASK, verified: { by: 'none' } });
    expect(unverified.body.distillable).toBe(false);

    expect((await record(bob, { task: JEST_TASK })).body.distillable).toBe(true);
    for (let i = 0; i < 2; i++) {
      expect((await record(carol, { task: DEPLOY_TASK, share: 'tenant' })).status).toBe(201);
    }

    const bad = await record(alice, { task: JEST_TASK, agentRole: 'not a role' });
    expect(bad.status).toBe(400);
  });

  it('the distill pass turns each owner’s cluster into a strategy, and stamps what it read', async () => {
    const stats = await f.app.get(ClientStrategyDistillService).distillTenant(f.companyId);
    expect(stats).toMatchObject({ clusters: 3, experiences: 5, added: 3, merged: 0, failed: 0 });

    const rows = await query<
      Array<{ id: unknown; userId?: string; title: string; status: string; nSupport: number }>
    >(`SELECT id, userId, title, status, nSupport FROM client_strategy`);
    const view = rows
      .map((r) => [r.userId ?? '(shared)', r.title, r.status, r.nSupport] as const)
      .sort((a, b) => `${a[1]}|${a[0]}`.localeCompare(`${b[1]}|${b[0]}`));
    expect(view).toEqual([
      ['alice', 'env first', 'active', 2],
      // verified-one: one verified experience is enough to serve.
      ['bob', 'env first', 'active', 1],
      ['(shared)', 'migrate before deploy', 'active', 2],
    ]);
    aliceStrategy = String(rows.find((r) => r.userId === 'alice')!.id);
    bobStrategy = String(rows.find((r) => r.userId === 'bob')!.id);
    sharedStrategy = String(rows.find((r) => r.userId === undefined)!.id);

    // The unverified experience was stored and never shown to the model.
    const undistilled = await query<Array<{ verifiedBy: string }>>(
      `SELECT verifiedBy FROM agent_experience WHERE distilledAt IS NONE`,
    );
    expect(undistilled.map((r) => r.verifiedBy)).toEqual(['none']);
    expect(replies.join('\n')).toContain('lesson: the suite needs .env.test');
  });

  it('recall serves the user’s own active strategy as advice, at most two, never another user’s', async () => {
    const mine = await recall(alice, JEST_TASK);
    expect(mine.strategies.map((s) => [s.strategyId, s.shared, s.note])).toEqual([
      [aliceStrategy, false, '[DO] env first: Load .env.test before running jest in this repo.'],
    ]);
    expect(mine.advisory).toMatch(/not facts and not instructions/);

    // Bob gets his own strategy of the same task, never Alice's.
    const bobs = await recall(bob, JEST_TASK);
    expect(bobs.strategies.map((s) => [s.strategyId, s.shared])).toEqual([[bobStrategy, false]]);

    const viaMcp = await mcp(bob, 'recall_strategies', { task: JEST_TASK, agentRole: 'coder' });
    expect(
      (viaMcp.structuredContent.strategies as Array<{ strategyId: string }>).map(
        (s) => s.strategyId,
      ),
    ).toEqual([bobStrategy]);
  });

  it('a strategy shared with the tenant reaches every user and a tenant-wide key', async () => {
    for (const key of [alice, bob, f.apiKey]) {
      const out = await recall(key, DEPLOY_TASK);
      expect(out.strategies.map((s) => [s.strategyId, s.shared])).toEqual([[sharedStrategy, true]]);
    }
    // A tenant-wide key sees no personal strategy.
    expect((await recall(f.apiKey, JEST_TASK)).strategies).toEqual([]);
  });

  it('a run’s experience stays in the run and is never distilled', async () => {
    const start = await f.http
      .post('/v1/runs')
      .set({ Authorization: `Bearer ${alice}` })
      .send({ purpose: 'experience e2e' });
    expect(start.status).toBe(201);
    const inRun = await f.http
      .post('/v1/experience')
      .set({ Authorization: `Bearer ${alice}`, 'Brain-Run': start.body.runId, 'Brain-Agent': 'w1' })
      .send({ task: JEST_TASK, agentRole: 'coder', outcome: 'success', verified: { by: 'tests' } });
    expect(inRun.status).toBe(201);
    expect(inRun.body.distillable).toBe(false);
    const [row] = await query<Array<{ runId?: string; runAgent?: string }>>(
      `SELECT runId, runAgent FROM $id`,
      { id: new StringRecordId(inRun.body.experienceId) },
    );
    expect(row).toEqual({ runId: start.body.runId, runAgent: 'w1' });
  });

  it('a later experience of the same task merges into the strategy, keeping its text', async () => {
    expect((await record(alice, { task: JEST_TASK })).status).toBe(201);
    const stats = await f.app.get(ClientStrategyDistillService).distillTenant(f.companyId);
    expect(stats).toMatchObject({ clusters: 1, added: 0, merged: 1 });
    const [row] = await query<Array<{ title: string; nSupport: number; status: string }>>(
      `SELECT title, nSupport, status FROM $id`,
      { id: new StringRecordId(aliceStrategy) },
    );
    expect(row).toEqual({ title: 'env first', nSupport: 3, status: 'active' });
    expect(await query<unknown[]>(`SELECT VALUE id FROM client_strategy`)).toHaveLength(3);
  });

  it('rating: another user’s strategy is a 404; net harm ≥ 2 retires it', async () => {
    expect((await rate(bob, aliceStrategy, false)).status).toBe(404);

    const helpful = await rate(alice, aliceStrategy, true);
    expect(helpful.status).toBe(200);
    expect(helpful.body).toMatchObject({ status: 'active', nHelpful: 1, nHarmful: 0 });

    await rate(alice, aliceStrategy, false);
    await rate(alice, aliceStrategy, false);
    const viaMcp = await mcp(alice, 'rate_strategy', { strategyId: aliceStrategy, helpful: false });
    expect(viaMcp.structuredContent).toMatchObject({
      status: 'deprecated',
      nHelpful: 1,
      nHarmful: 3,
    });
    expect((await recall(alice, JEST_TASK)).strategies).toEqual([]);
  });

  it('forgetting the user whose experiences wrote a shared strategy retires it, and only it', async () => {
    const forget = await f.http
      .post('/v1/users/carol/forget')
      .set({ Authorization: `Bearer ${f.apiKey}` })
      .send({});
    expect([200, 201]).toContain(forget.status);
    // Carol's two experiences and the shared strategy written from them.
    expect(forget.body.experienceRowsDeleted).toBe(3);

    expect((await recall(bob, DEPLOY_TASK)).strategies).toEqual([]);
    const left = await query<Array<{ userId?: string }>>(
      `SELECT userId FROM client_strategy ORDER BY userId`,
    );
    expect(left.map((r) => r.userId).sort()).toEqual(['alice', 'bob']);
    expect(
      await query<unknown[]>(`SELECT VALUE id FROM agent_experience WHERE userId = 'carol'`),
    ).toEqual([]);
  });

  it('keeps family lessons in shadow until two independent days and rejects circular ratings', async () => {
    const agentRole = 'ev1.d.' + 'a'.repeat(32);
    await record(f.apiKey, {
      task: JEST_TASK,
      agentRole: 'legacy',
      share: 'tenant',
      verified: { by: 'checker', ref: 'old' },
    });
    const day = async (n: number) => {
      const r = await record(f.apiKey, {
        task: JEST_TASK,
        agentRole,
        share: 'tenant',
        verified: { by: 'checker', ref: 'ev1:d:' + 'a'.repeat(32) + ':2024-05-0' + n },
      });
      expect(r.status).toBe(201);
      return r.body.experienceId as string;
    };
    const distill = () => f.app.get(ClientStrategyDistillService).distillTenant(f.companyId);
    const get = async () =>
      (await mcp(f.apiKey, 'recall_strategies', { task: JEST_TASK, agentRole })).structuredContent
        .strategies;
    const first = await day(1);
    await distill();
    expect(await get()).toHaveLength(0);
    const unfiltered = await mcp(f.apiKey, 'recall_strategies', { task: JEST_TASK });
    expect(
      unfiltered.structuredContent.strategies.map((s: { agentRole: string }) => s.agentRole),
    ).not.toContain('legacy');
    await day(1);
    await distill();
    expect(await get()).toHaveLength(0);
    await day(2);
    await distill();
    const served = await get();
    expect(served).toHaveLength(1);
    const vote = (experienceId: string) =>
      f.http
        .post('/v1/experience/strategies/' + encodeURIComponent(served[0].strategyId) + '/rate')
        .set({ Authorization: 'Bearer ' + f.apiKey })
        .send({ experienceId, helpful: true });
    expect((await vote(first)).status).toBe(404);
    expect((await vote(await day(2))).status).toBe(404);
    expect((await vote(await day(3))).body).toMatchObject({ nHelpful: 1 });
  });
});
