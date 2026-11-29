/**
 * The exact-scan vector leg ran its whole projection (entity fetch, and
 * with combinedVectorGraph two edge traversals) for every fact the scan
 * visited, before ORDER/LIMIT kept k. It now scans for ids and scores only
 * and hydrates the k winners. These pin the statement's shape — the fences
 * sit in the scan, untouched; the projection only in the hydration — and
 * that the rows come back in the scan's order with the scan's scores. The
 * real statement runs against SurrealDB in the e2e suites (CI).
 */
import { runVectorLeg } from '../src/search/internals/legs';
import { exactScanSql, hydrateInScanOrder } from '../src/search/internals/vector-scan';
import { buildEdgeFence } from '../src/search/internals/edge-fence';

const WHERE = 'AND retractedAt IS NONE\n        AND (userId IS NONE OR userId = $scopeUserId)';

describe('exactScanSql', () => {
  it('scans with the fences, ORDER and LIMIT for ids and scores, then hydrates those ids', () => {
    const graph = `entityId->(knowledge_edge WHERE x).{ kind } AS outNeighbours,`;
    const sql = exactScanSql(graph, WHERE);
    const [scan, hydrate, ret] = sql.split(';').map((s) => s.trim());
    expect(scan).toMatch(/^LET \$top = \(/);
    expect(scan).toContain('SELECT id, vector::similarity::cosine(embedding, $q) AS simScore');
    expect(scan).toContain('FROM knowledge_fact');
    expect(scan).toContain('WHERE embedding != NONE AND array::len(embedding) = array::len($q)');
    expect(scan).toContain(WHERE);
    expect(scan).toContain('ORDER BY simScore DESC');
    expect(scan).toContain('LIMIT $k');
    // No projection work in the scan.
    expect(scan).not.toContain('entityId.{');
    expect(scan).not.toContain('knowledge_edge');

    expect(hydrate).toMatch(/FROM \$top\.id$/);
    expect(hydrate).toContain(
      'entityId.{id, type, canonicalName, externalRefs, mergedInto} AS entity',
    );
    expect(hydrate).toContain(graph);
    expect(hydrate).not.toContain('WHERE embedding');
    expect(hydrate).not.toContain('vector::');
    expect(ret).toBe('RETURN $top');
  });

  it('with the graph projection off, hydration has none', () => {
    const sql = exactScanSql('', WHERE);
    expect(sql).not.toContain('knowledge_edge');
    expect(sql.split(';')).toHaveLength(4); // three statements + trailing whitespace
  });
});

describe('hydrateInScanOrder', () => {
  it("keeps the scan's order and scores, whatever order hydration answers in", () => {
    const hydrated = [
      { id: 'knowledge_fact:c', object: 'C' },
      { id: 'knowledge_fact:a', object: 'A' },
      { id: 'knowledge_fact:b', object: 'B' },
    ];
    const ranked = [
      { id: 'knowledge_fact:a', simScore: 0.9 },
      { id: 'knowledge_fact:b', simScore: 0.9 },
      { id: 'knowledge_fact:c', simScore: 0.2 },
    ];
    expect(hydrateInScanOrder(hydrated, ranked)).toEqual([
      { id: 'knowledge_fact:a', object: 'A', simScore: 0.9 },
      { id: 'knowledge_fact:b', object: 'B', simScore: 0.9 },
      { id: 'knowledge_fact:c', object: 'C', simScore: 0.2 },
    ]);
  });

  it('matches record ids by their string form and drops a row gone between phases', () => {
    const rid = (s: string) => ({ toString: () => s });
    expect(
      hydrateInScanOrder(
        [{ id: rid('knowledge_fact:a'), object: 'A' }],
        [
          { id: rid('knowledge_fact:gone'), simScore: 0.95 },
          { id: rid('knowledge_fact:a'), simScore: 0.5 },
        ],
      ).map((r) => [String(r.id), r.simScore]),
    ).toEqual([['knowledge_fact:a', 0.5]]);
    expect(hydrateInScanOrder(undefined, undefined)).toEqual([]);
    expect(hydrateInScanOrder([], [])).toEqual([]);
  });
});

describe('runVectorLeg exact scan', () => {
  it('sends one round trip with the fence params bound and joins its results', async () => {
    const calls: Array<{ sql: string; params: Record<string, unknown> }> = [];
    const db = {
      query: async (sql: string, params: Record<string, unknown>) => {
        calls.push({ sql, params });
        return [
          null,
          [
            { id: 'knowledge_fact:b', object: 'B' },
            { id: 'knowledge_fact:a', object: 'A' },
          ],
          [
            { id: 'knowledge_fact:a', simScore: 0.8 },
            { id: 'knowledge_fact:b', simScore: 0.7 },
          ],
        ];
      },
    };
    const fence = buildEdgeFence('u1');
    const rows = await runVectorLeg({
      db: db as never,
      embedder: { embed: async () => [0.1, 0.2] } as never,
      query: 'q',
      k: 2,
      baseWhere: { sql: WHERE, params: { scopeUserId: 'u1' } },
      tuning: {
        combinedVectorGraph: true,
        hnswEnabled: false,
        hnswEf: 100,
        hnswOverfetch: 4,
        highlightEnabled: false,
      },
      edgeFence: fence,
    });
    expect(rows.map((r) => [r.id, r.simScore])).toEqual([
      ['knowledge_fact:a', 0.8],
      ['knowledge_fact:b', 0.7],
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.sql).toContain(fence.cond);
    expect(calls[0]!.params).toMatchObject({ ...fence.params, scopeUserId: 'u1', k: 2 });
    expect(calls[0]!.params.q).toEqual([0.1, 0.2]);
  });
});
