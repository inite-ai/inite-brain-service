import { PENDING_MARK } from './pending-mark';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { SearchService, SearchHit } from '../search/search.service';
import type { LaneId, RetrievalProfile } from '../search/retrieval-profile';
import type { SearchDto } from '../search/dto/search.dto';
import { parseQueryPlan } from '../search/internals/query-plan';
import { getAbortSignal } from '../common/request-context';
import { withSpan } from '../common/tracing';
import { extractStandingInstructions } from './answer-router';
import { InstructionLaneService } from './instruction-lane.service';

/** Standing instructions rendered per prompt. */
const INSTRUCTIONS_CAP = 8;
import {
  wantsInsightEvidence,
  wantsTimelineEvidence,
  wantsVerbatimEvidence,
} from './evidence-gates';
import { CrossEncoderService } from '../ai/cross-encoder.service';
import { StrategyMemoryService, renderStrategyNote } from '../strategy/strategy-memory.service';
import { EpisodeLaneService } from './episode-lane.service';
import { SegmentLaneService } from './segment-lane.service';
import { InsightLaneService } from './insight-lane.service';
import { MentionScanService } from './mention-scan.service';
import { QueryArcService } from './query-arc.service';
import { UpdateStoryService } from './update-story.service';
import { DigestLaneService } from './digest-lane.service';
import { CommunityLaneService } from './community-lane.service';
import { FragmentLaneService } from './fragment-lane.service';
import { BeliefLaneService } from './belief-lane.service';
import { SceneLaneService } from './scene-lane.service';
import type { CitableFragment } from './fragment-citations';
import type { CitableBelief } from './belief-citations';
import type { CitableScene } from './scene-citations';
import type { ZoomCandidate } from './fragment-zoom';
import type { CoverageScanTuning } from '../search/internals/scan-leg';
import type { Asker } from './asker';
import { UserEntityService } from '../ingest/user-entity.service';

/** Grounding anchors the raw-window lane expands (top evidence order). */
const RAW_WINDOW_MAX_ANCHORS = 4;

/** Hard bound on assistant-lane quotes regardless of env/override
 *  (audit 2026-08-21 #7): with the 600-char line cap this bounds the
 *  section at ~14K chars even under a hostile override. */
const ASSISTANT_LANE_MAX_TOPK = 24;

/** V13 noise filter: sections at or under this length pass untouched —
 *  filtering a short section risks more than it saves. */
const NOISE_FILTER_MIN_LINES = 8;
/** Fraction of a filtered section's lines that survives (top-ranked). */
const NOISE_FILTER_KEEP_FRACTION = 0.6;

/** Dense-leg tuning of the coverage scan lanes, from the profile. */
function scanTuning(profile: RetrievalProfile): CoverageScanTuning {
  return {
    mode: profile.coverageScanMode,
    ef: profile.scanHnswEf,
    overfetch: profile.scanHnswOverfetch,
  };
}

/**
 * EvidenceCollectorService — the one owner of every typed prompt
 * section BEYOND the fact lines: verbatim transcript quotes (episode /
 * provenance / segment / mention-scan lanes), derived insights, and
 * standing instructions. Split out of SynthesizeService in the V9
 * quality pass: the orchestrator kept accreting lane services (four
 * @Optional deps by V9) and their gating; now it depends on ONE
 * collector behind one contract, and adding an evidence lane touches
 * this module only.
 *
 * Contracts preserved from the original methods verbatim:
 *   - every lane degrades to an empty section, never fails the answer;
 *   - abort checks at stage boundaries (per-query aborts are not
 *     supported by the DB SDK);
 *   - all lanes run concurrently (audit W4 carried);
 *   - activation comes from the resolved profile via the pure
 *     evidence-gates module — this service reads no env.
 */

