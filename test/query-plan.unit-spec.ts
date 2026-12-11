import { facetsFromPlan, parseQueryPlan } from '../src/search/internals/query-plan';

/**
 * The caller's plan of a question (#1098, src/search/internals/query-plan.ts):
 * any language, any phrasing — validated, a malformed part dropped.
 */
describe('parseQueryPlan', () => {
  it('reads facets, a period and a subject (a Russian question needs no regex)', () => {
    const plan = parseQueryPlan({
      facets: ['Сколько я потратил на аренду?', 'Сколько я потратил на продукты?'],
      period: { from: '2023-03-01T00:00:00Z', to: '2023-03-08T00:00:00Z' },
      subject: 'Что я купил?',
    });
    expect(plan?.facets).toHaveLength(2);
    expect(plan?.period).toEqual({
      fromMs: Date.parse('2023-03-01T00:00:00Z'),
      toMs: Date.parse('2023-03-08T00:00:00Z'),
    });
    expect(plan?.subject).toBe('Что я купил?');
  });

  it('drops a malformed part, never guesses', () => {
    expect(parseQueryPlan({ period: { from: 'later', to: 'x' } })).toBeNull();
    expect(parseQueryPlan({ period: { from: '2023-03-08', to: '2023-03-01' } })).toBeNull();
    expect(parseQueryPlan({ facets: [' ', 42, 'a', 'a'] })?.facets).toEqual(['a']);
    expect(parseQueryPlan({ facets: ['1', '2', '3', '4', '5'] })?.facets).toHaveLength(4);
    expect(parseQueryPlan(undefined)).toBeNull();
    expect(parseQueryPlan('plan')).toBeNull();
  });

  it('feeds the facet plan: facets as conjuncts, the period searched by the subject', () => {
    const plan = parseQueryPlan({
      facets: ['a', 'b'],
      period: { from: '2023-03-01T00:00:00Z', to: '2023-03-08T00:00:00Z' },
      subject: 'what did I buy',
    })!;
    const f = facetsFromPlan(plan, 'what did I buy a week ago');
    expect(f.conjuncts).toEqual(['a', 'b']);
    expect(f.period?.query).toBe('what did I buy');
    const noSubject = facetsFromPlan(
      parseQueryPlan({
        period: plan && { from: '2023-03-01T00:00:00Z', to: '2023-03-08T00:00:00Z' },
      })!,
      'q',
    );
    expect(noSubject.period?.query).toBe('q');
  });
});
