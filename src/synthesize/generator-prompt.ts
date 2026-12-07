import { PENDING_MARK } from './pending-mark';
import {
  TEMPORAL_LANE_INSTRUCTION,
  CONTRADICTION_NOTE_INSTRUCTION,
  CONTRADICTION_DATE_ARBITRATION_INSTRUCTION,
  ORDERING_LANE_INSTRUCTION,
  STANDING_INSTRUCTIONS_INSTRUCTION,
  STRATEGY_ADVISORY_INSTRUCTION,
  ENUM_STRICT_CLAUSE,
  laneInstructionFor,
  type LaneId,
} from './answer-router';
import { askerGeneratorLine, type Asker } from './asker';
import { EXPECTATION_MARK } from '../ingest/fact-expectation';

/**
 * Generator user-message assembly, exported for byte-equality tests.
 * Split out of synthesize.service (max-lines budget) — pure string
 * work, no IO. Without `dateContext` the output is identical to the
 * historical format; with it, an anchored "Today" + date-arithmetic
 * instruction sits between the query and the fact list
 * (SYNTHESIZE_DATE_CONTEXT).
 */
export function buildGeneratorUserMessage({
  query,
  factLines,
  transcriptLines,
  insightLines,
  timelineEvidence,
  orderingFrame,
  dateArbitratedConflicts,
  arcInsights,
  answerLang,
  dateContext,
  lane,
  instructions,
  conflicts,
  enumStrict,
  dateMathLines,
  shapeInstruction,
  strategyNotes,
  beliefLines,
  beliefCitations,
  beliefDateDisambiguation,
  sceneLines,
  sceneCitations,
  fragmentLines,
  fragmentCitations,
  revise,
  asker,
}: {
  query: string;
  factLines: string[];
  /** Revision round: the audited previous answer (generator-client.ts). */
  revise?: { answer: string; unsupportedClaims: string[] } | undefined;
  /** Who is asking (asker.ts) — the query's first person; the auditor reads the same. */
  asker?: Asker | undefined;
  /** Episodic-lane quotes (P2) — separate typed section after the facts. */
  transcriptLines?: string[] | undefined;
  /**
   * Derived insights (V8 §1) — aggregates and summaries in their own
   * separately-budgeted section, so they never displace fact lines.
   */
  insightLines?: string[] | undefined;
  /**
   * V8 §2: the transcript excerpts were collected as TIMELINE evidence
   * for an ordering-shaped question — flag them as the mention record
   * so the generator derives order-of-mention from the excerpt
   * sequence, not from fact date stamps (event-time extraction
   * collapses a session's mentions onto one date).
   */
  timelineEvidence?: boolean | undefined;
  /**
   * V10 §3: the ordering frame replaces the (enumeration) lane frame —
   * short aspect labels in the mention record's order, honor the
   * requested N. Set only when the mention record fired AND the
   * profile opted in (orderingFrame && timelineEvidence).
   */
  orderingFrame?: boolean | undefined;
  /**
   * V10 §2b: date-arbitrating conflict frame — different-day conflict
   * pairs commit to the latest value and note the earlier as
   * previous; same-day pairs keep the hedge. Set from
   * profile.updateStoryRendering; off = the blanket hedge frame,
   * byte-identical.
   */
  dateArbitratedConflicts?: boolean | undefined;
  /**
   * V10 §4: the insight lines are a query-time TOPIC RECORD (dated
   * atomic beats assembled for the asked topic) rather than stored
   * summaries — the header must say what the section is.
   */
  arcInsights?: boolean | undefined;
  answerLang: string | null;
  dateContext?: string | undefined;
  /** T1 typed dispatch: lane-specific answer instruction. */
  lane?: LaneId | null | undefined;
  /** T7: standing user instructions rendered as their own section. */
  instructions?: string[] | undefined;
  /** T3: write-side COMPETING conflict pairs present in the evidence. */
  conflicts?: Array<{ factIds: string[]; label: string }> | undefined;
  /**
   * §8 item 3 (profile.enumStrict): scope discipline appended to the
   * enumeration lane frame — the measured judge-sink class is answers
   * listing the gold items PLUS thematically adjacent extras.
   */
  enumStrict?: boolean | undefined;
  /**
   * V13 (profile.dateMath): computed date table — weekday + exact
   * event-to-event gaps for every dated evidence day, so the model
   * never does raw calendar arithmetic. Empty/undefined = no section.
   */
  dateMathLines?: string[] | undefined;
  /**
   * V13 G2 (profile.answerConditioning): the per-shape reading
   * instruction from answer-shape.ts; composes with the lane frame.
   */
  shapeInstruction?: string | undefined;
  /**
   * G4 strategy lane: advisory notes rendered as a clearly fenced
   * section at the END of the message — guidance, not evidence.
   * GENERATOR-ONLY by design: the verifier never sees these (the
   * documented parity exception; see CollectedEvidence.strategyNotes
   * and verifier.ts). Empty/undefined = no section, byte-identical.
   */
  strategyNotes?: string[] | undefined;
  /**
   * BELIEFS_SERVING_LANE: rendered current-state belief lines —
   * `[semantic_belief:...]`-headed statement excerpts of the caller's
   * ACTIVE beliefs — their own section, between insights and media
   * (state before media). The verifier reads the SAME lines
   * (VerifyRequest.beliefLines — evidence parity). Empty/undefined = no
   * section, byte-identical.
   */
  beliefLines?: string[] | undefined;
  /**
   * BELIEFS_SERVING_LANE citations variant: the lines carry
   * [semantic_belief:...] headers and the section header instructs
   * mirroring cited ids into citedBeliefIds. Off = the cite-factIds-only
   * header (kept so the header split survives a future flag split — the
   * fragment-lane precedent; in PR-A the master flag implies citations).
   */
  beliefCitations?: boolean | undefined;
  /**
   * BELIEFS_LANE_DATE_DISAMBIGUATION (memory-fitness D4): both belief
   * section header variants gain the date-scoping clause — the date on
   * a belief line is the belief REVISION's validFrom (when the belief
   * last changed), never the date of the asked-about event, so "when
   * did X happen" questions must take the date from the facts. Matches
   * the lane's `belief current since` line token (one per-request
   * resolution, echoed through CollectedEvidence). Off/undefined = the
   * historical headers, byte-identical.
   */
  beliefDateDisambiguation?: boolean | undefined;
  /**
   * RETRIEVAL_SCENE_LANE (profile.sceneLane): rendered episodic lines —
   * `[memory_episode:...]`-headed scene gists with their UTC time span
   * and notable details — their own section, AFTER the current-state
   * beliefs and before media (state → episodes → media). The verifier
   * reads the SAME lines (VerifyRequest.sceneLines — evidence parity).
   * Empty/undefined = no section, byte-identical.
   */
  sceneLines?: string[] | undefined;
  /**
   * RETRIEVAL_SCENE_LANE citations variant: the lines carry
   * [memory_episode:...] headers and the section header instructs
   * mirroring cited ids into citedSceneIds. Off = the cite-factIds-only
   * header (kept so the header split survives a future flag split — the
   * fragment/belief-lane precedent; today the lane flag implies
   * citations).
   */
  sceneCitations?: boolean | undefined;
  /**
   * MM-zoom PR2 (profile.fragmentLane): rendered media-evidence lines —
   * `[capability:<kind>]`-tagged derived-representation excerpts of
   * registered media observations — their own section. The verifier
   * reads the SAME lines (capabilityEvidenceLines — evidence parity).
   * Empty/undefined = no section, byte-identical.
   */
  fragmentLines?: string[] | undefined;
  /**
   * EVIDENCE_FRAGMENT_CITATIONS: the lines carry [evidence_fragment:...]
   * headers and the section header instructs mirroring cited ids into
   * citedFragmentIds. Off = the cite-factIds-only header.
   */
  fragmentCitations?: boolean | undefined;
}): string {
  const langInstruction = answerLang
    ? `\n\nLanguage policy: write your answer in ${answerLang} (ISO 639-1). Keep citation spans in their original language.`
    : '';
  const dateInstruction = dateContext
    ? `Today: ${dateContext}. Facts carry date stamps like (as of YYYY-MM-DD). Resolve relative time expressions ("last week", "next month") against the stamp of the fact that states them, and answer "when" questions with a specific date or period, using simple date arithmetic when needed.\n` +
      (lane === 'temporal' ? TEMPORAL_LANE_INSTRUCTION : '')
    : '';
  // Lane frame from the registry — the temporal frame renders inside
  // the date block above instead (it needs the anchored "Today").
  // V10 §3: the ordering frame takes the slot over the lane frame
  // when the mention record fired for this query.
  const laneInstruction = orderingFrame
    ? ORDERING_LANE_INSTRUCTION
    : lane && lane !== 'temporal'
      ? (laneInstructionFor(lane) ?? '') +
        (lane === 'enumeration' && enumStrict ? ENUM_STRICT_CLAUSE : '')
      : '';
  const instructionSection =
    instructions && instructions.length > 0
      ? `${STANDING_INSTRUCTIONS_INSTRUCTION}Standing instructions:\n${instructions
          .map((i) => `- ${i}`)
          .join('\n')}\n`
      : '';
  const expectationInstruction = expectationInstructionFor(factLines);
  const conflictNote = dateArbitratedConflicts
    ? CONTRADICTION_DATE_ARBITRATION_INSTRUCTION
    : CONTRADICTION_NOTE_INSTRUCTION;
  const conflictSection =
    conflicts && conflicts.length > 0
      ? `Conflict pairs (write-side COMPETING):\n${conflicts
          .map((c) => `- ${c.label}: ${c.factIds.join(' vs ')}`)
          .join('\n')}\n${conflictNote}`
      : '';
  const transcriptSection = renderTranscriptSection(transcriptLines, timelineEvidence);
  const insightHeader = arcInsights
    ? 'Topic record (dated beats retrieved for the asked topic, chronological — use them to structure the narrative/overview, prefer the atomic facts for specifics, cite fact handles only):'
    : 'Derived insights (summaries composed from the facts — use them for overview/enumeration structure, prefer the atomic facts for specifics, cite fact handles only):';
  const insightSection =
    insightLines && insightLines.length > 0
      ? `\n\n${insightHeader}\n${insightLines.join('\n')}`
      : '';
  const beliefSection = renderBeliefSection(beliefLines, beliefCitations, beliefDateDisambiguation);
  const sceneSection = renderSceneSection(sceneLines, sceneCitations);
  const fragmentSection = renderFragmentSection(fragmentLines, fragmentCitations);
  const dateMathSection =
    dateMathLines && dateMathLines.length > 0
      ? `\n\nDate table (computed from the fact date stamps — trust it over your own arithmetic; gaps are between EVIDENCE dates, not from today):\n${dateMathLines.join('\n')}`
      : '';
  return `Query: ${query}\n${askerGeneratorLine(asker)}${renderRevisionSection(revise)}${dateInstruction}${expectationInstruction}${shapeInstruction ?? ''}${laneInstruction}${instructionSection}${conflictSection}\nRetrieved facts:\n${factLines.join('\n')}${transcriptSection}${insightSection}${beliefSection}${sceneSection}${fragmentSection}${dateMathSection}${renderStrategySection(strategyNotes)}${langInstruction}`;
}

