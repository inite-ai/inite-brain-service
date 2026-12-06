/**
 * Fence literal gate (#999, gate 1). A per-user read fence written by hand
 * in a SurrealQL string — `userId IS NONE`, or `userId = $x` in a WHERE —
 * is the bug class behind GHSA-vmjg-2hf7-3354: one call site forgets the
 * `IS NONE` arm or the `$userId` binding and personal memory leaks across
 * users, or tenant-global rows vanish. The fence helpers in src/auth/
 * (`userReadFence`, `pinUserScope`, …) and the search where-builder are
 * the only places that should spell it, and the only files Stryker mutates
 * (stryker.config.mjs), so a hand-written copy is never mutation-tested.
 *
 * Today's hand-written fences are allowlisted per file with their count in
 * test/golden/fence-literals.golden.json. The count may only go down: a new
 * file, or a higher count, fails; a lower count fails too until the golden
 * is tightened in the same PR. Follow-up: move the allowlisted call sites
 * onto `userReadFence` and extend Stryker over them.
 *
 * The run fence (#1043, src/auth/run-scope.ts) is held to the same rule:
 * `runId IS NONE` is counted like its userId twin, so a read that fences
 * runs does it through `runFence` / `runCondition` (or a composer that
 * calls them), never by hand. No file is allowlisted for it. `runId = $…`
 * is not counted: job_run and dream_emit have a `runId` of their own (the
 * background queue's id), and their lookups are not fences.
 *
 * What counts: string and template literals (never comments), where
 * `userId IS NONE` or `runId IS NONE` appears, or `userId = $…` /
 * `userId == $…` sits in a WHERE (the nearest WHERE before it is nearer than the nearest SET /
 * CONTENT / MERGE, or neither precedes it in that literal). A `SET userId =
 * $userId` on a write is a stamp, not a fence, and is not counted.
 */
import {
  type CountGolden,
  diffCounts,
  literalsOf,
  readGolden,
  repoPath,
  shrinkOnlyMessage,
  sortedRecord,
  SRC_FILES,
} from './source-scan';

const SPEC = 'fence-literal-gate';
const GOLDEN = 'fence-literals.golden.json';

/** Files that ARE the fence: they may spell it. */
const FENCE_HOMES = [/^src\/auth\//, /^src\/search\/internals\/where-builder\.ts$/];
/** The config catalogue's descriptions quote fences in prose; no SurrealQL runs from it. */
const PROSE_ONLY = [/^src\/admin\/config-catalog/];

const IS_NONE_RE = /\b(?:userId|runId)\s+IS\s+NONE\b/g;
const EQ_PARAM_RE = /\buserId\s*==?\s*\$/g;
const CLAUSE_RE = /\b(WHERE|SET|CONTENT|MERGE)\b/g;

/** True when `userId = $x` at `at` reads as a WHERE predicate rather than a SET stamp. */
function inWhere(text: string, at: number): boolean {
  let last: string | undefined;
  for (const m of text.slice(0, at).matchAll(CLAUSE_RE)) last = m[1];
  return last === undefined || last === 'WHERE';
}

/** Number of hand-written fence predicates in one literal. */
function fencePredicates(text: string): number {
  const isNone = [...text.matchAll(IS_NONE_RE)].length;
  const eq = [...text.matchAll(EQ_PARAM_RE)].filter((m) => inWhere(text, m.index)).length;
  return isNone + eq;
}

function currentFences(): { counts: CountGolden; sites: Map<string, number[]> } {
  const sites = new Map<string, number[]>();
  for (const abs of SRC_FILES) {
    const file = repoPath(abs);
    if (FENCE_HOMES.some((re) => re.test(file)) || PROSE_ONLY.some((re) => re.test(file))) {
      continue;
    }
    for (const lit of literalsOf(abs)) {
      const n = fencePredicates(lit.text);
      if (n === 0) continue;
      const lines = sites.get(file) ?? [];
      for (let i = 0; i < n; i++) lines.push(lit.line);
      sites.set(file, lines);
    }
  }
  const counts = sortedRecord([...sites].map(([f, lines]): [string, number] => [f, lines.length]));
  return { counts, sites };
}

describe(SPEC, () => {
  it('no new hand-written userId or runId fence outside src/auth/ and the where-builder', () => {
    const { counts, sites } = currentFences();
    const golden = readGolden<CountGolden>(GOLDEN, counts);
    const diff = diffCounts(counts, golden);
    diff.grown = diff.grown.map((entry) => {
      const file = entry.split(' ')[0]!;
      return `${entry} at line ${[...new Set(sites.get(file))].join(', ')}`;
    });
    const message = shrinkOnlyMessage({
      gate: 'Fence literal gate',
      spec: SPEC,
      golden: GOLDEN,
      diff,
      fix:
        'Build the per-user fence with the helper instead of writing it: ' +
        '`const { clause, params } = userReadFence(userId)` from src/auth/user-scope.ts ' +
        '(for runs alone: `runFence()` / `runCondition()` from src/auth/run-scope.ts) ' +
        '(tenant-global only when no user is pinned, tenant-global + that user otherwise, with the scope-tag fence riding along), ' +
        'or the where-builder (src/search/internals/where-builder.ts) on the search path. ' +
        'Both are mutation-tested; a hand-written copy is not.',
    });
    if (message) throw new Error(message);
  });

  it('the detector counts WHERE fences and skips SET stamps', () => {
    expect(fencePredicates('SELECT * FROM x WHERE userId IS NONE OR userId = $userId')).toBe(2);
    expect(fencePredicates('AND (userId IS NONE OR userId == $u)')).toBe(2);
    expect(fencePredicates('CREATE x SET name = $n, userId = $userId')).toBe(0);
    expect(fencePredicates('UPDATE x SET userId = $u WHERE userId = $old')).toBe(1);
    expect(fencePredicates('SELECT * FROM x WHERE ownerUserId = $u')).toBe(0);
  });

  it('the detector counts a hand-written run fence (#1043), not a job_run lookup', () => {
    expect(fencePredicates('SELECT * FROM x WHERE runId IS NONE')).toBe(1);
    expect(fencePredicates('AND userId IS NONE AND runId IS NONE')).toBe(2);
    expect(fencePredicates('CREATE x SET runId = $runId, runAgent = $a')).toBe(0);
    expect(fencePredicates('SELECT * FROM job_run WHERE runId = $runId')).toBe(0);
  });
});
