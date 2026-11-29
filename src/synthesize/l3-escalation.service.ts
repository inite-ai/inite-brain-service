import { Injectable, Logger, Optional } from '@nestjs/common';
import type OpenAI from 'openai';
import { StringRecordId } from 'surrealdb';
import { SurrealService } from '../db/surreal.service';
import { chatCallParams } from '../ai/openai-client';
import { withGenAiCall } from '../common/gen-ai-observability';
import { getAbortSignal } from '../common/request-context';
import { traceArtifact } from '../common/debug-trace';
import { MetricsService } from '../metrics/metrics.service';
import { EpisodeReadStoreService, type EpisodeDb } from '../episodes/episode-read-store.service';
import type { SearchHit } from '../search/search.service';
import type { RetrievalProfile, LaneId } from '../search/retrieval-profile';
import { parseQueryTimeRange } from '../search/internals/time-range';
import type { SynthesizeDto } from './dto/synthesize.dto';
import { attentionHintsEnabled, l3EpisodeCitationsEnabled } from '../common/fovea-flags';
import { MemoryModelReaderService } from '../ai/memory-model-reader.service';
import {
  resolveAttentionHintBoost,
  type AttentionHintBoost,
  type AttentionHintSource,
} from './attention-hints';
import { runVerifier, type VerifierOutput } from './verifier';
import { DecisionService } from '../ai/decisions/decision.service';
import type { ReasoningEffort } from '../ai/openai-client';
import { resolveCitations, expandCitationHandles } from './synthesize.helpers';
import type { Citation } from './fact-index';
import type { EvidenceCitation, GeneratorOutput } from './synthesize.types';
import { episodeRef, resolveEpisodeCitations, type CitableTurn } from './l3-citations';
import { SegmentLaneService } from './segment-lane.service';
import { askerGeneratorLine, type Asker } from './asker';
import {
  l3TriggerDecision,
  l3Covered,
  verifierPasses,
  rankL3Sessions,
  adaptiveL3SessionCount,
  estimateTokens,
  mergeAnchorSources,
  momentCenters,
  selectWindowCenters,
  type L3AnchorCenter,
  type L3SessionAnchor,
  type L3AdaptiveGate,
  type L3AnchorSource,
  type L3TriggerReason,
  selectL3Sessions,
} from './l3-escalation';
import {
  buildFocusSignal,
  calibratedConfidence,
  queryClassOf,
  type FocusSignal,
  type PerClassCalibration,
} from './focus-signal';
import { buildLexMatchLeg } from '../search/internals/lex-leg';
import { stemLangOf } from '../search/internals/stem-lang';
import { resolveDateContext } from './evidence-union';

/**
 * G2 L3 escalation lane (docs/roadmap/sota-gap-build-2026-08.md).
 *
 * The two escalation signals the literature validates hardest —
 * per-citation support verdicts (our judge-verifier) and answerability
 * self-assessment — already live in the stack and today terminate in
 * abstain/re-search. This service wires them UP one layer: on a
 * verifier-fail with an anchoring session, it lifts the top full raw
 * conversation transcripts (the context the extractor summarised away),
 * runs ONE large-context generation, re-runs the SAME verifier, and
 * returns the L3 answer only if the verdict flipped fail→pass.
 *
 * Loop-proof by construction: a monotone single-shot ladder (the
 * `escalated` guard in l3TriggerDecision, each tier entered at most
 * once) and an anchor requirement (no session named → abstain, never
 * burn a full-context call on empty memory). When the retrieved facts
 * name no session, the flag-gated auxiliary anchor sources (direct
 * BM25 / segment / temporal — resolveAuxiliaryAnchors) may still name
 * one; with them off (the default) the anchor requirement reads
 * exactly as before. Bounded by
 * profile.l3MaxSessions and profile.l3TokenCap — over budget it
 * degrades to widened L2 raw-turn windows rather than truncating a
 * session mid-way. Every failure path returns null: the lane can only
 * ADD a flipped answer, never lose the normal abstention.
 */

/** Session sections + whether the budget forced the L2 degrade. */
interface L3Context {
  transcriptLines: string[];
  degraded: boolean;
  /**
   * episodeId → rendered-turn info for the evidence-citation resolver.
   * Populated ONLY when FOVEA_L3_EPISODE_CITATIONS is on; contains
   * EXACTLY the turns rendered into transcriptLines — the fence set of
   * resolveEpisodeCitations (only readable, rendered turns are citable).
   */
  turnsById: Map<string, CitableTurn>;
}

/** What assembleContext reads and renders for one escalation. */
interface L3AssembleArgs {
  sessionIds: string[];
  /** Every anchor source's window centers; narrowed to the selected
   *  sessions here (selectWindowCenters). */
  centers: L3AnchorCenter[];
  includePii: boolean;
  userId?: string | undefined;
  /** FOVEA_L3_EPISODE_CITATIONS: render [episode:...] turn headers
   *  and collect the citable-turn map. */
  episodeCitations: boolean;
}

/** Minimal turn shape shared by conversationTurns and windowAround rows. */
interface L3Turn {
  id?: unknown;
  /** Present on windowAround rows (the degrade path); the full-session
   *  path carries the conversation on the session wrapper instead. */
  conversationId?: string;
  speaker?: string;
  text: string;
  occurredAt: Date | string;
}

/** The PII/user read fences threaded through every L3 episode read. */
interface L3Fences {
  includePii: boolean;
  userId?: string | undefined;
}

/** What every anchor source hands back: the ranking anchors AND the
 *  window centers the over-budget degrade path widens on. */
interface L3AnchorProbe {
  anchors: L3SessionAnchor[];
  centers: L3AnchorCenter[];
}