export interface CollectedEvidence {
  /**
   * Who is asking (asker.ts): the caller's user as an entity of the
   * memory, when their turns have minted one. The generator, the
   * auditor and the L3 round read the same asker — evidence parity.
   * Undefined without a userId or before the user has spoken.
   */
  asker?: Asker | undefined;
  /** Deduped verbatim lines for the transcript section. */
  transcriptLines: string[];
  /** Derived-insight lines (V8 §1), own budget slot. */
  insightLines: string[];
  /** T7 standing instructions; undefined = section omitted. */
  instructions?: string[] | undefined;
  /**
   * V8 §2 / V9 §2: the transcript section is the MENTION RECORD for
   * this query — computed once here so the generator and verifier
   * framings can never disagree.
   */
  timelineEvidence: boolean;
  /**
   * V10 §2: factId → rendered history suffix ("previously: … — until
   * …") for evidence facts that superseded an older value; undefined
   * when the profile has the lane off or nothing has history. Applied
   * by the caller to the SAME fact lines both prompts read.
   */
  updateStories?: Map<string, string> | undefined;
  /**
   * Multiworld §10 facts-as-keys: factId → rendered grounding quote
   * (" (source YYYY-MM-DD speaker: …)") for the top evidence facts;
   * undefined when the profile has the lane off or nothing resolves.
   * Applied by the caller to the SAME fact lines both prompts read —
   * exactly the updateStories contract.
   */
  groundingQuotes?: Map<string, string> | undefined;
  /**
   * MM-zoom PR2 fragment lane (profile.fragmentLane): rendered media-
   * evidence lines — `[capability:<kind>]`-tagged derived-representation
   * excerpts of 0109 media observations — the prompt's OWN media
   * section. Evidence parity by construction: the generator renders them
   * as a section and the verifier reads the SAME lines as
   * capabilityEvidenceLines. Deliberately NOT noise-filtered (bounded at
   * 4 lines by the lane; a relevance cut on so small a section risks
   * more than it saves). Empty when the lane is off / unwired / fenced
   * out (consent, PII, availability) / failed.
   */
  fragmentLines: string[];
  /**
   * The rendered-set citation fence for resolveFragmentCitations
   * (EVIDENCE_FRAGMENT_CITATIONS): fragmentId → rendered-fragment info
   * for EXACTLY the fragments in fragmentLines. undefined when the
   * citations flag was off for this request (no headers rendered,
   * nothing citable) or the lane produced nothing.
   */
  fragmentsById?: ReadonlyMap<string, CitableFragment> | undefined;
  /**
   * Zoom affordances for EXACTLY the fragments in fragmentLines
   * (FOVEA_FRAGMENT_ZOOM, MM-zoom PR3) — recorded by the lane at render
   * time, no IO. Consumed only by the flag-gated zoom step in the
   * orchestrator; empty when the lane rendered nothing.
   */
  fragmentZoom: ZoomCandidate[];
  /**
   * BELIEFS_SERVING_LANE belief lane: rendered current-state lines —
   * `[semantic_belief:...]`-headed statement excerpts of the caller's
   * ACTIVE beliefs matching the query — the prompt's OWN current-state
   * section. Evidence parity by construction: the generator renders
   * them as a section and the verifier reads the SAME lines
   * (VerifyRequest.beliefLines). Deliberately NOT noise-filtered
   * (bounded at 3 lines by the lane; a relevance cut on so small a
   * section risks more than it saves — the fragment-lane rationale).
   * Empty when the flag is off / the lane is unwired / the request is
   * unscoped (D4) / the lane failed.
   */
  beliefLines: string[];
  /**
   * The rendered-set citation fence for resolveBeliefCitations
   * (BELIEFS_SERVING_LANE — citations ride the master flag): beliefId →
   * rendered-belief info for EXACTLY the beliefs in beliefLines.
   * undefined when the lane rendered nothing.
   */
  beliefsById?: ReadonlyMap<string, CitableBelief> | undefined;
  /**
   * BELIEFS_LANE_DATE_DISAMBIGUATION echo (memory-fitness D4): the
   * caller-resolved flag, carried back so the generator's belief-section
   * header keys off the SAME per-request resolution that shaped the
   * rendered lines' date token (the single-resolution idiom — no second
   * env read downstream). false/undefined ⇒ byte-identical header.
   */
  beliefDateDisambiguation?: boolean | undefined;
  /**
   * RETRIEVAL_SCENE_LANE scene lane: rendered episodic lines —
   * `[memory_episode:...]`-headed scene gists with their UTC time span
   * and (when enriched) a notable-details clause — the prompt's OWN
   * episodic section, the FIRST serving read of the 0106 scene
   * substrate. Evidence parity by construction: the generator renders
   * them as a section and the verifier reads the SAME lines
   * (VerifyRequest.sceneLines). Deliberately NOT noise-filtered
   * (bounded at 2 lines by the lane — the fragment-lane rationale, and
   * a scene is the largest unit there is). Empty when the profile field
   * is off / the lane is unwired / the request is unscoped / no scene
   * world is 'live' / the lane failed.
   */
  sceneLines: string[];
  /**
   * The rendered-set citation fence for resolveSceneCitations
   * (RETRIEVAL_SCENE_LANE — citations ride the lane flag): sceneId →
   * rendered-scene info for EXACTLY the scenes in sceneLines.
   * undefined when the lane rendered nothing.
   */
  scenesById?: ReadonlyMap<string, CitableScene> | undefined;
  /**
   * G4 strategy lane: rendered advisory notes (k≤2, default 1) from
   * the separate strategy_memory store; undefined when the lane is off
   * the profile or read-side serving is disabled.
   *
   * DELIBERATE EXCEPTION to the evidence-parity invariant (audit W5
   * #22 — "whatever the generator sees the verifier must see"): these
   * notes go to the GENERATOR only, in a fenced ADVISORY section, and
   * are NEVER handed to the verifier as evidence. They are advice
   * about HOW to answer, not support for WHAT is answered — presenting
   * them as evidence would let an unsupported claim verify as
   * supported just because a strategy note mentioned its topic. The
   * parity invariant covers evidence; advisory guidance is not
   * evidence. (Mirrored in verifier.ts where the invariant is
   * documented.)
   */
  strategyNotes?: string[] | undefined;
}

