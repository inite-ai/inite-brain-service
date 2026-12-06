/**
 * The `outcome` label of `brain_synthesize_total` — terminal exits plus the
 * intermediate markers (`generator_truncated`, `search_loop_refined`,
 * `revised`) that ride beside them. Split out of metrics.service.ts (file
 * budget). src/mri/economics.ts lists the terminal subset.
 */
export type SynthesizeOutcome =
  | 'ok'
  | 'no_results'
  | 'no_grounded_evidence'
  // V9 §4: the memory-coverage abstention floor fired.
  | 'low_coverage'
  | 'verifier_partial'
  | 'verifier_failed'
  | 'generator_error'
  | 'harness_mode'
  | 'model_budget'
  // The generator hit the token cap and the partial answer was
  // salvaged (audit W5 #24) — distinct from generator_error, which
  // means we returned nothing at all.
  | 'generator_truncated'
  // V13 constrained search loop: the one refine round ran (the
  // final outcome is still counted separately by the exits above).
  | 'search_loop_refined'
  // The revision round ran on a partial verdict (revise-round.ts);
  // the final outcome is still counted by the exits above.
  | 'revised'
  | 'verifier_error'
  // #945: the provider refused the generator or the verifier.
  | 'model_unavailable';

/**
 * The `path` label of `brain_abstain_path_total`: which gate turned a
 * synthesize into the "not in my memory" decline (reason `low_coverage`).
 * Several gates share that one wire reason, and a nightly that saw only
 * `low_coverage` could not tell a pre-generation coverage floor from a
 * post-generation citation guard (quality-eval flake, 2026-12).
 *   static / adaptive    — the pre-generation coverage floor (Optics §4.2)
 *   verifier_unsupported — lenient 'verifier'/'minicheck' abstention after a
 *                          partial/unsupported verifier verdict
 *   claim_check          — the same branch, but the verdict was forced to
 *                          unsupported because the claim check removed every
 *                          sentence of the answer
 *   topic_uncovered      — supported, but the topic-coverage audit judged the
 *                          question unanswered (V10 §5)
 *   plausibility         — the FOVEA_PLAUSIBILITY_CHECK downgrade
 *   citation_guard       — FOVEA_REQUIRE_CITATIONS: supported, zero citations
 */
export type AbstainPath =
  | 'static'
  | 'adaptive'
  | 'verifier_unsupported'
  | 'claim_check'
  | 'topic_uncovered'
  | 'plausibility'
  | 'citation_guard';