export interface L3EscalateInput {
  openai: OpenAI;
  model: string;
  companyId: string;
  dto: SynthesizeDto;
  callerScopes: string[];
  profile: RetrievalProfile;
  lane: LaneId | null;
  /** The fact-grounded answer's verifier verdict (the fail signal). */
  verdict: VerifierOutput;
  /** Whether the one search-loop refine round already ran this request. */
  refineAttempted: boolean;
  /** Monotone guard — a tier already escalated (normally false here). */
  escalated: boolean;
  results: SearchHit[];
  factIndex: Map<string, Citation>;
  /** The fact lines the verifier already saw (evidence parity). */
  factLines: string[];
  answerLang: string | null;
  dateMathLines?: string[] | undefined;
  /** Who is asking (asker.ts) — the same asker the primary round read. */
  asker?: Asker | undefined;
  /**
   * Optics-2 (§4.1) adaptive gate inputs, supplied by synthesize.service
   * ONLY when FOVEA_ADAPTIVE_L3 is on AND a usable per-class calibration
   * model is loaded for the tenant. Absent ⇒ the static coverage-floor
   * path runs (byte-identical to pre-Optics-2 L3). `calibration` is the
   * loaded per-class map; `threshold` the escalate cutoff on calibrated
   * confidence.
   */
  adaptiveL3?: { calibration: PerClassCalibration; threshold: number } | undefined;
  /**
   * 0119 decision-context capture: invoked EXACTLY ONCE per escalate()
   * evaluation with the trigger outcome + the adaptive-gate numbers (an
   * optional CALLBACK, deliberately not a 5th constructor dep and not an
   * env read — this engine dir takes resolved config only, S5.2; the
   * synthesize orchestrator owns the MemoryDecisionService injection and
   * builds the callback only when capture is on). Absent ⇒ byte-identical
   * evaluation. The existing l3_adaptive traceArtifact stays AS WELL —
   * debug ring and durable telemetry serve different consumers.
   */
  onDecision?: ((draft: L3DecisionDraft) => void) | undefined;
}

/**
 * What one escalate() evaluation decided — the material the synthesize
 * orchestrator maps onto a memory_decision row (kind 'l3_escalation').
 * Mapping contract: `reason` → chosenAction ('escalate' on 'fire', else
 * 'skip:<reason>'); `adaptive` → actionScore/policyVersion/observedState
 * signal numbers; `maxSessions` → observedState.candidateCount —
 * candidateCount is semantically the RANKED-SESSION BUDGET at this seam
 * (present only when the ladder fired).
 */
export interface L3DecisionDraft {
  /** The l3TriggerDecision result ('fire' | skip_*). */
  reason: L3TriggerReason;
  /** Adaptive-gate numbers when a usable model gated the trigger. */
  adaptive?:
    | {
        confidence: number;
        threshold: number;
        queryClass: string;
        topScore: number;
        coverageScore: number;
        retrievalGap: number;
      }
    | undefined;
  /** Ranked-session budget of the fired escalation (adaptive-scaled or
   *  the static profile cap). Absent when the ladder did not fire. */
  maxSessions?: number | undefined;
  /** Whether the fired escalation flipped the verdict fail→pass.
   *  Absent when the ladder did not fire. */
  flipped?: boolean | undefined;
}

/** A flipped L3 answer to finalise; null = fall through to abstention. */
export interface L3EscalateResult {
  verdict: VerifierOutput;
  answer: string;
  citations: Citation[];
  /** Episode-level evidence citations for transcript-grounded claims
   *  (FOVEA_L3_EPISODE_CITATIONS); always [] when the flag is off. */
  evidenceCitations: EvidenceCitation[];
}

/**
 * The L3 system prompt, split around rule 2 so the evidence-citation flag
 * swaps ONLY the transcript-citation sentence: flag off concatenates to the
 * historical prompt byte-for-byte (pinned by the L3 e2e), flag on replaces
 * the exemption with the citedEpisodes instruction.
 */
const L3_SYSTEM_HEAD = `You are an answer synthesizer with access to FULL raw conversation transcripts.

The extracted facts did not ground an answer, so you are given the complete raw sessions the relevant facts came from. Read the transcripts as the primary evidence and answer the user's query.
1. Use ONLY information present in the provided transcripts and facts. Do NOT speculate or use outside knowledge.
2. When a fact supports a claim, inline the short handle its line opens with (e.g. "[f3]") EXACTLY as it appears and mirror it into citedFactIds. `;

/** Rule-2 tail, flag OFF: the historical transcript-citation exemption. */
const L3_RULE2_EXEMPT = `Claims taken from the raw transcript need no citation.`;

/** Rule-2 tail, flag ON: transcript-grounded claims cite their turn. */
const L3_RULE2_EPISODE_CITE = `When a claim comes from the raw transcript, cite the supporting turn: add {episodeId, quote} to citedEpisodes — episodeId EXACTLY as it appears in the turn's [episode:...] header, quote a SHORT verbatim excerpt of that turn. When a fact supports a claim, cite its handle as before.`;

const L3_SYSTEM_TAIL = `
3. If the transcripts do not answer the question, output the exact string "I don't have grounded evidence for that." with citedFactIds set to [].

Output strictly the JSON shape requested by the schema. No preamble, no chain-of-thought.`;

function l3SystemPrompt(episodeCitations: boolean): string {
  return (
    L3_SYSTEM_HEAD + (episodeCitations ? L3_RULE2_EPISODE_CITE : L3_RULE2_EXEMPT) + L3_SYSTEM_TAIL
  );
}

/** How much wider than the raw-window span the L2 degrade reaches when
 *  full sessions blow the token cap (still bounded, still fenced). */
const L3_DEGRADE_SPAN_MULT = 4;
/** Ceiling on episode ids resolved per escalation (bounds the IN set). */
const ANCHOR_EPISODE_CAP = 300;
/** Aux anchor source top-Ks (L3 anchor independence). Their sum stays
 *  far under ANCHOR_EPISODE_CAP, so aux window centers are bounded by
 *  construction. */
