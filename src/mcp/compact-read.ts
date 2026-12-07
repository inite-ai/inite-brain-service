import type { SearchHit } from '../search/search.types';
import type { EntityProfile, TimelineEvent } from '../entities/entities.service';
import { isoString } from '../common/surreal-date';
import type { LinkedSourceResult } from '../contracts/search/search.schema';
import { hasOrdinalCue } from '../search/internals/query-structure';

/** What SearchService.search returns, as compact reads it. */
interface SearchOut {
  results: SearchHit[];
  degraded?: unknown;
  /** The server-models notice (#945), when a provider refusal degraded the search. */
  notice?: unknown;
  linked?: unknown;
}

/**
 * What search_knowledge hands a model by default: the evidence, not the
 * engine's bookkeeping. The full response is built for the REST surface
 * and for debugging — per-fact score breakdowns, every record id, trust
 * keys, both date fields — and measured on a key-less stand (2026-10-29)
 * one answer cost 3545 tokens where all ten raw turns it was distilled
 * from cost 138: the memory spent 27× the context it should save. 44% of
 * it was the score breakdown, a quarter record ids, ~7% the facts.
 *
 * Compact keeps exactly what an answer is made of: the entity's name and
 * id (get_entity_timeline / get_entity_profile take it), each fact's
 * predicate, value and the day it holds from, its status only when it is
 * not the current value, and the 1-hop relations as one line each —
 * minus those that restate a fact already listed. `detail: "full"`
 * returns the old shape. Key names are unchanged, so a reader of
 * `results[].canonicalName` / `facts[].predicate` / `facts[].object`
 * (the plugin's recall hook) reads both.
 */
interface CompactSearchHit {
  canonicalName: string;
  entityId: string;
  facts: Array<{
    predicate: string;
    object: string;
    since?: string;
    until?: string;
    /** A temporary state's expected end (0166), shown while the value is open. */
    expectedUntil?: string;
    status?: string;
  }>;
  relations?: string[];
}

export interface CompactSearchResponse {
  results: CompactSearchHit[];
  /** Passed through: what the search could not do this time, and connector hits (content). */
  degraded?: unknown;
  notice?: unknown;
  linked?: unknown;
}

export function compactSearch(out: SearchOut): CompactSearchResponse {
  return {
    ...(out.degraded !== undefined ? { degraded: out.degraded } : {}),
    ...(out.notice !== undefined ? { notice: out.notice } : {}),
    ...(out.linked !== undefined ? { linked: out.linked } : {}),
    results: out.results.map((hit) => {
      const facts = hit.facts.map((f) => {
        const since = day(f.validFrom);
        const until = day(f.validUntil);
        const expected = until ? undefined : day(f.expectedUntil);
        return {
          predicate: f.predicate,
          object: f.object,
          ...(since ? { since } : {}),
          ...(until ? { until } : {}),
          ...(expected ? { expectedUntil: expected } : {}),
          ...(f.status && f.status !== 'active' ? { status: f.status } : {}),
        };
      });
      const stated = new Set(facts.map((f) => `${f.predicate}\u0000${norm(f.object)}`));
      const relations = (hit.relations ?? [])
        .filter((r) => !stated.has(`${r.kind}\u0000${norm(r.peer)}`))
        .map((r) => (r.direction === 'in' ? `← ${r.kind} ${r.peer}` : `→ ${r.kind} ${r.peer}`));
      return {
        canonicalName: hit.canonicalName,
        entityId: hit.entityId,
        facts,
        ...(relations.length > 0 ? { relations } : {}),
      };
    }),
  };
}

/** YYYY-MM-DD of an instant, or undefined; the sentinel "unknown start" is dropped. */
function day(v: unknown): string | undefined {
  // The driver hands datetimes as its own DateTime objects, not strings
  // (the #814 trap) — one reader for every shape.
  const d = (v === null || v === undefined ? '' : isoString(v)).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) && !d.startsWith('1970-') ? d : undefined;
}