/**
 * Collector-absent fallback (unit fixtures, trimmed deployments): empty
 * sections; only the timeline gate is still computed, exactly as the
 * collector would. Lives beside CollectedEvidence so a new section
 * cannot be added without the fallback seeing it (the orchestrator
 * imports this instead of hand-rolling the empty shape).
 */
export function emptyCollectedEvidence(
  profile: RetrievalProfile,
  query: string,
): CollectedEvidence {
  return {
    asker: undefined,
    transcriptLines: [],
    insightLines: [],
    instructions: undefined,
    timelineEvidence: wantsTimelineEvidence(profile, query),
    updateStories: undefined,
    groundingQuotes: undefined,
    strategyNotes: undefined,
    fragmentLines: [],
    fragmentsById: undefined,
    fragmentZoom: [],
    beliefLines: [],
    beliefsById: undefined,
    beliefDateDisambiguation: undefined,
    sceneLines: [],
    scenesById: undefined,
  };
}

/**
 * The question's point in time for the verbatim and scene lanes, or none.
 * An unparseable asOf degrades to no time fence, as on the fact legs
 * (search.service.ts).
 */
function asOfOf(dto: SearchDto | undefined): Date | undefined {
  if (!dto?.asOf) return undefined;
  const ms = Date.parse(dto.asOf);
  return Number.isNaN(ms) ? undefined : new Date(ms);
}

@Injectable()
export class EvidenceCollectorService {
  private readonly logger = new Logger(EvidenceCollectorService.name);

  // Lane fan-in is this service's whole job; @Optional so partial
  // wiring (unit fixtures, trimmed deployments) degrades to empty
  // sections instead of failing DI.
  // eslint-disable-next-line max-params
  constructor(
    private readonly search: SearchService,
    @Optional() private readonly episodeLane?: EpisodeLaneService,
    @Optional() private readonly segmentLane?: SegmentLaneService,
    @Optional() private readonly insightLane?: InsightLaneService,
    @Optional() private readonly mentionScan?: MentionScanService,
    @Optional() private readonly queryArc?: QueryArcService,
    @Optional() private readonly updateStory?: UpdateStoryService,
    @Optional() private readonly digestLane?: DigestLaneService,
    @Optional() private readonly crossEncoder?: CrossEncoderService,
    @Optional() private readonly strategyMemory?: StrategyMemoryService,
    @Optional() private readonly fragmentLane?: FragmentLaneService,
    @Optional() private readonly beliefLane?: BeliefLaneService,
    @Optional() private readonly sceneLane?: SceneLaneService,
    @Optional() private readonly instructionLane?: InstructionLaneService,
    @Optional() private readonly users?: UserEntityService,
    @Optional() private readonly communityLane?: CommunityLaneService,
  ) {}