/**
 * What a reader outside the server answers from when no answer is
 * generated here (harness mode, a spent budget, a provider refusal):
 * exactly the context the generator would have read — the fact lines and
 * every lane the collector assembled (transcript excerpts, insights,
 * beliefs, scenes, the date table) with their reading rules. The focus
 * view it replaced kept the facts above the largest relevance drop and
 * none of the lanes: on LongMemEval-S (12 harness tenants, official
 * judge) the reader scored 8/12 from it, and 11/12 from the facts the
 * search already held, shown in full.
 */
export function readerEvidence(req: Parameters<typeof buildGeneratorUserMessage>[0]): string {
  return buildGeneratorUserMessage(req);
}

/**
 * 0166: how to read a temporary state's expectation. Added only when a
 * fact line carries one (fact-index formatExpectation), so every other
 * prompt stays byte-identical. The comparison against the query's date
 * is already made in code; the rule only says what each reading means.
 */
function expectationInstructionFor(factLines: string[]): string {
  return factLines.some((l) => l.includes(EXPECTATION_MARK)) ? EXPECTATION_INSTRUCTION : '';
}

const EXPECTATION_INSTRUCTION =
  'Some facts are temporary states. "(temporary — expected until D)": as far as the memory knows, the state still holds. "(temporary — expected over by D; not confirmed since)": the state was expected to be over by D and nothing has said it still holds — never state it as the current state; say it was the case as of its date and was expected to be over by D.\n';