const L3_DIRECT_ANCHOR_TOPK = 20;
/** Unread turns the working-memory anchor source reads (their sessions are read in full). */
const L3_PENDING_TURNS_CAP = 8;
const L3_SEGMENT_ANCHOR_TOPK = 12;
const L3_TEMPORAL_ANCHOR_TOPK = 10;

@Injectable()
export class L3EscalationService {
  private readonly logger = new Logger(L3EscalationService.name);

  // eslint-disable-next-line max-params -- Nest DI constructor; each param is an injection token and cannot be folded into an options object without breaking DI
  constructor(
    private readonly surreal: SurrealService,
    private readonly episodes: EpisodeReadStoreService,
    @Optional() private readonly metrics?: MetricsService,
    @Optional() private readonly segments?: SegmentLaneService,
    @Optional() private readonly memoryModels?: MemoryModelReaderService,
    @Optional() private readonly decisionPlane?: DecisionService,
  ) {}

  /**
   * The escalation entry point, called at the pre-abstention seam. Runs
   * the trigger matrix, and on 'fire' selects/fetches sessions,
   * generates once and re-verifies. Returns a flipped answer or null
   * (every non-flip and every failure falls through to abstention).
   */
  async escalate(input: L3EscalateInput): Promise<L3EscalateResult | null> {
    const { profile } = input;
    // Optics-2 (§4.1): resolve the adaptive confidence gate when the
    // service was handed a usable model; undefined ⇒ the static path.
    const adaptive = this.resolveAdaptiveGate(input);
    const reason = l3TriggerDecision({
      l3Escalation: profile.l3Escalation,
      verdict: input.verdict.verdict,
      // An answer that does not give what was asked is unanswered whatever
      // the evidence holds: the generator missed it, or it is in the raw
      // text only — either way the raw text is the next place to read.
      questionAnswered:
        input.verdict.answerGiven === false ? false : input.verdict.questionAnswered,
      covered: l3Covered(input.results, {
        minTopScore: profile.abstentionMinTopScore,
        minEvidence: profile.abstentionMinEvidence,
      }),
      refineAttempted: input.refineAttempted,
      searchLoop: profile.searchLoop,
      escalated: input.escalated,
      adaptive,
    });
    // 0119 decision draft — completed along the evaluation (maxSessions/
    // flipped on the fire path) and emitted EXACTLY ONCE per evaluation.
    const draft: L3DecisionDraft = {
      reason,
      ...(adaptive
        ? {
            adaptive: {
              confidence: adaptive.confidence,
              threshold: adaptive.threshold,
              queryClass: adaptive.signal.queryClass,
              topScore: adaptive.signal.topScore,
              coverageScore: adaptive.signal.coverageScore,
              retrievalGap: adaptive.signal.retrievalGap,
            },
          }
        : {}),
    };
    if (reason !== 'fire') {
      this.emitDecision(input, draft);
      return null;
    }
    // Which sub-condition fired — the observability that tells the operator
    // whether the adaptive optic or the static floor is doing the gating.
    this.metrics?.countL3TriggerPath(adaptive ? 'adaptive' : 'static');
    try {
      const result = await this.runEscalation(input, adaptive, draft);
      draft.flipped = result !== null;
      return result;
    } catch (e) {
      // Fail-closed to abstention — the lane must never break synthesis.
      draft.flipped = false;
      this.logger.warn(
        `L3 escalation failed (companyId=${input.companyId}): ${(e as Error).message}`,
      );
      return null;
    } finally {
      this.emitDecision(input, draft);
    }
  }

  /** Invoke the optional decision callback, fail-open: telemetry must
   *  never break the escalation (or the abstention fall-through). */
  private emitDecision(input: L3EscalateInput, draft: L3DecisionDraft): void {
    if (!input.onDecision) return;
    try {
      input.onDecision(draft);
    } catch (e) {
      this.logger.warn(`L3 decision capture failed: ${(e as Error).message}`);
    }
  }

  /**
   * Optics-2 (§4.1) adaptive gate: build the focus signal from the same
   * per-fact scores + verdict the capture path uses, apply the loaded
   * per-class calibration, and return {confidence, threshold}. Returns
   * undefined when no model was supplied (adaptiveL3 absent) — the static
   * coverage path then runs. Also records the calibrated confidence on the
   * existing L3 ladder trace for observability, and carries the built
   * signal alongside the gate (extra property, structurally invisible to
   * the L3AdaptiveGate consumers) so the 0119 decision draft reuses the
   * SAME numbers instead of recomputing. Pure math over pure helpers
   * (buildFocusSignal / calibratedConfidence); no IO.
   */
  private resolveAdaptiveGate(
    input: L3EscalateInput,
  ): (L3AdaptiveGate & { signal: FocusSignal }) | undefined {
    const a = input.adaptiveL3;
    if (!a) return undefined;
    const factScores: number[] = [];
    for (const hit of input.results) {
      for (const f of hit.facts) factScores.push(f.score);
    }
    const signal = buildFocusSignal({
      queryClass: queryClassOf(input.lane),
      factScores,
      verifierVerdict: input.verdict.verdict,
    });
    const confidence = calibratedConfidence(a.calibration, signal);
    traceArtifact('synthesize.l3_adaptive', {
      queryClass: signal.queryClass,
      confidence,
      threshold: a.threshold,
      coverageScore: signal.coverageScore,
      topScore: signal.topScore,
      retrievalGap: signal.retrievalGap,
    });
    return { confidence, threshold: a.threshold, signal };
  }