function norm(s: string): string {
  return s.trim().toLowerCase();
}

/**
 * get_entity_timeline, compact: the same events without the provenance
 * blob each one carried (document, episodes, evidence, indexer
 * candidates, origin key — get_fact_provenance serves that for one fact),
 * which was most of the 2784 tokens one user's eleven-fact timeline cost.
 * A recorded event keeps its value and the day it held from; a retraction
 * keeps the day and the fact it retracted. `id` is the fact's record id,
 * the handle get_fact_provenance takes and a retraction points at.
 */
export type CompactTimelineEvent =
  | { type: 'recorded'; id: string; predicate: string; object: string; since?: string }
  | { type: 'retracted'; id: string; on?: string; supersededBy?: string; reason?: string };

export function compactTimeline(out: { entityId: string; events: TimelineEvent[] }): {
  entityId: string;
  events: CompactTimelineEvent[];
} {
  return {
    entityId: out.entityId,
    events: out.events.map((e): CompactTimelineEvent => {
      if (e.type === 'fact.recorded') {
        const since = day(e.validFrom);
        return {
          type: 'recorded',
          id: e.factId,
          predicate: e.predicate,
          object: e.object,
          ...(since ? { since } : {}),
        };
      }
      const on = day(e.at);
      return {
        type: 'retracted',
        id: e.factId,
        ...(on ? { on } : {}),
        ...(e.supersededBy ? { supersededBy: e.supersededBy } : {}),
        ...(typeof e.reason === 'string' && e.reason ? { reason: e.reason } : {}),
      };
    }),
  };
}

/**
 * search_knowledge's default view — the fovea. The compact view hands
 * every fact of every matched entity whatever was asked (on a ten-turn
 * memory the same 442 tokens for each question, three times the 138 the
 * raw turns cost). The focus view keeps what the question is about and
 * spends on it the cheapest faithful form:
 *
 *  - SELECT: every fact the search returned (its fact budget bounds
 *    the view). A largest-drop cut (Adaptive-k) used to keep the one or
 *    two facts worded like the question; on LongMemEval-S (harness mode,
 *    28 questions, official judge) a reader scored 17/28 from that view
 *    and 21/28 from every retrieved fact laid out by day.
 *  - ORDER: by date, one heading per day, the way every 90+ memory on
 *    LongMemEval-S hands evidence over: counting, ordering, the latest
 *    value and "how long ago" are read off a timeline, not a ranking.
 *  - SPEND: facts grouped by the turn they were read from; a group is
 *    shown as its facts or as that turn quoted, whichever costs fewer
 *    tokens. So the evidence never costs more than the raw it came from,
 *    and the memory's own value — choosing the turns that matter among
 *    all of them, and only current values — is what the reader pays for.
 *  - LINKS: a relation is shown only when it connects the entities kept
 *    (a peer that is itself kept, or shared by two kept entities — the
 *    hop a "where do my sister's colleagues live" answer needs).
 *  - MORE: one line saying how much was left out and how to get it
 *    (detail "compact": every fact, with entity ids for the timeline and
 *    profile tools; "full": everything).
 */
export interface FocusSourceTurn {
  episodeId: string;
  text: string;
  at: string;
  speaker?: string | undefined;
}

/** A belief (src/synthesize/belief-lane.service.ts) in the focus pool. */
export interface FocusBelief {
  beliefId: string;
  subject: string;
  statement: string;
  since?: string;
  /** The cross-encoder's relevance of the statement to the query. */
  relevance: number;
}

export interface FocusOptions {
  topRelations?: boolean;
  /**
   * The question. An ordinal one ("the second song", hasOrdinalCue)
   * keeps a kept fact's siblings — the same entity's other values of
   * the same predicate — beside it, oldest first.
   */
  query?: string;
}

export const QUOTE_MAX_CHARS = 400;
/** Linked-source answers (W7) shown per source, and the excerpt kept of each. */
const LINKED_HITS = 3;
const LINKED_SNIPPET_CHARS = 200;