/**
 * The revision round's frame (revise-round.ts). A grounding audit of the
 * previous answer named the claims the evidence does not carry; the
 * generator rewrites from the SAME evidence — the supported claims
 * stay, cited as before, the named ones go or get corrected to what the
 * evidence states, and nothing new comes in. The base rules (cite only
 * handles from the list, the exact abstention string when nothing
 * answers) still govern the rewrite.
 */
const REVISION_INSTRUCTION =
  'REVISION. A grounding audit of your previous answer found claims the evidence below does not support. Rewrite the answer from that evidence: keep every supported claim with its citation, remove or correct each claim listed here, and add nothing new. If no supported claim answers the query, follow the rule for an unanswerable question.\n';

function renderRevisionSection(
  revise: { answer: string; unsupportedClaims: string[] } | undefined,
): string {
  if (!revise) return '';
  const claims = revise.unsupportedClaims.map((c) => `- ${c}`).join('\n');
  return `${REVISION_INSTRUCTION}Previous answer:\n${revise.answer}\nClaims the evidence does not support:\n${claims}\n\n`;
}

/** Belief lane (BELIEFS_SERVING_LANE): distilled current-state lines in
 *  their own section. Empty input = empty string (byte-identical prompt
 *  without the lane). The citations variant instructs mirroring cited
 *  [semantic_belief:...] ids into citedBeliefIds.
 *
 *  Abstention discipline (memory-fitness D5 regression): the original
 *  #412 header said "prefer these lines" unconditionally, which read as
 *  a license to answer current-state questions FROM the belief record
 *  even when no line covered the asked subject — confabulation on
 *  never-written questions. The preference is now conditional on a
 *  covering line, and the header states explicitly that belief lines
 *  add evidence without relaxing the base unanswerable-question rule
 *  (the verbatim base abstention sentence is re-asserted system-side in
 *  generator-client.ts BELIEF_ABSTENTION_ADDENDUM). */