  private async runEscalation(
    input: L3EscalateInput,
    adaptive: L3AdaptiveGate | undefined,
    draft: L3DecisionDraft,
  ): Promise<L3EscalateResult | null> {
    const { profile, dto } = input;
    const includePii = input.callerScopes.includes('brain:read_pii');
    const userId = dto.userId || undefined;
    const fences = { includePii, userId };
    // The sessions the answer may sit in come from two directions at
    // once: the facts retrieval served (their grounding turns) and the
    // question itself read against the raw turns (the aux probes). The
    // probes used to run only when no fact named a session — but a fact
    // naming a session is no sign it is the RIGHT one: the facts that
    // could not answer were retrieved by the same miss that makes the
    // escalation necessary, and on production writes replayed on a stand
    // 8 of 11 escalations read only the sessions those facts pointed at
    // and did not find the answer the raw text held. A session both
    // directions name ranks first (rankL3Sessions counts hits).
    const [fact, aux, pending] = await Promise.all([
      this.resolveAnchors(input, fences),
      this.resolveAuxiliaryAnchors(input, fences),
      this.pendingAnchors(input, fences),
    ]);
    const sources: L3AnchorSource[] = [
      ...(fact.anchors.length > 0 ? [{ source: 'fact' as const, anchors: fact.anchors }] : []),
      ...aux.sources,
      ...(pending.anchors.length > 0
        ? [{ source: 'pending' as const, anchors: pending.anchors }]
        : []),
    ];
    const centers = [...fact.centers, ...aux.centers, ...pending.centers];
    // Attention hints (FOVEA_ATTENTION_HINTS) boost fact anchors by their
    // predicate; aux anchors carry none, so a hint cannot move them. The
    // memory-model reader is consulted only when a fact anchored.
    const hintBoost = fact.anchors.length > 0 ? await this.resolveAttentionBoost(input) : null;
    const anchors = mergeAnchorSources(sources, hintBoost);
    if (anchors.length === 0) {
      this.metrics?.countL3Escalation('skipped_no_anchor');
      return null;
    }
    this.metrics?.countL3Escalation('fired');

    const window = input.lane === 'temporal' ? parseQueryTimeRange(dto.query) : null;
    // Optics-2 (§4.1) depth scaling: on the adaptive path #sessions scales
    // with the confidence deficit, BOUNDED by the static l3MaxSessions cap;
    // on the static path it IS l3MaxSessions (byte-identical). Never above
    // the cap either way — the token cap (assembleContext) is untouched.
    const maxSessions = adaptive
      ? adaptiveL3SessionCount({
          confidence: adaptive.confidence,
          threshold: adaptive.threshold,
          maxSessions: profile.l3MaxSessions,
        })
      : profile.l3MaxSessions;
    // 0119: the ranked-session budget of THIS fired escalation.
    draft.maxSessions = maxSessions;
    // What was said and not yet read is read in full, ahead of the ranked
    // sessions: no relevance signal can vouch for it yet, and it is the
    // newest thing the memory holds (an answer, a correction, an
    // instruction). Bounded by the pending-turn cap.
    const pendingSessions = [...new Set(pending.anchors.map((a) => a.conversationId))];
    const sessionIds = selectL3Sessions(
      pendingSessions,
      rankL3Sessions(anchors, { max: maxSessions, window }),
      maxSessions,
    );
    // Anchor-source observability: once per fired escalation per source
    // that contributed ≥1 anchor to the final ranked set.
    const selected = new Set(sessionIds);
    for (const s of sources) {
      if (s.anchors.some((a) => selected.has(a.conversationId))) {
        this.metrics?.countL3AnchorSource(s.source);
      }
    }
    // Evidence citations (FOVEA_L3_EPISODE_CITATIONS): resolved ONCE per
    // escalation so the transcript headers, the prompt/schema, and the
    // resolver all see the same flag state within one request.
    const episodeCitations = l3EpisodeCitationsEnabled();
    const ctx = await this.assembleContext(input, {
      sessionIds,
      centers,
      includePii,
      userId,
      episodeCitations,
    });
    if (ctx.transcriptLines.length === 0) return null;
    if (ctx.degraded) this.metrics?.countL3Escalation('over_budget_degraded');

    const generated = await this.generate(input, ctx.transcriptLines, episodeCitations);
    const citations = resolveCitations(generated.citedFactIds, generated.answer, input.factIndex);
    // A turn cited inline by its handle lands in citedFactIds when the
    // model files it there; it is an episode citation all the same.
    const turnsCitedAsFacts = generated.citedFactIds
      .filter((id) => ctx.turnsById.has(episodeRef(id)))
      .map((episodeId) => ({ episodeId, quote: '' }));
    const evidenceCitations = episodeCitations
      ? this.resolveEvidence([...generated.citedEpisodes, ...turnsCitedAsFacts], ctx.turnsById)
      : [];
    const verdict = await this.verify(input, generated.answer, ctx);
    if (!verifierPasses(verdict, profile.verifierTopicCoverage)) {
      this.metrics?.countL3Escalation('no_flip');
      // The one place the ladder's verdict is visible to an operator: a
      // tier that fires and never flips is indistinguishable from one that
      // is not wired, and the counter alone cannot say which half failed.
      this.logger.log(
        `[l3] no flip: ${ctx.transcriptLines.length} transcript line(s), verdict=${verdict.verdict}` +
          `${verdict.questionAnswered === false ? ' (question not answered)' : ''}, ` +
          `answer=${generated.answer.slice(0, 120).replace(/\s+/g, ' ')}`,
      );
      return null;
    }
    this.metrics?.countL3Escalation('flipped');
    return { verdict, answer: generated.answer, citations, evidenceCitations };
  }

