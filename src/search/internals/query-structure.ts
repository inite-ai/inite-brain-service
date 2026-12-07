/**
 * Two read-side facts about a question's wording, parsed in code (no
 * model call), English only — a query in another language parses to
 * nothing and the read path is byte-identical to before.
 *
 * FACETS. A conjunctive or comparative question names several things
 * and needs a fact for each: "the total number of people reached by my
 * Facebook ad campaign and Instagram influencer collaboration" sums two
 * facts, "how much more … in Hawaii compared to Tokyo" subtracts two.
 * One retrieval over the whole question ranks by the facet the wording
 * leans on — measured on a LongMemEval-S tenant (60036106, 2026-12-06)
 * the Facebook facts filled all 48 budget slots and the influencer fact
 * was not among the candidates at all, while the question narrowed to
 * its second facet ranked it first. This is query decomposition the way
 * multi-query retrieval does it (sub-questions retrieved separately and
 * unioned — Least-to-Most / RAG-Fusion), done by distributing the
 * question's shared frame over each conjunct ("… reached by my Facebook
 * ad campaign", "… reached by my Instagram influencer collaboration")
 * rather than by a planner model: every sub-question keeps the full
 * context the embedding and BM25 legs need.
 *
 * EVENTS. A question about the time between two events names each as a
 * clause, not a noun: "how many days passed between the day I started
 * watering my herb garden and the day I harvested my first batch of
 * fresh herbs", "how many days before the team meeting I was preparing
 * for did I attend the workshop". Split as noun phrases these gave
 * "herb garden" and "day" (or nothing), and the whole question reached
 * only one of the two events — on three LongMemEval-S temporal
 * questions (harness stand, 2026-12-07) both facts were in memory, each
 * ranked first by its own clause, and the reader said "I don't know".
 * Each event clause is its own facet, without the arithmetic frame
 * ("how many days passed between") that matches neither.
 *
 * ORDINAL. "the chorus in the second song", "my previous car", "the
 * latest price" ask for one member of a series by its place in time.
 * The answer is only readable when the series is shown together and in
 * order; see focusSelect (src/mcp/compact-read.ts).
 */

/** Coordinators that join the facets of one question. */
const COORDINATOR_WORDS = new Set(['and', 'versus', 'vs']);
/** Two-word coordinators: first word → allowed second words. */
const COORDINATOR_PAIRS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['compared', new Set(['to', 'with'])],
]);

/**
 * Words a conjunct does not run through: determiners and possessives,
 * prepositions, question and relative words, auxiliaries. A conjunct is
 * the run of words between the coordinator and the nearest of these —
 * "by my [Facebook ad campaign] and [Instagram influencer collaboration]".
 */
const BOUNDARY = new Set([
  // determiners, possessives, quantifiers
  'the',
  'a',
  'an',
  'my',
  'your',
  'our',
  'his',
  'her',
  'their',
  'its',
  'this',
  'that',
  'these',
  'those',
  'some',
  'any',
  'each',
  'every',
  'all',
  'both',
  // prepositions
  'of',
  'in',
  'on',
  'at',
  'by',
  'for',
  'with',
  'from',
  'to',
  'about',
  'between',
  'during',
  'per',
  'into',
  'onto',
  'over',
  'under',
  'after',
  'before',
  'since',
  'until',
  'than',
  'via',
  'through',
  'across',
  'among',
  // question and relative words
  'what',
  'when',
  'where',
  'who',
  'whom',
  'whose',
  'why',
  'how',
  'which',
  'while',
  // auxiliaries
  'is',
  'are',
  'was',
  'were',
  'be',
  'been',
  'am',
  'do',
  'does',
  'did',
  'have',
  'has',
  'had',
  'will',
  'would',
  'can',
  'could',
  'should',
  'may',
  'might',
  'must',
]);

/**
 * A subject pronoun opening the right side means the coordinator joins
 * clauses, not facets ("I was going through our chat and I was
 * wondering …"): no decomposition.
 */
const PRONOUNS = new Set(['i', 'me', 'you', 'we', 'us', 'he', 'him', 'she', 'they', 'them', 'it']);

/** Leading words dropped from a right conjunct: the left one keeps its own in the frame. */
const LEADING_DETERMINERS = new Set([
  'the',
  'a',
  'an',
  'my',
  'your',
  'our',
  'his',
  'her',
  'their',
  'its',
  'this',
  'that',
]);

/**
 * At most this many facets: each one is a further retrieval pass, so
 * this is the cost bound of one question, not a relevance threshold.
 */
export const MAX_FACETS = 4;

interface Token {
  text: string;
  lower: string;
  start: number;
  end: number;
  kind: 'word' | 'quote' | 'punct';
}