export type Kept = { hit: SearchHit; fact: SearchHit['facts'][number] };

/** The facts the question is about (SELECT above), best first, and how many were left. */
export function focusSelect(
  out: SearchOut,
  opts: FocusOptions = {},
  beliefs: FocusBelief[] = [],
): { kept: Kept[]; beliefs: FocusBelief[]; order: Array<Kept | FocusBelief>; omitted: number } {
  const all: Kept[] = out.results.flatMap((hit) => hit.facts.map((fact) => ({ hit, fact })));
  const ranked = rankUnits(rankByRelevance(all), beliefs);
  if (ranked.length === 0) return { kept: [], beliefs: [], order: [], omitted: 0 };
  // Every retrieved fact stays: the search's own fact budget bounds the
  // view. The largest-drop cut (Adaptive-k) kept the one or two facts
  // that matched the question's wording, which starves exactly the
  // questions memory exists for — counting across sessions, ordering,
  // updates, preferences — whose items share no wording with each other.
  const cut = ranked.map((r) => r.unit);
  // A dispute is shown whole: the other side of a kept competing value
  // stays whatever it scored, or the cut would settle the conflict the
  // memory deliberately left open. A facet's best fact (search
  // facet-coverage.ts) stays too: it was chosen against the facet it
  // answers, and against the whole question it ranks below the cut by
  // construction — "Facebook reach and influencer reach" kept two
  // Facebook facts and no influencer one.
  const keptFacts = cut.filter(isKept);
  const disputed = new Set(keptFacts.filter((x) => x.fact.status === 'competing').map(slotOf));
  for (const { unit } of ranked) {
    if (!isKept(unit) || cut.includes(unit)) continue;
    const otherSide = unit.fact.status === 'competing' && disputed.has(slotOf(unit));
    if (otherSide || unit.fact.breakdown?.facet !== undefined) cut.push(unit);
  }
  const order = opts.query && hasOrdinalCue(opts.query) ? withSiblings(cut, all) : cut;
  const kept = order.filter(isKept);
  const keptBeliefs = order.filter((u): u is FocusBelief => !isKept(u));
  return {
    kept,
    beliefs: keptBeliefs,
    order,
    omitted: all.length + beliefs.length - order.length,
  };
}

/**
 * Each kept fact with its siblings — the other values its entity holds
 * for the same predicate — in their place, oldest first. "The chorus in
 * the second song" is one of two `wrote_song` values: the cut kept the
 * first by relevance (the second scored nothing better against a
 * question that names neither), and "second" is only answerable with the
 * series shown whole and in order. Siblings come from the retrieved
 * facts only; a series is never read past what the search returned.
 */
function withSiblings(order: Array<Kept | FocusBelief>, all: Kept[]): Array<Kept | FocusBelief> {
  const bySlot = new Map<string, Kept[]>();
  for (const x of all) bySlot.set(slotOf(x), [...(bySlot.get(slotOf(x)) ?? []), x]);
  const out: Array<Kept | FocusBelief> = [];
  const placed = new Set<string>();
  for (const unit of order) {
    if (!isKept(unit)) {
      out.push(unit);
      continue;
    }
    const slot = slotOf(unit);
    if (placed.has(slot)) continue;
    placed.add(slot);
    const series = bySlot.get(slot) ?? [unit];
    out.push(...[...series].sort((a, b) => instant(a.fact.validFrom) - instant(b.fact.validFrom)));
  }
  return out;
}

/** Epoch ms of a fact's validFrom (string or driver DateTime); unknown → 0. */
function instant(v: unknown): number {
  const t = Date.parse(v === null || v === undefined ? '' : isoString(v));
  return Number.isFinite(t) ? t : 0;
}