  /**
   * FOVEA_ATTENTION_HINTS: resolve the installed packs' attention hints
   * against this query into a predicate→boost map, or null for the
   * structural no-op. The flag gate comes FIRST — with it off (the
   * default) the memory-model reader is never consulted and this method
   * costs one env read. Reader errors and absent DI both collapse to
   * null: a hint can only ever reorder a tie-break, so every failure
   * mode falls back to today's ranking, never breaks the escalation.
   */
  private async resolveAttentionBoost(input: L3EscalateInput): Promise<AttentionHintBoost | null> {
    if (!attentionHintsEnabled()) return null;
    if (!this.memoryModels) return null;
    try {
      const bindings = await this.memoryModels.installedMemoryModels(input.companyId);
      const sources: AttentionHintSource[] = [];
      for (const b of bindings) {
        const hints = b.memoryModel.attentionHints;
        if (Array.isArray(hints) && hints.length > 0) {
          sources.push({ packId: b.packId, hints });
        }
      }
      if (sources.length === 0) return null;
      const boost = resolveAttentionHintBoost(input.dto.query, sources);
      if (boost) {
        traceArtifact('synthesize.l3_attention_hints', { predicates: [...boost.keys()] });
      }
      return boost;
    } catch (e) {
      this.logger.warn(
        `attention-hint resolution failed (companyId=${input.companyId}): ${(e as Error).message} — no boost`,
      );
      return null;
    }
  }

  /** Resolve raw citedEpisodes via the pure fence (l3-citations.ts) and
   *  emit the per-outcome telemetry. */
  private resolveEvidence(
    citedEpisodes: ReadonlyArray<unknown>,
    turnsById: ReadonlyMap<string, CitableTurn>,
  ): EvidenceCitation[] {
    const { citations, counts } = resolveEpisodeCitations(citedEpisodes, turnsById);
    for (const outcome of ['span_anchored', 'episode_only', 'dropped_unknown'] as const) {
      if (counts[outcome] > 0) this.metrics?.countL3EpisodeCitation(outcome, counts[outcome]);
    }
    return citations;
  }

  /**
   * Resolve the retrieved facts' grounding stamps into anchoring
   * sessions — a targeted read of source.episodeIds for the ALREADY
   * selected fact ids (the episode-lane provenance idiom), then one
   * PII/user-fenced episode read to map episode→conversation. NOT a
   * re-retrieval: the SearchHit surface carries no episodeIds, so the
   * anchors come from the grounding stamps, fenced exactly like every
   * other L0 read (a hidden episode simply yields no anchor).
   */
  private async resolveAnchors(
    input: L3EscalateInput,
    fences: { includePii: boolean; userId?: string | undefined },
  ): Promise<L3AnchorProbe> {
    const factScore = new Map<string, number>();
    // factId → stored predicate id, stamped onto the anchors so the
    // attention-hint boost (FOVEA_ATTENTION_HINTS) can match; inert
    // otherwise (nothing else reads L3SessionAnchor.predicate).
    const factPredicate = new Map<string, string>();
    for (const hit of input.results) {
      for (const f of hit.facts) {
        if (!factScore.has(f.factId)) {
          factScore.set(f.factId, f.score ?? 0);
          factPredicate.set(f.factId, f.predicate);
        }
      }
    }
    const factIds = [...factScore.keys()];
    if (factIds.length === 0) return { anchors: [], centers: [] };

    const factEps = await this.surreal.withCompany(input.companyId, async (db) => {
      const [rows] = await db.query<[Array<{ id?: unknown; eps?: unknown }>]>(
        `SELECT id, source.episodeIds AS eps FROM knowledge_fact
            WHERE id INSIDE $ids AND source.episodeIds IS NOT NONE`,
        { ids: factIds.map((id) => new StringRecordId(id)) },
      );
      return rows ?? [];
    });
    // factId → its grounding episode ids, and the flat unique episode set.
    const epsByFact = new Map<string, string[]>();
    const allEpisodeIds = new Set<string>();
    for (const row of factEps) {
      const factId = String(row.id ?? '');
      if (!factId || !Array.isArray(row.eps)) continue;
      const eps = row.eps.map(String).filter((e) => e.startsWith('episode:'));
      if (eps.length === 0) continue;
      epsByFact.set(factId, eps);
      for (const e of eps) {
        if (allEpisodeIds.size < ANCHOR_EPISODE_CAP) allEpisodeIds.add(e);
      }
    }
    if (allEpisodeIds.size === 0) return { anchors: [], centers: [] };

    const episodeRows = await this.episodes.byIds({
      companyId: input.companyId,
      ids: [...allEpisodeIds],
      includePii: fences.includePii,
      ...(fences.userId !== undefined ? { userId: fences.userId } : {}),
    });
    const episodeById = new Map<string, { conversationId: string; atMs?: number | undefined }>();
    // One window center per grounding episode (≤ ANCHOR_EPISODE_CAP).
    const centers: L3AnchorCenter[] = [];
    for (const r of episodeRows) {
      if (!r.conversationId) continue;
      const episodeId = String(r.id);
      const conversationId = String(r.conversationId);
      const atMs = toMs(r.occurredAt);
      episodeById.set(episodeId, { conversationId, atMs });
      if (atMs !== undefined) centers.push({ episodeId, conversationId, atMs });
    }
    // One anchor per (fact, conversation): a fact grounded in several
    // turns of one session still counts once toward that session's
    // density; a session hidden by the fences yields no anchor.
    const anchors: L3SessionAnchor[] = [];
    for (const [factId, eps] of epsByFact) {
      const seenConv = new Set<string>();
      for (const e of eps) {
        const ep = episodeById.get(e);
        if (!ep || seenConv.has(ep.conversationId)) continue;
        seenConv.add(ep.conversationId);
        anchors.push({
          conversationId: ep.conversationId,
          score: factScore.get(factId) ?? 0,
          atMs: ep.atMs,
          predicate: factPredicate.get(factId),
        });
      }
    }
    return { anchors, centers };
  }

