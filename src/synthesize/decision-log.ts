/**
 * DecisionLog — per-fact reasoning trace returned alongside a synthesized
 * answer. The shape follows the W3C PROV-O / OpenTelemetry GenAI
 * convention: each entry attributes a retrieved fact to the activity
 * that surfaced it (`provActivity`), exposes the multiplicative score
 * components that placed it (`scoreBreakdown`), and records whether the
 * synthesizer cited it (`picked`) plus a brief rejection reason if not.
 *
 * Pure module — no DI, no IO, no logger. The synthesize service calls
 * `buildDecisionLog()` after the generator emits its citations and
 * before returning the response.
 *
 * Phase 1 scope:
 *  - per-fact scoring breakdown (fusedScore × decay × confidence)
 *  - retrieval-stage provenance (vector | lexical | graph_seed | graph_neighbour
 *    | edge_expansion | ppr)
 *  - cited vs not-cited classification with deterministic rejection
 *    reason (no LLM judge — see PROV-AGENT 2025 / Attributing Response
 *    to Context arXiv:2505.16415: post-hoc LLM judgements are unfaithful)
 *
 * Phase 2 will extend this with `conflictExplanation` when a fact was
 * superseded; Phase 3 with `calibratedConfidence` and conformal
 * p-values. The shape stays additive — existing fields never change
 * meaning between phases.
 */

import type { SearchHit } from '../search/search.types';
import type { ScoreBreakdown } from '../search/internals/types';
import type { AbstainPath } from '../metrics/synthesize-outcome';

type DecisionRejectReason = 'low_score' | 'not_relevant_to_query' | 'duplicate_predicate';

/**
 * One entry of the explain-mode log: a per-fact trace, or — on a
 * `low_coverage` decline only — one trailing abstain entry naming the gate
 * that declined. Consumers tell them apart by `kind === 'abstain'`; fact
 * entries carry no `kind` (unchanged since Phase 1).
 */
export type DecisionLogEntry = FactDecisionLogEntry | AbstainDecisionLogEntry;

/**
 * Why a synthesize answered "I don't have that in my memory." Several
 * gates share that wire reason (`low_coverage`), and nothing in the
 * response said which one fired — the nightly quality eval failed on
 * declines over retrieved, on-point facts and could not tell a citation
 * guard from a verifier verdict (2026-12). Explain mode only (the log is
 * absent otherwise), so a normal response is byte-identical.
 */
export interface AbstainDecisionLogEntry {
  kind: 'abstain';
  /** The gate; same value as the `path` label of brain_abstain_path_total. */
  abstainPath: AbstainPath;
  /** The verifier's verdict on the answer the gate withheld (absent before generation). */
  verdict?: 'supported' | 'partial' | 'unsupported' | undefined;
  /**
   * The generator's answer the gate withheld, before the claim check edited
   * it (absent before generation). The caller's own memory, in the caller's
   * own explain response — never logged.
   */
  generatorAnswer?: string | undefined;
  /** Fact/edge citations the generator's answer resolved to before the gates. */
  generatorCitations?: number | undefined;
  /** Sentences the claim check (claim-check.ts) removed from that answer. */
  claimCheckRemoved?: number | undefined;
}

export interface FactDecisionLogEntry {
  factId: string;
  entityId: string;
  canonicalName: string;
  predicate: string;
  object: string;
  /** True iff the synthesizer's generator emitted [fid:...] for this fact. */
  picked: boolean;
  /** Populated only when `picked === false`. Deterministic, template-derived. */
  rejectReason?: DecisionRejectReason | undefined;
  /** All multiplicative score components that placed the fact. */
  scoreBreakdown: ScoreBreakdown;
}

/**
 * Build the DecisionLog from the retrieved set and the generator's
 * cited factId list.
 *
 *   - `picked = citedFactIds.has(factId)`
 *   - `rejectReason` is derived from scoreBreakdown semantics:
 *       * finalScore < lowScoreThreshold              → low_score
 *       * else                                        → not_relevant_to_query
 *
 * The threshold is config-injected so future calibration changes don't
 * silently shift rejection labels. Default 0.1 — chosen so that hits
 * scaled by decay/confidence don't get tagged "low_score" purely
 * because of long-tail recency.
 */
export interface BuildDecisionLogOptions {
  /** finalScore below this threshold → reject reason = 'low_score'. */
  lowScoreThreshold?: number;
}

export function buildDecisionLog(
  hits: SearchHit[],
  citedFactIds: ReadonlySet<string>,
  opts: BuildDecisionLogOptions = {},
): FactDecisionLogEntry[] {
  const lowScoreThreshold = opts.lowScoreThreshold ?? 0.1;
  const entries: FactDecisionLogEntry[] = [];
  const seenPredicatesByEntity = new Map<string, Set<string>>();

  for (const hit of hits) {
    let predicateSet = seenPredicatesByEntity.get(hit.entityId);
    if (!predicateSet) {
      predicateSet = new Set();
      seenPredicatesByEntity.set(hit.entityId, predicateSet);
    }

    for (const f of hit.facts) {
      const breakdown =
        f.breakdown ??
        ({
          fusedScore: f.score,
          confidence: f.confidence,
          decay: 1,
          finalScore: f.score,
          stages: [],
        } as ScoreBreakdown);
      const picked = citedFactIds.has(f.factId);
      const duplicatePredicate = predicateSet.has(f.predicate);
      predicateSet.add(f.predicate);

      const rejectReason: DecisionRejectReason | undefined = picked
        ? undefined
        : duplicatePredicate
          ? 'duplicate_predicate'
          : breakdown.finalScore < lowScoreThreshold
            ? 'low_score'
            : 'not_relevant_to_query';

      entries.push({
        factId: f.factId,
        entityId: hit.entityId,
        canonicalName: hit.canonicalName,
        predicate: f.predicate,
        object: f.object,
        picked,
        rejectReason,
        scoreBreakdown: breakdown,
      });
    }
  }

  // Stable ordering: picked first (in finalScore-desc), then rejected
  // (also finalScore-desc). The caller renders this top-down.
  return entries.sort((a, b) => {
    if (a.picked !== b.picked) return a.picked ? -1 : 1;
    return b.scoreBreakdown.finalScore - a.scoreBreakdown.finalScore;
  });
}
