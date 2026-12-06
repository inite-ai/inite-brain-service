import type { SearchHit } from '../search/search.service';
import type { RetrievalProfile } from '../search/retrieval-profile';
import type { MetricsService } from '../metrics/metrics.service';
import type { AbstainPath } from '../metrics/synthesize-outcome';
import type { SynthesisGuardrails } from './dto/synthesize.dto';
import {
  buildDecisionLog,
  type AbstainDecisionLogEntry,
  type DecisionLogEntry,
} from './decision-log';
import { assessMemoryCoverage, NOT_IN_MEMORY_ANSWER } from './abstention';
import { attachDecisionLog } from './synthesize.helpers';
import { modelUnavailableResult } from './model-unavailable';
import type { Citation } from './fact-index';
import type {
  EvidenceCitation,
  GeneratorOutput,
  SynthesisReason,
  SynthesizeResult,
} from './synthesize.types';

/**
 * Verdict → response shaping, split out of synthesize.service.ts (the
 * V10.5 audit pass — file budget headroom before the V11 features).
 * Three pure-ish functions (metrics/logger arrive as deps): the
 * verifier-decision matrix, the two no-verifier exits, and the V9 §4
 * pre-generation coverage floor. The orchestrator keeps thin adapters
 * so its call sites (and the spec bindings) stay unchanged.
 */

export interface VerdictDeps {
  metrics?:
    | Pick<
        MetricsService,
        | 'countSynthesize'
        | 'countAbstainPath'
        | 'countPlausibilityDowngrade'
        | 'countCitationGuardAbstain'
        | 'countEvidenceCapability'
        | 'countUngroundedDowngrade'
      >
    | undefined;
  logger?: { debug(message: string): void } | undefined;
}

/**
 * Optics §4.2 pre-answer confidence gate
 * (docs/roadmap/fovea-optics-2026-08.md §4.2). When supplied to
 * `coverageAbstention`, the per-class CALIBRATED pre-answer confidence
 * REPLACES the static coverage floor: abstain when confidence < threshold.
 * The service supplies this ONLY when FOVEA_ADAPTIVE_ABSTAIN is on AND a
 * usable per-class PRE-ANSWER calibration model is loaded for the tenant —
 * absent, the static coverage floor runs, byte-identical to today.
 */
export interface AbstainAdaptiveGate {
  /** Calibrated pre-answer focus confidence in [0,1] for this query's class. */
  confidence: number;
  /** Abstain when confidence < threshold (a knob in (0,1]). */
  threshold: number;
}

/**
 * Verdict → response shape. Strict + non-supported → answer dropped
 * (fail-closed). Lenient surfaces the answer with a reason tag —
 * except under abstentionCalibration='verifier', where a non-supported
 * verdict (or a supported-but-not-answering judgment, V10 §5) IS the
 * coverage signal and returns the explicit decline. Supported is the
 * ok path.
 *
 * Verifier answer-integrity arm (default-off, resolved by the service and
 * passed in — this function stays pure): three orthogonal downgrades on the
 * supported serve-path, each byte-identical to today when its input is
 * absent/false.
 *  - Part A `plausibilityDowngrade` (FOVEA_PLAUSIBILITY_CHECK): the
 *    post-grounding plausibility judge flagged the CITED premise as
 *    implausible / out-of-context (belief distortion) — abstain instead of
 *    serving the grounded-but-false answer.
 *  - Part C `requireCitations` (FOVEA_REQUIRE_CITATIONS): a supported answer
 *    carrying ZERO citations (audit F2(b)) is abstained rather than served as
 *    an uncited "supported" answer. SCENE-arm evidence citations
 *    (RETRIEVAL_SCENE_LANE) deliberately do NOT count as citations here — a
 *    scene gist is a summary, not the record; see whollyUncited.
 *  - `evidenceCapabilityUnmet` (FOVEA_EVIDENCE_CAPABILITY, 0113): a cited
 *    fact's predicate REQUIRES non-text evidence and none is cited — the
 *    supported verdict rests on the wrong KIND of evidence; abstain under
 *    reason 'evidence_capability_unmet'.
 */