  /**
   * Collect every non-fact prompt section for one answer, concurrently.
   * `evidence` is the post-union hit set (instructions merge over it);
   * `factIds` are the selected citation targets (provenance excerpts).
   */
  async collect(opts: {
    profile: RetrievalProfile;
    lane: LaneId | null;
    companyId: string;
    query: string;
    callerScopes: string[];
    userId?: string | undefined;
    /** The caller's full request — secondary searches (instruction
     *  probe) inherit its filter contract (audit 2026-08-19 P1). */
    dto?: SearchDto;
    factIds: string[];
    evidence: SearchHit[];
    /** EVIDENCE_FRAGMENT_CITATIONS, resolved ONCE by the caller (the L3
     *  single-resolution idiom) — this service reads no env. */
    fragmentCitations?: boolean | undefined;
    /** BELIEFS_SERVING_LANE, resolved ONCE by the caller (the
     *  fragmentCitations precedent) — this service reads no env. */
    beliefLane?: boolean | undefined;
    /** BELIEFS_LANE_DATE_DISAMBIGUATION, resolved ONCE by the caller
     *  beside beliefLane — shapes the lane's rendered date token and is
     *  echoed on CollectedEvidence for the generator header. */
    beliefDateDisambiguation?: boolean | undefined;
    /** The instruction read already in flight (startInstructionProbe),
     *  when the caller launched it beside its main search; absent → it
     *  runs here. */
    instructionProbe?: Promise<string[]> | undefined;
    /** The asker already resolved (startAskerProbe) — the orchestrator
     *  needs it before the evidence lines render; absent → read here. */
    asker?: Asker | undefined;
  }): Promise<CollectedEvidence> {
    const { profile, query } = opts;
    const timelineEvidence = wantsTimelineEvidence(profile, query);
    const [
      asker,
      instructions,
      transcriptLines,
      insightLines,
      updateStories,
      digestLines,
      communityLines,
      groundingQuotes,
      strategyNotes,
      fragmentEvidence,
      beliefEvidence,
      sceneEvidence,
      pendingLines,
    ] = await Promise.all([
      opts.asker ? Promise.resolve(opts.asker) : this.collectAsker(opts),
      this.collectStandingInstructions(opts),
      this.collectTranscriptLines(opts, timelineEvidence),
      this.collectInsightLines(opts),
      this.collectUpdateStories(opts),
      this.collectDigestLines(opts),
      this.collectCommunityLines(opts),
      this.collectGroundingQuotes(opts),
      this.collectStrategyNotes(opts),
      this.collectFragmentEvidence(opts),
      this.collectBeliefEvidence(opts),
      this.collectSceneEvidence(opts),
      this.collectPendingTurns(opts),
    ]);
    // V12 §2: digests merge AHEAD of retrieved insight lines under
    // the same slot — generator, verifier and NLI judge all see them
    // (evidence parity by construction, the W5 #22 lesson).
    // #876: community summaries follow the digests in the same slot.
    const insightSlot = [...digestLines, ...communityLines, ...insightLines];
    // V13 noise filter (the unported LIGHT component): injected
    // context sections are relevance-gated by the local cross-encoder;
    // fact lines are NEVER filtered. The mention record is exempt —
    // its value is coverage, exactly what a relevance cut destroys.
    const [filteredTranscript, filteredInsights] =
      profile.noiseFilter && this.crossEncoder?.isEnabled()
        ? await Promise.all([
            timelineEvidence ? transcriptLines : this.noiseFilterLines(query, transcriptLines),
            this.noiseFilterLines(query, insightSlot),
          ])
        : [transcriptLines, insightSlot];
    return {
      asker,
      // What was said but not yet read goes last (it is the newest) and
      // past the noise filter: an instruction is rarely about the query.
      transcriptLines: withPendingTurns(filteredTranscript, pendingLines),
      insightLines: filteredInsights,
      instructions,
      timelineEvidence,
      updateStories,
      groundingQuotes,
      strategyNotes,
      fragmentLines: fragmentEvidence.lines,
      fragmentsById: fragmentEvidence.byId.size > 0 ? fragmentEvidence.byId : undefined,
      fragmentZoom: fragmentEvidence.zoom,
      beliefLines: beliefEvidence.lines,
      beliefsById: beliefEvidence.byId.size > 0 ? beliefEvidence.byId : undefined,
      beliefDateDisambiguation: opts.beliefDateDisambiguation,
      sceneLines: sceneEvidence.lines,
      scenesById: sceneEvidence.byId.size > 0 ? sceneEvidence.byId : undefined,
    };
  }

  /**
   * RETRIEVAL_SCENE_LANE scene lane — gated on profile.sceneLane (the
   * fragment-lane idiom: a typed profile field, so a tenant override
   * can enable it per tenant); degrades to an empty section on
   * absence/abort. The lane owns its own error degrade AND its
   * scoped-user fence (an unscoped request yields empty inside the lane
   * with no query issued), so nothing here needs to know the fences.
   */
  private async collectSceneEvidence({
    profile,
    companyId,
    query,
    callerScopes,
    userId,
    dto,
  }: {
    profile: RetrievalProfile;
    companyId: string;
    query: string;
    callerScopes: string[];
    userId?: string | undefined;
    dto?: SearchDto | undefined;
  }): Promise<{ lines: string[]; byId: ReadonlyMap<string, CitableScene> }> {
    const empty = { lines: [], byId: new Map<string, CitableScene>() };
    if (!profile.sceneLane || !this.sceneLane) return empty;
    if (getAbortSignal()?.aborted) return empty;
    const subject = parseQueryPlan(dto?.queryPlan)?.subject ?? undefined;
    return this.sceneLane.sceneLines({
      companyId,
      query,
      callerScopes,
      userId,
      subject,
      asOf: asOfOf(dto),
    });
  }