  /**
   * L3 anchor independence — query-side anchor DISCOVERY, consulted on
   * every fired escalation beside the fact grounding stamps (L3 is
   * needed exactly where extraction missed the info, and the facts that
   * missed it are no guide to where it is). Three independent probes, each behind its
   * own profile flag, each individually fail-soft (warn + contribute
   * nothing):
   *   direct   — BM25 episode hits on the query text, via the SAME
   *              fenced searchText read the episode lane uses.
   *   segment  — dense+BM25 RRF-fused segment hits, recall-first (no
   *              rerank).
   *   temporal — conversations active in a query-named absolute period,
   *              scored by visible turn count. parseQueryTimeRange runs
   *              here UNCONDITIONALLY (discovery) — distinct from the
   *              lane-gated rank-only window preference in
   *              runEscalation, which is untouched.
   * Every probe returns its window centers alongside its anchors (one
   * per hit/moment, bounded by the source topK ≪ ANCHOR_EPISODE_CAP),
   * so the over-budget degrade path can widen around a session only an
   * aux source named. All flags off ⇒ empty result, byte-identical
   * skipped_no_anchor. Every read composes the same PII/user/scope
   * fences as the fact path.
   */
  private async resolveAuxiliaryAnchors(
    input: L3EscalateInput,
    fences: L3Fences,
  ): Promise<{ sources: L3AnchorSource[]; centers: L3AnchorCenter[] }> {
    const { profile } = input;
    const probes: Array<{
      source: L3AnchorSource['source'];
      run: () => Promise<L3AnchorProbe>;
    }> = [];
    if (profile.l3DirectAnchor) {
      probes.push({ source: 'direct', run: () => this.directAnchors(input, fences) });
    }
    if (profile.l3SegmentAnchor && this.segments) {
      probes.push({ source: 'segment', run: () => this.segmentAnchors(input, fences) });
    }
    if (profile.l3TemporalAnchor) {
      probes.push({ source: 'temporal', run: () => this.temporalAnchors(input, fences) });
    }
    const sources: L3AnchorSource[] = [];
    const centers: L3AnchorCenter[] = [];
    for (const probe of probes) {
      try {
        const probed = await probe.run();
        if (probed.anchors.length === 0) continue;
        sources.push({ source: probe.source, anchors: probed.anchors });
        centers.push(...probed.centers);
      } catch (e) {
        this.logger.warn(
          `L3 ${probe.source} anchor source failed (companyId=${input.companyId}): ${(e as Error).message}`,
        );
      }
    }
    return { sources, centers };
  }

  /**
   * The working memory as anchors: the conversations whose turns are
   * remembered but not yet read (EpisodeReadStoreService.pendingTurns,
   * fenced like every read here), each turn its own window center.
   * Consulted on every escalation — a question about something said a
   * moment ago has no fact and often no lexical hit yet. Fail-soft.
   */
  private async pendingAnchors(input: L3EscalateInput, fences: L3Fences): Promise<L3AnchorProbe> {
    try {
      const rows = await this.episodes.pendingTurns({
        companyId: input.companyId,
        limit: L3_PENDING_TURNS_CAP,
        includePii: fences.includePii,
        ...(fences.userId !== undefined ? { userId: fences.userId } : {}),
      });
      const anchors: L3SessionAnchor[] = [];
      const centers: L3AnchorCenter[] = [];
      for (const r of rows) {
        if (!r.conversationId) continue;
        const conversationId = String(r.conversationId);
        const atMs = toMs(r.occurredAt);
        anchors.push({ conversationId, score: 1, atMs });
        if (atMs !== undefined) {
          centers.push({
            conversationId,
            atMs,
            ...(r.id !== undefined ? { episodeId: String(r.id) } : {}),
          });
        }
      }
      return { anchors, centers };
    } catch (e) {
      this.logger.warn(
        `L3 pending anchor source failed (companyId=${input.companyId}): ${(e as Error).message}`,
      );
      return { anchors: [], centers: [] };
    }
  }

  /** Direct aux probe: fenced BM25 episode hits → session anchors, each
   *  hit its own episode-keyed window center. */
  private async directAnchors(input: L3EscalateInput, fences: L3Fences): Promise<L3AnchorProbe> {
    const rows = await this.episodes.searchText({
      companyId: input.companyId,
      query: input.dto.query,
      limit: L3_DIRECT_ANCHOR_TOPK,
      // Recall-first: a turn holding ANY of the question's words anchors.
      lex: buildLexMatchLeg({
        fields: ['text'],
        topic: input.dto.query,
        mode: 'or_terms',
        // The turn's words stemmed in its own language (0184).
        stem: { field: 'textStem', lang: stemLangOf(input.dto.query, input.dto.queryLang) },
      }),
      includePii: fences.includePii,
      ...(fences.userId !== undefined ? { userId: fences.userId } : {}),
    });
    const anchors: L3SessionAnchor[] = [];
    const centers: L3AnchorCenter[] = [];
    for (const r of rows) {
      if (!r.conversationId) continue;
      const conversationId = String(r.conversationId);
      const atMs = toMs(r.occurredAt);
      anchors.push({ conversationId, score: r.score ?? 0, atMs });
      if (atMs !== undefined) {
        centers.push({
          conversationId,
          atMs,
          ...(r.id !== undefined ? { episodeId: String(r.id) } : {}),
        });
      }
    }
    return { anchors, centers };
  }

  /** Segment aux probe: fused segment hits → session anchors, one
   *  moment center per hit. */
  private async segmentAnchors(input: L3EscalateInput, fences: L3Fences): Promise<L3AnchorProbe> {
    const rows =
      (await this.segments?.topSegmentAnchors({
        companyId: input.companyId,
        query: input.dto.query,
        callerScopes: input.callerScopes,
        ...(fences.userId !== undefined ? { userId: fences.userId } : {}),
        limit: L3_SEGMENT_ANCHOR_TOPK,
      })) ?? [];
    const anchors = rows.map((r): L3SessionAnchor => ({
      conversationId: r.conversationId,
      score: r.score,
      atMs: toMs(r.occurredAt),
    }));
    return { anchors, centers: momentCenters(anchors) };
  }

