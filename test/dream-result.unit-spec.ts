import { aggregateDreams, dreamResult } from '../src/dreams/dream-result';

it('distinguishes measured changes, no-ops and partial failures from legacy runs', () => {
  const base = { companyId: 'co_a', durationSeconds: 1 };
  const changed = dreamResult({
    ...base,
    summarized: true,
    compaction: { ...base, factsCompacted: 7, summariesCreated: 2, bytesFreed: 0 },
  });
  const results = [
    changed,
    dreamResult({ ...base, summarized: true }),
    dreamResult({ ...base, summarized: false }),
    { summarized: true },
  ];
  const runs = results.map((result) => ({
    result,
    startedAt: new Date().toISOString(),
    status: 'succeeded',
  }));
  expect(
    aggregateDreams([
      ...runs,
      { ...runs[0]!, status: 'failed' },
      { ...runs[0]!, startedAt: '2000-01-01' },
    ]),
  ).toMatchObject({
    totalRuns: 5,
    failed: 1,
    measuredRuns: 3,
    changedRuns: 1,
    unchangedRuns: 1,
    incompleteRuns: 1,
    summariesCreated: 2,
    factsCompacted: 7,
  });
});
