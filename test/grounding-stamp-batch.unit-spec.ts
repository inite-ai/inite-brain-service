/**
 * stampGroundingStatus batches per status (`UPDATE $ids`, at most two
 * queries) and leaves every row in the state the old one-UPDATE-per-row
 * loop left it: same rows, same status, a repeated id keeping its LAST
 * listing's status, non-winner outcomes untouched.
 */
import { stampGroundingStatus, type GroundingStampItem } from '../src/ingest/grounding-stamp';
import { groundingStatusOf } from '../src/common/grounding-status';

const STAMPABLE = new Set(['INSERTED', 'INSERTED_HISTORICAL', 'SUPERSEDED', 'COMPETING']);

/** The pre-batching per-row semantics, as a final id → status map. */
function perRowReference(items: GroundingStampItem[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const it of items) {
    if (it.factId === undefined || it.factId === null) continue;
    if (!STAMPABLE.has(String(it.outcome))) continue;
    out[`knowledge_fact:${String(it.factId).replace(/^knowledge_fact:/, '')}`] = groundingStatusOf(
      it.source,
    );
  }
  return out;
}

function recorder() {
  const queries: Array<{ sql: string; params: { ids: unknown[]; status: string } }> = [];
  const db = {
    query: async <T>(sql: string, params?: Record<string, unknown>): Promise<T> => {
      queries.push({ sql, params: params as { ids: unknown[]; status: string } });
      return [] as T;
    },
  };
  const applied = () => {
    const out: Record<string, string> = {};
    for (const q of queries) for (const id of q.params.ids) out[String(id)] = q.params.status;
    return out;
  };
  return { db, queries, applied };
}

describe('stampGroundingStatus — batched per status', () => {
  const saved = process.env.EVIDENCE_GROUNDING_STAMP;
  beforeAll(() => {
    process.env.EVIDENCE_GROUNDING_STAMP = '1';
  });
  afterAll(() => {
    if (saved === undefined) delete process.env.EVIDENCE_GROUNDING_STAMP;
    else process.env.EVIDENCE_GROUNDING_STAMP = saved;
  });

  const items: GroundingStampItem[] = [
    { factId: 'knowledge_fact:a', outcome: 'INSERTED', source: {} },
    { factId: 'knowledge_fact:b', outcome: 'SUPERSEDED', source: { conversationId: 'c1' } },
    { factId: 'knowledge_fact:c', outcome: 'CORROBORATED', source: { conversationId: 'c1' } },
    { factId: null, outcome: 'REJECTED', source: {} },
    { factId: 'knowledge_fact:d', outcome: 'COMPETING', source: { recorder: 'mcp_agent:x' } },
    { factId: 'knowledge_fact:e', outcome: 'INSERTED_HISTORICAL', source: {} },
    // Repeated id: the last listing (grounded) wins, as the last UPDATE did.
    { factId: 'knowledge_fact:a', outcome: 'INSERTED', source: { messageId: 'm1' } },
  ];

  it('leaves the same final state as the per-row loop, in at most two queries', async () => {
    const { db, queries, applied } = recorder();
    await stampGroundingStatus({ db, items, logger: { warn: () => undefined } });
    expect(queries.length).toBeLessThanOrEqual(2);
    for (const q of queries) expect(q.sql).toBe('UPDATE $ids SET groundingStatus = $status');
    expect(applied()).toEqual(perRowReference(items));
    expect(applied()).toEqual({
      'knowledge_fact:a': 'grounded',
      'knowledge_fact:b': 'grounded',
      'knowledge_fact:d': 'grounded',
      'knowledge_fact:e': 'ungrounded',
    });
    // No id appears in two groups (the order between groups cannot matter).
    const all = queries.flatMap((q) => q.params.ids.map(String));
    expect(new Set(all).size).toBe(all.length);
  });

  it('no winner rows ⇒ no query', async () => {
    const { db, queries } = recorder();
    await stampGroundingStatus({
      db,
      items: [{ factId: 'knowledge_fact:c', outcome: 'CORROBORATED', source: {} }],
      logger: { warn: () => undefined },
    });
    expect(queries).toHaveLength(0);
  });

  it('a failing UPDATE warns and never throws', async () => {
    const warns: string[] = [];
    const db = {
      query: async <T>(): Promise<T> => {
        throw new Error('down');
      },
    };
    await expect(
      stampGroundingStatus({ db, items, logger: { warn: (m) => warns.push(m) } }),
    ).resolves.toBeUndefined();
    expect(warns[0]).toContain('grounding-status stamp failed');
  });
});
