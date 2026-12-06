/**
 * Nearest entities by name embedding (#1000): KNN over entity_embedding_hnsw
 * when the tenant has it, the exact scan otherwise, and the completeness
 * rule that decides when the KNN pool may answer on its own. A fake db with
 * a selected namespace/database stands in for a tenant connection, so the
 * catalogue probe runs as it does in production.
 */
import {
  ENTITY_KNN_POOL,
  classifyPool,
  exactNameScanSql,
  knnNameScanSql,
  nearestEntityNames,
  type EntityNameQuery,
} from '../src/ingest/entity-name-knn';
import { fence } from '../src/ingest/entity-candidates.service';
import { resetKnnIndexMemo } from '../src/db/knn-index';

type Answer = unknown[] | Error;

/** A tenant connection: answers the INFO probes from `index`, then the queued answers. */
function tenantDb(index: 'ready' | 'absent', answers: Answer[], selected = true) {
  const calls: Array<{ sql: string; vars?: Record<string, unknown> | undefined }> = [];
  const query = jest.fn(async (sql: string, vars?: Record<string, unknown>) => {
    calls.push({ sql, vars });
    if (sql.startsWith('INFO FOR TABLE')) {
      return [
        {
          indexes:
            index === 'ready'
              ? {
                  entity_embedding_hnsw:
                    'DEFINE INDEX entity_embedding_hnsw ON knowledge_entity FIELDS embedding HNSW DIMENSION 3',
                }
              : {},
        },
      ];
    }
    if (sql.startsWith('INFO FOR INDEX')) return [{}];
    const next = answers.shift() ?? [[]];
    if (next instanceof Error) throw next;
    return next;
  });
  const db = selected ? { query, namespace: 'brain', database: 'co_x' } : { query };
  const statements = () => calls.filter((c) => !c.sql.startsWith('INFO FOR'));
  return { db: db as never, calls, statements };
}

const ROW = { entityId: 'knowledge_entity:a', canonicalName: 'Acme', sim: 0.91 };
const EXACT_ROW = { entityId: 'knowledge_entity:b', canonicalName: 'Acme Corp', sim: 0.93 };

const BY_VECTOR: EntityNameQuery = {
  vector: { q: [0.1, 0.2, 0.3] },
  type: 'org',
  scopeFence: fence(undefined),
  k: 5,
  floor: 0.65,
};

/** The KNN statement's results: two LETs ($pool, $poolIds), the fenced rows, the pool distances. */
const knnAnswer = (rows: unknown[], distances: unknown[]): unknown[] => [
  null,
  null,
  rows,
  distances,
];

beforeEach(() => resetKnnIndexMemo());

describe('classifyPool', () => {
  it('a pool smaller than asked holds every vector the index has', () => {
    expect(classifyPool([0.05, 0.1], 0.65)).toBe('complete');
  });

  it('a full pool whose far end is below the floor is complete', () => {
    const ds = new Array(ENTITY_KNN_POOL).fill(0.2);
    ds[ds.length - 1] = 0.5; // sim 0.5 < 0.65
    expect(classifyPool(ds, 0.65)).toBe('complete');
  });

  it('a full pool still at or above the floor at its far end is saturated', () => {
    expect(classifyPool(new Array(ENTITY_KNN_POOL).fill(0.3), 0.65)).toBe('saturated');
  });

  it('null distances on every row mean the operator was dropped', () => {
    expect(classifyPool([null, null], 0.65)).toBe('dropped');
  });

  it('no rows is empty, never complete (3.3 answers a missing index with zero rows)', () => {
    expect(classifyPool([], 0.65)).toBe('empty');
    expect(classifyPool(undefined, 0.65)).toBe('empty');
  });
});

