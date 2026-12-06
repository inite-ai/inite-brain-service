/**
 * Keyless similarity for both memory arms: a bag-of-words vector
 * (feature-hashed, so it is a plain number[]) scored with the repo's one
 * cosine, `cosineSimilarity` from src/common/vector-math.ts. Brain's
 * BM25 runs inside SurrealDB and its embedder needs a model, so neither
 * is usable without a stand; test/test-doubles.ts's StubEmbedder hashes
 * the WHOLE text (identical text → 1, anything else → ~0), which would
 * make every retrieval a coin toss. Both arms use the same function, so
 * the arms differ only in what they store and serve, not in how they
 * match.
 */
import { cosineSimilarity } from '../../../src/common/vector-math';

/** Function words dropped before matching; the templates share them all. */
const STOPWORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'by',
  'for',
  'from',
  'get',
  'in',
  'is',
  'it',
  'its',
  'make',
  'must',
  'of',
  'on',
  'or',
  'that',
  'the',
  'this',
  'to',
  'with',
]);

/** Lower-cased content words. Hyphens and underscores stay inside a word (`ledger-api`). */
export function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/['’]s\b/g, '')
    .split(/[^a-z0-9_-]+/)
    .map((w) => w.replace(/^-+|-+$/g, ''))
    .filter((w) => w.length > 0 && !STOPWORDS.has(w));
}

const DIM = 2048;

/** FNV-1a 32-bit: a stable bucket for a word. */
function bucket(word: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < word.length; i += 1) {
    h ^= word.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) % DIM;
}

/** Term-count vector of a text's content words. */
export function vectorize(text: string): number[] {
  const v = new Array<number>(DIM).fill(0);
  for (const w of words(text)) {
    const i = bucket(w);
    v[i] = (v[i] ?? 0) + 1;
  }
  return v;
}

export function similarity(a: number[], b: number[]): number {
  return cosineSimilarity(a, b);
}

/** Every word of `needle` occurs among the words of `haystack`. */
export function mentionsAll(haystack: string, needle: string): boolean {
  const have = new Set(words(haystack));
  const want = words(needle);
  return want.length > 0 && want.every((w) => have.has(w));
}
