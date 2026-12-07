import { SearchRetrievalService } from '../src/search/search-retrieval.service';
import type { EmbedderService } from '../src/ai/embedder.service';
import type { CalibrationService } from '../src/ai/calibration/calibration.service';
import type { FusedRow } from '../src/search/internals/types';

/**
 * Activation decay measures a fact's age from the time the query is
 * asked at — its asOf — not from the wall clock. On the LongMemEval-S
 * stand the same asOf question ranked differently an hour later with no
 * write in between (2026-12-07): every fact's age, and so the ratio of
 * two facts' decay, moved with the clock.
 */
const svc = new SearchRetrievalService(
  { embed: async () => [1, 0] } as unknown as EmbedderService,
  { calibrate: (x: number) => x } as unknown as CalibrationService,
);

const row = (id: string, recordedAt: string, fusedScore: number): FusedRow =>
  ({
    id: `knowledge_fact:${id}`,
    entityId: `knowledge_entity:${id}`,
    predicate: 'mood',
    object: id,
    confidence: 1,
    validFrom: recordedAt,
    recordedAt,
    status: 'active',
    source: {},
    fusedScore,
  }) as FusedRow;

const rows = (): FusedRow[] => [
  row('older', '2026-11-01T00:00:00Z', 1),
  row('newer', '2026-12-06T00:00:00Z', 0.9),
];

function scoresAt(clock: string, at: Date | null): number[] {
  jest.useFakeTimers({ now: Date.parse(clock) });
  try {
    const buckets = svc.scoreAndBucket(rows(), {
      at,
      // A decaying predicate: 10-day half-life.
      policyResolver: () => ({ decayHalfLifeDays: 10 }),
    });
    return ['older', 'newer'].map(
      (id) => buckets.get(`knowledge_entity:${id}`)?.bestScore ?? Number.NaN,
    );
  } finally {
    jest.useRealTimers();
  }
}

describe('scoreAndBucket — decay is measured at the query time', () => {
  const asOf = new Date('2026-12-07T00:00:00Z');

  it('ranks an asOf query the same however late it runs', () => {
    expect(scoresAt('2026-12-07T01:00:00Z', asOf)).toEqual(scoresAt('2027-03-01T00:00:00Z', asOf));
  });

  it('without an asOf the clock is now (the age keeps growing)', () => {
    const [olderSoon] = scoresAt('2026-12-07T01:00:00Z', null);
    const [olderLater] = scoresAt('2027-03-01T00:00:00Z', null);
    expect(olderLater!).toBeLessThan(olderSoon!);
  });
});
