/**
 * Label Propagation Algorithm for community detection — a faithful,
 * deterministic port of graphiti's
 * `graphiti_core/utils/maintenance/community_operations.py:93-150`.
 *
 * Each node starts in its own community (label = its own id). On every
 * sweep a node adopts the label carrying the greatest summed edge weight
 * among its neighbours. Iterate until a sweep changes nothing or the cap
 * is hit. Connected, densely-linked entities converge onto a shared
 * label → one community.
 *
 * Determinism (we diverge from graphiti's random tie-break on purpose):
 *   - nodes are swept in sorted id order,
 *   - ties on summed weight break toward the lexicographically smallest
 *     label.
 * This makes the output reproducible, which the unit tests rely on and
 * which keeps community ids stable across rebuilds when the graph is
 * unchanged.
 *
 * Representation (#1005): the sweep runs over integer node indices in
 * typed arrays (CSR adjacency, Int32Array labels, a Float64Array weight
 * accumulator), not string-keyed Maps. The pass runs over the whole live
 * edge set with no LIMIT, and the Map version spent most of its time
 * hashing strings: 1M edges took ~8 s. Output is identical by
 * construction, and `test/label-propagation-oracle.unit-spec.ts` pins it
 * against the Map implementation on fixed-seed graphs:
 *   - indices are assigned in sorted id order, so comparing two label
 *     indices is comparing the two label strings (the tie-break holds);
 *   - each node's neighbour slots keep the order the Map version saw, so
 *     every per-label weight is summed in the same order (bit-identical
 *     floats, so the same ties);
 *   - labels update in place within a sweep, as before.
 *
 * Pure: no IO, no clock, no randomness. Mirrors the style of the PPR
 * helpers in `src/search/internals/ppr.ts`.
 */
export interface WeightedNeighbor {
  to: string;
  w: number;
}

export interface LabelPropagationEdge {
  from: string;
  to: string;
  weight?: number;
}

/**
 * Compressed adjacency over integer node indices. Node `i` (the i-th id
 * in sorted order) has neighbour slots `offsets[i] .. offsets[i+1]-1`;
 * `targets[k]` is the neighbour's index (-1 when it is not a node of the
 * graph: the Map form allows such dangling ids and ignores them) and
 * `weights[k]` its edge weight.
 */
interface IndexedGraph {
  ids: string[];
  offsets: Int32Array;
  targets: Int32Array;
  weights: Float64Array;
}

export function labelPropagation(
  adjacency: Map<string, WeightedNeighbor[]>,
  maxIterations = 10,
): string[][] {
  return propagate(indexAdjacency(adjacency), maxIterations);
}

/**
 * Same result as `labelPropagation(buildAdjacency(edges), maxIterations)`
 * without materialising the string-keyed Map: the CSR arrays are filled
 * straight from the edge list, in the order buildAdjacency would push.
 */
export function labelPropagationFromEdges(
  edges: LabelPropagationEdge[],
  maxIterations = 10,
): string[][] {
  return propagate(indexEdges(edges), maxIterations);
}

function propagate(g: IndexedGraph, maxIterations: number): string[][] {
  const n = g.ids.length;
  const { offsets, targets, weights } = g;
  const labels = new Int32Array(n);
  for (let i = 0; i < n; i++) labels[i] = i;
  // Per-node scratch: acc[label] sums weight, seen marks the labels this
  // node touched (cleared again as they are read, so each node starts
  // clean without an O(n) reset), touched keeps them in first-seen order.
  const acc = new Float64Array(n);
  const seen = new Uint8Array(n);
  const touched = new Int32Array(n);

  for (let iter = 0; iter < maxIterations; iter++) {
    let changed = false;
    for (let node = 0; node < n; node++) {
      let count = 0;
      const end = offsets[node + 1]!;
      for (let k = offsets[node]!; k < end; k++) {
        const t = targets[k]!;
        if (t < 0) continue;
        const lab = labels[t]!;
        if (seen[lab] === 0) {
          seen[lab] = 1;
          acc[lab] = 0;
          touched[count++] = lab;
        }
        acc[lab] = acc[lab]! + weights[k]!;
      }
      let best = -1;
      let bestW = -Infinity;
      for (let j = 0; j < count; j++) {
        const lab = touched[j]!;
        const w = acc[lab]!;
        seen[lab] = 0;
        if (w > bestW || (w === bestW && (best === -1 || lab < best))) {
          best = lab;
          bestW = w;
        }
      }
      if (best !== -1 && best !== labels[node]) {
        labels[node] = best;
        changed = true;
      }
    }
    if (!changed) break;
  }

  return groupByLabel(g.ids, labels);
}

