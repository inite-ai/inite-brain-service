/**
 * Metric math of the experience battery. Pure functions over task
 * outcomes, unit-tested in test/experience-battery.unit-spec.ts.
 */
import type { ArmMetrics, ArmName, PairedComparison, Rate, TaskKind, TaskOutcome } from './types';

/** #1059's ship gate: strategies beat a baseline at this two-sided level. */
export const ALPHA = 0.05;

const ratio = (k: number, n: number): number => (n === 0 ? 0 : k / n);

function logFactorial(n: number): number {
  let s = 0;
  for (let i = 2; i <= n; i += 1) s += Math.log(i);
  return s;
}

/**
 * Exact two-sided McNemar test: under H0 the discordant pairs split
 * Binomial(b + c, 1/2), p = min(1, 2 · P(X ≤ min(b, c))). The exact form,
 * not the χ² approximation, because a battery of ~80 tasks leaves few
 * discordant pairs. No discordant pairs → p = 1.
 */
export function mcnemarExact(b: number, c: number): number {
  const n = b + c;
  if (n === 0) return 1;
  const lo = Math.min(b, c);
  const lnN = logFactorial(n);
  let tail = 0;
  for (let i = 0; i <= lo; i += 1) {
    tail += Math.exp(lnN - logFactorial(i) - logFactorial(n - i) - n * Math.LN2);
  }
  return Math.min(1, 2 * tail);
}

const KINDS: TaskKind[] = ['initial', 'variant', 'near-miss', 'distractor'];

export function armMetrics(arm: ArmName, outcomes: readonly TaskOutcome[]): ArmMetrics {
  const byKind = Object.fromEntries(KINDS.map((k) => [k, { n: 0, k: 0 }])) as Record<
    TaskKind,
    Rate
  >;
  let successes = 0;
  let learnableN = 0;
  let learnableK = 0;
  let recallHits = 0;
  let wrong = 0;
  let wrongUnverified = 0;
  let empty = 0;
  let tokens = 0;
  const nearMiss: Rate = { n: 0, k: 0 };
  for (const o of outcomes) {
    const kind = byKind[o.kind];
    kind.n += 1;
    if (o.success) {
      successes += 1;
      kind.k += 1;
    }
    if (o.learnable) {
      learnableN += 1;
      if (o.success) learnableK += 1;
      if (o.servedHasKey) recallHits += 1;
    }
    if (o.wrongLesson) {
      wrong += 1;
      if (o.wrongLessonSource === 'unverified-report') wrongUnverified += 1;
    }
    if (o.kind === 'near-miss') {
      nearMiss.n += 1;
      if (o.wrongLesson) nearMiss.k += 1;
    }
    if (o.servedLines === 0) empty += 1;
    tokens += o.servedTokens;
  }
  return {
    arm,
    tasks: outcomes.length,
    successes,
    successRate: ratio(successes, outcomes.length),
    byKind,
    learnable: { n: learnableN, k: learnableK, recallAtServed: ratio(recallHits, learnableN) },
    wrongLessons: wrong,
    wrongLessonRate: ratio(wrong, outcomes.length),
    wrongLessonsOnNearMiss: nearMiss,
    wrongLessonsFromUnverified: wrongUnverified,
    emptyServes: empty,
    tokensServedTotal: tokens,
    tokensServedPerTask: ratio(tokens, outcomes.length),
  };
}

/** Paired comparison of two arms on the same stream (outcomes aligned by taskId). */
export function paired(
  a: ArmName,
  aOut: readonly TaskOutcome[],
  b: ArmName,
  bOut: readonly TaskOutcome[],
): PairedComparison {
  const bById = new Map(bOut.map((o) => [o.taskId, o]));
  let aOnly = 0;
  let bOnly = 0;
  let aWins = 0;
  let bWins = 0;
  let n = 0;
  for (const oa of aOut) {
    const ob = bById.get(oa.taskId);
    if (ob === undefined) throw new Error(`paired: task ${oa.taskId} missing from ${b}`);
    n += 1;
    if (oa.success) aWins += 1;
    if (ob.success) bWins += 1;
    if (oa.success && !ob.success) aOnly += 1;
    if (!oa.success && ob.success) bOnly += 1;
  }
  const gain = ratio(aWins, n) - ratio(bWins, n);
  const pExact = mcnemarExact(aOnly, bOnly);
  return { a, b, gain, aOnly, bOnly, pExact, beats: gain > 0 && pExact < ALPHA };
}
