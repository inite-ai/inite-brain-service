import type { FactRow } from './types';

/**
 * The exact-scan vector leg (legs.ts runVectorLeg), in two phases of one
 * round trip. The scan visits every fact that passes the fences, and the
 * projection was evaluated per visited row before ORDER/LIMIT cut it to k:
 * the entity fetch and, with combinedVectorGraph, the edge traversal ran
 * for the whole tenant to keep k rows. Phase one is the same scan — same
 * WHERE, ORDER BY, LIMIT — selecting only the id and the score; phase two
 * reads the full projection for those k ids alone. Phase two has no WHERE
 * of its own: its ids are exactly the rows the fences passed. Results: the
 * LET (nothing), the hydrated rows, the ranked ids with their scores
 * (hydrateInScanOrder joins them).
 */
export function exactScanSql(graphProjection: string, whereSql: string): string {
  return `
      LET $top = (
        SELECT id, vector::similarity::cosine(embedding, $q) AS simScore
        FROM knowledge_fact
        WHERE embedding != NONE AND array::len(embedding) = array::len($q)
          ${whereSql}
        ORDER BY simScore DESC
        LIMIT $k
      );
      SELECT
        id, entityId, predicate, predicateAlias, object, objectMeta, confidence,
        validFrom, validUntil, expectedUntil, recordedAt, retractedAt, status, truth, source,
        trustSnapshot, corroboration, userId, lang,
        ${graphProjection}
        entityId.{id, type, canonicalName, externalRefs, mergedInto} AS entity
      FROM $top.id;
      RETURN $top;
    `;
}

/**
 * The hydrated rows in phase one's order, each with phase one's score —
 * the rows, order and scores the single-statement scan returned. A fact
 * gone between the phases (deleted in the same instant) is left out, as a
 * scan an instant later would have.
 */
export function hydrateInScanOrder(hydrated: unknown, ranked: unknown): FactRow[] {
  if (!Array.isArray(hydrated) || !Array.isArray(ranked)) return [];
  const byId = new Map((hydrated as FactRow[]).map((row) => [String(row.id), row]));
  return (ranked as Array<{ id: unknown; simScore?: number }>).flatMap(({ id, simScore }) => {
    const row = byId.get(String(id));
    return row ? [{ ...row, ...(simScore === undefined ? {} : { simScore }) }] : [];
  });
}
