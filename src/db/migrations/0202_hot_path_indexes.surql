-- 0202_hot_path_indexes — indexes the forget cascade, the derive flip, the
-- job poller and the own-entity edge read were missing (#1000).
--
-- WHY. A static audit (2026-11-29) found per-row scans that grow with the
-- tenant:
--
--   fact_source_document_idx  knowledge_fact.source.documentId. The GDPR
--       forget's exclusivity check asked every document the subject
--       grounds in "does anyone else ground facts here?" over a full fact
--       scan; under raw-first every turn is a source_document, so a user
--       with 5k turns cost 5k full scans, synchronously. Also served: the
--       provenance flag of a purge, revision closure, the gone-source
--       close/reopen, the raw-turns backfill and the ABAC meta backfill.
--       Only knowledge_edge had a document index (0178).
--   fact_source_conv_idx      knowledge_fact.source.conversationId. The
--       targeted derive flip (derive-staging, window-deriver) and the
--       scene backlink reconcile filter one conversation's facts.
--   job_run_claim_type_idx    (status, jobType, visibleAfter). The poller
--       claims `status = 'pending' AND jobType = $t AND visibleAfter <= now
--       ORDER BY visibleAfter LIMIT 1` per loop type, per tenant, every few
--       seconds; job_run_claim_idx (0028) has no jobType, so it walked every
--       visible pending row of every type to find one of this type. Equality
--       fields first, the range/order field last.
--   edge_in_created_idx / edge_out_created_idx  (in, createdAt) and
--       (out, createdAt). The user's own entity is a hub; the memory context
--       reads its newest edges, newest first, k of them. As one
--       `in = $own OR out = $own` it sorts every edge of the hub (3.3.5 plans
--       a BitmapOr); as two halves (`in = $own …` and `out = $own …`, merged
--       in memory-context) each walks its index backward and stops at k.
--       edge_in_idx / edge_out_idx (0002) stay: other reads filter on in/out
--       alone.
--
-- TRAP (3.2.4, see 0178 and 0197). An `UPDATE`/`DELETE t … WHERE` planned
-- through an index on the filtered field can be a silent no-op. Every
-- write that filtered on source.documentId or source.conversationId now
-- selects ids first and writes `$ids` (same change): document-purge's
-- provenance flag, the policy meta backfill, the derive-staging flip and
-- the window deriver's revive/replace.
--
-- ADDITIVE. Indexes only, IF NOT EXISTS, no data mutation, no backfill. The
-- previous release reads and writes the same rows; rollback is safe.
-- test/hot-path-indexes-explain.e2e-spec.ts pins each plan.

DEFINE INDEX IF NOT EXISTS fact_source_document_idx ON knowledge_fact FIELDS source.documentId;
DEFINE INDEX IF NOT EXISTS fact_source_conv_idx ON knowledge_fact FIELDS source.conversationId;
DEFINE INDEX IF NOT EXISTS job_run_claim_type_idx ON job_run FIELDS status, jobType, visibleAfter;
DEFINE INDEX IF NOT EXISTS edge_in_created_idx ON knowledge_edge FIELDS in, createdAt;
DEFINE INDEX IF NOT EXISTS edge_out_created_idx ON knowledge_edge FIELDS out, createdAt;