// A quoted title is one token (an "and" inside "Pride and Prejudice"
// joins nothing); a single quote opens a quote only after whitespace, so
// "I'm" stays a word.
const TOKEN_RE =
  /("[^"]*"|“[^”]*”|(?<=^|\s)'[^']+'(?=[\s?.!,;:]|$)|‘[^’]*’)|([\p{L}\p{N}$€£](?:[\p{L}\p{N}'’\-$€£.,]*[\p{L}\p{N}])?)|([,;:?!.()])/gu;

function tokenize(query: string): Token[] {
  const out: Token[] = [];
  for (const m of query.matchAll(TOKEN_RE)) {
    const text = m[0];
    const start = m.index ?? 0;
    const kind = m[1] !== undefined ? 'quote' : m[2] !== undefined ? 'word' : 'punct';
    out.push({ text, lower: text.toLowerCase(), start, end: start + text.length, kind });
  }
  return out;
}

/** Token index range [from, to) of the coordinator at i, or null. */
function coordinatorAt(tokens: Token[], i: number): { from: number; to: number } | null {
  const t = tokens[i];
  if (!t || t.kind !== 'word') return null;
  if (COORDINATOR_WORDS.has(t.lower)) {
    // "vs." — the period belongs to the coordinator.
    const next = tokens[i + 1];
    const to = t.lower === 'vs' && next?.text === '.' ? i + 2 : i + 1;
    return { from: i, to };
  }
  const second = COORDINATOR_PAIRS.get(t.lower);
  const next = tokens[i + 1];
  if (second && next && second.has(next.lower)) return { from: i, to: i + 2 };
  return null;
}

function isRunToken(t: Token | undefined): t is Token {
  return (
    t !== undefined &&
    (t.kind === 'quote' || (t.kind === 'word' && !BOUNDARY.has(t.lower) && !PRONOUNS.has(t.lower)))
  );
}

/** The run of conjunct words ending just before `end` (exclusive), as [from, end). */
function runBackFrom(tokens: Token[], end: number): number {
  let from = end;
  while (from > 0 && isRunToken(tokens[from - 1])) from -= 1;
  return from;
}

/** The right conjunct after the coordinator, as [from, to), or null (clause coordination). */
function rightConjunct(tokens: Token[], at: number): { from: number; to: number } | null {
  let from = at;
  const first = tokens[from];
  if (first?.kind === 'word' && LEADING_DETERMINERS.has(first.lower)) from += 1;
  const head = tokens[from];
  if (!head || (head.kind === 'word' && PRONOUNS.has(head.lower))) return null;
  let to = from;
  while (to < tokens.length && isRunToken(tokens[to])) to += 1;
  return to > from ? { from, to } : null;
}

/**
 * The left conjuncts before the coordinator at `at`: the run just
 * before it, and — for a list "A, B and C" — each comma-separated run
 * before that. Nearest first.
 */
function leftConjuncts(tokens: Token[], at: number): Array<{ from: number; to: number }> {
  const out: Array<{ from: number; to: number }> = [];
  let end = at;
  // Oxford comma: "A, B, and C".
  if (tokens[end - 1]?.text === ',') end -= 1;
  for (;;) {
    const from = runBackFrom(tokens, end);
    if (from === end) break;
    out.push({ from, to: end });
    if (tokens[from - 1]?.text !== ',' || out.length >= MAX_FACETS - 1) break;
    end = from - 1;
  }
  return out;
}

/**
 * The question once per facet, each with the other facets taken out —
 * `[]` when the question names fewer than two. Only the first
 * coordination that parses as one is decomposed.
 */
export function queryFacets(query: string): string[] {
  const tokens = tokenize(query);
  const events = eventFacets(query, tokens);
  if (events.length >= 2) return events;
  for (let i = 1; i < tokens.length; i++) {
    const coord = coordinatorAt(tokens, i);
    if (!coord) continue;
    const right = rightConjunct(tokens, coord.to);
    const lefts = leftConjuncts(tokens, coord.from);
    if (!right || lefts.length === 0) continue;
    const conjuncts = [...lefts.reverse(), right];
    const spanStart = (conjuncts[0] as { from: number }).from;
    const prefix = query.slice(0, (tokens[spanStart] as Token).start);
    const suffix = query.slice((tokens[right.to - 1] as Token).end);
    const facets = conjuncts.map((c) => {
      const words = query.slice((tokens[c.from] as Token).start, (tokens[c.to - 1] as Token).end);
      return `${prefix}${words}${suffix}`.replace(/\s+/g, ' ').trim();
    });
    const distinct = [...new Set(facets)];
    if (distinct.length >= 2) return distinct.slice(0, MAX_FACETS);
  }
  return [];
}

/** Words after "how" that make it ask for a span of time: "how many days", "how long". */
const SPAN_WORDS = new Set(['many', 'long', 'much']);
/** An auxiliary that, followed by a subject pronoun, opens the second event: "… did I attend". */
const EVENT_AUX = new Set(['did', 'had', 'was', 'were', 'do', 'does', 'have', 'has']);
const SENTENCE_END = new Set(['?', '.', '!', ';']);