  /** Temporal aux probe: conversations active in the query-named
   *  absolute period, scored by visible turn count, one moment center
   *  per conversation. No parseable period → no read, no anchors. */
  private async temporalAnchors(input: L3EscalateInput, fences: L3Fences): Promise<L3AnchorProbe> {
    const range = parseQueryTimeRange(input.dto.query);
    if (!range) return { anchors: [], centers: [] };
    const rows = await this.episodes.conversationsInRange({
      companyId: input.companyId,
      fromIso: new Date(range.fromMs).toISOString(),
      toIso: new Date(range.toMs).toISOString(),
      limit: L3_TEMPORAL_ANCHOR_TOPK,
      includePii: fences.includePii,
      ...(fences.userId !== undefined ? { userId: fences.userId } : {}),
    });
    const anchors = rows.map((r): L3SessionAnchor => ({
      conversationId: r.conversationId,
      score: r.turns,
      atMs: r.atMs,
    }));
    return { anchors, centers: momentCenters(anchors) };
  }

  /**
   * Fetch the selected full sessions and render them as fenced
   * transcript sections. When the assembled context exceeds the token
   * cap, degrade to widened L2 raw-turn windows around the anchor
   * centers of those sessions instead of truncating a session mid-way.
   */
  private async assembleContext(input: L3EscalateInput, args: L3AssembleArgs): Promise<L3Context> {
    // One scoped connection for every read of this assembly: the session
    // fetches and the degrade windows each fanned out under Promise.all
    // and, without `db`, every call took its own pooled connection
    // (EpisodeReadStoreService.run), so one answer could hold
    // sessions + centers connections at once. Same queries, same fences,
    // same row order: only the acquire count changes.
    return this.surreal.withCompany(input.companyId, (db) =>
      this.assembleContextOn(db, input, args),
    );
  }

  private async assembleContextOn(
    db: EpisodeDb,
    input: L3EscalateInput,
    args: L3AssembleArgs,
  ): Promise<L3Context> {
    const sessions = await Promise.all(
      args.sessionIds.map((conversationId) =>
        this.episodes
          .conversationTurns({
            companyId: input.companyId,
            conversationId,
            includePii: args.includePii,
            ...(args.userId !== undefined ? { userId: args.userId } : {}),
            db,
          })
          .then((turns) => ({ conversationId, turns })),
      ),
    );
    const full = this.renderSessions(sessions, args.episodeCitations);
    if (estimateTokens(full.join('\n')) <= input.profile.l3TokenCap) {
      return {
        transcriptLines: full,
        degraded: false,
        turnsById: args.episodeCitations ? citableTurnsOf(sessions) : new Map(),
      };
    }
    // Over budget: widen the L2 windows around the anchor centers of the
    // selected sessions (reuse windowAround) rather than truncating.
    const centers = selectWindowCenters(args.centers, args.sessionIds);
    const span = Math.max(1, input.profile.rawWindowSpan * L3_DEGRADE_SPAN_MULT);
    const windows = await Promise.all(
      centers.map((c): Promise<L3Turn[]> =>
        this.episodes.windowAround({
          companyId: input.companyId,
          conversationId: c.conversationId,
          centerIso: new Date(c.atMs).toISOString(),
          span,
          includePii: args.includePii,
          ...(args.userId !== undefined ? { userId: args.userId } : {}),
          db,
        }),
      ),
    );
    const byId = new Map<string, L3Turn>();
    for (const w of windows) {
      for (const row of w) {
        const key = String(row.id ?? `${String(row.occurredAt)}|${row.text}`);
        if (!byId.has(key)) byId.set(key, row);
      }
    }
    const windowSessions = [{ conversationId: 'windows', turns: [...byId.values()] }];
    return {
      transcriptLines: this.renderSessions(windowSessions, args.episodeCitations),
      degraded: true,
      // windowAround rows carry their own conversationId, so the 'windows'
      // pseudo-session name never reaches a citation.
      turnsById: args.episodeCitations
        ? citableTurnsOf(windowSessions.map((s) => ({ ...s, conversationId: undefined })))
        : new Map(),
    };
  }

  /**
   * One fenced section per session, chronological dated turns. With
   * `episodeHeaders` (FOVEA_L3_EPISODE_CITATIONS) each turn line is
   * prefixed with its `[episode:<id>]` header — the id the generator must
   * echo into citedEpisodes — on BOTH the full-session and the degrade
   * (windowAround) renders; a rare id-less row falls back to the plain
   * line (uncitable but still evidence). Off ⇒ byte-identical lines.
   */
  private renderSessions(
    sessions: Array<{ conversationId: string; turns: L3Turn[] }>,
    episodeHeaders: boolean,
  ): string[] {
    const lines: string[] = [];
    for (const s of sessions) {
      if (s.turns.length === 0) continue;
      lines.push(`--- session ${s.conversationId} ---`);
      const ordered = [...s.turns].sort(
        (a, b) => (toMs(a.occurredAt) ?? 0) - (toMs(b.occurredAt) ?? 0),
      );
      for (const t of ordered) {
        const day = String(
          t.occurredAt instanceof Date ? t.occurredAt.toISOString() : t.occurredAt,
        ).slice(0, 10);
        const base = `[${day}] ${t.speaker ?? 'unknown'}: ${t.text}`;
        lines.push(episodeHeaders && t.id !== undefined ? `[${String(t.id)}] ${base}` : base);
      }
    }
    return lines;
  }

