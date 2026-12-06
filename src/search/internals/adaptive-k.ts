/** Adaptive-k: the share of the ranking the largest drop is searched in (the paper's 90%). */
const ADAPTIVE_K_SEARCH_SHARE = 0.9;

/**
 * Adaptive-k (Taguchi, Maekawa, Bhutani — EMNLP 2025, Algorithm 1): over
 * scores sorted descending, k is the position of the largest drop
 * s[i] − s[i+1] searched within the top 90%, plus a buffer of B. One
 * score: k = 1.
 */
export function adaptiveK(sortedDesc: number[], buffer: number): number {
  const n = sortedDesc.length;
  if (n <= 1) return n;
  const searchable = Math.max(2, Math.ceil(n * ADAPTIVE_K_SEARCH_SHARE));
  let cut = 0;
  let widest = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < Math.min(searchable, n) - 1; i++) {
    const gap = (sortedDesc[i] ?? 0) - (sortedDesc[i + 1] ?? 0);
    if (gap > widest) {
      widest = gap;
      cut = i;
    }
  }
  return Math.min(n, cut + 1 + Math.max(0, buffer));
}
