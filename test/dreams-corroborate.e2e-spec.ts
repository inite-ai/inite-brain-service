/**
 * Fuzzy-corroboration apply path against a REAL SurrealDB: the
 * LET/UPDATE statement replays migration 0051's corroboration shape —
 * younger row → status='corroborating' pointing at the incumbent,
 * incumbent's accumulator unioned by origin (count = distinct origins,
 * idempotent for a repeated origin). The pair-finding/LLM half is
 * covered by the unit spec; this validates the SurrealQL that the unit
 * stubs cannot.
 */
import { AppFixture, createApp } from './app-fixture';
import { SurrealService } from '../src/db/surreal.service';
import { DreamsCorroborateService } from '../src/dreams/corroborate.service';

describe('dreams corroborate — apply statement (real SurrealDB)', () => {
  let f: AppFixture;
  const auth = () => ({ Authorization: `Bearer ${f.apiKey}` });

  beforeAll(async () => {
    f = await createApp({ companyId: 'co_corrob_e2e' });
  });

  afterAll(async () => {
    if (f) await f.close();
  });

  const ingest = async (object: string, recorder: string) => {
    const res = await f.http
      .post('/v1/ingest/fact')
      .set(auth())
      .send({
        entityRef: { vertical: 'rent', id: 'corrob_subject' },
        predicate: 'claim_probe',
        object,
        validFrom: '2026-01-01',
        confidence: 0.9,
        source: { vertical: 'rent', recorder },
      });
    expect([200, 201]).toContain(res.status);
    return res.body.factId as string;
  };

  const withdraw = (id: string) =>
    f.http
      .post('/v1/facts/' + encodeURIComponent(id) + '/retract')
      .set(auth())
      .send({ reason: 'withdrawal test', retractedBy: { source: 'human' } });

  it('retags the younger row and bumps the incumbent with origin-dedup', async () => {
    // Different wording → stub embeddings diverge → both land active
    // (no ingest-time corroboration to get in the way).
    const incumbentId = await ingest('gold tier customer', 'bot_a');
    const youngerId = await ingest('customer on the gold tier', 'bot_b');
    expect(youngerId).not.toBe(incumbentId);

    const svc = f.app.get(DreamsCorroborateService);
    const surreal = f.app.get(SurrealService);
    await surreal.withCompany(f.companyId, async (db) => {
      const apply = () =>
        (
          svc as unknown as {
            applyCorroboration: (
              db: unknown,
              pair: { incumbent: { id: string }; younger: { id: string } },
            ) => Promise<void>;
          }
        ).applyCorroboration(db, {
          incumbent: { id: incumbentId },
          younger: { id: youngerId },
        });
      await apply();

      const [youngerRows] = await db.query<[Array<{ status: string; corroborates: unknown }>]>(
        `SELECT status, corroborates FROM type::record('knowledge_fact', $tail)`,
        { tail: youngerId.split(':')[1] },
      );
      const younger = (youngerRows as Array<{ status: string; corroborates: unknown }>)[0]!;
      expect(younger.status).toBe('corroborating');
      expect(String(younger.corroborates)).toBe(incumbentId);

      const readIncumbent = async () => {
        const [rows] = await db.query<
          [
            Array<{
              corroboration: {
                count: number;
                originKeys: string[];
                sourceKeys: string[];
              };
            }>,
          ]
        >(`SELECT corroboration FROM type::record('knowledge_fact', $tail)`, {
          tail: incumbentId.split(':')[1],
        });
        return (
          rows as Array<{
            corroboration: {
              count: number;
              originKeys: string[];
              sourceKeys: string[];
            };
          }>
        )[0]!.corroboration;
      };

      const first = await readIncumbent();
      expect(first.count).toBe(1);
      expect(first.originKeys).toEqual(['rent:bot_b']);
      expect(first.sourceKeys).toEqual(['rent:bot_b']);

      // Re-applying the SAME origin must not inflate the count (0051).
      await apply();
      const second = await readIncumbent();
      expect(second.count).toBe(1);
      expect(second.originKeys).toEqual(['rent:bot_b']);
      expect((await withdraw(youngerId)).status).toBe(201);
      expect(await readIncumbent()).toMatchObject({ count: 0, originKeys: [], sourceKeys: [] });
      expect((await withdraw(youngerId)).body.cascadedFactIds).toEqual([]);
      expect((await readIncumbent()).count).toBe(0);
    });
  });

  it('rejects stale, derived and retracted sources even after pair selection', async () => {
    const a = await ingest('supply terms January', 'terms_a');
    const b = await ingest('January supply terms', 'terms_b');
    const service = f.app.get(DreamsCorroborateService);
    await f.app.get(SurrealService).withCompany(f.companyId, async (db) => {
      const apply = () =>
        service.applyCorroboration(db, { incumbent: { id: a }, younger: { id: b } });
      const ids = { a: a.split(':')[1], b: b.split(':')[1] };
      await db.query(
        "UPDATE type::record('knowledge_fact', $b) SET derivedFrom = [type::record('knowledge_fact', $a)]",
        ids,
      );
      expect(await apply()).toBe(false);
      await db.query(
        "UPDATE type::record('knowledge_fact', $b) SET derivedFrom = [], staleAt = time::now()",
        ids,
      );
      expect(await apply()).toBe(false);
      await db.query(
        "UPDATE type::record('knowledge_fact', $b) SET staleAt = NONE, status='retracted', retractedAt=time::now()",
        ids,
      );
      expect(await apply()).toBe(false);
      const [rows] = await db.query(
        "SELECT VALUE status FROM type::record('knowledge_fact',$b)",
        ids,
      );
      expect(rows).toEqual(['retracted']);
    });
  });

  it('keeps a second witness from one origin until the last copy is withdrawn, including a cascade', async () => {
    const primary = await ingest('reservations open in June', 'office');
    const a = await ingest('June reservations now available', 'booking');
    const b = await ingest('bookings available from June', 'booking');
    const independent = await ingest('June dates released', 'calendar');
    const parent = await ingest('published schedule', 'source');
    const service = f.app.get(DreamsCorroborateService);
    await f.app.get(SurrealService).withCompany(f.companyId, async (db) => {
      for (const id of [a, b, independent]) {
        expect(
          await service.applyCorroboration(db, { incumbent: { id: primary }, younger: { id } }),
        ).toBe(true);
      }
      const read = async () => {
        const [rows] = await db.query<
          [Array<{ count: number; originKeys: string[]; sourceKeys: string[] }>]
        >("SELECT VALUE corroboration FROM type::record('knowledge_fact',$id)", {
          id: primary.split(':')[1],
        });
        return rows[0]!;
      };
      expect((await read()).count).toBe(2);
      expect((await withdraw(a)).status).toBe(201);
      expect((await read()).count).toBe(2);
      // Legacy summaries used to be eligible for corroboration.
      await db.query(
        "UPDATE type::record('knowledge_fact',$b) SET derivedFrom = [type::record('knowledge_fact',$parent)]",
        { b: b.split(':')[1], parent: parent.split(':')[1] },
      );
      const result = await withdraw(parent);
      expect(result.status).toBe(201);
      expect(result.body.cascadedFactIds).toContain(b);
      expect(await read()).toMatchObject({
        count: 1,
        originKeys: ['rent:calendar'],
        sourceKeys: ['rent:calendar'],
      });
      expect((await withdraw(independent)).status).toBe(201);
      expect((await read()).count).toBe(0);
    });
  });

  it('does not replace a withdrawn witness with a foreign owner or run', async () => {
    const primary = await ingest('service covers the city', 'city');
    const witness = await ingest('coverage in town', 'map');
    const foreign = await ingest('inside municipal limits', 'map');
    const run = await ingest('urban coverage', 'map');
    const service = f.app.get(DreamsCorroborateService);
    await f.app.get(SurrealService).withCompany(f.companyId, async (db) => {
      for (const id of [witness, foreign, run]) {
        expect(
          await service.applyCorroboration(db, { incumbent: { id: primary }, younger: { id } }),
        ).toBe(true);
      }
      await db.query(
        "UPDATE type::record('knowledge_fact',$foreign) SET userId='another'; UPDATE type::record('knowledge_fact',$run) SET runId='another-run'",
        { foreign: foreign.split(':')[1], run: run.split(':')[1] },
      );
      expect((await withdraw(witness)).status).toBe(201);
      const [counts] = await db.query(
        "SELECT VALUE corroboration.count FROM type::record('knowledge_fact',$id)",
        { id: primary.split(':')[1] },
      );
      expect(counts).toEqual([0]);
    });
  });
});