/**
 * One relevance ranking over facts and beliefs — RAPTOR's collapsed tree
 * (Sarthi et al., ICLR 2024): summaries and the leaves they summarise
 * compete in one pool, which beat level-by-level traversal there. A
 * belief joins only when the facts carry cross-encoder relevance too —
 * the same scale; beside fused retrieval scores it would not compare.
 */
function rankUnits(
  facts: Array<{ kept: Kept; relevance: number; scored: boolean }>,
  beliefs: FocusBelief[],
): Array<{ unit: Kept | FocusBelief; relevance: number }> {
  const scored = facts.filter((f) => f.scored);
  const units: Array<{ unit: Kept | FocusBelief; relevance: number }> = [
    ...scored.map((f) => ({ unit: f.kept, relevance: f.relevance })),
    ...(scored.length > 0 ? beliefs.map((b) => ({ unit: b, relevance: b.relevance })) : []),
  ].sort((a, b) => b.relevance - a.relevance);
  return [
    ...units,
    ...facts.filter((f) => !f.scored).map((f) => ({ unit: f.kept, relevance: f.relevance })),
  ];
}

function isKept(u: Kept | FocusBelief): u is Kept {
  return 'fact' in u;
}

/**
 * Facts by the cross-encoder's relevance; those it did not score after
 * every scored one, in retrieval order. With no relevance at all (pass
 * off or timed out) the fused retrieval score is the ranking signal.
 */
function rankByRelevance(all: Kept[]): Array<{ kept: Kept; relevance: number; scored: boolean }> {
  const rel = (x: Kept) => x.fact.breakdown?.relevance;
  const scored = all.filter((x) => rel(x) !== undefined);
  const signal = (x: Kept) => (scored.length > 0 ? rel(x) : x.fact.score);
  const byRetrieval = [...all].sort((a, b) => (b.fact.score ?? 0) - (a.fact.score ?? 0));
  const ordered =
    scored.length > 0
      ? [
          ...[...scored].sort((a, b) => (rel(b) ?? 0) - (rel(a) ?? 0)),
          ...byRetrieval.filter((x) => rel(x) === undefined),
        ]
      : byRetrieval;
  return ordered.map((kept) => ({
    kept,
    relevance: signal(kept) ?? 0,
    scored: rel(kept) !== undefined,
  }));
}

function slotOf(k: Kept): string {
  return `${k.hit.entityId}\u0000${k.fact.predicate}`;
}

/** The focus view as the model reads it (see above). `tokens` counts a string. */
export function renderFocus(p: {
  out: SearchOut;
  sources: Map<string, FocusSourceTurn[]>;
  tokens: (s: string) => number;
  /** Facts their first source turn entails (focusHypothesis) — only those may be quoted. */
  entailed?: Set<string>;
  /** Beliefs the query reaches, with the cross-encoder's relevance — ranked with the facts. */
  beliefs?: FocusBelief[];
  opts?: FocusOptions;
  /**
   * How the reader gets what was left out, in the calling tool's own
   * arguments. search_knowledge answers to `detail: "compact"`; synthesize
   * and search_multi_hop do not — the hint they printed sent an agent to a
   * value their schema refuses (found on a harness HaluMem run).
   */
  more?: string | undefined;
}): string {
  const { kept, beliefs, order, omitted } = focusSelect(p.out, p.opts, p.beliefs);
  const degraded = degradedNote(p.out.degraded, p.out.notice);
  const linked = linkedLines(p.out.linked);
  if (order.length === 0) {
    if (linked.length > 0) return [...linked, ...(degraded ? [degraded] : [])].join('\n');
    return degraded ?? 'No facts in memory match this question.';
  }
  const pos = new Map(order.map((u, i) => [u, i] as const));
  const evidence = [
    ...evidenceLines(kept, {
      sources: p.sources,
      tokens: p.tokens,
      entailed: p.entailed ?? new Set(),
      pos,
    }),
    ...beliefs.map((b) => ({
      pos: pos.get(b) ?? 0,
      day: undefined as string | undefined,
      line: `${b.statement}${b.since ? ` (since ${b.since})` : ''}`,
    })),
  ];
  const lines = byDay(evidence);
  const links = connectingLinks(kept, p.opts?.topRelations ?? true);
  if (links.length > 0) lines.push(`links: ${links.join('; ')}`);
  lines.push(...linked);
  if (omitted > 0) lines.push(`(+${omitted} more: ${p.more ?? 'detail "compact"'})`);
  if (degraded) lines.push(degraded);
  return lines.join('\n');
}