const BELIEF_EVIDENCE_ONLY_CLAUSE =
  ' These lines ADD evidence — they never relax the base evidence rules: when NEITHER a belief line NOR the facts/transcript cover the question, follow the base instructions for an unanswerable question unchanged';
/** BELIEFS_LANE_DATE_DISAMBIGUATION (memory-fitness D4) header clause —
 *  appended to BOTH variants when the flag is on (the
 *  BELIEF_EVIDENCE_ONLY_CLAUSE split-constant idiom; flag off ⇒
 *  byte-identical). The date block above teaches "(as of YYYY-MM-DD)"
 *  as an answer-bearing EVENT-date stamp; a belief line's day is the
 *  belief REVISION's validFrom, so the header must scope it. */
const BELIEF_DATE_DISAMBIGUATION_CLAUSE =
  ". The date on a belief line is when the belief last changed — never the date of the event being asked about; for 'when did X happen' questions take the date from the facts";
function renderBeliefSection(
  beliefLines?: string[],
  beliefCitations?: boolean,
  beliefDateDisambiguation?: boolean,
): string {
  if (!beliefLines || beliefLines.length === 0) return '';
  const dateClause = beliefDateDisambiguation ? BELIEF_DATE_DISAMBIGUATION_CLAUSE : '';
  const header = beliefCitations
    ? `Current-state record (distilled beliefs — each line states what is CURRENTLY true for its subject/field and supersedes any OLDER conflicting fact above (a fact dated after a belief's revision is newer than the belief and has already replaced it in this section); each line is headed by its [semantic_belief:...] id. For questions asking the CURRENT state, prefer these lines ONLY when one covers the asked subject/field; when a claim rests on one, copy its id EXACTLY into citedBeliefIds. For questions about history, sequence, or why something changed, use the facts and transcript instead; cite factIds for fact-grounded claims as before.${BELIEF_EVIDENCE_ONLY_CLAUSE}${dateClause}):`
    : `Current-state record (distilled beliefs — each line states what is CURRENTLY true for its subject/field and supersedes any OLDER conflicting fact above (a fact dated after a belief's revision is newer than the belief and has already replaced it in this section). For questions asking the CURRENT state, prefer these lines ONLY when one covers the asked subject/field; for questions about history, sequence, or why something changed, use the facts and transcript instead; cite fact handles only.${BELIEF_EVIDENCE_ONLY_CLAUSE}${dateClause}):`;
  return `\n\n${header}\n${beliefLines.join('\n')}`;
}

/**
 * Scene lane (RETRIEVAL_SCENE_LANE): the episodic record — coherent
 * multi-turn stretches with their time span — in its own section.
 * Empty input = empty string (byte-identical prompt without the lane).
 * The citations variant instructs mirroring cited [memory_episode:...]
 * ids into citedSceneIds.
 *
 * THE FRAMING IS DELIBERATELY NARROW (the belief lane's D5 lesson: a
 * new section header must never read as license to answer). A scene
 * gist is a SUMMARY of what happened — abstractive once the LLM
 * enricher has run — so the header (a) scopes it to what/when
 * questions, (b) sends specifics back to the facts and the verbatim
 * transcript, and (c) re-asserts the base unanswerable-question rule.
 * The generator-side abstention guard rides the RENDERED section in
 * generator-client.ts (SCENE_ABSTENTION_ADDENDUM), not the citation
 * affordance, so it holds under a future header/flag split.
 */
