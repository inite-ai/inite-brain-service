/**
 * tokenBudget shaping re-encoded the whole joined payload after the
 * per-hit cut, on every request, as a safety net. The joined count is now
 * computed from the per-hit counts and the junction pieces
 * (joinedJsonArrayTokens) and the payload is re-encoded only when that
 * says it is over the budget. Both must be exact: the count equals the full
 * encode, and the shaped output equals what the always-re-encode loop gave.
 */
import { countJsonTokens, joinedJsonArrayTokens } from '../src/common/token-counter';
import { applyOutputShaping } from '../src/search/internals/response-builder';
import type { SearchDto } from '../src/search/dto/search.dto';
import type { SearchHit } from '../src/search/search.types';

/** Deterministic PRNG (mulberry32) so a failure reproduces. */
function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Values chosen to stress the junctions: trailing punctuation, spaces,
// marks, CJK, digits, quotes, emoji, contractions, backslashes.
const ENDINGS = [
  'plain value',
  'ends with bang!!!',
  'ends with space ',
  'ends with dots...',
  'quote "inside"',
  'Лиссабон',
  '東京で会った',
  'é',
  'number 12345',
  "it's",
  "dogs'",
  'path/to/',
  'back\\slash\\',
  'emoji 🎉',
  '(paren)',
  '',
  '-',
  ' ',
  '}{',
  '\n',
];

function randomHit(r: () => number, i: number): SearchHit {
  const pick = () => ENDINGS[Math.floor(r() * ENDINGS.length)]!;
  const facts = Array.from({ length: Math.floor(r() * 3) }, (_, j) => ({
    factId: `knowledge_fact:f${i}_${j}`,
    predicate: 'title',
    object: pick(),
    confidence: Math.round(r() * 100) / 100,
    validFrom: '2026-01-01T00:00:00.000Z',
    score: r(),
    ...(r() < 0.3 ? { highlight: pick() } : {}),
  }));
  const hit: Record<string, unknown> = {
    entityId: `knowledge_entity:e${i}`,
    entityType: 'person',
    canonicalName: `Entity ${i} ${pick()}`,
    externalRefs: r() < 0.5 ? {} : { crm: pick() },
    facts,
  };
  // Vary the last field, which decides the tail run.
  const last = r();
  if (last < 0.4) hit.score = r();
  else if (last < 0.6) hit.relations = [{ kind: 'knows', peer: pick() }];
  else if (last < 0.8) hit.note = pick();
  else hit.flag = r() < 0.5;
  return hit as unknown as SearchHit;
}

/** The shaping loop before the change: always re-encode the joined payload. */
function legacyBudgetCut(hits: SearchHit[], budget: number): SearchHit[] {
  let used = countJsonTokens({ results: [] });
  let keep = 0;
  for (const hit of hits) {
    const t = countJsonTokens(hit) + 1;
    if (used + t > budget) break;
    used += t;
    keep += 1;
  }
  const results = hits.slice(0, keep);
  while (results.length > 0 && countJsonTokens({ results }) > budget) results.pop();
  return results;
}

describe('joinedJsonArrayTokens', () => {
  it('equals the full encode of the joined payload, or declines', () => {
    const r = rng(7);
    let exact = 0;
    for (let n = 0; n < 400; n++) {
      const hits = Array.from({ length: 1 + Math.floor(r() * 8) }, (_, i) => randomHit(r, i));
      const elements = hits.map((h) => ({
        text: JSON.stringify(h),
        tokens: countJsonTokens(h),
      }));
      const joined = joinedJsonArrayTokens('results', elements);
      if (joined !== undefined) {
        expect(joined).toBe(countJsonTokens({ results: hits }));
        exact++;
      }
    }
    // The shape check declines only odd edges; most payloads are counted.
    expect(exact).toBeGreaterThan(200);
  });

  it('counts the empty array and declines an unsupported key or edge', () => {
    expect(joinedJsonArrayTokens('results', [])).toBe(countJsonTokens({ results: [] }));
    expect(joinedJsonArrayTokens('a_b', [{ text: '{"a":1}', tokens: 1 }])).toBeUndefined();
    // Tail after a space: the space joins the tail's piece.
    expect(joinedJsonArrayTokens('results', [{ text: '{"a":" "}', tokens: 3 }])).toBeUndefined();
    // Opens with a non-letter key.
    expect(joinedJsonArrayTokens('results', [{ text: '{"_a":1}', tokens: 3 }])).toBeUndefined();
  });
});

describe('applyOutputShaping tokenBudget: identical to always re-encoding', () => {
  it('well under, near and over the budget, over random payloads', async () => {
    const r = rng(42);
    for (let n = 0; n < 60; n++) {
      const hits = Array.from({ length: 1 + Math.floor(r() * 30) }, (_, i) => randomHit(r, i));
      const full = countJsonTokens({ results: hits });
      const budgets = [
        full * 10, // well under
        full, // exactly at
        full - 1, // one over
        Math.floor(full * 0.6), // cuts mid-list
        ...Array.from({ length: 6 }, () => Math.max(1, Math.floor(r() * full))),
        3, // under the envelope
      ];
      for (const tokenBudget of budgets) {
        const out = await applyOutputShaping(hits, { tokenBudget } as SearchDto);
        expect(out).toEqual(legacyBudgetCut(hits, tokenBudget));
      }
    }
  });
});
