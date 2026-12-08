import { periodFacet } from '../src/search/internals/relative-period';

const parseRelativePeriod = (q: string, when: Date) => periodFacet(q, when)?.window ?? null;
const withoutRelativePeriod = (q: string) => periodFacet(q, at)?.query;

/**
 * The period a question names relative to when it is asked
 * (src/search/internals/relative-period.ts): an absolute window around
 * the anchor, for the period facet only.
 */
const at = new Date('2023-04-01T08:30:00Z');
const day = (iso: string) => Date.parse(iso);
const span = (q: string) => {
  const w = parseRelativePeriod(q, at);
  return w && [new Date(w.fromMs).toISOString(), new Date(w.toMs).toISOString()];
};

describe('parseRelativePeriod', () => {
  it('four weeks ago: the day 28 days back, ±half a week (LME 6e984302)', () => {
    const w = parseRelativePeriod(
      'I mentioned an investment for a competition four weeks ago? What did I buy?',
      at,
    );
    expect(w).not.toBeNull();
    // The sculpting tools were bought on 2023-03-04, 28 days before.
    expect(day('2023-03-04T09:10:00Z')).toBeGreaterThanOrEqual(w!.fromMs);
    expect(day('2023-03-04T09:10:00Z')).toBeLessThan(w!.toMs);
    expect(day('2023-03-10T00:00:00Z')).toBeGreaterThanOrEqual(w!.toMs);
  });

  it('digits, "a", days and months', () => {
    expect(span('What did I cook 3 days ago?')).toEqual([
      '2023-03-28T08:30:00.000Z',
      '2023-03-30T08:30:00.000Z',
    ]);
    expect(span('Where was I a week ago?')).toEqual([
      '2023-03-21T20:30:00.000Z',
      '2023-03-28T20:30:00.000Z',
    ]);
    expect(span('What did I buy two months ago?')).toEqual([
      '2023-01-16T08:30:00.000Z',
      '2023-02-15T08:30:00.000Z',
    ]);
  });

  it('last / past spans reach back from the anchor', () => {
    expect(span('What did I do last weekend?')).toEqual([
      '2023-03-23T08:30:00.000Z',
      '2023-04-01T08:30:00.000Z',
    ]);
    expect(span('How many books did I read in the past month?')?.[1]).toBe(
      '2023-04-01T08:30:00.000Z',
    );
    expect(span('What did I eat yesterday?')).toEqual([
      '2023-03-30T08:30:00.000Z',
      '2023-04-01T08:30:00.000Z',
    ]);
  });

  it('no relative period: null', () => {
    expect(parseRelativePeriod('What did I buy in May 2023?', at)).toBeNull();
    expect(parseRelativePeriod('How long ago did I move?', at)).toBeNull();
    expect(parseRelativePeriod('a few days ago I said something', at)).toBeNull();
    expect(parseRelativePeriod('Что я купил неделю назад?', at)).toBeNull();
    expect(parseRelativePeriod('what four weeks ago', new Date(Number.NaN))).toBeNull();
  });
});

describe('the period facet query: the question without the words naming the period', () => {
  it.each([
    [
      'I mentioned an investment for a competition four weeks ago? What did I buy?',
      'I mentioned an investment for a competition? What did I buy?',
    ],
    [
      'How many dinner parties have I attended in the past month?',
      'How many dinner parties have I attended?',
    ],
    ['What did I eat yesterday?', 'What did I eat?'],
    ['Which bike did I fixed or serviced the past weekend?', 'Which bike did I fixed or serviced?'],
  ])('%s', (q, rest) => expect(withoutRelativePeriod(q)).toBe(rest));

  it('periodFacet: window and words together; nothing left or no period → null', () => {
    expect(periodFacet('What did I buy two weeks ago?', at)?.query).toBe('What did I buy?');
    expect(periodFacet('What did I buy?', at)).toBeNull();
    expect(periodFacet('two weeks ago', at)).toBeNull();
  });
});

describe('"the past N units"', () => {
  it('reaches back N units; the stripped question keeps its subject', () => {
    const w = parseRelativePeriod(
      'What is the order of the three trips I took in the past three months, from earliest to latest?',
      at,
    );
    // past month = 45 days back, each further month +30: 105 days.
    expect(w?.fromMs).toBe(at.getTime() - 105 * 86_400_000);
    expect(
      withoutRelativePeriod(
        'What is the order of the three trips I took in the past three months, from earliest to latest?',
      ),
    ).toBe('What is the order of the three trips I took, from earliest to latest?');
    expect(parseRelativePeriod('What did I do in the last 10 days?', at)?.fromMs).toBe(
      at.getTime() - 11 * 86_400_000,
    );
  });
});
