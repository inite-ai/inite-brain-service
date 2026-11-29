/**
 * R4 #3 — the audit changefeed drain against a real SurrealDB (v3.2.4).
 *
 * Proves the correctness fix end-to-end:
 *   - CREATE / UPDATE / DELETE round-trip through `SHOW CHANGES` into
 *     audit_event, with the UPDATE post-image read from `current` (the old
 *     drain read the reverse PATCH ARRAY under `update` and lost every update).
 *   - Atomic insert + cursor: after a drain the events are present AND the
 *     changefeed_state cursor has advanced (they ride one transaction).
 *   - Idempotent re-drain: resetting the cursor and draining the same window
 *     again produces NO duplicate audit_event rows (deterministic record id +
 *     INSERT IGNORE).
 *   - CAS on the cursor: a slower drain that commits after a faster one has
 *     advanced past its batch writes nothing and does not rewind the cursor.
 *
 * This is the flag-independent path — consumeForTenant() runs regardless of
 * AUDIT_CHANGEFEED_ENABLED (only the cron tick is gated), so the drain logic
 * is exercised directly.
 */
import { ConfigService } from '@nestjs/config';
import { StringRecordId } from 'surrealdb';
import { AppFixture, createApp } from './app-fixture';
import { SurrealService } from '../src/db/surreal.service';
import { ChangefeedDrainService } from '../src/audit/changefeed-drain.service';