  /**
   * BELIEFS_SERVING_LANE belief lane — gated on the caller-resolved
   * flag (no env read here — the fragmentCitations precedent); degrades
   * to an empty section on absence/abort (the lane owns its own error
   * degrade AND the D4 scoped-user fence: an unscoped request yields
   * empty inside the lane).
   */
  private async collectBeliefEvidence({
    beliefLane,
    beliefDateDisambiguation,
    companyId,
    query,
    userId,
    callerScopes,
  }: {
    beliefLane?: boolean | undefined;
    beliefDateDisambiguation?: boolean | undefined;
    companyId: string;
    query: string;
    userId?: string | undefined;
    callerScopes: string[];
  }): Promise<{ lines: string[]; byId: ReadonlyMap<string, CitableBelief> }> {
    const empty = { lines: [], byId: new Map<string, CitableBelief>() };
    if (beliefLane !== true || !this.beliefLane) return empty;
    if (getAbortSignal()?.aborted) return empty;
    return this.beliefLane.beliefLines({
      companyId,
      query,
      userId,
      callerScopes,
      // D4 date-token disambiguation — caller-resolved with the lane flag.
      dateDisambiguation: beliefDateDisambiguation,
    });
  }

  /**
   * MM-zoom PR2 fragment lane — gated on profile.fragmentLane; degrades
   * to an empty section on absence/abort (the lane owns its own error
   * degrade). The citations switch arrives resolved from the caller
   * (EVIDENCE_FRAGMENT_CITATIONS — no env read here).
   */
  private async collectFragmentEvidence({
    profile,
    companyId,
    query,
    callerScopes,
    userId,
    fragmentCitations,
  }: {
    profile: RetrievalProfile;
    companyId: string;
    query: string;
    callerScopes: string[];
    userId?: string | undefined;
    fragmentCitations?: boolean | undefined;
  }): Promise<{
    lines: string[];
    byId: ReadonlyMap<string, CitableFragment>;
    zoom: ZoomCandidate[];
  }> {
    const empty = { lines: [], byId: new Map<string, CitableFragment>(), zoom: [] };
    if (!profile.fragmentLane || !this.fragmentLane) return empty;
    if (getAbortSignal()?.aborted) return empty;
    return this.fragmentLane.fragmentLines({
      companyId,
      query,
      callerScopes,
      userId,
      withIds: fragmentCitations === true,
    });
  }

  /**
   * G4 strategy lane — gated on profile lane membership AND the
   * service's own read-side flag (this service reads no env; the
   * flags live behind StrategyMemoryService, which returns [] when
   * serving is off). Advisory-only output: see the strategyNotes
   * parity-exception note on CollectedEvidence. Degrades to undefined
   * on any failure — advice must never fail an answer.
   */
  private async collectStrategyNotes({
    profile,
    companyId,
    query,
  }: {
    profile: RetrievalProfile;
    companyId: string;
    query: string;
  }): Promise<string[] | undefined> {
    if (!profile.lanes.has('strategy') || !this.strategyMemory) {
      return undefined;
    }
    if (!this.strategyMemory.isRetrievalEnabled()) return undefined;
    if (getAbortSignal()?.aborted) return undefined;
    try {
      const items = await withSpan('synthesize.strategy_notes', () =>
        this.strategyMemory!.retrieve(companyId, query),
      );
      if (items.length === 0) return undefined;
      return items.map(renderStrategyNote);
    } catch (e) {
      this.logger.warn(`strategy notes failed (companyId=${companyId}): ${(e as Error).message}`);
      return undefined;
    }
  }

  /**
   * Multiworld §10 facts-as-keys — gated on profile.factsAsKeys;
   * degrades to undefined. Cap applies to the BEST evidence facts
   * (factIds arrive in evidence order).
   */
  private async collectGroundingQuotes({
    profile,
    companyId,
    callerScopes,
    factIds,
    userId,
  }: {
    profile: RetrievalProfile;
    companyId: string;
    callerScopes: string[];
    factIds: string[];
    userId?: string | undefined;
  }): Promise<Map<string, string> | undefined> {
    if (!profile.factsAsKeys || !this.episodeLane) return undefined;
    if (factIds.length === 0) return undefined;
    if (getAbortSignal()?.aborted) return undefined;
    const quotes = await this.episodeLane.groundingQuotes({
      companyId,
      factIds: factIds.slice(0, profile.factsAsKeysCap),
      callerScopes,
      userId,
    });
    return quotes.size > 0 ? quotes : undefined;
  }