export function finalizeVerdict(
  deps: VerdictDeps,
  {
    verdict,
    questionAnswered,
    answer,
    citations,
    results,
    guardrails,
    decisionLog,
    abstention,
    plausibilityDowngrade,
    requireCitations,
    evidenceCapabilityUnmet,
    ungroundedOnlySupport,
    evidenceCitations,
    verifierUnavailable,
    abstainContext,
  }: {
    verdict: 'supported' | 'partial' | 'unsupported';
    questionAnswered?: boolean | undefined;
    answer: string;
    citations: Citation[];
    results: SynthesizeResult['results'];
    guardrails: SynthesisGuardrails;
    decisionLog?: DecisionLogEntry[] | undefined;
    abstention?: RetrievalProfile['abstentionCalibration'] | undefined;
    /** Part A: the plausibility judge downgraded this supported answer. */
    plausibilityDowngrade?: boolean | undefined;
    /** Part C: abstain a supported answer with zero citations. */
    requireCitations?: boolean | undefined;
    /**
     * Evidence-capability gate (FOVEA_EVIDENCE_CAPABILITY, 0113):
     * resolved by the service (resolveEvidenceCapability) — true when the
     * supported answer's cited facts REQUIRE a non-text evidence
     * capability and no cited evidence of that capability exists.
     * Absent/false ⇒ byte-identical (flag off resolves to {}).
     */
    evidenceCapabilityUnmet?: boolean | undefined;
    /**
     * Ungrounded-support gate (EVIDENCE_UNGROUNDED_SERVING_GATE, 0115):
     * resolved by the service (resolveUngroundedSupport) — true when the
     * supported answer's EVERY cited fact carries
     * groundingStatus='ungrounded'. Mixed or legacy support resolves
     * absent. Absent/false ⇒ byte-identical (flag off resolves to {}).
     */
    ungroundedOnlySupport?: boolean | undefined;
    /**
     * L3 evidence citations (FOVEA_L3_EPISODE_CITATIONS): episode-level
     * references for transcript-grounded claims, supplied ONLY by the L3
     * flip path (the primary serve passes nothing). The Part C guard
     * counts them as citations — an episode-cited answer serves — and the
     * supported ok-path spreads them onto the served result when
     * non-empty. Abstain/downgrade branches never carry them.
     */
    evidenceCitations?: EvidenceCitation[] | undefined;
    /**
     * #945: part of the audit could not run because the server's model
     * provider refused it (the decision-plane pass, a revise rewrite, the
     * zoom re-verify — resolved by the service from the audit's provider
     * scope). A non-supported verdict reached that way is not a judgment
     * on the memory: it exits `model_unavailable`. Absent/false ⇒
     * byte-identical to the matrix below.
     */
    verifierUnavailable?: boolean | undefined;
    /**
     * What the generator produced before the gates (abstain diagnostics
     * only: the metric label and the explain-mode abstain entry). Never
     * changes which branch runs. Absent ⇒ the entry carries the path alone.
     */
    abstainContext?: AbstainContext | undefined;
  },
): SynthesizeResult {
  if (verdict !== 'supported' && verifierUnavailable) {
    return modelUnavailableResult(deps.metrics, {
      stage: 'verifier',
      guardrails,
      answer,
      citations,
      results,
      decisionLog,
    });
  }
  if (verdict === 'supported') {
    return serveSupported(deps, {
      questionAnswered,
      answer,
      citations,
      results,
      guardrails,
      decisionLog,
      abstention,
      plausibilityDowngrade,
      requireCitations,
      evidenceCapabilityUnmet,
      ungroundedOnlySupport,
      evidenceCitations,
      abstainContext,
    });
  }
  // V9 §4 'verifier' abstention: the verifier's verdict IS the
  // coverage signal — an unsupported/partial answer means the memory
  // does not support what was asked, so a lenient caller gets the
  // explicit decline instead of ungrounded text. The V11 §2
  // 'minicheck' arm shares the gate — only the judge differs (local
  // NLI verdict mapped onto supported/unsupported upstream).
  if (guardrails === 'lenient' && (abstention === 'verifier' || abstention === 'minicheck')) {
    // A verdict the claim check forced (it removed every sentence, so
    // the answer arrives empty) is labelled apart from one the verifier
    // reached on its own — the two have different fixes.
    const forcedByClaimCheck = (abstainContext?.claimCheckRemoved ?? 0) > 0 && !answer.trim();
    return notInMemory(deps, {
      path: forcedByClaimCheck ? 'claim_check' : 'verifier_unsupported',
      verdict,
      results,
      decisionLog,
      abstainContext,
    });
  }
  const reason: SynthesisReason = verdict === 'partial' ? 'verifier_partial' : 'verifier_failed';
  deps.metrics?.countSynthesize(reason);
  if (guardrails === 'lenient') {
    return attachDecisionLog({ answer, reason, citations, results }, decisionLog);
  }
  // strict — fail closed.
  return attachDecisionLog({ answer: null, reason, citations: [], results }, decisionLog);
}

