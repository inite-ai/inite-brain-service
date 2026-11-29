/**
 * Plan pins for the hot-path indexes of 0202 (#1000), in the shape of
 * test/update-story-explain.e2e-spec.ts: each query is the exact shape the
 * application issues, and its EXPLAIN must name the index and plan an
 * IndexScan, not a TableScan. Plans are shape-dependent, not
 * data-dependent, so nothing is seeded. Every plan is also printed
 * (`EXPLAIN-PLAN <label>`), so a server bump that changes one shows what
 * it changed to.
 */
import { StringRecordId } from 'surrealdb';
import { AppFixture, createApp } from './app-fixture';
import { SurrealService } from '../src/db/surreal.service';
import { exclusivityCountQuery } from '../src/documents/document-purge.util';

describe('hot-path index plans (real SurrealDB)', () => {
  let f: AppFixture;

  beforeAll(async () => {
    f = await createApp({ companyId: 'co_hot_idx_explain_e2e' });
  });

  afterAll(async () => {
    if (f) await f.close();
  });

  /** EXPLAIN the LAST statement of `sql`; returns its plan as JSON text. */
  async function explain(
    label: string,
    sql: string,
    vars: Record<string, unknown> = {},
  ): Promise<string> {
    const surreal = f.app.get(SurrealService);
    const plan = await surreal.withCompany(f.companyId, async (db) => {
      const res = await db.query<unknown[]>(`${sql} EXPLAIN`, vars);
      return JSON.stringify(res[res.length - 1]);
    });
    console.log(`EXPLAIN-PLAN ${label}: ${plan}`);
    return plan;
  }

  function expectIndexScan(plan: string, index: string): void {
    expect(plan).toContain(index);
    expect(plan).toContain('IndexScan');
    expect(plan).not.toContain('TableScan');
  }

  it('the forget exclusivity check uses fact_source_document_idx', async () => {
    const plan = await explain('exclusivity', exclusivityCountQuery('userId = $u'), {
      doc: 'source_document:probe',
      u: 'probe_user',
    });
    expectIndexScan(plan, 'fact_source_document_idx');
  });

  it("a purge's provenance-flag id select uses fact_source_document_idx", async () => {
    const plan = await explain(
      'provenance-ids',
      `SELECT VALUE id FROM knowledge_fact
        WHERE source.documentId = $docId AND source.provenancePurged != true
        LIMIT 2000`,
      { docId: 'source_document:probe' },
    );
    expectIndexScan(plan, 'fact_source_document_idx');
  });

  it("one conversation's facts use fact_source_conv_idx (scene backlink)", async () => {
    const plan = await explain(
      'conversation-facts',
      `SELECT id, source.episodeIds AS episodeIds FROM knowledge_fact
        WHERE source.conversationId = $conv`,
      { conv: 'conv-probe' },
    );
    expectIndexScan(plan, 'fact_source_conv_idx');
  });

  it('the job claim uses job_run_claim_type_idx', async () => {
    const plan = await explain(
      'job-claim',
      `SELECT id, visibleAfter FROM job_run
         WHERE status = 'pending'
           AND visibleAfter <= time::now()
           AND jobType = $jobType
         ORDER BY visibleAfter ASC
         LIMIT 1`,
      { jobType: 'dreams' },
    );
    expectIndexScan(plan, 'job_run_claim_type_idx');
  });

  // #1000 item 5. Measured on 3.3.5: the OR shape plans a BitmapOr of
  // edge_in_idx / edge_out_idx and then sorts, so it is pinned as an index
  // plan; the halves below record whether one side rides (in, createdAt).
  it("the own entity's newest edges plan through indexes, not a table scan", async () => {
    const plan = await explain(
      'own-edges',
      `SELECT in, out, createdAt, id FROM knowledge_edge
        WHERE (in = $own OR out = $own) AND invalidatedAt IS NONE AND userId IS NONE
        ORDER BY createdAt DESC, id ASC LIMIT $k`,
      { own: new StringRecordId('knowledge_entity:probe'), k: 24 },
    );
    expect(plan).toContain('edge_in_idx');
    expect(plan).toContain('edge_out_idx');
    expect(plan).not.toContain('TableScan');
  });

  it('one half of the own-entity edge read (recorded)', async () => {
    const own = new StringRecordId('knowledge_entity:probe');
    const halves: Array<[string, string]> = [
      [
        'own-edges-in-half',
        `SELECT in, out, createdAt, id FROM knowledge_edge
          WHERE in = $own AND invalidatedAt IS NONE AND userId IS NONE
          ORDER BY createdAt DESC LIMIT $k`,
      ],
      [
        'own-edges-in-half-forced',
        `SELECT in, out, createdAt, id FROM knowledge_edge WITH INDEX edge_in_created_idx
          WHERE in = $own AND invalidatedAt IS NONE AND userId IS NONE
          ORDER BY createdAt DESC LIMIT $k`,
      ],
      [
        'own-edges-in-half-range',
        `SELECT in, out, createdAt, id FROM knowledge_edge
          WHERE in = $own AND createdAt <= time::now() AND invalidatedAt IS NONE
            AND userId IS NONE
          ORDER BY createdAt DESC LIMIT $k`,
      ],
    ];
    for (const [label, sql] of halves) {
      expect(await explain(label, sql, { own, k: 24 })).not.toContain('TableScan');
    }
  });

  // #1000 item 6. Measured on 3.3.5: a BitmapAnd of indexer_run_pack_idx and
  // indexer_run_status_idx (pending/running only), then a top-k sort — it
  // walks the waiting runs, never every run. No new index needed.
  it('pendingTurns: the indexer_run read intersects pack and status indexes', async () => {
    const plan = await explain(
      'pending-turns-runs',
      `SELECT docId, docId.meta.episodeId AS ep, createdAt FROM indexer_run
        WHERE packId = $pack AND status IN ['pending', 'running'] AND external != true
          AND docId.userId IS NONE
        ORDER BY createdAt DESC
        LIMIT 50`,
      { pack: 'general' },
    );
    expect(plan).toContain('indexer_run_pack_idx');
    expect(plan).toContain('indexer_run_status_idx');
    expect(plan).not.toContain('TableScan');
  });

  // #1000 item 7. Measured on 3.3.5: `FROM t WHERE id INSIDE $ids` is a full
  // TableScan; `FROM $ids` reads only those records. The hot by-id reads and
  // writes moved to `FROM $ids` / `UPDATE $ids` (recordIdsOf in
  // src/db/record-key.ts). If a server bump starts planning INSIDE as a
  // record fetch, this fails, and the remaining sites need no rewrite.
  it('id INSIDE $ids is a table scan; FROM $ids is not', async () => {
    const ids = [
      new StringRecordId('knowledge_fact:probe_a'),
      new StringRecordId('knowledge_fact:probe_b'),
    ];
    const inside = await explain(
      'id-inside',
      `SELECT id, predicate FROM knowledge_fact WHERE id INSIDE $ids`,
      { ids },
    );
    const from = await explain('from-ids', `SELECT id, predicate FROM $ids`, { ids });
    expect(inside).toContain('TableScan');
    expect(from).not.toContain('TableScan');
  });

  it('FROM $ids / UPDATE $ids touch only records that exist', async () => {
    const surreal = f.app.get(SurrealService);
    const ids = [new StringRecordId('knowledge_fact:never_written')];
    const out = await surreal.withCompany(f.companyId, async (db) => {
      const [read] = await db.query<[unknown[]]>(`SELECT id FROM $ids WHERE true`, { ids });
      const [written] = await db.query<[unknown[]]>(`UPDATE $ids SET scope = ['probe'] RETURN id`, {
        ids,
      });
      const [after] = await db.query<[unknown[]]>(
        `SELECT id FROM knowledge_fact WHERE scope CONTAINS 'probe'`,
      );
      return { read, written, after };
    });
    expect(out.read ?? []).toEqual([]);
    expect(out.written ?? []).toEqual([]);
    expect(out.after ?? []).toEqual([]);
  });
});
