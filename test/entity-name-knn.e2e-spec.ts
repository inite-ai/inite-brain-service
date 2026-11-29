/**
 * Entity name KNN on a real SurrealDB (#1000): with entity_embedding_hnsw
 * built, nearestEntityNames rides the index (the pool statement plans a KNN
 * scan over it) and returns the same rows as the exact scan, and the scope
 * fence holds on the KNN path — a private entity, an entity of another
 * type, a merged-away entity and the asking entity are never candidates,
 * however near their vectors are.
 */
import type { Surreal } from 'surrealdb';
import { AppFixture, createApp } from './app-fixture';
import { SurrealService } from '../src/db/surreal.service';
import { EmbedderService } from '../src/ai/embedder.service';
import { HnswMaintenanceService } from '../src/admin/hnsw-maintenance.service';
import { resetKnnIndexMemo } from '../src/db/knn-index';
import {
  ENTITY_KNN_POOL,
  knnNameScanSql,
  nearestEntityNames,
  type EntityNameQuery,
} from '../src/ingest/entity-name-knn';
import { fence } from '../src/ingest/entity-candidates.service';

describe('entity name KNN (real SurrealDB)', () => {
  let f: AppFixture;
  const NAME = 'name: Orbital Dynamics';

  async function inTenant<T>(fn: (db: Surreal) => Promise<T>): Promise<T> {
    return f.app.get(SurrealService).withCompany(f.companyId, fn);
  }

  beforeAll(async () => {
    f = await createApp({ companyId: 'co_entity_knn_e2e' });
    const embedder = f.app.get(EmbedderService);
    const near = await embedder.embed(NAME);
    const rows = [
      { key: 'seed', type: 'organization', name: 'Orbital Dynamics', vec: near },
      { key: 'twin', type: 'organization', name: 'Orbital Dynamics GmbH', vec: near },
      {
        key: 'other',
        type: 'organization',
        name: 'Unrelated Bakery',
        vec: await embedder.embed('name: Unrelated Bakery'),
      },
      // As near as it gets, and never a candidate:
      { key: 'private', type: 'organization', name: 'Orbital (mine)', vec: near, userId: 'u1' },
      { key: 'person', type: 'person', name: 'Orbital Person', vec: near },
      { key: 'merged', type: 'organization', name: 'Orbital Old', vec: near, merged: true },
    ];
    await inTenant(async (db) => {
      for (const r of rows) {
        await db.query(
          `CREATE type::record('knowledge_entity', $key) SET type = $type, canonicalName = $name,
             embedding = $vec, userId = $userId,
             mergedInto = IF $merged THEN type::record('knowledge_entity', 'seed') ELSE NONE END`,
          { ...r, userId: r.userId ?? undefined, merged: r.merged === true },
        );
      }
    });
    const built = await f.app
      .get(HnswMaintenanceService)
      .apply(f.companyId, 'create', { waitMs: 60_000 });
    expect(built.builds.find((b) => b.index === 'entity_embedding_hnsw')?.state).toBe('ready');
    resetKnnIndexMemo();
  });

  afterAll(async () => {
    if (f) await f.close();
  });

  const ids = (rows: Array<{ entityId: unknown }>) => rows.map((r) => String(r.entityId)).sort();

  it('the pool statement plans through entity_embedding_hnsw', async () => {
    const plan = await inTenant(async (db) => {
      const res = await db.query<unknown[]>(
        `SELECT id, vector::distance::knn() AS d FROM knowledge_entity
          WHERE embedding <|${ENTITY_KNN_POOL},${ENTITY_KNN_POOL}|> $q EXPLAIN`,
        { q: await f.app.get(EmbedderService).embed(NAME) },
      );
      return JSON.stringify(res[res.length - 1]);
    });
    console.log(`EXPLAIN-PLAN entity-knn-pool: ${plan}`);
    expect(plan).toContain('entity_embedding_hnsw');
    expect(plan).not.toContain('TableScan');
  });

  it('KNN and the exact scan return the same fenced rows (query vector)', async () => {
    const q: EntityNameQuery = {
      vector: { q: await f.app.get(EmbedderService).embed(NAME) },
      type: 'organization',
      scopeFence: fence(undefined),
      k: 5,
      floor: 0.65,
    };
    const [viaKnn, exact] = await inTenant(async (db) => [
      await nearestEntityNames(db, q, { knn: true }),
      await nearestEntityNames(db, q, { knn: false }),
    ]);
    expect(ids(viaKnn)).toEqual(ids(exact));
    expect(ids(viaKnn)).toEqual(
      ['knowledge_entity:other', 'knowledge_entity:seed', 'knowledge_entity:twin'].sort(),
    );
    expect(viaKnn[0]!.sim).toBeCloseTo(1, 5);
  });

  it('KNN for a seed excludes the seed and keeps the fence (dedup shape)', async () => {
    const q: EntityNameQuery = {
      vector: { seedKey: 'seed' },
      type: 'organization',
      scopeFence: fence('knowledge_entity:seed'),
      excludeKey: 'seed',
      k: 5,
      floor: 0.92,
    };
    const [viaKnn, exact] = await inTenant(async (db) => [
      await nearestEntityNames(db, q, { knn: true }),
      await nearestEntityNames(db, q, { knn: false }),
    ]);
    expect(ids(viaKnn)).toEqual(ids(exact));
    expect(ids(viaKnn)).not.toContain('knowledge_entity:seed');
    expect(ids(viaKnn)).not.toContain('knowledge_entity:private');
    expect(ids(viaKnn)).not.toContain('knowledge_entity:person');
    expect(ids(viaKnn)).not.toContain('knowledge_entity:merged');
    expect(ids(viaKnn)).toContain('knowledge_entity:twin');
  });

  it('the KNN statement really ran (its pool is ranked)', async () => {
    const res = await inTenant(async (db) =>
      db.query<unknown[]>(knnNameScanSql(false, fence(undefined)), {
        q: await f.app.get(EmbedderService).embed(NAME),
        type: 'organization',
        k: 5,
      }),
    );
    const distances = res[res.length - 1] as unknown[];
    expect(distances.length).toBe(6);
    expect(distances.every((d) => typeof d === 'number')).toBe(true);
  });
});
