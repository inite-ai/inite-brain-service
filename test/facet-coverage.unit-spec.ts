import {
  facetPlanOf,
  facetWhere,
  periodPassMode,
  isFacetBest,
  markFacetBest,
  mergeFacetPass,
} from '../src/search/internals/facet-coverage';
import { selectFactCentric } from '../src/search/internals/fact-centric';
import { collectFactWindow } from '../src/search/internals/fact-rerank';
import type { EntityBucket, FusedRow, ScoredRow } from '../src/search/internals/types';

/**
 * Facet coverage (src/search/internals/facet-coverage.ts): each facet of
 * an "X and Y" question gets its best fact, and that fact survives the
 * cuts that rank against the whole question. The shape is the LME
 * 60036106 miss: the Facebook facts filled the fact budget and the
 * influencer fact (the second facet's answer) was not among them.
 */
const row = (id: string, fusedScore: number): FusedRow =>
  ({ id, entityId: 'e', predicate: 'p', object: id, fusedScore }) as unknown as FusedRow;

const scored = (id: string, score: number): ScoredRow => ({
  row: row(id, score),
  score,
  breakdown: { fusedScore: score, confidence: 1, decay: 1, finalScore: score, stages: [] },
});

const bucket = (entityId: string, facts: ScoredRow[]): EntityBucket => ({
  entityId,
  rankScore: Math.max(...facts.map((f) => f.score)),
  bestScore: Math.max(...facts.map((f) => f.score)),
  facts,
});