describe('changefeed drain: create/update/delete + idempotent re-drain', () => {
  let f: AppFixture;
  const savedCron = process.env.AUDIT_CHANGEFEED_ENABLED;

  beforeAll(async () => {
    // The cases below count what ONE explicit drain consumes. The
    // `changefeed_consumer` cron drains every roster tenant each minute,
    // this one included, and a tick landing between the seed and the
    // drain took part of the window first (#993: consumed 1 or 2, not 3).
    // The flag gates only that cron (read at construction), never
    // consumeForTenant(), so switching it off leaves the code under test as
    // it is and removes the second drainer.
    process.env.AUDIT_CHANGEFEED_ENABLED = '0';
    f = await createApp({ companyId: 'co_changefeed_drain_e2e' });
  });

  afterAll(async () => {
    if (savedCron === undefined) delete process.env.AUDIT_CHANGEFEED_ENABLED;
    else process.env.AUDIT_CHANGEFEED_ENABLED = savedCron;
    if (f) await f.close();
  });

  it('captures post-images (UPDATE from current) atomically and re-drains idempotently', async () => {
    const surreal = f.app.get(SurrealService);
    const drain = f.app.get(ChangefeedDrainService);

    // Precondition: the CHANGEFEED on knowledge_entity is attached by
    // migration 0105 (DEFINE TABLE OVERWRITE) — 0002's IF NOT EXISTS form is a
    // no-op on SurrealDB 3.x when 0001 already created the table, so this
    // 3.x-first testcontainer used to need a manual OVERWRITE here. Relying on
    // the migration doubles as its integration proof; the migration itself is
    // pinned in changefeed-migration.e2e-spec.ts.

    // Seed CREATE → UPDATE → DELETE on a CHANGEFEED table (each is its own
    // versionstamp). `type` is a STRUCTURAL field, so its post-image value
    // survives redaction and proves the drain read `current`, not the patch
    // array. `canonicalName` is a value field and must come back redacted.
    const entityId = await surreal.withCompany(f.companyId, async (db) => {
      const [created] = await db.query<[Array<{ id: unknown }>]>(
        `CREATE knowledge_entity SET type = 'other', canonicalName = 'Secret Person',
           externalRefs = {} RETURN id`,
      );
      const id = String((created as Array<{ id: unknown }>)[0]!.id);
      await db.query(`UPDATE $id SET type = 'staff', canonicalName = 'Renamed Person'`, {
        id: new StringRecordId(id),
      });
      await db.query(`DELETE $id`, { id: new StringRecordId(id) });
      return id;
    });

    // One drain pass covers all three changes.
    const r1 = await drain.consumeForTenant(f.companyId);
    expect(r1.consumed.knowledge_entity).toBeGreaterThanOrEqual(3);

    const events = await surreal.withCompany(f.companyId, async (db) => {
      const [rows] = await db.query<[Array<Record<string, unknown>>]>(
        `SELECT op, recordId, versionstamp, after FROM audit_event
           WHERE source = 'knowledge_entity' ORDER BY versionstamp ASC`,
      );
      return (rows as Array<Record<string, unknown>>) ?? [];
    });

    const byOp = (op: string) => events.filter((e) => e.op === op);
    expect(byOp('create')).toHaveLength(1);
    expect(byOp('update')).toHaveLength(1);
    expect(byOp('delete')).toHaveLength(1);

    // CREATE post-image: the original structural value, value field redacted.
    const createAfter = byOp('create')[0]!.after as Record<string, unknown>;
    expect(createAfter.type).toBe('other');
    expect(String(createAfter.id)).toBe(entityId);
    expect(createAfter.canonicalName).toBe('[redacted]');

    // UPDATE post-image: the NEW structural value, read from `current`. The
    // bug read the reverse patch array here and dropped it entirely.
    const updateEv = byOp('update')[0]!;
    const updateAfter = updateEv.after as Record<string, unknown>;
    expect(updateAfter.type).toBe('staff');
    expect(String(updateAfter.id)).toBe(entityId);
    expect(updateAfter.canonicalName).toBe('[redacted]');
    expect(String(updateEv.recordId)).toBe(entityId);

    // DELETE: id only, no post-image.
    const deleteEv = byOp('delete')[0]!;
    expect(String(deleteEv.recordId)).toBe(entityId);
    expect(deleteEv.after == null).toBe(true);

    // ATOMICITY: the events landed AND the cursor advanced together.
    const cursorAfter = await surreal.withCompany(f.companyId, async (db) => {
      const [rows] = await db.query<[Array<{ lastVersionstamp: number }>]>(
        `SELECT lastVersionstamp FROM changefeed_state
           WHERE source = 'knowledge_entity' LIMIT 1`,
      );
      return (rows as Array<{ lastVersionstamp: number }>)[0]?.lastVersionstamp ?? 0;
    });
    expect(cursorAfter).toBeGreaterThan(0);

    // IDEMPOTENCY: reset the cursor and re-drain the SAME window. Deterministic
    // ids collide, INSERT IGNORE no-ops the duplicates, count is unchanged.
    const countAll = () =>
      surreal.withCompany(f.companyId, async (db) => {
        const [rows] = await db.query<[Array<{ n: number }>]>(
          `SELECT count() AS n FROM audit_event WHERE source = 'knowledge_entity' GROUP ALL`,
        );
        return (rows as Array<{ n: number }>)[0]?.n ?? 0;
      });

    const before = await countAll();
    await surreal.withCompany(f.companyId, async (db) => {
      await db.query(
        `UPSERT changefeed_state:['knowledge_entity'] CONTENT {
            source: 'knowledge_entity', lastVersionstamp: 0, updatedAt: time::now() }`,
      );
    });
    await drain.consumeForTenant(f.companyId);
    const after = await countAll();
    expect(after).toBe(before);
  });

  it('a slower drain cannot rewind the cursor past a faster one', async () => {
    const surreal = f.app.get(SurrealService);
    const fast = f.app.get(ChangefeedDrainService);
    const slow = new ChangefeedDrainService(surreal, f.app.get(ConfigService));

    const seed = () =>
      surreal.withCompany(f.companyId, async (db) => {
        await db.query(
          `CREATE knowledge_entity SET type = 'other', canonicalName = 'Race', externalRefs = {}`,
        );
      });
    const readCursor = () =>
      surreal.withCompany(f.companyId, async (db) => {
        const [rows] = await db.query<[Array<{ lastVersionstamp: number | bigint }>]>(
          `SELECT lastVersionstamp FROM changefeed_state
             WHERE source = 'knowledge_entity' LIMIT 1`,
        );
        return BigInt(
          (rows as Array<{ lastVersionstamp: number | bigint }>)[0]?.lastVersionstamp ?? 0,
        );
      });
    const countAll = () =>
      surreal.withCompany(f.companyId, async (db) => {
        const [rows] = await db.query<[Array<{ n: number }>]>(
          `SELECT count() AS n FROM audit_event WHERE source = 'knowledge_entity' GROUP ALL`,
        );
        return (rows as Array<{ n: number }>)[0]?.n ?? 0;
      });

    // Both drains start behind the same one change. The slow drain reads its
    // window, then — before it commits — the fast drain sees one MORE change
    // and advances the cursor past the slow drain's batch.
    await seed();
    let fastCursor = 0n;
    let fastCount = 0;
    const original = (
      slow as unknown as {
        fetchChanges: (db: unknown, source: string, since: bigint) => Promise<unknown[]>;
      }
    ).fetchChanges.bind(slow);
    let interposed = false;
    jest
      .spyOn(slow as unknown as { fetchChanges: typeof original }, 'fetchChanges')
      .mockImplementation(async (db, source, since) => {
        const rows = await original(db, source, since);
        if (source === 'knowledge_entity' && !interposed) {
          interposed = true;
          await seed();
          const r = await fast.consumeForTenant(f.companyId);
          expect(r.cursorRaceLost).toBe(false);
          fastCursor = await readCursor();
          fastCount = await countAll();
        }
        return rows;
      });

    const r = await slow.consumeForTenant(f.companyId);
    expect(r.cursorRaceLost).toBe(true);
    expect(r.consumed.knowledge_entity).toBeUndefined();
    // Not rewound, and nothing re-emitted.
    expect(await readCursor()).toBe(fastCursor);
    expect(await countAll()).toBe(fastCount);
  });
});