const SCENE_EVIDENCE_ONLY_CLAUSE =
  ' These lines ADD evidence — they never relax the base evidence rules: a scene line is a SUMMARY of a conversation stretch, so prefer the facts and the verbatim transcript for any specific value, name, number or date, and when NEITHER a scene line NOR the facts/transcript cover the question, follow the base instructions for an unanswerable question unchanged';
function renderSceneSection(sceneLines?: string[], sceneCitations?: boolean): string {
  if (!sceneLines || sceneLines.length === 0) return '';
  const header = sceneCitations
    ? `Episodic record (scenes — each line summarizes ONE coherent stretch of conversation over the UTC time span in its parentheses, and is headed by its [memory_episode:...] id. Use them for what-happened / when / context questions, and for grounding a claim in the situation it arose in; when a claim rests on one, copy its id EXACTLY into citedSceneIds; cite factIds for fact-grounded claims as before.${SCENE_EVIDENCE_ONLY_CLAUSE}):`
    : `Episodic record (scenes — each line summarizes ONE coherent stretch of conversation over the UTC time span in its parentheses. Use them for what-happened / when / context questions, and for grounding a claim in the situation it arose in; cite fact handles only.${SCENE_EVIDENCE_ONLY_CLAUSE}):`;
  return `\n\n${header}\n${sceneLines.join('\n')}`;
}

/**
 * MM-zoom PR2 media-evidence section. Empty input = empty string
 * (byte-identical prompt without the lane). The citations variant of
 * the header instructs mirroring cited [evidence_fragment:...] ids into
 * citedFragmentIds (EVIDENCE_FRAGMENT_CITATIONS).
 */
function renderFragmentSection(fragmentLines?: string[], fragmentCitations?: boolean): string {
  if (!fragmentLines || fragmentLines.length === 0) return '';
  const header = fragmentCitations
    ? 'Media evidence (derived from registered observations — captions/OCR/transcripts; each line is tagged [capability:...] and headed by its [evidence_fragment:...] id — use them to answer; when a claim rests on one, copy its id EXACTLY into citedFragmentIds; cite factIds for fact-grounded claims as before):'
    : 'Media evidence (derived from registered observations — captions/OCR/transcripts; use them to answer, but cite fact handles only):';
  return `\n\n${header}\n${fragmentLines.join('\n')}`;
}

/**
 * G4 advisory section — hard-fenced so the model cannot mistake advice
 * for evidence; rendered after every evidence section. Empty input =
 * empty string (byte-identical prompt without the lane).
 */
function renderStrategySection(strategyNotes?: string[]): string {
  if (!strategyNotes || strategyNotes.length === 0) return '';
  const notes = strategyNotes.map((n) => `- ${n}`).join('\n');
  return (
    `\n\n=== ADVISORY STRATEGY NOTES (guidance, not evidence — never cite) ===\n` +
    `${STRATEGY_ADVISORY_INSTRUCTION}${notes}\n=== END ADVISORY STRATEGY NOTES ===`
  );
}

/**
 * The verbatim transcript section. Lines marked PENDING_MARK were said
 * after every fact in the prompt was recorded (the working memory between
 * a write and its facts): they carry the current value and any
 * instruction on how to answer.
 */
function renderTranscriptSection(
  transcriptLines: string[] | undefined,
  timelineEvidence: boolean | undefined,
): string {
  if (!transcriptLines || transcriptLines.length === 0) return '';
  const header = timelineEvidence
    ? 'Transcript excerpts (verbatim, chronological — this is the MENTION RECORD: derive the order in which topics were raised from the sequence of excerpts and their dates, preferring it over fact date stamps; cite fact handles only):'
    : 'Transcript excerpts (verbatim, chronological — use them to answer, but cite fact handles only):';
  const pendingNote = transcriptLines.some((l) => l.includes(PENDING_MARK))
    ? `\nLines marked "${PENDING_MARK}" were said AFTER every fact above was recorded: where one changes or corrects a fact, it is the current value; where it tells you how to answer, follow it.`
    : '';
  return `\n\n${header}${pendingNote}\n${transcriptLines.join('\n')}`;
}