/**
 * Bucket nodes by final label. Nodes are walked in sorted order, so each
 * group's members come out sorted and groups appear in order of their
 * smallest member — the order the Map version produced by sorting.
 */
function groupByLabel(ids: string[], labels: Int32Array): string[][] {
  const groupOf = new Int32Array(ids.length).fill(-1);
  const groups: string[][] = [];
  for (let i = 0; i < ids.length; i++) {
    const lab = labels[i]!;
    let gi = groupOf[lab]!;
    if (gi === -1) {
      gi = groups.length;
      groupOf[lab] = gi;
      groups.push([]);
    }
    groups[gi]!.push(ids[i]!);
  }
  return groups;
}

/** Sorted ids and their index — the index order IS the string order. */
function indexIds(ids: Iterable<string>): { ids: string[]; index: Map<string, number> } {
  const sorted = [...ids].sort();
  const index = new Map<string, number>();
  for (let i = 0; i < sorted.length; i++) index.set(sorted[i]!, i);
  return { ids: sorted, index };
}

function indexAdjacency(adjacency: Map<string, WeightedNeighbor[]>): IndexedGraph {
  const { ids, index } = indexIds(adjacency.keys());
  const offsets = new Int32Array(ids.length + 1);
  for (let i = 0; i < ids.length; i++) {
    offsets[i + 1] = offsets[i]! + (adjacency.get(ids[i]!)?.length ?? 0);
  }
  const total = offsets[ids.length]!;
  const targets = new Int32Array(total);
  const weights = new Float64Array(total);
  for (let i = 0; i < ids.length; i++) {
    let k = offsets[i]!;
    for (const nb of adjacency.get(ids[i]!) ?? []) {
      targets[k] = index.get(nb.to) ?? -1;
      weights[k] = nb.w;
      k++;
    }
  }
  return { ids, offsets, targets, weights };
}

/** The edges buildAdjacency keeps, with their resolved weight. */
function keptWeight(e: LabelPropagationEdge): number | null {
  if (!e.from || !e.to || e.from === e.to) return null;
  return typeof e.weight === 'number' && e.weight > 0 ? e.weight : 1.0;
}

function indexEdges(edges: LabelPropagationEdge[]): IndexedGraph {
  const endpoints = new Set<string>();
  for (const e of edges) {
    if (keptWeight(e) === null) continue;
    endpoints.add(e.from);
    endpoints.add(e.to);
  }
  const { ids, index } = indexIds(endpoints);
  const n = ids.length;
  const degree = new Int32Array(n);
  for (const e of edges) {
    if (keptWeight(e) === null) continue;
    degree[index.get(e.from)!]!++;
    degree[index.get(e.to)!]!++;
  }
  const offsets = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) offsets[i + 1] = offsets[i]! + degree[i]!;
  const total = offsets[n]!;
  const targets = new Int32Array(total);
  const weights = new Float64Array(total);
  const cursor = offsets.slice(0, n);
  // Same push order as buildAdjacency: per edge, from's slot then to's.
  for (const e of edges) {
    const w = keptWeight(e);
    if (w === null) continue;
    const a = index.get(e.from)!;
    const b = index.get(e.to)!;
    const ka = cursor[a]!++;
    targets[ka] = b;
    weights[ka] = w;
    const kb = cursor[b]!++;
    targets[kb] = a;
    weights[kb] = w;
  }
  return { ids, offsets, targets, weights };
}

/**
 * Build an undirected, weight-summed adjacency map from raw edges.
 * Pure — same shape as `buildPprAdjacency` in the search internals.
 * Edges whose endpoints are equal (self-loops) are dropped.
 */
export function buildAdjacency(edges: LabelPropagationEdge[]): Map<string, WeightedNeighbor[]> {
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
    const w = keptWeight(e);
    if (w === null) continue;
    ensure(e.from).push({ to: e.to, w });
    ensure(e.to).push({ to: e.from, w });
  }
  return adj;
}
