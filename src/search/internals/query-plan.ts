import type { QueryTimeRange } from './scoring';
import { MAX_FACETS } from './query-structure';

/**
 * A question's plan, supplied by the caller (#1098): the separate things
 * it asks about, the period it names (already resolved against the time
 * it is asked at), and what it is about once the time words are taken
 * out. In harness mode the calling agent IS the model, so it plans the
 * question itself and the read path needs no regex to guess — in any
 * language, for any phrasing ("a fortnight back", "since Easter", "the
 * trip before the wedding"). Without a plan the read path falls back to
 * the English parsers (query-structure.ts, relative-period.ts).
 */
export interface QueryPlan {
  /** The question once per thing it asks about (≥2 to decompose). */
  facets?: string[] | undefined;
  /** ISO-8601 bounds of the period the question names, or none. */
  period?: { from: string; to: string } | null | undefined;
  /** The question without the words that name its period. */
  subject?: string | undefined;
}

/** The plan's usable parts; a malformed part is dropped, never guessed. */
export interface ParsedQueryPlan {
  facets: string[];
  period: QueryTimeRange | null;
  subject: string | null;
}

const MAX_FACET_CHARS = 500;

/**
 * Validate a caller's plan: facets trimmed, deduplicated, bounded by
 * MAX_FACETS and length; a period only when both bounds parse and
 * `from < to`; a non-empty subject. Anything else contributes nothing.
 */
export function parseQueryPlan(raw: unknown): ParsedQueryPlan | null {
  if (!raw || typeof raw !== 'object') return null;
  const plan = raw as QueryPlan;
  const facets = Array.isArray(plan.facets)
    ? [
        ...new Set(
          plan.facets
            .filter((f): f is string => typeof f === 'string')
            .map((f) => f.trim().slice(0, MAX_FACET_CHARS))
            .filter(Boolean),
        ),
      ].slice(0, MAX_FACETS)
    : [];
  let period: QueryTimeRange | null = null;
  if (plan.period && typeof plan.period === 'object') {
    const fromMs = Date.parse(String(plan.period.from));
    const toMs = Date.parse(String(plan.period.to));
    if (Number.isFinite(fromMs) && Number.isFinite(toMs) && fromMs < toMs) {
      period = { fromMs, toMs };
    }
  }
  const subject =
    typeof plan.subject === 'string' && plan.subject.trim()
      ? plan.subject.trim().slice(0, MAX_FACET_CHARS)
      : null;
  if (facets.length === 0 && !period && !subject) return null;
  return { facets, period, subject };
}

/**
 * The facet inputs a plan gives (facetPlanOf): its facets, and its
 * period with the question's subject as the period pass's query.
 */
export function facetsFromPlan(
  plan: ParsedQueryPlan,
  query: string,
): { conjuncts: string[]; period: { window: QueryTimeRange; query: string } | null } {
  return {
    conjuncts: plan.facets,
    period: plan.period ? { window: plan.period, query: plan.subject ?? query } : null,
  };
}
