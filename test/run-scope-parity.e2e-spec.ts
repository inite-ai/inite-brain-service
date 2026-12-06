/**
 * The run fence (#1043, release N) against a REAL SurrealDB, modelled on
 * scope-tags-parity.e2e-spec.ts.
 *
 * Release N ships the fence and no writer of `runId`, so the rows a run
 * would own are stamped here directly in the database (test-only). Seeds
 * durable facts and soon-to-be run facts through the normal write path,
 * snapshots what an M2M caller and a user-bound token read on every read
 * surface, stamps the run facts (and their entity) with a runId, and reads
 * again:
 *   - the durable part of every read is IDENTICAL before and after;
 *   - every run row is invisible on every surface, by search, by id, on the
 *     entity profile and timeline, in autocomplete and in the episode list,
 *     whatever the caller's authority (the fence holds for tenant-wide
 *     principals too — the difference from trust circles).
 * Plus the agent_run TTL assert (0203): at most 7 days.
 */
import { AppFixture, createApp } from './app-fixture';
import { SurrealService } from '../src/db/surreal.service';

describe('run-scope parity (no run ≡ today; run rows invisible)', () => {
  let f: AppFixture;
  const READ = ['brain:read', 'brain:read_pii'];
  let userToken: string;

  let durableFactId: string;
  let durableEntityId: string;
  let scratchOnDurableId: string;
  let scratchFactId: string;
  let scratchEntityId: string;

  const savedFactsApi = process.env.FACTS_API_ENABLED;
  const m2m = () => ({ Authorization: `Bearer ${f.apiKey}` });
  const asUser = () => ({ Authorization: `Bearer ${userToken}` });

  const tail = (id: string) => id.split(':').slice(1).join(':');
  const inTenant = <T>(fn: (db: import('surrealdb').Surreal) => Promise<T>): Promise<T> =>
    f.app.get(SurrealService).withCompany(f.companyId, fn);

  beforeAll(async () => {
    process.env.FACTS_API_ENABLED = '1';
    f = await createApp({
      companyId: 'co_run_scope_parity_e2e',
      extraKeys: [{ scopes: READ, userId: 'user_a' }],
    });
    userToken = f.extraApiKeys[0]!;

    const ingest = async (body: Record<string, unknown>): Promise<string> => {
      const r = await f.http
        .post('/v1/ingest/fact')
        .set(m2m())
        .send({
          validFrom: '2026-01-01',
          confidence: 0.9,
          source: { vertical: 'rent', recorder: 'bot' },
          ...body,
        });
      expect([200, 201]).toContain(r.status);
      return r.body.factId as string;
    };
    const entityOf = (factId: string): Promise<string> =>
      inTenant(async (db) => {
        const [rows] = await db.query<[unknown[]]>(
          `SELECT VALUE entityId FROM type::record('knowledge_fact', $t)`,
          { t: tail(factId) },
        );
        return String(rows[0]);
      });

    durableFactId = await ingest({
      entityRef: { vertical: 'rent', id: 'rp_durable' },
      predicate: 'note_probe',
      object: 'runparity marker durable fact',
    });
    scratchOnDurableId = await ingest({
      entityRef: { vertical: 'rent', id: 'rp_durable' },
      predicate: 'scratch_probe',
      object: 'runparity marker scratch on durable entity',
    });
    scratchFactId = await ingest({
      entityRef: { vertical: 'rent', id: 'rp_scratch' },
      predicate: 'note_probe',
      object: 'runparity marker scratch fact',
    });
    durableEntityId = await entityOf(durableFactId);
    scratchEntityId = await entityOf(scratchFactId);

    // Episodes are written straight to the substrate: one durable turn and
    // one that a run owns.
    await inTenant(async (db) => {
      await db.query(
        `CREATE episode CONTENT {
           kind: 'turn', conversationId: 'rp_conv', messageId: 'rp_m1', speaker: 'u',
           text: 'runparity marker durable turn', occurredAt: time::now() - 2s,
           source: { vertical: 'chat' } };
         CREATE episode CONTENT {
           kind: 'turn', conversationId: 'rp_conv', messageId: 'rp_m2', speaker: 'u',
           text: 'runparity marker scratch turn', occurredAt: time::now() - 1s,
           source: { vertical: 'chat' }, runId: 'run_e2e', runAgent: 'researcher-1' };`,
      );
    });
  });

  afterAll(async () => {
    if (savedFactsApi === undefined) delete process.env.FACTS_API_ENABLED;
    else process.env.FACTS_API_ENABLED = savedFactsApi;
    if (f) await f.close();
  });

  const visible = async (headers: Record<string, string>, path: string): Promise<boolean> => {
    const r = await f.http.get(path).set(headers);
    if (r.status === 200) return true;
    expect(r.status).toBe(404);
    return false;
  };

  /** Every `runparity` marker a body carries, sorted — the read's content. */
  const markers = (body: unknown): string[] =>
    [...JSON.stringify(body).matchAll(/runparity marker [a-z ]+/g)].map((m) => m[0]).sort();

  /** What one caller reads on every surface. */
  const read = async (headers: Record<string, string>) => {
    const search = await f.http
      .post('/v1/search')
      .set(headers)
      .send({ query: 'runparity marker', limit: 20 });
    expect(search.status).toBe(201);
    const profile = await f.http
      .get(`/v1/entities/${encodeURIComponent(durableEntityId)}`)
      .set(headers);
    expect(profile.status).toBe(200);
    const timeline = await f.http
      .get(`/v1/entities/${encodeURIComponent(durableEntityId)}/timeline`)
      .set(headers);
    expect(timeline.status).toBe(200);
    const episodes = await f.http.get('/v1/episodes?conversationId=rp_conv').set(headers);
    expect(episodes.status).toBe(200);
    const autocomplete = await f.http.get('/v1/entities/autocomplete?q=rp_scratch').set(headers);
    return {
      search: markers(search.body),
      profile: markers(profile.body),
      timeline: markers(timeline.body),
      episodes: markers(episodes.body),
      autocomplete: JSON.stringify(autocomplete.body),
      byId: {
        durable: await visible(headers, `/v1/facts/${encodeURIComponent(durableFactId)}`),
        scratch: await visible(headers, `/v1/facts/${encodeURIComponent(scratchFactId)}`),
        scratchOnDurable: await visible(
          headers,
          `/v1/facts/${encodeURIComponent(scratchOnDurableId)}`,
        ),
        scratchProvenance: await visible(
          headers,
          `/v1/facts/${encodeURIComponent(scratchFactId)}/provenance`,
        ),
        scratchEntity: await visible(
          headers,
          `/v1/entities/${encodeURIComponent(scratchEntityId)}`,
        ),
      },
    };
  };

  const isScratch = (m: string) => m.includes('scratch');
  const durableOnly = (xs: string[]) => xs.filter((m) => !isScratch(m));

  it('stamping rows with a runId hides them everywhere and changes nothing else', async () => {
    // The episode is a run row from the start; the facts and the entity are
    // still durable here, so this is what every reader sees today.
    const before = { m2m: await read(m2m()), user: await read(asUser()) };
    for (const r of Object.values(before)) {
      expect(r.search).toContain('runparity marker scratch fact');
      expect(r.profile).toContain('runparity marker scratch on durable entity');
      expect(r.byId.scratch).toBe(true);
      expect(r.byId.scratchEntity).toBe(true);
      expect(r.episodes).toEqual(['runparity marker durable turn']);
    }

    await inTenant(async (db) => {
      await db.query(
        `UPDATE type::record('knowledge_fact', $a) SET runId = 'run_e2e', runAgent = 'researcher-1';
         UPDATE type::record('knowledge_fact', $b) SET runId = 'run_e2e';
         UPDATE type::record('knowledge_entity', $e) SET runId = 'run_e2e';`,
        { a: tail(scratchFactId), b: tail(scratchOnDurableId), e: tail(scratchEntityId) },
      );
    });

    const after = { m2m: await read(m2m()), user: await read(asUser()) };
    for (const who of ['m2m', 'user'] as const) {
      const b = before[who];
      const a = after[who];
      // No run in play: the durable part of every read is exactly today's…
      expect(a.search).toEqual(durableOnly(b.search));
      expect(a.profile).toEqual(durableOnly(b.profile));
      expect(a.timeline).toEqual(durableOnly(b.timeline));
      expect(a.episodes).toEqual(b.episodes);
      expect(a.byId.durable).toBe(b.byId.durable);
      expect(a.byId.durable).toBe(true);
      // …and no run row is reachable on any surface.
      for (const xs of [a.search, a.profile, a.timeline, a.episodes]) {
        expect(xs.filter(isScratch)).toEqual([]);
      }
      expect(a.byId.scratch).toBe(false);
      expect(a.byId.scratchOnDurable).toBe(false);
      expect(a.byId.scratchProvenance).toBe(false);
      expect(a.byId.scratchEntity).toBe(false);
      expect(a.autocomplete).not.toContain(scratchEntityId);
    }
  });

  it('agent_run accepts a TTL up to 7 days and refuses a longer one', async () => {
    const create = (key: string, ttl: string) =>
      inTenant(async (db) => {
        try {
          await db.query(
            `CREATE type::record('agent_run', $k) CONTENT {
               runId: $k, purpose: 'parity', createdAt: d'2026-12-01T00:00:00Z',
               expiresAt: d'2026-12-01T00:00:00Z' + type::duration($ttl) }`,
            { k: key, ttl },
          );
          return true;
        } catch {
          return false;
        }
      });
    expect(await create('rp_ok', '7d')).toBe(true);
    expect(await create('rp_long', '8d')).toBe(false);
  });
});
