-- 0203: agent_run and the run scope — per-run memory for orchestrated
-- subagents, release N of #1043 (the fence only).
--
-- WHY. An orchestrator runs a job through subagents (researcher, coder,
-- verifier…). Today a subagent's scratch note either becomes durable
-- tenant (or user) memory the moment it is written, or is not written at
-- all. #1043 adds a third scope next to the tenant and user fences: rows
-- that belong to one run R (shared by every agent acting in R) or to one
-- agent A inside R (private to A), promoted out of the run only as a
-- copy.
--
-- FIELDS.
--   knowledge_fact / knowledge_entity / knowledge_edge / episode /
--   episode_segment:
--     runId     option<string>; NONE = not run memory (every row today).
--     runAgent  option<string>; NONE = shared by the whole run, else the
--               slot that owns the row (private working memory).
--   knowledge_fact.promotedAt  when a run fact was copied out of its run
--               (N+1: promote_finding); NONE = not promoted.
--   agent_run  one row per run, keyed by its server-generated runId:
--     runId, ownerActorId, ownerKeyHash (who may act in it), userId and
--     circle (the run's user and circle, kept by every row written in it),
--     purpose, status ('open' | 'closed'), createdAt, expiresAt (at most
--     7 days after createdAt, the approved maximum TTL), closedAt.
--   Derived passes (dreams, compaction, communities, scenes, beliefs,
--   aggregates) skip run rows, so the tables they write never carry run
--   content and get no run columns.
--
-- THE FENCE. src/auth/run-scope.ts. A read not acting in a run sees
-- `runId IS NONE` only; it is composed into the one place the user and
-- scope-tag fences are composed (scopeFenceSql, under userReadFence and
-- buildBaseWhere), so it holds for tenant-wide principals too — the
-- deliberate difference from trust circles. Forget is run-blind.
--
-- EXPAND → MIGRATE → CONTRACT. Release N (this file) ships the columns and
-- every read fence; nothing writes runId. Release N+1 ships the run tools
-- and writers. A rollback from N+1 re-pins N, whose reads still fence run
-- rows; shipping both at once would let a rolled-back image serve scratch
-- as tenant-global memory.
--
-- ADDITIVE. New optional fields, new indexes, a new table, IF NOT EXISTS,
-- DDL only, no backfill: every existing row is runId = NONE, which is
-- exactly what the fence admits. The previous release ignores all of it.

DEFINE FIELD IF NOT EXISTS runId    ON knowledge_fact   TYPE option<string>;
DEFINE FIELD IF NOT EXISTS runAgent ON knowledge_fact   TYPE option<string>;
DEFINE FIELD IF NOT EXISTS promotedAt ON knowledge_fact TYPE option<datetime>;
DEFINE FIELD IF NOT EXISTS runId    ON knowledge_entity TYPE option<string>;
DEFINE FIELD IF NOT EXISTS runAgent ON knowledge_entity TYPE option<string>;
DEFINE FIELD IF NOT EXISTS runId    ON knowledge_edge   TYPE option<string>;
DEFINE FIELD IF NOT EXISTS runAgent ON knowledge_edge   TYPE option<string>;
DEFINE FIELD IF NOT EXISTS runId    ON episode          TYPE option<string>;
DEFINE FIELD IF NOT EXISTS runAgent ON episode          TYPE option<string>;
DEFINE FIELD IF NOT EXISTS runId    ON episode_segment  TYPE option<string>;
DEFINE FIELD IF NOT EXISTS runAgent ON episode_segment  TYPE option<string>;

-- (runId, runAgent): the run's own reads and the retention sweep (N+1)
-- select one run's rows, optionally one slot's.
DEFINE INDEX IF NOT EXISTS fact_run_idx    ON knowledge_fact   FIELDS runId, runAgent;
DEFINE INDEX IF NOT EXISTS entity_run_idx  ON knowledge_entity FIELDS runId, runAgent;
DEFINE INDEX IF NOT EXISTS edge_run_idx    ON knowledge_edge   FIELDS runId, runAgent;
DEFINE INDEX IF NOT EXISTS episode_run_idx ON episode          FIELDS runId, runAgent;
DEFINE INDEX IF NOT EXISTS segment_run_idx ON episode_segment  FIELDS runId, runAgent;

DEFINE TABLE IF NOT EXISTS agent_run SCHEMAFULL;
DEFINE FIELD IF NOT EXISTS runId        ON agent_run TYPE string;
DEFINE FIELD IF NOT EXISTS ownerActorId ON agent_run TYPE option<string>;
DEFINE FIELD IF NOT EXISTS ownerKeyHash ON agent_run TYPE option<string>;
DEFINE FIELD IF NOT EXISTS userId       ON agent_run TYPE option<string>;
DEFINE FIELD IF NOT EXISTS circle       ON agent_run TYPE option<string>;
DEFINE FIELD IF NOT EXISTS purpose      ON agent_run TYPE option<string>;
DEFINE FIELD IF NOT EXISTS status       ON agent_run TYPE string DEFAULT 'open'
    ASSERT $value INSIDE ['open', 'closed'];
DEFINE FIELD IF NOT EXISTS createdAt    ON agent_run TYPE datetime DEFAULT time::now();
DEFINE FIELD IF NOT EXISTS expiresAt    ON agent_run TYPE datetime
    ASSERT $value > $this.createdAt AND $value <= $this.createdAt + 7d;
DEFINE FIELD IF NOT EXISTS closedAt     ON agent_run TYPE option<datetime>;
DEFINE INDEX IF NOT EXISTS agent_run_id_idx      ON agent_run FIELDS runId UNIQUE;
DEFINE INDEX IF NOT EXISTS agent_run_expires_idx ON agent_run FIELDS status, expiresAt;