  /**
   * Keep the top-ranked NOISE_FILTER_KEEP_FRACTION of a section's
   * lines (cross-encoder relevance vs the query), preserving the
   * section's original order. Two inert paths: short sections pass
   * untouched, and an exact-identity permutation reads as "no ranking
   * signal" (the provider's failure fallback) — everything survives.
   */
  private async noiseFilterLines(query: string, lines: string[]): Promise<string[]> {
    if (lines.length <= NOISE_FILTER_MIN_LINES || !this.crossEncoder) {
      return lines;
    }
    const perm = await this.crossEncoder.rerank(
      query,
      lines.map((l) => ({ label: l, body: '' })),
    );
    if (perm.every((p, i) => p === i)) return lines;
    const keepCount = Math.max(
      NOISE_FILTER_MIN_LINES,
      Math.ceil(lines.length * NOISE_FILTER_KEEP_FRACTION),
    );
    const keep = new Set(perm.slice(0, keepCount));
    return lines.filter((_, i) => keep.has(i));
  }

  /** V12 §2 read side — gated on profile.digestEvidence; degrades [].
   *  V13 gate-shaping: under digestLanes='summary_ku' the narrative
   *  block renders only for summary/recency-routed questions (the
   *  lanes that took the measured strict gains) — everywhere else it
   *  measurably bleeds (abstention −7.5, summarization nugget −1.9). */
  private async collectDigestLines(opts: {
    profile: RetrievalProfile;
    lane: LaneId | null;
    companyId: string;
    userId?: string | undefined;
    callerScopes: string[];
  }): Promise<string[]> {
    if (!opts.profile.digestEvidence || !this.digestLane) return [];
    if (
      opts.profile.digestLanes === 'summary_ku' &&
      opts.lane !== 'summary' &&
      opts.lane !== 'recency'
    ) {
      return [];
    }
    if (getAbortSignal()?.aborted) return [];
    // Audit 2026-08-19 P1 → 0087: digests now carry per-user policy
    // metadata (userScopes) — the lane applies the fail-closed policy
    // in SQL, so a user-scoped request reads only purely tenant-global
    // digests and its own single-user digests.
    return this.digestLane
      .digestLines({
        companyId: opts.companyId,
        userId: opts.userId,
        includePii: opts.callerScopes.includes('brain:read_pii'),
      })
      .then((v) => v ?? []);
  }

  /** #876 read side — the community summaries, for summary-routed questions only; degrades []. */
  private async collectCommunityLines(opts: {
    profile: RetrievalProfile;
    lane: LaneId | null;
    companyId: string;
    query: string;
  }): Promise<string[]> {
    if (!opts.profile.communityEvidence || opts.lane !== 'summary' || !this.communityLane) {
      return [];
    }
    if (getAbortSignal()?.aborted) return [];
    return this.communityLane.communityLines({ companyId: opts.companyId, query: opts.query });
  }

  /**
   * V10 §2: the history suffixes for evidence facts that superseded an
   * older value. Gated on the profile; degrades to undefined.
   */
  private async collectUpdateStories({
    profile,
    companyId,
    callerScopes,
    factIds,
    userId,
  }: {
    profile: RetrievalProfile;
    companyId: string;
    callerScopes: string[];
    factIds: string[];
    userId?: string | undefined;
  }): Promise<Map<string, string> | undefined> {
    if (!profile.updateStoryRendering || !this.updateStory) return undefined;
    if (factIds.length === 0) return undefined;
    if (getAbortSignal()?.aborted) return undefined;
    return this.updateStory.previousStories({
      companyId,
      factIds,
      callerScopes,
      userId,
    });
  }

