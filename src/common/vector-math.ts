/**
 * Cosine similarity over equal-length numeric vectors. THE one copy —
 * there were four (here, `indexers/routing.ts`,
 * `ingest/predictor-internals.ts`, `procedural-memory.service.ts`), and
 * the cost of that showed up as a test whose only job was to check the
 * copies agreed on a safety property. Three of them drifted apart on
 * exactly that property before it was written.
 *
 * Returns 0 when either vector has zero magnitude OR the lengths differ.
 *
 * The length check is load-bearing, not defensive tidiness. This helper
 * compares vectors that may come from different embedding spaces — a
 * 1024-wide bge-m3 row against a 1536-wide OpenAI query produced during
 * the warmup-window failover. Truncating to the shorter (which is what
 * this function used to do, contradicting the contract stated right here
 * in its own docstring) yields a confident-looking score computed over
 * the first 1024 dimensions of two unrelated coordinate systems. That is
 * numerically meaningless and, worse, silent: it ranks. Returning 0
 * makes a cross-space pair simply not match.
 *
 * `aNorm` is the caller's precomputed ‖a‖ — the one reason a second copy
 * existed. Pass it when scoring ONE query vector against many rows, so
 * the query's norm is computed once instead of per row; omit it and it
 * is computed here. Same result either way.
 */
export function cosineSimilarity(a: number[], b: number[], aNorm?: number): number {
  return cosineOrNull(a, b, aNorm) ?? 0;
}

/**
 * `cosineSimilarity` that says "no score" instead of 0 for a pair it cannot
 * compare: an empty vector, a width mismatch, or a zero magnitude. For a
 * caller whose threshold an operator sets, where a 0 would pass a
 * threshold of 0 (the dreams corroboration pass maps null to its own
 * sentinel, -1). Same formula, same bits.
 */
export function cosineOrNull(a: number[], b: number[], aNorm?: number): number | null {
  if (a.length === 0 || b.length === 0) return null;
  if (a.length !== b.length) return null;
  if (aNorm !== undefined && aNorm === 0) return null;
  const len = a.length;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < len; i++) {
    // i < len = min(a.length, b.length) ⇒ both indices are in-bounds.
    const ai = a[i]!;
    const bi = b[i]!;
    dot += ai * bi;
    if (aNorm === undefined) na += ai * ai;
    nb += bi * bi;
  }
  const denom = (aNorm ?? Math.sqrt(na)) * Math.sqrt(nb);
  return denom === 0 ? null : dot / denom;
}

/** ‖v‖ — hoist this out of a scoring loop and pass it as `aNorm`. */
export function vectorNorm(v: number[]): number {
  let s = 0;
  for (const x of v) s += x * x;
  return Math.sqrt(s);
}

/**
 * The SurrealQL twin of `cosineSimilarity`, for reads that score rows
 * against one vector in the database instead of shipping every row's
 * embedding to JS (a 100-row scan of 1536-wide vectors is ~1.2 MB of JSON).
 *
 * Same contract, branch for branch: a width mismatch yields `onMismatch`
 * (`'0'` — what `cosineSimilarity` returns — or `'NONE'` for a caller that
 * excludes mismatched rows outright), and an empty or zero-magnitude vector
 * yields 0 (`vector::similarity::cosine` would abort on the first and
 * divide by zero on the second). Otherwise it is the same formula —
 * dot / (‖a‖·‖b‖) in f64 — so a score equals the JS one up to the last
 * floating-point bit; a threshold compare differs only for a score within
 * ~1e-16 of the threshold. `column` and `param` are trusted identifiers
 * from the caller's own SQL, never user input.
 */
export function cosineSimilaritySql(
  column: string,
  param: string,
  onMismatch: '0' | 'NONE' = '0',
): string {
  return `(IF ${column} = NONE OR array::len(${column}) != array::len(${param}) THEN ${onMismatch}
      ELSE IF array::len(${param}) = 0 OR vector::magnitude(${column}) = 0
        OR vector::magnitude(${param}) = 0 THEN 0
      ELSE vector::similarity::cosine(${column}, ${param}) END)`;
}