describe('mergeFacetPass', () => {
  it('appends only rows the pool lacks and records the pass ranking best first', () => {
    const fused = [row('a', 0.9), row('b', 0.8)];
    const plan = facetPlanOf({ conjuncts: ['q0', 'q1'], period: null })!;
    const added = mergeFacetPass(fused, plan, {
      facet: 1,
      rows: [row('c', 0.5), row('b', 0.7), row('d', 0.95)],
    });
    expect(added).toBe(2);
    expect(fused.map((r) => r.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(plan.rankings[1]).toEqual(['d', 'b', 'c']);
    expect(plan.rankings[0]).toEqual([]);
  });

  it('a row both passes found keeps its pooled object with the better fused score (CombMAX)', () => {
    const pooledLow = row('inf', 0.2);
    const fused = [row('fb', 0.9), pooledLow];
    mergeFacetPass(fused, facetPlanOf({ conjuncts: ['q0', 'q1'], period: null })!, {
      facet: 1,
      rows: [{ ...row('inf', 0.81) }, row('fb', 0.5)],
    });
    expect(fused).toHaveLength(2);
    expect(fused[1]).toBe(pooledLow);
    expect(pooledLow.fusedScore).toBe(0.81);
    expect(fused[0]!.fusedScore).toBe(0.9);
  });
});

describe('markFacetBest', () => {
  it("names each facet's own top fact, passing over one the row filter removed", () => {
    const plan = facetPlanOf({ conjuncts: ['facebook reach', 'influencer reach'], period: null })!;
    plan.rankings = [
      ['fb', 'other'],
      ['filtered-away', 'influencer', 'fb'],
    ];
    const buckets = [
      bucket('user', [scored('fb', 0.9), scored('influencer', 0.2), scored('other', 0.5)]),
    ];
    const marked = markFacetBest(buckets, plan);
    expect([...marked]).toEqual([
      ['fb', 'facebook reach'],
      ['influencer', 'influencer reach'],
    ]);
    const facts = buckets[0]!.facts;
    expect(facts.filter(isFacetBest).map((f) => f.row.id)).toEqual(['fb', 'influencer']);
  });

  it('gives each facet a fact of its own when two rank the same row first', () => {
    const plan = facetPlanOf({ conjuncts: ['hawaii', 'tokyo'], period: null })!;
    plan.rankings = [
      ['both', 'h'],
      ['both', 't'],
    ];
    const marked = markFacetBest(
      [bucket('x', [scored('both', 0.9), scored('h', 0.4), scored('t', 0.3)])],
      plan,
    );
    expect(marked.get('both')).toBe('hawaii');
    expect(marked.get('t')).toBe('tokyo');
  });
});

describe('a facet best fact survives the whole-question cuts', () => {
  it('is pinned through the fact-centric budget', () => {
    const pinnedLow = scored('influencer', 0.1);
    pinnedLow.breakdown.facet = 'influencer reach';
    const buckets = [
      bucket('user', [scored('fb1', 0.9), scored('fb2', 0.8), scored('fb3', 0.7), pinnedLow]),
    ];
    const out = selectFactCentric(buckets, 2, { pinned: isFacetBest });
    expect(out[0]!.facts.map((f) => f.row.id)).toEqual(['fb1', 'influencer']);
  });

  it("keeps the pinned fact's entity past the caller's entity limit", () => {
    const pinned = scored('i', 0.05);
    pinned.breakdown.facet = 'f';
    const buckets = [
      bucket('a', [scored('a1', 0.9)]),
      bucket('b', [scored('b1', 0.8)]),
      bucket('c', [pinned]),
    ];
    const out = selectFactCentric(buckets, 48, { limit: 1, pinned: isFacetBest });
    expect(out.map((b) => b.entityId)).toEqual(['a', 'c']);
  });

  it('without pins the cut is the plain global one', () => {
    const buckets = [bucket('user', [scored('x', 0.9), scored('y', 0.8), scored('z', 0.7)])];
    const plain = selectFactCentric(buckets, 2);
    const withHook = selectFactCentric(buckets, 2, { pinned: isFacetBest });
    expect(withHook[0]!.facts.map((f) => f.row.id)).toEqual(plain[0]!.facts.map((f) => f.row.id));
  });

  it('stays out of the fact cross-encoder window, which would re-judge it against the question', () => {
    const pinned = scored('influencer', 0.95);
    pinned.breakdown.facet = 'influencer reach';
    const window = collectFactWindow([bucket('user', [pinned, scored('fb', 0.9)])], 64);
    expect(window.map((w) => w.row.row.id)).toEqual(['fb']);
  });
});

describe('the period facet', () => {
  const period = {
    fromMs: Date.parse('2023-03-01T00:00:00Z'),
    toMs: Date.parse('2023-03-08T00:00:00Z'),
  };

  it('joins the conjunct facets as the whole question with its window', () => {
    const plan = facetPlanOf({ conjuncts: ['a', 'b'], period: { window: period, query: 'Q' } });
    expect(plan?.queries).toEqual(['a', 'b', 'Q']);
    expect(plan?.windows).toEqual([null, null, period]);
    expect(plan?.rankings).toEqual([[], [], []]);
  });

  it('stands alone when the question names no conjuncts; none of either → no plan', () => {
    expect(
      facetPlanOf({ conjuncts: ['only one'], period: { window: period, query: 'Q' } })?.queries,
    ).toEqual(['Q']);
    expect(facetPlanOf({ conjuncts: [], period: null })).toBeUndefined();
    expect(facetPlanOf({ conjuncts: ['a', 'b'], period: null })?.windows).toEqual([null, null]);
  });

  it("narrows the pass's filter to the window, leaving the base filter as it is", () => {
    const base = { sql: 'AND status = $s', params: { s: 'active' } };
    expect(facetWhere(base, null)).toBe(base);
    const w = facetWhere(base, period);
    expect(w.sql).toContain('AND status = $s');
    expect(w.sql).toContain('validFrom >= $facetFrom AND validFrom < $facetTo');
    expect(w.params).toEqual({
      s: 'active',
      facetFrom: new Date(period.fromMs),
      facetTo: new Date(period.toMs),
    });
    expect(base.params).toEqual({ s: 'active' });
  });
});

describe('periodPassMode', () => {
  const w = { fromMs: 0, toMs: 1 };
  it('a windowed pass ranks by meaning; the others and a lexical caller keep their mode', () => {
    expect(periodPassMode('hybrid', w)).toBe('vector');
    expect(periodPassMode('hybrid', null)).toBe('hybrid');
    expect(periodPassMode('lexical', w)).toBe('lexical');
  });
});
