import { Surreal, StringRecordId } from 'surrealdb';
import type { GraphEntity, GraphFactRow } from './graph-retrieve';
import { buildEdgeFence } from './edge-fence';
import { buildLexMatchLeg } from './lex-leg';
import { recordIdsOf } from '../../db/record-key';

/**
 * The read fence every query here carries (`userReadFence`): tenant-global
 * rows, the asking user's own, and only the circle/team-tagged rows the
 * principal holds. Before, each query said `userId IS NONE` and nothing
 * else — personal memory was unreachable, and a tagged row with no user
 * reached any caller.
 */
export interface GraphReadFence {
  /** The pinned user the fence admits, undefined for tenant-global only. */
  userId: string | undefined;
  clause: string;
  params: Record<string, unknown>;
}

/**
 * DB layer for graph-retrieve. Three queries:
 *   1. Resolve seed entities by canonicalNameLc OR substring scan.
 *   2. Fetch 1-hop neighbour ids over knowledge_edge (both directions).
 *   3. Fetch facts for (seeds ∪ neighbours) under the bitemporal closure
 *      and an optional predicate-hint filter.
 *
 * Each query soft-fails (logs + returns empty) so a partial DB outage
 * degrades the demo path to "graph found nothing" rather than 500.
 */

/**
 * Resolve seed entities. Two passes:
 *   (a) explicit names from entityRefs → canonicalNameLc IN $refs.
 *   (b) substring fallback: scan top-N entities, keep those whose
 *       canonicalNameLc is contained in the lowered query text.
 *
 * Pass (a) wins when it returns anything; (b) is the safety net for
 * messages where the chat-router didn't lift a clean mention.
 */
export async function resolveSeedEntities(
  db: Surreal,
  {
    queryText,
    entityRefs,
    fence,
  }: { queryText: string; entityRefs: string[]; fence: GraphReadFence },
): Promise<GraphEntity[]> {
  const targetLc = queryText.trim().toLowerCase();
  if (entityRefs.length > 0) {
    const refsLc = entityRefs.map((n) => n.toLowerCase());
    const [rows] = await db.query<
      [
        Array<{
          id: unknown;
          type: string;
          canonicalName: string;
          externalRefs?: Record<string, string>;
        }>,
      ]
    >(
      `SELECT id, type, canonicalName, externalRefs
         FROM knowledge_entity
        WHERE mergedInto IS NONE
          AND ${fence.clause}
          AND canonicalNameLc IN $refs
        LIMIT 10`,
      { refs: refsLc, ...fence.params },
    );
    const seeds = (rows ?? []).map(toGraphEntity);
    if (seeds.length > 0) return seeds;
  }
  if (!targetLc) return [];
  // BM25 SEARCH fallback. Pre-fix this branch did a `SELECT … LIMIT
  // 200` full-table scan and a JS-side substring filter — linear in
  // tenant entity count per ask, hot-path. We have `entity_name_search_idx`
  // (BM25 FULLTEXT ANALYZER content, migration 0002) defined for exactly
  // this purpose. Route through it and let SurrealDB score + rank;
  // returned `score` lets us prefer better matches without the
  // length-sort heuristic.
  //
  // Notes on the syntax:
  //   - `canonicalName @1@ $q` means "matcher 1 against the BM25 index"
  //   - `search::score(1)` reads the score for that matcher
  //   - We keep `mergedInto IS NONE` so identity-merged entities don't
  //     resurface.
  // Any word of the message names an entity: the matches operator fed
  // the whole message is AND over its words, and a message is almost
  // never a subset of one entity's name (lex-leg.ts).
  const lex = buildLexMatchLeg({ fields: ['canonicalName'], topic: targetLc, mode: 'or_terms' });
  const [allRows] = await db.query<
    [
      Array<{
        id: unknown;
        type: string;
        canonicalName: string;
        externalRefs?: Record<string, string>;
        bm25?: number;
      }>,
    ]
  >(
    `SELECT id, type, canonicalName, externalRefs,
            ${lex.score} AS bm25
       FROM knowledge_entity
      WHERE mergedInto IS NONE
        AND ${fence.clause}
        AND ${lex.where}
      ORDER BY bm25 DESC
      LIMIT 5`,
    { ...lex.params, ...fence.params },
  );
  return (allRows ?? []).map(toGraphEntity);
}

