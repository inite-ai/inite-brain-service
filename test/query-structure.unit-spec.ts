import { MAX_FACETS, hasOrdinalCue, queryFacets } from '../src/search/internals/query-structure';

/**
 * The question's facets and its ordinal cue (src/search/internals/
 * query-structure.ts) — parsed in code, English only. The first two
 * cases are the LongMemEval-S questions whose facts were in memory but
 * not in the evidence (harness stand, 2026-12-06).
 */
describe('queryFacets — the question once per facet, the shared frame distributed', () => {
  it('splits a conjunction of two noun phrases (LME 60036106)', () => {
    expect(
      queryFacets(
        'What was the total number of people reached by my Facebook ad campaign and Instagram influencer collaboration?',
      ),
    ).toEqual([
      'What was the total number of people reached by my Facebook ad campaign?',
      'What was the total number of people reached by my Instagram influencer collaboration?',
    ]);
  });

  it('splits a comparison (LME 2318644b)', () => {
    expect(
      queryFacets(
        'How much more did I spend on accommodations per night in Hawaii compared to Tokyo?',
      ),
    ).toEqual([
      'How much more did I spend on accommodations per night in Hawaii?',
      'How much more did I spend on accommodations per night in Tokyo?',
    ]);
  });

  it('splits a list, keeping the suffix the conjuncts share', () => {
    expect(queryFacets('How much did I spend on rent, groceries, and gas in May?')).toEqual([
      'How much did I spend on rent in May?',
      'How much did I spend on groceries in May?',
      'How much did I spend on gas in May?',
    ]);
  });

  it('drops a right determiner the left conjunct already has in the frame', () => {
    expect(queryFacets('Which is cheaper, the Honda vs. the Toyota?')).toEqual([
      'Which is cheaper, the Honda?',
      'Which is cheaper, the Toyota?',
    ]);
  });

  it('splits coordinated verbs too', () => {
    expect(queryFacets('Where do I live and work?')).toEqual([
      'Where do I live?',
      'Where do I work?',
    ]);
  });

  it('leaves clause coordination alone (a pronoun opens the right side)', () => {
    expect(
      queryFacets(
        'I was going through our previous chat and I was wondering, what was Andy wearing in the script?',
      ),
    ).toEqual([]);
  });

  it('leaves a quoted title alone', () => {
    expect(queryFacets("Did I read 'Pride and Prejudice' last year?")).toEqual([]);
    expect(queryFacets('Did I read "Pride and Prejudice" last year?')).toEqual([]);
  });

  it('needs a conjunct on both sides', () => {
    expect(queryFacets('What did I buy and when?')).toEqual([]);
    expect(queryFacets('What time do I usually go to the gym?')).toEqual([]);
    expect(queryFacets('')).toEqual([]);
  });

  it('parses nothing it has no words for (another language: untouched)', () => {
    expect(queryFacets('Сколько я потратил на аренду и продукты?')).toEqual([]);
  });

  // EVENTS: three LongMemEval-S temporal questions whose two facts were
  // both in memory while the whole question retrieved one (2026-12-07).
  it('splits "between the day I A and the day I B" into its two event clauses (LME gpt4_1d4ab0c9)', () => {
    expect(
      queryFacets(
        'How many days passed between the day I started watering my herb garden and the day I harvested my first batch of fresh herbs?',
      ),
    ).toEqual([
      'the day I started watering my herb garden',
      'the day I harvested my first batch of fresh herbs',
    ]);
  });

  it('splits "how many days before A did I B" (LME 0bb5a684)', () => {
    expect(
      queryFacets(
        "How many days before the team meeting I was preparing for did I attend the workshop on 'Effective Communication in the Workplace'?",
      ),
    ).toEqual([
      'the team meeting I was preparing for',
      "I attend the workshop on 'Effective Communication in the Workplace'",
    ]);
    expect(queryFacets('How long after I bought my iPad did I attend the Holiday Market?')).toEqual(
      ['I bought my iPad', 'I attend the Holiday Market'],
    );
  });

  it('reads past a title abbreviation inside an event clause', () => {
    expect(
      queryFacets(
        'How many days passed between the day I repotted the spider plant and the day I gave Mrs. Johnson a few cuttings?',
      ),
    ).toEqual([
      'the day I repotted the spider plant',
      'the day I gave Mrs. Johnson a few cuttings',
    ]);
  });

  it('leaves "between" two nouns to the noun-phrase split', () => {
    expect(queryFacets('What is the difference between my Honda and my Toyota?')).toEqual([
      'What is the difference between my Honda?',
      'What is the difference between my Toyota?',
    ]);
  });

  it('bounds the facets of one question', () => {
    const facets = queryFacets('Did I buy apples, pears, plums, figs, dates and limes?');
    expect(facets.length).toBeLessThanOrEqual(MAX_FACETS);
    expect(facets.length).toBeGreaterThanOrEqual(2);
  });
});

describe('hasOrdinalCue — a member of a series picked by its place in time', () => {
  it.each([
    'Can you remind me what was the chord progression for the chorus in the second song?',
    'What was my previous car?',
    'What is the latest price you quoted?',
    'Which was the 3rd restaurant you recommended?',
    'What did I name my first dog?',
  ])('%s', (q) => expect(hasOrdinalCue(q)).toBe(true));

  it.each([
    'I was going through our previous chat, what was Andy wearing?',
    'What did I do last week?',
    'How often do I play tennis?',
    'In our previous conversation, which hotel did you suggest?',
  ])('not: %s', (q) => expect(hasOrdinalCue(q)).toBe(false));
});