/** A period after these is an abbreviation's, not a sentence's: "Mrs. Johnson". */
const TITLES = new Set(['mr', 'mrs', 'ms', 'dr', 'st', 'prof', 'jr', 'sr']);

function endsSentence(tokens: Token[], j: number): boolean {
  const t = tokens[j] as Token;
  if (!SENTENCE_END.has(t.text)) return false;
  return t.text !== '.' || !TITLES.has(tokens[j - 1]?.lower ?? '');
}

/** End (exclusive token index) of the sentence that holds token i. */
function sentenceEnd(tokens: Token[], i: number): number {
  let j = i;
  while (j < tokens.length && !endsSentence(tokens, j)) j += 1;
  return j;
}

function textOf(query: string, tokens: Token[], [from, to]: [number, number]): string {
  if (to <= from) return '';
  return query.slice((tokens[from] as Token).start, (tokens[to - 1] as Token).end).trim();
}

/**
 * "between A and B" where B is a clause — a head noun its own subject
 * pronoun follows ("the day I harvested …"), or a wh-word and a pronoun
 * ("when I finished …"). The two events, or null.
 */
function betweenEvents(tokens: Token[], at: number): [number, number, number, number] | null {
  let between = -1;
  for (let i = at - 1; i >= 0; i--) {
    const t = tokens[i] as Token;
    if (endsSentence(tokens, i)) break;
    if (t.lower === 'between') {
      between = i;
      break;
    }
  }
  if (between < 0) return null;
  const coord = coordinatorAt(tokens, at);
  if (!coord || (tokens[at] as Token).lower !== 'and') return null;
  // The right side is a clause: a pronoun subject within its first three words.
  const head = tokens.slice(coord.to, coord.to + 4);
  if (!head.some((t) => t.kind === 'word' && PRONOUNS.has(t.lower))) return null;
  return [between + 1, coord.from, coord.to, sentenceEnd(tokens, coord.to)];
}

/**
 * "how many days before A did I B" / "how long after A had I B": A runs
 * from the relation word to the auxiliary that a subject pronoun
 * follows; B from that pronoun to the sentence's end.
 */
function relationEvents(tokens: Token[]): [number, number, number, number] | null {
  for (let i = 0; i < tokens.length - 1; i++) {
    if ((tokens[i] as Token).lower !== 'how' || !SPAN_WORDS.has((tokens[i + 1] as Token).lower)) {
      continue;
    }
    for (let r = i + 2; r <= i + 5 && r < tokens.length; r++) {
      const rel = (tokens[r] as Token).lower;
      if (rel !== 'before' && rel !== 'after') continue;
      for (let a = r + 2; a < tokens.length - 1; a++) {
        const t = tokens[a] as Token;
        if (endsSentence(tokens, a)) break;
        const next = tokens[a + 1] as Token;
        if (EVENT_AUX.has(t.lower) && next.kind === 'word' && PRONOUNS.has(next.lower)) {
          // "the team meeting I was preparing for did I …": the first
          // aux+pronoun after A's own clause is the one that opens B —
          // A's inner "I was" has no aux BEFORE its pronoun.
          return [r + 1, a, a + 1, sentenceEnd(tokens, a + 1)];
        }
      }
    }
  }
  return null;
}

/**
 * The two event clauses of a question about the time between them
 * (EVENTS above) — `[]` when it is not one.
 */
function eventFacets(query: string, tokens: Token[]): string[] {
  let spans = relationEvents(tokens);
  for (let i = 1; !spans && i < tokens.length; i++) {
    if (tokens[i]?.lower === 'and') spans = betweenEvents(tokens, i);
  }
  if (!spans) return [];
  const [aFrom, aTo, bFrom, bTo] = spans;
  const facets = [textOf(query, tokens, [aFrom, aTo]), textOf(query, tokens, [bFrom, bTo])];
  // One word is a noun, not an event: leave it to the noun-phrase split.
  if (facets.some((f) => f.split(/\s+/).length < 2) || facets[0] === facets[1]) return [];
  return facets;
}

const ORDINAL_RE =
  /\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|\d+(?:st|nd|rd|th)|last|latest|earliest|most recent|former|latter|previous|prior|earlier|original|initial|final|next)\b(?!\s+(?:conversation|chat|session|discussion|talk|message|time|day|night|week|weekend|month|year|summer|winter|spring|fall|autumn)s?\b)/i;

/**
 * Whether the question picks a member of a series by its place in time
 * ("the second song", "my previous car", "the latest quote"). An
 * ordinal that names the conversation or a period ("our previous
 * conversation", "last week") addresses when, not which, and does not
 * count.
 */
export function hasOrdinalCue(query: string): boolean {
  return ORDINAL_RE.test(query);
}