/**
 * Fetch 1-hop neighbour entity ids over knowledge_edge. Direction-
 * agnostic — both ->edge-> and <-edge<- contribute, so Acme→Maria
 * (works_at outbound) and Maria←Acme (mentioned_with inbound) both
 * surface. Self-loops are dropped (identity_of after merge).
 *
 * Returns FULL entity ids (with the table prefix `knowledge_entity:`)
 * so they round-trip through the next query's WHERE INSIDE clause.
 */
export async function fetchOneHopNeighbourIds(
  db: Surreal,
  seedIds: string[],
  { asOf, userId }: { asOf?: string | undefined; userId?: string | undefined } = {},
): Promise<string[]> {
  if (seedIds.length === 0) return [];
  const rids = seedIds.map((s) => new StringRecordId(s));
  // The same user the seeds and facts admit — the edge walk carries the
  // search lanes' edge fence, and the same valid-time cut as the facts
  // it reaches.
  const fence = buildEdgeFence(userId, asOf);
  type Row = {
    id: unknown;
    outNeighbours: Array<{
      peer: { id: unknown; userId?: string | null } | null;
    }> | null;
    inNeighbours: Array<{
      peer: { id: unknown; userId?: string | null } | null;
    }> | null;
  };
  const [rows] = await db.query<[Row[]]>(
    `SELECT
        id,
        ->(knowledge_edge WHERE ${fence.cond}).{ peer: out.{id, userId} } AS outNeighbours,
        <-(knowledge_edge WHERE ${fence.cond}).{ peer: in.{id, userId} } AS inNeighbours
      FROM $ids`,
    { ids: rids, ...fence.params },
  );
  const out = new Set<string>();
  for (const row of rows ?? []) {
    const seedId = String(row.id);
    const consider = (
      side: Array<{
        peer: { id: unknown; userId?: string | null } | null;
      }> | null,
    ) => {
      if (!side) return;
      for (const e of side) {
        if (!e?.peer) continue;
        if (!fence.allowsPeer(e.peer.userId)) continue;
        const peerId = String(e.peer.id);
        if (peerId === seedId) continue;
        out.add(peerId);
      }
    };
    consider(row.outNeighbours);
    consider(row.inNeighbours);
  }
  return [...out];
}

/**
 * Fetch entity records for a list of ids. Used to hydrate neighbour
 * data once we know which ids the seed-walk surfaced.
 */
export async function fetchEntitiesByIds(
  db: Surreal,
  ids: string[],
  fence: GraphReadFence,
): Promise<GraphEntity[]> {
  if (ids.length === 0) return [];
  const rids = recordIdsOf('knowledge_entity', ids);
  const [rows] = await db.query<
    [
      Array<{
        id: unknown;
        type: string;
        canonicalName: string;
        externalRefs?: Record<string, string>;
      }>,
    ]
  >(
    `SELECT id, type, canonicalName, externalRefs
       FROM $ids
      WHERE mergedInto IS NONE
        AND ${fence.clause}`,
    { ids: rids, ...fence.params },
  );
  return (rows ?? []).map(toGraphEntity);
}

/**
 * Fetch facts for a set of entity ids, grouped by entityId. Applies
 * the bitemporal-now closure (or the explicit asOf cut), the standard
 * status gate, and an OPTIONAL predicate-hint filter.
 *
 * Per-entity LIMIT 16: enough headroom for dedup-by-(predicate,object)
 * to still surface a couple of distinct facts on busy entities, small
 * enough that the demo response stays tight.
 */
export interface FetchFactsForEntitiesOptions {
  db: Surreal;
  entityIds: string[];
  predicateHints: string[];
  asOf: string | undefined;
  fence: GraphReadFence;
}