/**
 * The evidence as a timeline: undated lines (beliefs, facts with no
 * start) first in rank order, then one `### YYYY-MM-DD` heading per day,
 * oldest first, each day's lines in rank order. A single day, or none,
 * needs no headings: the dates already sit on the lines.
 */
function byDay(lines: Array<{ pos: number; day?: string | undefined; line: string }>): string[] {
  const undated = lines.filter((l) => !l.day).sort((a, b) => a.pos - b.pos);
  const days = [...new Set(lines.flatMap((l) => (l.day ? [l.day] : [])))].sort();
  if (days.length < 2) return [...lines].sort((a, b) => a.pos - b.pos).map((l) => l.line);
  const out = undated.map((l) => l.line);
  for (const d of days) {
    out.push(`### ${d}`);
    out.push(
      ...lines
        .filter((l) => l.day === d)
        .sort((a, b) => a.pos - b.pos)
        .map((l) => l.line),
    );
  }
  return out;
}

/**
 * A degraded search (the embedder still warming, a leg down) says so —
 * an empty answer from half a search is not "nothing in memory".
 */
function degradedNote(degraded: unknown, notice?: unknown): string | undefined {
  if (!Array.isArray(degraded) || degraded.length === 0) return undefined;
  const why = degraded.map((d) =>
    typeof d === 'string' ? d : ((d as { reason?: string }).reason ?? 'partial'),
  );
  // A provider refusal (#945) does not heal on retry: say what does.
  const message = (notice as { message?: unknown } | undefined)?.message;
  if (typeof message === 'string') return `(search degraded: ${why.join(', ')} — ${message})`;
  return `(search degraded: ${why.join(', ')} — retry for a full answer)`;
}

/**
 * The kept facts as lines, in rank order: a group of facts read from one
 * turn becomes that turn quoted when the quote is shorter, an entity's
 * remaining facts one line where its best fact ranked. A fact with no
 * readable source is its own group. A turn stands in for a fact only if
 * it entails it (NLI, nli-entailment.ts: the extractor reads a turn with
 * its conversation, so a fact can carry a value the turn only refers
 * to), and never for a competing or ended fact — the quote cannot carry
 * its status or its end.
 */