describe('the two statements', () => {
  it('both carry the same scope fence, over real records', () => {
    for (const sql of [
      knnNameScanSql(false, fence('knowledge_entity:e1')),
      exactNameScanSql(false, fence('knowledge_entity:e1')),
    ]) {
      expect(sql).toContain(
        'type = $type AND userId IS NONE AND runId IS NONE AND mergedInto IS NONE',
      );
      expect(sql).toContain("id != type::record('knowledge_entity', $excludeKey)");
      expect(sql).toContain('embedding != NONE AND array::len(embedding) = array::len($q)');
    }
  });

  it('the KNN step has nothing but the operator in its WHERE, then fences FROM $poolIds', () => {
    const sql = knnNameScanSql(false, fence(undefined));
    expect(sql).toMatch(
      new RegExp(String.raw`WHERE embedding <\|${ENTITY_KNN_POOL},${ENTITY_KNN_POOL}\|> \$q\);`),
    );
    expect(sql).toContain('FROM $poolIds');
    expect(sql).not.toContain('$excludeKey');
    expect(sql.trim().endsWith('RETURN $pool.d;')).toBe(true);
  });

  it('a seeded query resolves the seed vector DB-side', () => {
    for (const sql of [
      knnNameScanSql(true, fence('knowledge_entity:e1')),
      exactNameScanSql(true, fence('knowledge_entity:e1')),
    ]) {
      expect(sql.trim()).toMatch(
        /^LET \$q = \(SELECT VALUE embedding FROM ONLY type::record\('knowledge_entity', \$seedKey\)\);/,
      );
    }
  });
});

describe('nearestEntityNames', () => {
  it('rides the index when it is ready and the pool is complete', async () => {
    const { db, statements } = tenantDb('ready', [knnAnswer([ROW], [0.05, 0.4])]);
    expect(await nearestEntityNames(db, BY_VECTOR, { knn: true })).toEqual([ROW]);
    const sent = statements();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.sql).toContain('<|');
    expect(sent[0]!.vars).toEqual({ q: [0.1, 0.2, 0.3], type: 'org', k: 5 });
  });

  it('the exact scan answers when SEARCH_HNSW_ENABLED is off', async () => {
    const { db, calls } = tenantDb('ready', [[[EXACT_ROW]]]);
    expect(await nearestEntityNames(db, BY_VECTOR, { knn: false })).toEqual([EXACT_ROW]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.sql).not.toContain('<|');
  });

  it('the exact scan answers on a connection with no selected database', async () => {
    const { db, calls } = tenantDb('ready', [[[EXACT_ROW]]], false);
    expect(await nearestEntityNames(db, BY_VECTOR, { knn: true })).toEqual([EXACT_ROW]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.sql).not.toContain('<|');
  });

  it('the exact scan answers when the tenant has no index (catalogue, before any KNN)', async () => {
    const { db, statements } = tenantDb('absent', [[[EXACT_ROW]]]);
    expect(await nearestEntityNames(db, BY_VECTOR, { knn: true })).toEqual([EXACT_ROW]);
    expect(statements().map((c) => c.sql.includes('<|'))).toEqual([false]);
  });

  it('a saturated pool goes to the exact scan', async () => {
    const { db, statements } = tenantDb('ready', [
      knnAnswer([ROW], new Array(ENTITY_KNN_POOL).fill(0.1)),
      [[EXACT_ROW]],
    ]);
    expect(await nearestEntityNames(db, BY_VECTOR, { knn: true })).toEqual([EXACT_ROW]);
    expect(statements().map((c) => c.sql.includes('<|'))).toEqual([true, false]);
  });

  it('an empty pool, a dropped operator and a throw all go to the exact scan', async () => {
    for (const first of [knnAnswer([], []), knnAnswer([ROW], [null]), new Error('boom')]) {
      resetKnnIndexMemo();
      const { db, statements } = tenantDb('ready', [first, [[EXACT_ROW]]]);
      const warn = jest.fn();
      const error = jest.fn();
      expect(
        await nearestEntityNames(db, BY_VECTOR, { knn: true, logger: { warn, error } }),
      ).toEqual([EXACT_ROW]);
      const sent = statements();
      expect(sent[sent.length - 1]!.sql).not.toContain('<|');
    }
  });

  it('a seeded query binds the seed and the exclusion, on both paths', async () => {
    const seeded: EntityNameQuery = {
      vector: { seedKey: 'e1' },
      type: 'person',
      scopeFence: fence('knowledge_entity:e1'),
      excludeKey: 'e1',
      k: 5,
      floor: 0.92,
    };
    const { db, statements } = tenantDb('ready', [[null, null, null, [ROW], [0.01]]]);
    expect(await nearestEntityNames(db, seeded, { knn: true })).toEqual([ROW]);
    expect(statements()[0]!.vars).toEqual({
      seedKey: 'e1',
      type: 'person',
      k: 5,
      excludeKey: 'e1',
    });

    const exact = tenantDb('ready', [[null, [EXACT_ROW]]]);
    expect(await nearestEntityNames(exact.db, seeded, { knn: false })).toEqual([EXACT_ROW]);
  });
});
