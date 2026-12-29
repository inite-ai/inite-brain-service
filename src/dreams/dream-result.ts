import type { DreamsTenantStats } from './dreams.service';

function writes(s: DreamsTenantStats) {
  const { dedup, resolve, corroborate, compaction, communities } = s;
  return {
    identityLinksCreated: dedup?.identityLinksCreated ?? 0,
    resolutionsApplied: resolve?.resolutionsApplied ?? 0,
    corroborationsApplied: corroborate?.corroborationsApplied ?? 0,
    communitiesRemoved: communities?.communitiesRemoved ?? 0,
    communitiesBuilt: communities?.communitiesBuilt ?? 0,
    summariesCreated: compaction?.summariesCreated ?? 0,
    factsCompacted: compaction?.factsCompacted ?? 0,
    factsPromoted: compaction?.factsPromoted ?? 0,
  };
}

export function dreamResult(s: DreamsTenantStats) {
  const counts = writes(s);
  const { dedup, resolve, corroborate } = s;
  return {
    ...counts,
    ...graphEvidence(s),
    durationSeconds: s.durationSeconds,
    summarized: s.summarized ?? false,
    outcome:
      s.summarized === false
        ? 'incomplete'
        : Object.values(counts).some((v) => v > 0)
          ? 'changed'
          : 'unchanged',
    llmJudgements:
      (dedup?.llmJudgements ?? 0) +
      (resolve?.llmJudgements ?? 0) +
      (corroborate?.llmJudgements ?? 0),
    suspectsEvaluated: dedup?.suspectsEvaluated ?? 0,
    conflictsConsidered: resolve?.pairsConsidered ?? 0,
    corroborationPairs: corroborate?.pairsConsidered ?? 0,
    memoSkipped: (dedup?.memoSkipped ?? 0) + (resolve?.memoSkipped ?? 0),
  };
}

export function aggregateDreams(
  runs: { startedAt: string; status: string; result?: Record<string, unknown> | null }[],
) {
  const since = new Date(Date.now() - 30 * 24 * 3600_000).toISOString();
  const totals = {
    identityLinksCreated: 0,
    resolutionsApplied: 0,
    corroborationsApplied: 0,
    communitiesRemoved: 0,
    communitiesBuilt: 0,
    summariesCreated: 0,
    factsCompacted: 0,
    factsPromoted: 0,
    llmJudgements: 0,
  };
  let totalRuns = 0,
    failed = 0,
    changedRuns = 0,
    unchangedRuns = 0,
    incompleteRuns = 0;
  for (const r of runs) {
    if (r.startedAt < since) continue;
    totalRuns++;
    if (r.status === 'failed') failed++;
    if (r.status !== 'succeeded' || !r.result) continue;
    if (r.result.outcome === 'changed') changedRuns++;
    if (r.result.outcome === 'unchanged') unchangedRuns++;
    if (r.result.outcome === 'incomplete') incompleteRuns++;
    for (const key of Object.keys(totals) as (keyof typeof totals)[]) {
      const value = r.result[key];
      if (typeof value === 'number' && Number.isFinite(value)) totals[key] += value;
    }
  }
  return {
    ...totals,
    totalRuns,
    failed,
    changedRuns,
    unchangedRuns,
    incompleteRuns,
    measuredRuns: changedRuns + unchangedRuns + incompleteRuns,
  };
}

function graphEvidence(s: DreamsTenantStats) {
  return {
    graphState: s.communities?.graphState ?? (s.communities ? 'unknown' : 'not_requested'),
    liveEdges: s.communities?.liveEdges ?? null,
    communitiesReused: s.communities?.communitiesReused ?? 0,
    entitiesClustered: s.communities?.entitiesClustered ?? 0,
    candidateEntities: s.communities?.candidateEntities ?? null,
    communitiesSkipped: s.communities?.communitiesSkipped ?? null,
  };
}