function evidenceLines(
  kept: Kept[],
  ctx: {
    sources: Map<string, FocusSourceTurn[]>;
    tokens: (s: string) => number;
    entailed: Set<string>;
    /** Each unit's place in the focus ranking; a line takes its best fact's. */
    pos: Map<Kept | FocusBelief, number>;
  },
): Array<{ pos: number; day?: string | undefined; line: string }> {
  const { sources, tokens, entailed, pos } = ctx;
  const keyOf = new Map<Kept, string>();
  const groups = new Map<string, { turn?: FocusSourceTurn; items: Kept[] }>();
  for (const k of kept) {
    const turn = sources.get(k.fact.factId)?.[0];
    const quotable =
      turn !== undefined &&
      turn.text.length <= QUOTE_MAX_CHARS &&
      (!k.fact.status || k.fact.status === 'active') &&
      !day(k.fact.validUntil) &&
      entailed.has(k.fact.factId);
    const key = quotable ? turn.episodeId : k.fact.factId;
    const g = groups.get(key) ?? { ...(quotable ? { turn } : {}), items: [] };
    g.items.push(k);
    groups.set(key, g);
    keyOf.set(k, key);
  }
  const quoted = new Map<string, string>();
  for (const [key, g] of groups) {
    if (!g.turn) continue;
    const quote = quoteLine(g.turn);
    const facts = g.items.map((k) => `${k.hit.canonicalName}: ${factSegment(k.fact)}`).join('\n');
    if (tokens(quote) < tokens(facts)) quoted.set(key, quote);
  }
  const lines: Array<{ pos: number; day?: string | undefined; line: string }> = [];
  const done = new Set<string>();
  // An entity's facts share a line per day they hold from, so the line
  // can stand under that day in the timeline renderFocus draws.
  const entitySlot = (x: Kept) => `${x.hit.entityId}\u0000${day(x.fact.validFrom) ?? ''}`;
  for (const k of kept) {
    const quote = quoted.get(keyOf.get(k) as string);
    const slot = quote !== undefined ? (keyOf.get(k) as string) : entitySlot(k);
    if (done.has(slot)) continue;
    done.add(slot);
    const at = pos.get(k) ?? 0;
    if (quote !== undefined) {
      const turn = groups.get(keyOf.get(k) as string)?.turn;
      lines.push({ pos: at, day: day(turn?.at), line: quote });
      continue;
    }
    const facts = kept.filter((x) => entitySlot(x) === slot && !quoted.has(keyOf.get(x) as string));
    lines.push({
      pos: at,
      day: day(k.fact.validFrom),
      line: `${k.hit.canonicalName}: ${facts.map((x) => factSegment(x.fact)).join('; ')}`,
    });
  }
  return lines;
}

/**
 * When a value holds: `(since…until)`, `(since)`, or — for a temporary
 * state with an expected end and no stated one (0166) — `(since, expected
 * to end D)`. Without it an agent reading the focus view a month later saw
 * "has the flu" with nothing saying it was meant to be over
 * (bitemporal-semantics.md promised search hits and the profile carry it).
 */
function whenOf(f: {
  validFrom?: string | undefined;
  validUntil?: string | undefined;
  expectedUntil?: string | undefined;
}): string {
  const since = day(f.validFrom);
  const until = day(f.validUntil);
  const expected = until ? undefined : day(f.expectedUntil);
  if (since && until) return ` (${since}…${until})`;
  if (expected) return ` (${since ? `${since}, ` : ''}expected to end ${expected})`;
  return since ? ` (${since})` : '';
}

/**
 * A contested value's learned likelihood (#847): `, likely 0.82` or
 * `, unlikely 0.18` beside its rival, `''` when nothing was learned.
 */
export function likelihood(f: { truth?: { posterior: number } | undefined }): string {
  if (!f.truth) return '';
  const p = f.truth.posterior;
  return `, ${p >= 0.5 ? 'likely' : 'unlikely'} ${p.toFixed(2)}`;
}

function factSegment(f: SearchHit['facts'][number]): string {
  const when = whenOf(f);
  const status = f.status && f.status !== 'active' ? ` [${f.status}${likelihood(f)}]` : '';
  return `${f.predicate} = ${f.object}${when}${status}`;
}

function quoteLine(t: FocusSourceTurn): string {
  const on = day(t.at);
  return `${on ? `[${on}] ` : ''}${t.speaker ? `${t.speaker}: ` : ''}"${t.text}"`;
}

/** Relations between the kept entities, or through a peer two of them share. */
function connectingLinks(kept: Kept[], withTop: boolean): string[] {
  const hits = new Map(kept.map((k) => [k.hit.entityId, k.hit]));
  const top = kept[0]?.hit.entityId;
  const names = new Set([...hits.values()].map((h) => norm(h.canonicalName)));
  const peerCount = new Map<string, number>();
  for (const h of hits.values()) {
    for (const peer of new Set((h.relations ?? []).map((r) => norm(r.peer)))) {
      peerCount.set(peer, (peerCount.get(peer) ?? 0) + 1);
    }
  }
  const out = new Set<string>();
  for (const h of hits.values()) {
    for (const r of h.relations ?? []) {
      const peer = norm(r.peer);
      const connects = names.has(peer) || (peerCount.get(peer) ?? 0) >= 2;
      if (!connects && !(withTop && h.entityId === top)) continue;
      out.add(
        r.direction === 'in'
          ? `${r.peer} ${r.kind} ${h.canonicalName}`
          : `${h.canonicalName} ${r.kind} ${r.peer}`,
      );
    }
  }
  return [...out];
}

