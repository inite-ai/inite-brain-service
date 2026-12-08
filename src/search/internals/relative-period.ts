import type { QueryTimeRange } from './scoring';

/**
 * The period a question names RELATIVE to the time it is asked at —
 * "four weeks ago", "a week ago", "last weekend", "the past month",
 * "yesterday" — as an absolute window around that anchor. English only,
 * regex only; anything else parses to null.
 *
 * time-range.ts refuses these on purpose: there the period MULTIPLIES
 * every fact's score, and a wrong anchor demoted the right facts (armK
 * −4.9). Here the window feeds one extra facet pass (facet-coverage.ts):
 * candidates drawn only from that window, unioned into the pool, its
 * best fact pinned. A wrong window adds a fact; it demotes none — the
 * same query expansion as the conjunct facets, along the time axis.
 *
 * Measured on LongMemEval-S (2026-12-08): 29 of the 500 questions name
 * such a period. One of them ("I mentioned an investment for a
 * competition four weeks ago? What did I buy?", 6e984302) had the answer
 * in memory — sculpting tools bought exactly 28 days before the question
 * — and not in the evidence: nothing in the wording reaches "sculpting".
 *
 * Widths are the tolerance people mean: "N days ago" ±1 day, "N weeks
 * ago" ±half a week, "N months ago" ±half a month; "last/past week" and
 * "last/past month" reach back two weeks and six weeks so a calendar
 * reading and a rolling one both fall inside.
 */

const DAY_MS = 86_400_000;

const NUMBER_WORDS: Record<string, number> = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  'a couple of': 2,
};

/** Unit → [length in days, half-width of the window in days]. */
const UNITS: Record<string, [number, number]> = {
  day: [1, 1],
  week: [7, 3.5],
  month: [30, 15],
};

const AGO_RE =
  /\b(\d{1,3}|a couple of|an?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+(day|week|month)s?\s+ago\b/i;
/**
 * "last week", "the past month", "last weekend", "the past three months",
 * "the last 10 days" → days reached back.
 */
const SPAN_RE =
  /\b(?:last|past)\s+(?:(\d{1,3}|a couple of|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+)?(weekend|week|month|day)s?\b/i;
const SPAN_DAYS: Record<string, number> = { weekend: 9, week: 14, month: 45, day: 2 };
/** Per extra unit of "the past N units". */
const UNIT_DAYS: Record<string, number> = { week: 7, month: 30, day: 1 };
const YESTERDAY_RE = /\byesterday\b/i;

/** The window the question names relative to `at`, or null. */
function parseRelativePeriod(query: string, at: Date): QueryTimeRange | null {
  const now = at.getTime();
  if (!Number.isFinite(now)) return null;
  const ago = AGO_RE.exec(query);
  if (ago) {
    const word = (ago[1] ?? '').toLowerCase();
    const n = /^\d+$/.test(word) ? Number(word) : NUMBER_WORDS[word];
    const unit = UNITS[(ago[2] ?? '').toLowerCase()];
    if (!n || !unit) return null;
    const center = now - n * unit[0] * DAY_MS;
    return { fromMs: center - unit[1] * DAY_MS, toMs: center + unit[1] * DAY_MS };
  }
  const span = SPAN_RE.exec(query);
  if (span) {
    const unit = (span[2] ?? '').toLowerCase();
    const word = (span[1] ?? '').toLowerCase();
    const n = !word ? 1 : /^\d+$/.test(word) ? Number(word) : (NUMBER_WORDS[word] ?? 0);
    const base = SPAN_DAYS[unit];
    if (!base || !n) return null;
    // One unit reaches back its usual span; each further unit adds its length.
    const days = base + (n - 1) * (UNIT_DAYS[unit] ?? 0);
    return { fromMs: now - days * DAY_MS, toMs: now };
  }
  if (YESTERDAY_RE.test(query)) return { fromMs: now - 2 * DAY_MS, toMs: now };
  return null;
}

/**
 * The question with its relative period taken out, for the period
 * facet's own pass: the window already carries the time, and its words
 * left in only match facts that happen to say them — on 6e984302 the
 * pass over the four-week window ranked "Step 4: define design
 * principles" first, by "four", over the sculpting tools. The scene
 * lane's lexical leg reads it too: "the three trips I took in the past
 * three months" pulled the scenes about fitness classes "for the past
 * three months" (gpt4_7f6b06db, 2026-12-08).
 */
export function withoutRelativePeriod(query: string): string {
  return query
    .replace(new RegExp(AGO_RE.source, 'gi'), ' ')
    .replace(
      new RegExp(
        String.raw`\b(?:in\s+|during\s+|over\s+)?(?:the\s+)?` + SPAN_RE.source.slice(2),
        'gi',
      ),
      ' ',
    )
    .replace(new RegExp(YESTERDAY_RE.source, 'gi'), ' ')
    .replace(/\s+([?.!,])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The period facet of a question asked at `asOf` (now when absent — a
 * period named relative to when it is asked): its window and its words
 * without the period, or null.
 */
export function periodFacet(
  query: string,
  asOf: Date | null,
): { window: QueryTimeRange; query: string } | null {
  const window = parseRelativePeriod(query, asOf ?? new Date());
  const rest = window ? withoutRelativePeriod(query) : '';
  return window && rest ? { window, query: rest } : null;
}
