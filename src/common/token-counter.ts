import { getEncoding, type Tiktoken } from 'js-tiktoken';

/**
 * Token counter shared across services for response budget enforcement.
 *
 * Uses js-tiktoken (pure-JS port of OpenAI's tiktoken) so we get the
 * same sub-word tokenisation OpenAI's models bill against. The earlier
 * `chars / 4` heuristic was off by ±15% on average and ±50% on
 * structured JSON (lots of `{},":` punctuation tokenises differently
 * than prose).
 *
 * The encoder is loaded once per process — `o200k_base` is the
 * vocabulary of gpt-4o and the whole gpt-5 line, so one encoder serves
 * every chat model brain calls or estimates against (named by encoding,
 * not by model: js-tiktoken's model table lags each new model id).
 */
let cached: Tiktoken | null = null;

function getEncoder(): Tiktoken {
  if (cached) return cached;
  cached = getEncoding('o200k_base');
  return cached;
}

/**
 * Count tokens in a string. Returns an exact tiktoken count, not an
 * approximation. ~10 µs per call for typical fact-sized strings;
 * the encoder is cached so first-call cost is paid once per process.
 */
export function countTokens(text: string): number {
  if (!text) return 0;
  return getEncoder().encode(text).length;
}

/**
 * Count tokens for an arbitrary value, JSON-encoded. Used for
 * response-shape budget enforcement (search KnowQL `tokenBudget`).
 * Tokenises the serialised form because that's what an agent will
 * actually consume from the API response.
 */
export function countJsonTokens(value: unknown): number {
  return countTokens(JSON.stringify(value));
}

/** One array element: its JSON text and `countTokens(text)`. */
export interface JsonElementCount {
  text: string;
  tokens: number;
}

/** An element's last run of ASCII punctuation, after a letter or digit. */
const ELEMENT_TAIL = /[\p{L}\p{N}]([!-/:-@[-`{-~]+)$/u;
/** An object element opens `{"` straight into a key's first letter. */
const ELEMENT_HEAD = /^\{"\p{L}/u;
const OPEN = '{"';

/**
 * The exact token count of `{"<key>":[e1,e2,…]}`, i.e.
 * `countJsonTokens({ [key]: elements })`, from each element's own count,
 * without encoding the joined text; undefined when an element's edges fall
 * outside the shape this is proven for (the caller then encodes it).
 *
 * Why it is exact: tiktoken splits text into pieces with o200k's
 * pre-tokenizer regex and byte-pair-encodes each piece on its own (BPE is
 * not additive across a merge, so pieces are the only safe unit). For an
 * element that opens `{"` + letter and ends in ASCII punctuation right
 * after a letter or digit, the regex cuts the element alone and the
 * element inside the array at the same places, except at the two edges:
 * the punctuation run `{"` and the element's tail run (`}`, `"}`, `]}`…)
 * fuse with the separator into one piece, `<tail>,{"` between elements,
 * `":[{"` before the first, `<tail>]}` after the last. So the joined count
 * is every element's count minus its two edge pieces, plus those junction
 * pieces, each a few bytes and encoded here (memoised: tails repeat).
 * test/token-budget-join.unit-spec.ts pins it against the full encode.
 */
export function joinedJsonArrayTokens(
  key: string,
  elements: readonly JsonElementCount[],
): number | undefined {
  if (!/^[A-Za-z]+$/.test(key)) return undefined;
  const memo = new Map<string, number>();
  const enc = (s: string) => {
    let n = memo.get(s);
    if (n === undefined) memo.set(s, (n = countTokens(s)));
    return n;
  };
  let total = enc(`${OPEN}${key}`) + enc(`":[${OPEN}`);
  let prevTail: string | undefined;
  for (const { text, tokens } of elements) {
    const tail = ELEMENT_TAIL.exec(text)?.[1];
    if (tail === undefined || !ELEMENT_HEAD.test(text)) return undefined;
    if (prevTail !== undefined) total += enc(`${prevTail},${OPEN}`);
    total += tokens - enc(OPEN) - enc(tail);
    prevTail = tail;
  }
  return prevTail === undefined ? countJsonTokens({ [key]: [] }) : total + enc(`${prevTail}]}`);
}
