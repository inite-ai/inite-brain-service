/**
 * Directory rank gate (#999, gate 3). S5.4 in engine-gates.unit-spec.ts
 * orders the engine chain (episodes ← derive ← search ← synthesize); this
 * extends the same rule to every src/ directory. The 2026-11-29 audit found
 * 41 of the ~50 directories in one strongly connected component, held
 * together by upward runtime imports: the engine reaching into admin/ and
 * mcp/, common/ and db/ importing services above them.
 *
 * A file may import (at runtime) from its own directory, from a directory
 * of the same rank, or from a lower rank. Two hard rules on top: only
 * admin/, mcp/ and the root files (app.module.ts, main.ts) import from
 * admin/ or mcp/. `import type` is erased and never counts.
 *
 * Today's upward edges are allowlisted file → file in
 * test/golden/directory-rank.golden.json. The list only shrinks: a new edge
 * fails, and an allowlisted edge that is gone fails until the golden is
 * tightened in the same PR. Moving the code is #1002.
 */
import {
  type CountGolden,
  diffCounts,
  readGolden,
  repoPath,
  runtimeImports,
  shrinkOnlyMessage,
  sortedRecord,
  SRC_FILES,
  topDir,
} from './source-scan';

const SPEC = 'directory-rank';
const GOLDEN = 'directory-rank.golden.json';

/** Every directory not named here is a domain module, rank 4. */
const RANKS: Record<string, number> = {
  common: 0,
  db: 0,
  contracts: 0,
  auth: 1,
  metrics: 1,
  jobs: 1,
  policy: 1,
  ai: 2,
  episodes: 3,
  indexers: 3,
  search: 5,
  synthesize: 6,
  'multi-hop': 6,
  'answer-cache': 6,
  mcp: 7,
  admin: 7,
  demo: 7,
  eval: 7,
  'agent-qa': 7,
};
const DOMAIN_RANK = 4;
/** src/app.module.ts and src/main.ts compose everything. */
const ROOT_RANK = 8;
const SURFACES = new Set(['admin', 'mcp']);

const rankOf = (dir: string | null): number =>
  dir === null ? ROOT_RANK : (RANKS[dir] ?? DOMAIN_RANK);

/** Why the edge from → to breaks the order, or null when it is fine. */
function violation(fromDir: string | null, toDir: string | null): string | null {
  if (toDir === null) return fromDir === null ? null : 'up';
  if (fromDir === toDir) return null;
  if (SURFACES.has(toDir) && fromDir !== null && !SURFACES.has(fromDir)) return 'surface';
  return rankOf(toDir) > rankOf(fromDir) ? 'up' : null;
}

function currentEdges(): CountGolden {
  const edges: [string, number][] = [];
  for (const abs of SRC_FILES) {
    const from = repoPath(abs);
    for (const target of new Set(runtimeImports(abs))) {
      const to = repoPath(target);
      if (violation(topDir(from), topDir(to))) edges.push([`${from} → ${to}`, 1]);
    }
  }
  return sortedRecord(edges);
}

describe(SPEC, () => {
  it('no new runtime import points up the directory ranks or into admin/ or mcp/', () => {
    const current = currentEdges();
    const golden = readGolden<CountGolden>(GOLDEN, current);
    const diff = diffCounts(current, golden);
    diff.grown = diff.grown.map((e) => e.replace(/ \(new: \d+\)$/, ''));
    const message = shrinkOnlyMessage({
      gate: 'Directory rank gate',
      spec: SPEC,
      golden: GOLDEN,
      diff,
      fix:
        'Ranks (low → high): 0 common, db, contracts · 1 auth, metrics, jobs, policy · ' +
        '2 ai · 3 episodes, indexers · 4 every other domain module · 5 search · 6 synthesize, multi-hop, ' +
        'answer-cache · 7 mcp, admin, demo, eval, agent-qa. A file imports only from its rank ' +
        'or below, and only admin/, mcp/ and the root files import admin/ or mcp/. Move the ' +
        'import: put what both sides need in the lower directory (a pure helper in common/ ' +
        'or the owning domain module), invert the dependency (the lower side declares an ' +
        'interface or token, the higher side provides it), or use `import type` when only the ' +
        'type is needed.',
    });
    if (message) throw new Error(message);
  });

  it('the rank table names only directories that exist', () => {
    const dirs = new Set(SRC_FILES.map((f) => topDir(repoPath(f))));
    expect(Object.keys(RANKS).filter((d) => !dirs.has(d))).toEqual([]);
  });

  it('the rule reads the ranks and the surface fence', () => {
    expect(violation('search', 'synthesize')).toBe('up');
    expect(violation('synthesize', 'search')).toBeNull();
    expect(violation('facts', 'entities')).toBeNull();
    expect(violation('common', 'facts')).toBe('up');
    expect(violation('demo', 'admin')).toBe('surface');
    expect(violation('mcp', 'admin')).toBeNull();
    expect(violation(null, 'admin')).toBeNull();
    expect(violation('facts', null)).toBe('up');
  });
});