  /**
   * Verbatim L0 quotes, one deduped section from four flag-gated lanes:
   * episodic BM25 (P2) — question-driven turn quotes; provenance
   * excerpts (A1) — source turns of the selected evidence facts;
   * segment lane (R1) — multi-turn segments retrieved on their own
   * dense+BM25 merit; mention-scan (V9 §2) — the coverage-first
   * session-mention record for ordering questions.
   */
  private async collectTranscriptLines(
    {
      profile,
      companyId,
      query,
      callerScopes,
      factIds,
      userId,
      dto,
    }: {
      profile: RetrievalProfile;
      companyId: string;
      query: string;
      callerScopes: string[];
      factIds: string[];
      userId?: string | undefined;
      dto?: SearchDto | undefined;
    },
    timelineActive: boolean,
  ): Promise<string[]> {
    const asOf = asOfOf(dto);
    const active = wantsVerbatimEvidence(profile, query);
    if (getAbortSignal()?.aborted) return [];
    // V9 §2: under timelineEvidence='scan' the ordering dispatch is
    // served by the mention-scan lane (coverage-first, one line per
    // session) INSTEAD of the top-K segment appendix — the appendix
    // still runs for the 'always' verbatim profile and for 'routed'.
    const scanActive = timelineActive && profile.timelineEvidence === 'scan' && !!this.mentionScan;
    // The lanes are independent reads — run them concurrently
    // (audit W4 carried: they used to be sequential awaits).
    // Segments compete for the prompt on their own retrieval merit —
    // an 'always' verbatim profile runs them; the shape-conditioned
    // default does not (they measurably distract on assistant chats);
    // 'fused' retrieves them as scored SearchHits inside search, so
    // appending them here would duplicate the evidence.
    const [
      laneLines = [],
      sourceLines = [],
      segmentLines = [],
      scanLines = [],
      windowLines = [],
      assistantLines = [],
    ] = await Promise.all([
      active
        ? this.episodeLane
            ?.transcriptLines({
              asOf,
              companyId,
              query,
              callerScopes,
              userId,
              limit: profile.quotesPerPrompt,
            })
            .then((v) => v ?? [])
        : [],
      active
        ? this.episodeLane
            ?.sourceExcerpts({
              companyId,
              factIds,
              callerScopes,
              userId,
              cap: profile.sourceExcerptsCap,
            })
            .then((v) => v ?? [])
        : [],
      profile.verbatimEvidence === 'always' || (timelineActive && !scanActive)
        ? this.segmentLane
            ?.transcriptLines({
              companyId,
              query,
              callerScopes,
              userId,
              topK: profile.segmentTopK,
              rerank: profile.segmentRerank,
            })
            .then((v) => v ?? [])
        : [],
      scanActive
        ? this.mentionScan
            ?.mentionLines({
              companyId,
              query,
              callerScopes,
              userId,
              // V10 §3: the ordering frame asks for distinct aspect
              // items, so repeats collapse at the record level too.
              dedupeAspects: profile.orderingFrame,
              scan: scanTuning(profile),
              lex: profile.coverageLexMode,
            })
            .then((v) => v ?? [])
        : [],
      // V13 raw-window lane: gated on its OWN flag, not the verbatim
      // mode — the hybrid-substrate leg must be measurable on the
      // default shape-conditioned profile.
      profile.rawWindow
        ? this.episodeLane
            ?.rawWindows({
              companyId,
              factIds,
              callerScopes,
              userId,
              anchors: RAW_WINDOW_MAX_ANCHORS,
              span: profile.rawWindowSpan,
            })
            .then((v) => v ?? [])
        : [],
      // Multiworld §10 assistant lane: role-filtered verbatim over
      // L0 — same own-flag gating as raw-window, measurable on the
      // default profile.
      profile.assistantLane
        ? this.episodeLane
            ?.assistantTurns({
              asOf,
              companyId,
              query,
              callerScopes,
              userId,
              limit: Math.min(profile.assistantLaneTopK, ASSISTANT_LANE_MAX_TOPK),
              match: profile.assistantLaneMatch,
            })
            .then((v) => v ?? [])
        : [],
    ]).then((lanes) => lanes.map((l) => l ?? []));
    return [
      ...new Set([
        ...scanLines,
        ...assistantLines,
        ...windowLines,
        ...segmentLines,
        ...sourceLines,
        ...laneLines,
      ]),
    ];
  }

  /**
   * V8 §1: derived insights (aggregates + summaries) for the prompt's
   * dedicated section. Gated on wantsInsightEvidence; degrades to [].
   */
  private async collectInsightLines(opts: {
    profile: RetrievalProfile;
    lane: LaneId | null;
    companyId: string;
    query: string;
    callerScopes: string[];
    userId?: string | undefined;
  }): Promise<string[]> {
    const { profile, lane, companyId, query, callerScopes, userId } = opts;
    if (!wantsInsightEvidence(profile, lane)) return [];
    if (getAbortSignal()?.aborted) return [];
    // V10 §4: under 'query_arc' the slot is assembled at read time
    // from the atomic fact record instead of retrieved from stored
    // insight rows.
    if (profile.insightEvidence === 'query_arc') {
      if (!this.queryArc) return [];
      return this.queryArc
        .arcLines({
          companyId,
          query,
          callerScopes,
          userId,
          scan: scanTuning(profile),
          lex: profile.coverageLexMode,
        })
        .then((v) => v ?? []);
    }
    if (!this.insightLane) return [];
    return this.insightLane
      .insightLines({ companyId, query, callerScopes, userId })
      .then((v) => v ?? []);
  }

