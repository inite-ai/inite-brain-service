/**
 * Label propagation on typed arrays (#1005) must produce exactly what the
 * string-keyed Map implementation produced: community ids are derived from
 * the clusters, so any drift would re-key every community on the first
 * rebuild after a deploy.
 *
 * The reference oracle below is the pre-#1005 implementation, copied
 * verbatim (minus exports). Both are run on fixed-seed graphs that hit the
 * cases where a representation change could leak: weight ties (integer
 * weights), float sums whose order matters, duplicate and self-loop
 * edges, missing/zero/negative weights, ids whose string order differs
 * from their numeric order, non-ASCII ids, dangling neighbours in a
 * hand-built Map, and every sweep cap from 0 to 12.
 */
import {
  buildAdjacency,
  labelPropagation,
  labelPropagationFromEdges,
  type LabelPropagationEdge,
  type WeightedNeighbor,
} from '../src/communities/label-propagation';

// ── Reference oracle: the Map-based implementation before #1005 ──────────

function oracleLabelPropagation(
  adjacency: Map<string, WeightedNeighbor[]>,
  maxIterations = 10,
): string[][] {
  const nodes = [...adjacency.keys()].sort();
  const labels = new Map<string, string>();
  for (const n of nodes) labels.set(n, n);

  for (let iter = 0; iter < maxIterations; iter++) {
    let changed = false;
    for (const node of nodes) {
      const next = oracleDominant(adjacency.get(node) ?? [], labels);
      if (next !== null && next !== labels.get(node)) {
        labels.set(node, next);
        changed = true;
      }
    }
    if (!changed) break;
  }
  return oracleGroup(nodes, labels);
}

function oracleDominant(
  neighbours: WeightedNeighbor[],
  labels: Map<string, string>,
): string | null {
  const weightByLabel = new Map<string, number>();
  for (const nb of neighbours) {
    const lab = labels.get(nb.to);
    if (lab === undefined) continue;
    weightByLabel.set(lab, (weightByLabel.get(lab) ?? 0) + nb.w);
  }
  let best: string | null = null;
  let bestW = -Infinity;
  for (const [lab, w] of weightByLabel) {
    if (w > bestW || (w === bestW && (best === null || lab < best))) {
      best = lab;
      bestW = w;
    }
  }
  return best;
}

function oracleGroup(nodes: string[], labels: Map<string, string>): string[][] {
  const groups = new Map<string, string[]>();
  for (const node of nodes) {
    const lab = labels.get(node)!;
    const arr = groups.get(lab);
    if (arr) arr.push(node);
    else groups.set(lab, [node]);
  }
  return [...groups.values()]
    .map((g) => g.sort())
    .sort((a, b) => {
      const x = a[0] ?? '';
      const y = b[0] ?? '';
      return x < y ? -1 : x > y ? 1 : 0;
    });
}

function oracleBuildAdjacency(edges: LabelPropagationEdge[]): Map<string, WeightedNeighbor[]> {
  const adj = new Map<string, WeightedNeighbor[]>();
  const ensure = (id: string): WeightedNeighbor[] => {
    let arr = adj.get(id);
    if (!arr) {
      arr = [];
      adj.set(id, arr);
    }
    return arr;
  };
  for (const e of edges) {
    if (!e.from || !e.to || e.from === e.to) continue;
    const w = typeof e.weight === 'number' && e.weight > 0 ? e.weight : 1.0;
    ensure(e.from).push({ to: e.to, w });
    ensure(e.to).push({ to: e.from, w });
  }
  return adj;
}

// ── Fixed-seed graph generators ───────────────────────────────────────────

