import type { Surreal } from 'surrealdb';
import {
  knnIndexKey,
  knnIndexUsable,
  noteKnnOperatorDropped,
  type KnnDiagnosticLogger,
} from '../db/knn-index';
import { sameWidthGate } from '../db/vector-width';

/**
 * Nearest entities by name embedding — the one cosine read over
 * knowledge_entity.embedding, shared by inline entity resolution (every
 * novel mention, at ingest) and the nightly dedup (up to DREAMS_DEDUP_MAX_SEEDS
 * seeds). Both used to be a full cosine scan over every entity of the
 * type (#1000).
 *
 * WITH THE INDEX (entity_embedding_hnsw, built by HnswMaintenanceService
 * like the fact and segment indexes) it is two steps:
 *
 *   1. KNN: the ENTITY_KNN_POOL nearest vectors of ANY type and scope,
 *      `<|K,EF|>` with nothing else in the WHERE, so the planner keeps the
 *      KnnScan (a filter or a re-projected cosine next to the operator
 *      throws it off, see legs.ts);
 *   2. the exact fence, cosine and order over those rows only, as real
 *      records (`FROM $poolIds`): `type = $type`, tenant-global
 *      (`userId IS NONE`), not merged away, not the asking entity. The
 *      fence is SQL over the records, the same clauses as the exact scan —
 *      a private entity is never a candidate on either path.
 *
 * COMPLETENESS, not a recall knob. Both callers keep nothing below a
 * cosine floor. If the farthest row of the pool is already below that
 * floor, every entity at or above it is in the pool, and the filtered top
 * k above the floor equals the exact scan's (up to HNSW's own
 * approximation). Only when the pool is SATURATED — full, and still at or
 * above the floor at its far end — could a qualifying entity lie outside
 * it; then the exact scan answers. So the pool size trades latency only.
 *
 * The exact scan also answers when the index is not usable (catalogue
 * probe, memoized per tenant), when the KNN statement throws, comes back
 * with the operator dropped (3.2: null distances), or comes back empty
 * (3.3 answers a statement over a missing index with zero rows — for
 * entity resolution that would mint a duplicate for every mention), and on
 * a connection with no selected database (nothing to ask the catalogue).
 */

export const ENTITY_HNSW = { table: 'knowledge_entity', index: 'entity_embedding_hnsw' } as const;

/** Nearest vectors pulled by the KNN step; EF matches it (EF below K is never useful). */
export const ENTITY_KNN_POOL = 400;

export interface EntityNameQuery {
  /** The query vector, or the entity whose stored vector is the query (resolved DB-side). */
  vector: { q: number[] } | { seedKey: string | number };
  type: string;
  /** Record key of an entity that is never its own candidate. */
  excludeKey?: string | number | undefined;
  k: number;
  /** The cosine below which the caller keeps nothing — decides completeness. */
  floor: number;
}

export interface EntityNameRow {
  entityId: unknown;
  canonicalName?: string;
  sim: number;
}

export type PoolVerdict = 'complete' | 'saturated' | 'dropped' | 'empty';

const SEED_VECTOR = `LET $q = (SELECT VALUE embedding FROM ONLY type::record('knowledge_entity', $seedKey));`;

/** type, scope and merge fence — identical on the exact and the KNN path. */
function fence(excluded: boolean): string {
  return (
    `type = $type AND userId IS NONE AND mergedInto IS NONE` +
    (excluded ? ` AND id != type::record('knowledge_entity', $excludeKey)` : '')
  );
}

/** The exact scan: every entity of the type, cosine, top k. */
export function exactNameScanSql(seeded: boolean, excluded: boolean): string {
  return `${seeded ? SEED_VECTOR : ''}
    SELECT id AS entityId, canonicalName, vector::similarity::cosine(embedding, $q) AS sim
      FROM knowledge_entity
     WHERE ${sameWidthGate('embedding')} AND ${fence(excluded)}
     ORDER BY sim DESC
     LIMIT $k;`;
}

/**
 * The KNN pool, then the exact fence and cosine over it. Results: the
 * fenced rows second to last, the pool's distances last.
 */
export function knnNameScanSql(seeded: boolean, excluded: boolean): string {
  // `<|K,EF|>` takes literals, not params; ENTITY_KNN_POOL is a constant.
  return `${seeded ? SEED_VECTOR : ''}
    LET $pool = (SELECT id, vector::distance::knn() AS d FROM knowledge_entity
      WHERE embedding <|${ENTITY_KNN_POOL},${ENTITY_KNN_POOL}|> $q);
    LET $poolIds = $pool.id;
    SELECT id AS entityId, canonicalName, vector::similarity::cosine(embedding, $q) AS sim
      FROM $poolIds
     WHERE ${sameWidthGate('embedding')} AND ${fence(excluded)}
     ORDER BY sim DESC
     LIMIT $k;
    RETURN $pool.d;`;
}

/** Whether the pool's distances (COSINE distance = 1 − similarity) prove it complete. */
export function classifyPool(distances: unknown, floor: number): PoolVerdict {
  const ds = Array.isArray(distances) ? distances : [];
  if (ds.length === 0) return 'empty';
  const ranked = ds.filter((d): d is number => typeof d === 'number');
  if (ranked.length === 0) return 'dropped';
  if (ds.length < ENTITY_KNN_POOL) return 'complete';
  return 1 - Math.max(...ranked) >= floor ? 'saturated' : 'complete';
}

export interface EntityNameKnnOptions {
  /** SEARCH_HNSW_ENABLED: the operator's switch for every KNN read. */
  knn: boolean;
  logger?: KnnDiagnosticLogger | undefined;
}

function bindings(query: EntityNameQuery): Record<string, unknown> {
  return {
    ...('q' in query.vector ? { q: query.vector.q } : { seedKey: query.vector.seedKey }),
    type: query.type,
    k: query.k,
    ...(query.excludeKey !== undefined ? { excludeKey: query.excludeKey } : {}),
  };
}

async function exactScan(db: Surreal, query: EntityNameQuery): Promise<EntityNameRow[]> {
  const res = await db.query<unknown[]>(
    exactNameScanSql(!('q' in query.vector), query.excludeKey !== undefined),
    bindings(query),
  );
  return (res[res.length - 1] as EntityNameRow[] | undefined) ?? [];
}

/** The nearest `k` tenant-global entities of `type` by name embedding, most similar first. */
export async function nearestEntityNames(
  db: Surreal,
  query: EntityNameQuery,
  opts: EntityNameKnnOptions,
): Promise<EntityNameRow[]> {
  const { logger } = opts;
  if (!opts.knn || !knnIndexKey(db, ENTITY_HNSW)) return exactScan(db, query);
  if (!(await knnIndexUsable(db, ENTITY_HNSW, { logger }))) return exactScan(db, query);
  try {
    const res = await db.query<unknown[]>(
      knnNameScanSql(!('q' in query.vector), query.excludeKey !== undefined),
      bindings(query),
    );
    const verdict = classifyPool(res[res.length - 1], query.floor);
    if (verdict === 'complete') return (res[res.length - 2] as EntityNameRow[] | undefined) ?? [];
    if (verdict === 'dropped') await noteKnnOperatorDropped(db, ENTITY_HNSW, { logger });
    else logger?.debug?.(`entity name KNN pool ${verdict} — exact scan`);
  } catch (e) {
    logger?.warn(`entity name KNN failed: ${(e as Error).message} — exact scan`);
  }
  return exactScan(db, query);
}