/**
 * The supported serve — the five sequential downgrades + the ok path,
 * extracted verbatim from finalizeVerdict (complexity budget; the fifth
 * Drift-1 branch pushed the single function over 25). Pure, same deps.
 */
function serveSupported(
  deps: VerdictDeps,
  {
    questionAnswered,
    answer,
    citations,
    results,
    guardrails,
    decisionLog,
    abstention,
    plausibilityDowngrade,
    requireCitations,
    evidenceCapabilityUnmet,
    ungroundedOnlySupport,
    evidenceCitations,
    abstainContext,
  }: {
    questionAnswered?: boolean | undefined;
    answer: string;
    citations: Citation[];
    results: SynthesizeResult['results'];
    guardrails: SynthesisGuardrails;
    decisionLog?: DecisionLogEntry[] | undefined;
    abstention?: RetrievalProfile['abstentionCalibration'] | undefined;
    plausibilityDowngrade?: boolean | undefined;
    requireCitations?: boolean | undefined;
    evidenceCapabilityUnmet?: boolean | undefined;
    ungroundedOnlySupport?: boolean | undefined;
    evidenceCitations?: EvidenceCitation[] | undefined;
    abstainContext?: AbstainContext | undefined;
  },
): SynthesizeResult {
  {
    const declined = { verdict: 'supported' as const, results, decisionLog, abstainContext };
    // V10 §5: supported-but-not-answering — the V9 abstention residual
    // (fabrications assembled from real facts pass the grounding
    // audit). Only the topic-coverage audit produces the judgment
    // (undefined otherwise), and only the lenient 'verifier'
    // abstention mode consumes it.
    if (guardrails === 'lenient' && abstention === 'verifier' && questionAnswered === false) {
      return notInMemory(deps, { ...declined, path: 'topic_uncovered' });
    }
    // Part A (FOVEA_PLAUSIBILITY_CHECK): grounding passed but the cited
    // premise is not trustworthy — abstain rather than serve the
    // belief-distorted answer. Absent/false ⇒ byte-identical.
    if (plausibilityDowngrade) {
      deps.metrics?.countPlausibilityDowngrade();
      return notInMemory(deps, { ...declined, path: 'plausibility' });
    }
    // Part C (FOVEA_REQUIRE_CITATIONS): a supported answer with zero
    // citations breaks the citation-bearing promise (audit F2(b)) — abstain
    // rather than serve an uncited "supported" answer. An L3 answer whose
    // transcript-grounded claims carry evidence citations
    // (FOVEA_L3_EPISODE_CITATIONS) IS cited — it serves. An answer cited
    // ONLY by scenes is NOT (whollyUncited — a gist is a summary, not the
    // record); its scene citations still ship for attribution. Off ⇒
    // byte-identical.
    if (requireCitations && whollyUncited(citations, evidenceCitations)) {
      deps.metrics?.countCitationGuardAbstain();
      return notInMemory(deps, { ...declined, path: 'citation_guard' });
    }
    // Evidence-capability gate (FOVEA_EVIDENCE_CAPABILITY, 0113) — the
    // FOURTH sequential downgrade on the supported serve: a cited fact's
    // predicate requires non-text evidence and none is cited, so the
    // "supported" verdict rests on the WRONG KIND of evidence — abstain,
    // fail-closed, under its own reason (the caller's remedy is "attach /
    // verify the picture", not "the memory doesn't know"). The synthesize
    // OUTCOME series keeps the stable 'low_coverage' tag (the Part A/C
    // idiom — no new outcome value); the dedicated capability series
    // carries the specific signal. Absent/false ⇒ byte-identical.
    if (evidenceCapabilityUnmet) {
      deps.metrics?.countSynthesize('low_coverage');
      deps.metrics?.countEvidenceCapability('downgraded');
      return attachDecisionLog(
        {
          answer: NOT_IN_MEMORY_ANSWER,
          reason: 'evidence_capability_unmet',
          citations: [],
          results,
        },
        decisionLog,
      );
    }
    // Ungrounded-support gate (EVIDENCE_UNGROUNDED_SERVING_GATE, 0115) —
    // the FIFTH sequential downgrade on the supported serve: EVERY cited
    // fact is an ungrounded claim (groundingStatus='ungrounded' — no
    // recorded observation behind it), so the "supported" verdict rests
    // entirely on unfounded memory — abstain, fail-closed, under its own
    // reason (the caller's remedy is "ground the claims", not "the
    // memory doesn't know"). The synthesize OUTCOME series keeps the
    // stable 'low_coverage' tag (the Part A/C idiom — no new outcome
    // value); the dedicated series carries the specific signal.
    // Absent/false ⇒ byte-identical.
    if (ungroundedOnlySupport) {
      deps.metrics?.countSynthesize('low_coverage');
      deps.metrics?.countUngroundedDowngrade();
      return attachDecisionLog(
        {
          answer: NOT_IN_MEMORY_ANSWER,
          reason: 'ungrounded_evidence',
          citations: [],
          results,
        },
        decisionLog,
      );
    }
    deps.metrics?.countSynthesize('ok');
    // Evidence citations ride ONLY the supported serve (spread when
    // non-empty); every abstain/downgrade shape above omits them.
    return attachDecisionLog(
      { answer, citations, results, ...evidenceField(evidenceCitations) },
      decisionLog,
    );
  }
}