/** mulberry32: tiny, fast, fully deterministic PRNG. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type WeightKind = 'int' | 'float' | 'mixed';

const ID_STYLES = [
  (i: number) => `entity:${i}`, // string order ≠ numeric order (10 < 9)
  (i: number) => `e${String(i).padStart(5, '0')}`,
  (i: number) => `ü-${i}-名`,
];

function weightFor(r: () => number, kind: WeightKind): number | undefined {
  if (kind === 'int') return 1 + Math.floor(r() * 3); // many exact ties
  if (kind === 'float') return r() * 2;
  const x = r();
  if (x < 0.15) return undefined;
  if (x < 0.25) return 0;
  if (x < 0.3) return -1;
  if (x < 0.65) return 1 + Math.floor(r() * 2);
  return 0.1 + r(); // 0.1 + 0.2 ≠ 0.3: summation order is observable
}

/** Planted partition plus noise, duplicates and self-loops. */
function randomEdges(seed: number, nodes: number, edges: number, kind: WeightKind) {
  const r = rng(seed);
  const id = ID_STYLES[seed % ID_STYLES.length]!;
  const blocks = Math.max(1, Math.floor(nodes / 8));
  const out: LabelPropagationEdge[] = [];
  for (let k = 0; k < edges; k++) {
    const a = Math.floor(r() * nodes);
    const sameBlock = r() < 0.7;
    const b = sameBlock
      ? (a - (a % blocks) + Math.floor(r() * blocks)) % nodes
      : Math.floor(r() * nodes);
    const edge: LabelPropagationEdge = { from: id(a), to: id(b) };
    const w = weightFor(r, kind);
    if (w !== undefined) edge.weight = w;
    out.push(edge);
    if (r() < 0.05) out.push({ ...edge }); // duplicate edge
    if (r() < 0.02) out.push({ from: id(a), to: id(a), weight: 5 }); // self-loop
    if (r() < 0.01) out.push({ from: '', to: id(b) }); // dropped endpoint
  }
  return out;
}

const CASES: Array<[seed: number, nodes: number, edges: number, kind: WeightKind]> = [];
for (let seed = 1; seed <= 60; seed++) {
  const kind: WeightKind = (['int', 'float', 'mixed'] as const)[seed % 3]!;
  const nodes = 5 + ((seed * 37) % 400);
  const edges = Math.floor(nodes * (0.5 + (seed % 7)));
  CASES.push([seed, nodes, edges, kind]);
}

describe('labelPropagation on typed arrays matches the Map oracle', () => {
  it.each(CASES)('seed %i (%i nodes, %i edges, %s weights)', (seed, nodes, edges, kind) => {
    const list = randomEdges(seed, nodes, edges, kind);
    const maxIterations = seed % 13; // 0..12, includes "never converged"
    const expected = oracleLabelPropagation(oracleBuildAdjacency(list), maxIterations);
    expect(labelPropagation(buildAdjacency(list), maxIterations)).toEqual(expected);
    expect(labelPropagationFromEdges(list, maxIterations)).toEqual(expected);
  });

  it('matches with the default sweep cap', () => {
    const list = randomEdges(4242, 600, 3000, 'mixed');
    const expected = oracleLabelPropagation(oracleBuildAdjacency(list));
    expect(labelPropagation(buildAdjacency(list))).toEqual(expected);
    expect(labelPropagationFromEdges(list)).toEqual(expected);
  });

  it('buildAdjacency is unchanged', () => {
    const list = randomEdges(7, 50, 200, 'mixed');
    expect([...buildAdjacency(list)]).toEqual([...oracleBuildAdjacency(list)]);
  });

  it('a hand-built Map with dangling neighbours and empty lists matches', () => {
    const adj = new Map<string, WeightedNeighbor[]>([
      [
        'b',
        [
          { to: 'a', w: 1 },
          { to: 'ghost', w: 9 },
        ],
      ],
      [
        'a',
        [
          { to: 'b', w: 1 },
          { to: 'c', w: 1 },
        ],
      ],
      ['c', [{ to: 'a', w: 1 }]],
      ['lonely', []],
      ['d', [{ to: 'ghost', w: 3 }]],
    ]);
    expect(labelPropagation(adj)).toEqual(oracleLabelPropagation(adj));
  });

  it('empty input', () => {
    expect(labelPropagation(new Map())).toEqual([]);
    expect(labelPropagationFromEdges([])).toEqual([]);
  });
});