/**
 * What linked sources answered at query time (W7). Not memory — nothing
 * was stored — so each line says where it came from, and the observation
 * ref ingest_document takes to keep the chain if the answer is kept.
 */
function linkedLines(linked: unknown): string[] {
  if (!Array.isArray(linked)) return [];
  const lines: string[] = [];
  for (const src of linked as LinkedSourceResult[]) {
    for (const h of (src.hits ?? []).slice(0, LINKED_HITS)) {
      const snippet = h.snippet ? ` — ${h.snippet.slice(0, LINKED_SNIPPET_CHARS)}` : '';
      const where = h.originUri ? ` <${h.originUri}>` : '';
      lines.push(
        `[${src.connector}, not in memory, ${src.observationRef}] ${h.title}${where}${snippet}`,
      );
    }
  }
  return lines;
}

/**
 * get_entity_profile, as the model reads it: the entity's name and type
 * and one line per attribute — every current value of it, with the day
 * it holds from. The JSON profile carried a record id, a confidence and
 * two full timestamps on each of 74 facts: 5197 tokens for the entity
 * of a memory whose whole raw history is 1986. `detail: "full"` keeps
 * the ids (get_fact_provenance and retract_fact take them).
 */
export function renderProfile(p: EntityProfile): string {
  const head = `${p.canonicalName} (${p.type})${p.mergedInto ? ` — merged into ${p.mergedInto}` : ''}`;
  const byPredicate = new Map<string, string[]>();
  for (const f of p.facts) {
    const when = whenOf(f);
    const status = f.status && f.status !== 'active' ? ` [${f.status}]` : '';
    byPredicate.set(f.predicate, [
      ...(byPredicate.get(f.predicate) ?? []),
      `${f.object}${when}${status}`,
    ]);
  }
  const lines = [...byPredicate].map(
    ([predicate, values]) => `${predicate}: ${values.join(' | ')}`,
  );
  return [head, ...(lines.length > 0 ? lines : ['(no facts)'])].join('\n');
}

/**
 * get_entity_timeline, as the model reads it: one line per event, oldest
 * first as the service orders them — `+` a value recorded on the day it
 * holds from, `−` a value retracted (with what replaced it). A
 * retraction names the value it ended, read from the recording it
 * points at; the JSON views made the reader join the two by id.
 */
export function renderTimeline(out: { entityId: string; events: TimelineEvent[] }): string {
  const valueOf = new Map<string, string>();
  for (const e of out.events) {
    if (e.type === 'fact.recorded') valueOf.set(e.factId, `${e.predicate} = ${e.object}`);
  }
  const lines = out.events.map((e) => {
    if (e.type === 'fact.recorded') {
      return `${day(e.validFrom) ?? day(e.at) ?? '?'} + ${e.predicate} = ${e.object}`;
    }
    const replaced = e.supersededBy ? valueOf.get(e.supersededBy) : undefined;
    const why = replaced
      ? ` → ${replaced}`
      : typeof e.reason === 'string' && e.reason
        ? ` (${e.reason})`
        : '';
    return `${day(e.at) ?? '?'} − ${valueOf.get(e.factId) ?? e.factId}${why}`;
  });
  return lines.length > 0 ? lines.join('\n') : 'No events.';
}

/** The sentence an NLI model checks a source turn against for one fact. */
export function focusHypothesis(k: Kept): string {
  return `${k.hit.canonicalName} ${k.fact.predicate.replace(/_/g, ' ')}: ${k.fact.object}`;
}