export async function fetchFactsForEntities({
  db,
  entityIds,
  predicateHints,
  asOf,
  fence,
}: FetchFactsForEntitiesOptions): Promise<Map<string, GraphFactRow[]>> {
  const out = new Map<string, GraphFactRow[]>();
  if (entityIds.length === 0) return out;
  const rids = entityIds.map((s) => new StringRecordId(s));
  const hasHints = predicateHints.length > 0;
  const predicateClause = hasHints ? ' AND predicate INSIDE $hints' : '';
  // status != 'competing': the doc-comment above always promised "the
  // standard status gate", but the competing gate was missing — this
  // surface showed contested facts that search_knowledge hides by
  // default. Now mirrors where-builder's default (no includeContested
  // lever here).
  const where = asOf
    ? `entityId INSIDE $ids
       AND (retractedAt IS NONE OR retractedAt > $asOf)
       AND validFrom <= $asOf
       AND (validUntil IS NONE OR validUntil > $asOf)
       AND status != 'compacted'
       AND status != 'corroborating'
       AND status != 'competing'
       AND ${fence.clause}`
    : `entityId INSIDE $ids
       AND retractedAt IS NONE
       AND validFrom <= time::now()
       AND (validUntil IS NONE OR validUntil > time::now())
       AND status != 'compacted'
       AND status != 'corroborating'
       AND status != 'competing'
       AND ${fence.clause}`;
  const params: Record<string, unknown> = {
    ids: rids,
    ...(asOf ? { asOf: new Date(asOf) } : {}),
    ...(hasHints ? { hints: predicateHints } : {}),
    ...fence.params,
  };
  type FactSelect = {
    id: unknown;
    entityId: unknown;
    predicate: string;
    predicateAlias?: string;
    object: string;
    confidence: number;
    validFrom: string;
    validUntil?: string;
    expectedUntil?: string;
    status: string;
    recordedAt: string;
    source?: unknown;
    trustSnapshot?: {
      authority?: number;
      declaredTrust?: number;
      learnedTrust?: number;
    } | null;
    corroboration?: { count?: number } | null;
  };
  // source/trustSnapshot/corroboration ride along for the ABAC row
  // filter (policy/row-filter.ts) — internal only, assembleGraphHits
  // never surfaces them in the response.
  const [rows] = await db.query<[FactSelect[]]>(
    `SELECT id, entityId, predicate, predicateAlias, object, objectMeta, confidence,
            validFrom, validUntil, expectedUntil, status, recordedAt,
            source, trustSnapshot, corroboration
       FROM knowledge_fact
      WHERE ${where}${predicateClause}
      ORDER BY recordedAt DESC
      LIMIT 200`,
    params,
  );
  for (const r of rows ?? []) {
    const eid = String(r.entityId);
    const list = out.get(eid) ?? [];
    if (list.length >= 16) continue;
    list.push({
      factId: String(r.id),
      entityId: eid,
      predicate: r.predicate,
      ...(r.predicateAlias ? { predicateAlias: r.predicateAlias } : {}),
      object: r.object,
      confidence: r.confidence,
      validFrom: r.validFrom,
      ...(r.validUntil ? { validUntil: r.validUntil } : {}),
      ...(r.expectedUntil ? { expectedUntil: r.expectedUntil } : {}),
      status: r.status,
      recordedAt: r.recordedAt,
      ...(r.source !== undefined ? { source: r.source } : {}),
      ...(r.trustSnapshot !== undefined && r.trustSnapshot !== null
        ? { trustSnapshot: r.trustSnapshot }
        : {}),
      ...(r.corroboration !== undefined && r.corroboration !== null
        ? { corroboration: r.corroboration }
        : {}),
    });
    out.set(eid, list);
  }
  return out;
}

function toGraphEntity(row: {
  id: unknown;
  type: string;
  canonicalName: string;
  externalRefs?: Record<string, string>;
}): GraphEntity {
  return {
    entityId: String(row.id),
    type: row.type,
    canonicalName: row.canonicalName,
    externalRefs: row.externalRefs,
  };
}