/**
 * Part C predicate: zero fact citations AND zero QUALIFYING evidence
 * citations — the wholly-uncited state the require-citations guard
 * abstains.
 *
 * THE SCENE-ARM ASYMMETRY (RETRIEVAL_SCENE_LANE, deliberate and
 * conservative). Every other evidence arm points at THE RECORD: the
 * episode arm is a mechanically span-verified quote of a stored turn
 * (anchorQuote), the fragment arm is text derived from a registered
 * media observation, the belief arm is a supersede-chained proposition
 * whose statement the resolver copies verbatim from the rendered line.
 * The SCENE arm points at a scene GIST — a SUMMARY of a conversation
 * stretch, and an LLM-authored abstractive one wherever
 * SCENES_LLM_ENRICHMENT has run. An operator who turns on
 * FOVEA_REQUIRE_CITATIONS is buying "no uncited answers", and reading a
 * model's summary of a conversation as the citation that satisfies that
 * promise would quietly weaken it — an answer could pass the gate while
 * resting on nothing but a paraphrase.
 *
 * So a scene-arm citation is ATTRIBUTION, not grounding: it still ships
 * on the served answer (a scene id is unrollable — scene → member
 * turns → episodes — which is exactly what makes a scene-grounded claim
 * auditable), but it does NOT count here. An answer whose only support
 * is scenes abstains under require-citations, same as an uncited one.
 * The route to serving such an answer is a fact, a belief, a fragment
 * or an L3 episode span alongside it — i.e. evidence that names the
 * record.
 *
 * Byte-identical by construction when the lane is off: with no
 * scene-arm citations in the array the filter is the identity.
 */