  /** The ONE large-context generation. chatCallParams owns the token
   *  policy (reasoningCap for the large context); no hand-rolled params.
   *  `episodeCitations` (FOVEA_L3_EPISODE_CITATIONS) swaps rule 2 of the
   *  system prompt and adds `citedEpisodes` to the strict schema; off ⇒
   *  prompt and schema byte-identical (pinned by the L3 e2e). */
  private async generate(
    input: L3EscalateInput,
    transcriptLines: string[],
    episodeCitations: boolean,
  ): Promise<GeneratorOutput & { citedEpisodes: unknown[] }> {
    const sections = [
      `Full conversation transcripts:\n${transcriptLines.join('\n')}`,
      `Extracted facts (cite by handle when one supports a claim):\n${input.factLines.join('\n')}`,
    ];
    if (input.dateMathLines && input.dateMathLines.length > 0) {
      sections.push(`Computed date table:\n${input.dateMathLines.join('\n')}`);
    }
    const langLine = input.answerLang ? `\n\nAnswer in ${input.answerLang}.` : '';
    // The query's date, as the main generator is given it. An asOf query
    // asks for the state that held THEN, and the raw text that answers it
    // is usually written later ("until the 24th it ran on X") — without
    // the date L3 read that turn and answered with today's state.
    const dateContext = l3DateContext(input);
    const dateLine = dateContext
      ? `\nToday (the query's date): ${dateContext}. Answer for the state that held on that date; later turns may describe it in the past tense.`
      : '';
    const user = `Query: ${input.dto.query}${dateLine}\n${askerGeneratorLine(input.asker)}\n${sections.join('\n\n')}${langLine}`;
    const system = l3SystemPrompt(episodeCitations);
    traceArtifact('synthesize.l3_prompt', {
      system,
      user,
      model: input.model,
    });
    const res = await withGenAiCall(
      {
        kind: 'chat',
        spanName: 'gen_ai.chat.synthesize_l3',
        system: 'openai',
        model: input.model,
      },
      this.metrics,
      () =>
        input.openai.chat.completions.create(
          {
            model: input.model,
            messages: [
              { role: 'system', content: system },
              { role: 'user', content: user },
            ],
            response_format: {
              type: 'json_schema',
              json_schema: {
                name: 'l3_answer',
                strict: true,
                schema: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    answer: { type: 'string' },
                    citedFactIds: { type: 'array', items: { type: 'string' } },
                    ...(episodeCitations
                      ? {
                          citedEpisodes: {
                            type: 'array',
                            items: {
                              type: 'object',
                              additionalProperties: false,
                              properties: {
                                episodeId: { type: 'string' },
                                quote: { type: 'string' },
                              },
                              required: ['episodeId', 'quote'],
                            },
                          },
                        }
                      : {}),
                  },
                  required: episodeCitations
                    ? ['answer', 'citedFactIds', 'citedEpisodes']
                    : ['answer', 'citedFactIds'],
                },
              },
            },
            // Large context → reasoningCap; chatCallParams centralises
            // the reasoning-model temperature/cap guard.
            ...chatCallParams(input.model, {
              temperature: 0,
              visibleCap: 1024,
              reasoningCap: 8192,
            }),
          },
          { signal: getAbortSignal() },
        ),
    );
    const content = res.choices[0]?.message?.content;
    if (!content) throw new Error('empty L3 generator response');
    const parsed = JSON.parse(content) as GeneratorOutput & { citedEpisodes?: unknown };
    if (typeof parsed.answer !== 'string') {
      throw new Error('L3 generator returned non-string answer');
    }
    if (!Array.isArray(parsed.citedFactIds)) parsed.citedFactIds = [];
    traceArtifact('synthesize.l3_output', parsed);
    // Defensive parse: a non-array (or flag-off) citedEpisodes is [].
    return {
      ...expandCitationHandles(parsed, input.factIndex),
      citedEpisodes:
        episodeCitations && Array.isArray(parsed.citedEpisodes) ? parsed.citedEpisodes : [],
    };
  }

  /** Re-run the SAME verifier over the L3 answer against the session
   *  transcripts (the evidence the L3 generator was given). */
  private async verify(
    input: L3EscalateInput,
    answer: string,
    ctx: L3Context,
  ): Promise<VerifierOutput> {
    return runVerifier({
      openai: input.openai,
      metrics: this.metrics,
      decisions: this.decisionPlane,
      query: input.dto.query,
      answer,
      factLines: input.factLines,
      transcriptLines: ctx.transcriptLines,
      topicCoverage: input.profile.verifierTopicCoverage,
      dateMathLines: input.dateMathLines,
      dateContext: l3DateContext(input),
      asker: input.asker,
      model: input.profile.verifierModel || input.model,
      ...(input.profile.verifierEffort
        ? { effort: input.profile.verifierEffort as ReasoningEffort }
        : {}),
    });
  }
}

/** The date the query is asked at: its asOf, else the profile's anchoring. */
function l3DateContext(input: L3EscalateInput): string | undefined {
  return input.dto.asOf
    ? input.dto.asOf.slice(0, 10)
    : resolveDateContext(input.profile.dateAnchoring, undefined);
}

function toMs(v: Date | string | undefined): number | undefined {
  if (v === undefined) return undefined;
  const t = v instanceof Date ? v.getTime() : Date.parse(String(v));
  return Number.isNaN(t) ? undefined : t;
}

/**
 * Collect the citable-turn map from EXACTLY the sessions renderSessions
 * rendered — the anti-hallucination fence set of resolveEpisodeCitations
 * (a turn absent here was never shown to the generator and can never be
 * cited). Per-row conversationId (windowAround rows) wins over the
 * session wrapper's; id-less rows are uncitable and skipped.
 */
function citableTurnsOf(
  sessions: Array<{ conversationId: string | undefined; turns: L3Turn[] }>,
): Map<string, CitableTurn> {
  const map = new Map<string, CitableTurn>();
  for (const s of sessions) {
    for (const t of s.turns) {
      if (t.id === undefined) continue;
      const key = String(t.id);
      if (map.has(key)) continue;
      const conversationId = t.conversationId ?? s.conversationId;
      const atMs = toMs(t.occurredAt);
      map.set(key, {
        text: t.text,
        ...(conversationId !== undefined ? { conversationId } : {}),
        ...(atMs !== undefined ? { occurredAt: new Date(atMs).toISOString() } : {}),
      });
    }
  }
  return map;
}
