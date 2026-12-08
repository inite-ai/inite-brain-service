import type { QueryTimeRange } from './scoring';
import type { EntityBucket, FusedRow, ScoredRow } from './types';

/**
 * Facet coverage — the pipeline side of query-structure.ts's facets.
 *
 * A conjunctive question ("people reached by my Facebook ad campaign and
 * Instagram influencer collaboration") is retrieved once more per facet
 * and the rows each pass brings are unioned into the candidate pool
 * (multi-query retrieval). That alone does not get the second facet's
 * fact to the reader: every later cut ranks against the WHOLE question,
 * which leans on the first facet. Measured on the LongMemEval-S tenant
 * 60036106 (harness stand, 2026-12-06): the influencer fact was not
 * among the 48 facts the whole question kept, while its own facet's pass
 * ranked it first (fused 0.81, next 0.78).
 *
 * So each facet's best fact — the top of its own pass that survived the
 * row filter — is named on its breakdown (`breakdown.facet`) and carried
 * through the cuts by that name: the fact cross-encoder does not re-judge
 * it against the whole question (it was chosen against its facet), the
 * fact-centric budget keeps it, the focus view shows it. "Every facet
 * named gets its best fact" — what a sum or a difference over two facts
 * needs, at the cost of one retrieval pass per facet and no model call.
 */
export interface FacetPlan {
  /** The question once per facet (queryFacets). */
  queries: string[];
  /** Per facet, its own pass's row ids, best first. */
  rankings: string[][];
  /**
   * Per facet, the period its pass draws candidates from, or null for no
   * restriction. The period facet (relative-period.ts) is the whole
   * question again, its candidates only the facts that hold from inside
   * the period it names: "what did I buy four weeks ago" ranks what was
   * said four weeks ago, not what is closest to "buy" in all of memory.
   */
  windows: Array<QueryTimeRange | null>;
}

export function emptyFacetPlan(queries: string[]): FacetPlan {
  return { queries, rankings: queries.map(() => []), windows: queries.map(() => null) };
}

/**
 * The question's facets as one plan: its conjunct facets (two or more,
 * else none) and, when it names a period relative to when it is asked,
 * the period facet. Null when there is neither.
 */
export function facetPlanOf({
  conjuncts,
  period,
}: {
  conjuncts: string[];
  /** The period's window and the question without the words naming it. */
  period: { window: QueryTimeRange; query: string } | null;
}): FacetPlan | undefined {
  const plan = emptyFacetPlan(conjuncts.length >= 2 ? conjuncts : []);
  if (period) {
    plan.queries.push(period.query);
    plan.rankings.push([]);
    plan.windows.push(period.window);
  }
  return plan.queries.length > 0 ? plan : undefined;
}

/** The pass's filter: the base filter, narrowed to the facet's period when it has one. */
export function facetWhere(
  baseWhere: { sql: string; params: Record<string, unknown> },
  window: QueryTimeRange | null | undefined,
): { sql: string; params: Record<string, unknown> } {
  if (!window) return baseWhere;
  return {
    sql: `${baseWhere.sql}\n        AND validFrom >= $facetFrom AND validFrom < $facetTo`,
    params: {
      ...baseWhere.params,
      facetFrom: new Date(window.fromMs),
      facetTo: new Date(window.toMs),
    },
  };
}

/**
 * Union one facet pass into the pool: new rows are appended (as the
 * entity-expansion pass does), a row the pool already holds keeps its
 * object (so the mark set on it later reaches the row that is scored)
 * with the better of its two fused scores — CombMAX, the multi-query
 * fusion that lets a fact answer the facet it serves. Without it the
 * influencer fact, which the whole question had pooled at the bottom,
 * kept that score even though its facet ranked it first. The pass's
 * ranking is recorded for its facet. Returns how many rows were new.
 */
export function mergeFacetPass(
  fused: FusedRow[],
  plan: FacetPlan,
  { facet, rows: pass }: { facet: number; rows: FusedRow[] },
): number {
  const pooled = new Map(fused.map((r) => [String(r.id), r] as const));
  let added = 0;
  for (const r of pass) {
    const id = String(r.id);
    const held = pooled.get(id);
    if (held) {
      held.fusedScore = Math.max(held.fusedScore, r.fusedScore);
      continue;
    }
    fused.push(r);
    pooled.set(id, r);
    added += 1;
  }
  plan.rankings[facet] = [...pass]
    .sort((a, b) => b.fusedScore - a.fusedScore)
    .map((r) => String(r.id));
  return added;
}

/**
 * Name each facet's best fact on its breakdown: the first row of the
 * facet's own ranking still in the buckets (the row filter may have
 * removed its top) and not taken by an earlier facet. Returns the facet
 * each marked row answers, by id.
 */
export function markFacetBest(
  buckets: Iterable<EntityBucket>,
  plan: FacetPlan,
): Map<string, string> {
  const byId = new Map<string, ScoredRow>();
  for (const b of buckets) for (const f of b.facts) byId.set(String(f.row.id), f);
  const marked = new Map<string, string>();
  plan.queries.forEach((query, facet) => {
    // A row an earlier facet already took is passed over: each facet
    // gets a fact of its own.
    const best = (plan.rankings[facet] ?? []).find((id) => byId.has(id) && !marked.has(id));
    const row = best === undefined ? undefined : byId.get(best);
    if (!row || best === undefined) return;
    row.breakdown.facet = query;
    marked.set(best, query);
  });
  return marked;
}

/** Whether a scored row is a facet's best fact (markFacetBest). */
export function isFacetBest(row: ScoredRow): boolean {
  return row.breakdown.facet !== undefined;
}

/**
 * The period facet's pass ranks its window by meaning alone. Within a few
 * days of memory the lexical leg scores the question's leftover function
 * words: on 6e984302 the window's top three were "tell the assistant
 * what…", "how long to bake…" and "Step 4: define design principles
 * answering what, why, and how" (fused ~0.6), and the three sculpting
 * tools sat below 0.25; dense-only put a sculpting tool first. A caller
 * that asked for lexical search keeps it.
 */
export function periodPassMode<M extends string>(
  mode: M,
  window: QueryTimeRange | null | undefined,
): M | 'vector' {
  return window && mode !== 'lexical' ? 'vector' : mode;
}