function whollyUncited(
  citations: Citation[],
  evidenceCitations: EvidenceCitation[] | undefined,
): boolean {
  if (citations.length > 0) return false;
  return !(evidenceCitations ?? []).some((c) => c.sceneId === undefined);
}

/** The served-shape fragment: evidence citations spread only when
 *  non-empty (an empty/absent array emits NO field). */
function evidenceField(evidenceCitations: EvidenceCitation[] | undefined): {
  evidenceCitations?: EvidenceCitation[];
} {
  return evidenceCitations && evidenceCitations.length > 0 ? { evidenceCitations } : {};
}

/**
 * The two no-verifier exits. Sentinel "I don't know" path: the
 * generator was honest about empty grounding — no verify, no cite;
 * skipped in never-abstain mode. Never-abstain/off then return the
 * grounded best-effort answer directly — verifier skipped. Returns
 * null when the verifier should run.
 */
/** The generator's abstention sentinel — the exact string its prompt makes it return. */
const NO_GROUNDED_EVIDENCE = "I don't have grounded evidence for that.";

function isAbstention(answer: string): boolean {
  return answer.trim() === NO_GROUNDED_EVIDENCE;
}

/**
 * The search loop's round 2, unless it would lose an answer: a round 2
 * that abstains over round 1's evidence plus more does not replace the
 * answer round 1 gave (null = keep round 1). Measured on production —
 * "о чём просили напомнить?" answered in round 1, asked for one more
 * search, and round 2 returned the abstention sentinel in its place.
 */
export function refineKeepsAnswer<R extends { generated: GeneratorOutput }>(
  round1: GeneratorOutput,
  round2: R | null,
): R | null {
  if (round2 && isAbstention(round2.generated.answer) && !isAbstention(round1.answer)) return null;
  return round2;
}

export function unverifiedReturn(
  deps: VerdictDeps,
  {
    guardrails,
    generated,
    citations,
    results,
    decisionLog,
  }: {
    guardrails: SynthesisGuardrails;
    generated: GeneratorOutput;
    citations: Citation[];
    results: SearchHit[];
    decisionLog?: DecisionLogEntry[] | undefined;
  },
): SynthesizeResult | null {
  if (guardrails !== 'answer' && isAbstention(generated.answer)) {
    deps.metrics?.countSynthesize('no_grounded_evidence');
    return attachDecisionLog(
      {
        answer: generated.answer,
        reason: 'no_grounded_evidence',
        citations: [],
        results,
      },
      decisionLog,
    );
  }
  if (guardrails === 'off' || guardrails === 'answer') {
    deps.metrics?.countSynthesize('ok');
    return attachDecisionLog(
      {
        answer: generated.answer,
        citations,
        results,
        ...(generated.usage ? { tokenUsage: generated.usage } : {}),
      },
      decisionLog,
    );
  }
  return null;
}

/**
 * V9 §4 memory-coverage abstention: in the modes where abstention is
 * permitted (strict/lenient — 'answer' is a caller-level never-abstain
 * contract), the evidence must clear the coverage floor before we
 * spend a generator call. Returns null when generation should proceed.
 *
 * Optics §4.2: the eligibility sub-condition is the ONE thing the adaptive
 * gate swaps. With an `adaptive` gate present, the abstain condition becomes
 * "calibrated pre-answer confidence < threshold"; without one, it stays the
 * static "coverage below floor". The swap is confined to that sub-condition
 * — the `abstentionCalibration !== 'coverage'` early return, the guardrails
 * strict/lenient gate, and the abstain-response shape are all unconditional
 * and shared, so flag-off / no-model is byte-identical to the pre-Optics
 * decision. Adaptive abstention only applies where coverage-abstention is
 * already the configured mode; a tenant with abstention off is untouched.
 */
