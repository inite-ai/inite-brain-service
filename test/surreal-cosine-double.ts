import { cosineSimilarity } from '../src/common/vector-math';

/**
 * What SurrealDB does with a `cosineSimilaritySql(...) AS sim … ORDER BY
 * sim DESC LIMIT $k` read, for unit doubles that hand back stored rows
 * WITH their embedding: score each row against `params.q` with the JS
 * twin (cosineSimilarity — 0 on a width mismatch or a zero vector), drop
 * the vector (it is no longer projected), order best-first (stable, as
 * the JS sort was) and apply the LIMIT. Any other read passes through.
 */
export function asSurrealCosineRead(
  sql: string,
  params: Record<string, unknown> | undefined,
  result: unknown[],
): unknown[] {
  if (!sql.includes(' AS sim') || !Array.isArray(params?.q)) return result;
  const q = params.q as number[];
  const rows = (result[0] ?? []) as Array<Record<string, unknown>>;
  const scored = rows.map(({ embedding, ...rest }) => ({
    ...rest,
    sim: Array.isArray(embedding) ? cosineSimilarity(q, embedding as number[]) : 0,
  }));
  scored.sort((a, b) => b.sim - a.sim);
  const k = typeof params.k === 'number' ? params.k : scored.length;
  return [scored.slice(0, k), ...result.slice(1)];
}