  /**
   * Turns of this scope remembered but not yet read by the extraction
   * (EpisodeLaneService.pendingTurns) — the working memory between a
   * write and its facts. Never rejects.
   */
  private async collectPendingTurns(opts: {
    companyId: string;
    callerScopes: string[];
    userId?: string | undefined;
  }): Promise<string[]> {
    if (!this.episodeLane || getAbortSignal()?.aborted) return [];
    return this.episodeLane.pendingTurns(opts).catch(() => []);
  }

  /**
   * T7 instruction lane — the read half: the standing instructions the
   * memory files under the `instruction` predicate for this caller
   * (InstructionLaneService — one indexed read, no search). Launched
   * beside the main search by the orchestrator; collectSections awaits
   * it. Resolves [] when the lane is off, the request is already
   * aborted, the service is not wired, or the read fails — never
   * rejects.
   */
  startInstructionProbe({
    profile,
    companyId,
    callerScopes,
    dto,
  }: {
    profile: RetrievalProfile;
    companyId: string;
    callerScopes: string[];
    dto?: SearchDto | undefined;
  }): Promise<string[]> {
    if (!profile.lanes.has('instruction') || !this.instructionLane) return Promise.resolve([]);
    if (getAbortSignal()?.aborted) return Promise.resolve([]);
    return withSpan('synthesize.instruction_probe', () =>
      (this.instructionLane as InstructionLaneService).instructionLines({
        companyId,
        callerScopes,
        userId: dto?.userId,
      }),
    ).catch((e: unknown) => {
      this.logger.warn(
        `instruction probe failed (companyId=${companyId}): ${(e as Error).message}`,
      );
      return [];
    });
  }

  /**
   * Who is asking (asker.ts): the caller's user as the memory knows them
   * (ingest/user-entity.ts) — the same read the ingest path names the
   * speaker with. No userId, no entity yet, or a failed read ⇒ undefined.
   * The name is null until the memory has learned one (the userId
   * placeholder is not a name).
   */
  private async collectAsker(opts: {
    companyId: string;
    userId?: string | undefined;
  }): Promise<Asker | undefined> {
    if (!opts.userId || !this.users) return undefined;
    const own = await this.users.resolve(opts.companyId, opts.userId);
    return own ? { entityId: own.id, name: own.named ? own.name : null } : undefined;
  }

  /** The asker read, launched beside the main search (the instruction-probe idiom). */
  startAskerProbe(opts: {
    companyId: string;
    userId?: string | undefined;
  }): Promise<Asker | undefined> {
    return this.collectAsker(opts).catch((e: unknown) => {
      this.logger.warn(`asker read failed (companyId=${opts.companyId}): ${(e as Error).message}`);
      return undefined;
    });
  }

  /**
   * T7: standing user instructions for the prompt's dedicated section.
   * UNCONDITIONAL (IF questions are deliberately neutral — no lexical
   * route can fire): the probe's instruction-shaped facts merge with any
   * already in the evidence. undefined when the lane is off or nothing
   * qualifies; probe failures degrade to evidence-only.
   */
  private async collectStandingInstructions(opts: {
    profile: RetrievalProfile;
    companyId: string;
    callerScopes: string[];
    evidence: SearchHit[];
    dto?: SearchDto;
    instructionProbe?: Promise<string[]> | undefined;
  }): Promise<string[] | undefined> {
    if (!opts.profile.lanes.has('instruction')) return undefined;
    const filed = await (opts.instructionProbe ?? this.startInstructionProbe(opts));
    // The filed instructions first, then any instruction-shaped fact the
    // evidence itself carries, deduplicated on the text.
    const seen = new Set<string>();
    const list: string[] = [];
    for (const text of [...filed, ...extractStandingInstructions(opts.evidence)]) {
      const key = text.trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      list.push(text.trim());
    }
    return list.length > 0 ? list.slice(0, INSTRUCTIONS_CAP) : undefined;
  }
}

/**
 * The transcript with the pending turns appended, a turn the relevance
 * lanes already quoted appearing once (as the pending line: its mark is
 * what tells the generator it is newer than every fact).
 */
function withPendingTurns(transcript: string[], pending: string[]): string[] {
  if (pending.length === 0) return transcript;
  const unmark = (l: string) => l.replace(` ${PENDING_MARK}]`, ']');
  const pendingKeys = new Set(pending.map(unmark));
  return [...transcript.filter((l) => !pendingKeys.has(l)), ...pending];
}