export function coverageAbstention(
  deps: VerdictDeps,
  {
    profile,
    guardrails,
    results,
    explain,
    adaptive,
  }: {
    profile: RetrievalProfile;
    guardrails: SynthesisGuardrails;
    results: SearchHit[];
    explain: boolean;
    adaptive?: AbstainAdaptiveGate | undefined;
  },
): SynthesizeResult | null {
  if (profile.abstentionCalibration !== 'coverage') return null;
  if (guardrails !== 'strict' && guardrails !== 'lenient') return null;
  const coverage = assessMemoryCoverage(results, {
    minTopScore: profile.abstentionMinTopScore,
    minEvidence: profile.abstentionMinEvidence,
  });
  // The eligibility swap: adaptive present → confidence < threshold; absent
  // → the static coverage floor (identical to today).
  const shouldAbstain = adaptive ? adaptive.confidence < adaptive.threshold : !coverage.covered;
  if (!shouldAbstain) return null;
  deps.logger?.debug(
    adaptive
      ? `adaptive coverage abstained (conf=${adaptive.confidence.toFixed(3)} < ` +
          `thr=${adaptive.threshold.toFixed(3)})`
      : `coverage floor abstained (top=${coverage.topScore.toFixed(3)}, ` +
          `facts=${coverage.factCount})`,
  );
  // The abstain OUTCOME series is unchanged (kept firing on every abstain);
  // the NEW path counter records which sub-condition decided.
  return notInMemory(deps, {
    path: adaptive ? 'adaptive' : 'static',
    results,
    decisionLog: explain ? buildDecisionLog(results, new Set()) : undefined,
  });
}

/** What the generator produced before the gates — the abstain entry's evidence. */
export interface AbstainContext {
  /** The generator's answer before the claim check edited it. */
  generatorAnswer: string;
  /** Citations that answer resolved to before the claim check. */
  generatorCitations: number;
  /** Sentences the claim check removed (0 when it removed none or did not run). */
  claimCheckRemoved: number;
}

/**
 * The one "not in my memory" decline every low_coverage branch returns.
 * The outcome series keeps its stable 'low_coverage' tag; the path series
 * names the gate. In explain mode (decisionLog present) a trailing abstain
 * entry carries the path and the withheld answer; without explain the
 * response is the same bytes as before the path existed.
 */
function notInMemory(
  deps: VerdictDeps,
  args: {
    path: AbstainPath;
    results: SynthesizeResult['results'];
    decisionLog: DecisionLogEntry[] | undefined;
    verdict?: AbstainDecisionLogEntry['verdict'];
    abstainContext?: AbstainContext | undefined;
  },
): SynthesizeResult {
  deps.metrics?.countSynthesize('low_coverage');
  deps.metrics?.countAbstainPath(args.path);
  return attachDecisionLog(
    {
      answer: NOT_IN_MEMORY_ANSWER,
      reason: 'low_coverage',
      citations: [],
      results: args.results,
    },
    args.decisionLog && [...args.decisionLog, abstainEntry(args)],
  );
}

function abstainEntry(args: {
  path: AbstainPath;
  verdict?: AbstainDecisionLogEntry['verdict'];
  abstainContext?: AbstainContext | undefined;
}): AbstainDecisionLogEntry {
  const ctx = args.abstainContext;
  return {
    kind: 'abstain',
    abstainPath: args.path,
    ...(args.verdict ? { verdict: args.verdict } : {}),
    ...(ctx
      ? {
          generatorAnswer: ctx.generatorAnswer,
          generatorCitations: ctx.generatorCitations,
          claimCheckRemoved: ctx.claimCheckRemoved,
        }
      : {}),
  };
}
