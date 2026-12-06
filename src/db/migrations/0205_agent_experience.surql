-- 0205: experience memory for client agents, release N of #1059 (the
-- schema, the read fences and the forget cascade; nothing writes yet).
--
-- WHY. Agents that use Brain do not get better at their own work. #1059
-- points the ReasoningBank-shaped strategy store (0092/0098) outward: a
-- client agent records a task with its verified outcome (agent_experience),
-- a background pass distills short do/avoid strategies per (user, agent
-- role) into strategy_memory, and the agent recalls at most two of them.
-- The experience battery (#1065/#1067, results in #1059) tied plain
-- retrieval on success and won on wrong lessons (3.7% vs 13.4%), poisoning
-- (0 from unverified reports) and tokens (4x fewer); the maintainer shipped
-- it on safety and cost (2026-12-06).
--
-- agent_experience — raw substrate, one row per recorded task. Never a
-- fact: no fact lane, search leg, citation or answer cache reads it.
--   userId      option<string>; the token's user. NONE = written by a
--               tenant-wide credential naming no user.
--   agentRole   the client agent's role ('coder', 'researcher', …).
--   runId / runAgent  option<string>; set when recorded while acting in a
--               run (#1043, 0203): the run fence (src/auth/run-scope.ts)
--               applies, and the run retention sweep removes them with
--               the run.
--   task        the task as the agent stated it.
--   taskEmbedding + embeddingSpaceId  the recall key and its space (0101).
--   outcome     'success' | 'failure' | 'partial'.
--   verifiedBy  'tests' | 'user' | 'checker' | 'none'. Only a verified
--               experience (anything but 'none') is ever distilled.
--   verifiedRef option<string>; an opaque pointer to the verification
--               (a CI run, a test command), a claim and never a payload.
--   steps       content-free digests [{tool, ok, note?}]: the tool's name,
--               whether it succeeded and a short note. Never tool args or
--               results (the 0098 rule). Typed subfields, not a FLEXIBLE
--               element: 3.x rejects FLEXIBLE elements under option<array>.
--   lesson      option<string>; the agent's own one-line takeaway.
--   share       'private' (default) | 'tenant'. Only a 'tenant' experience
--               may feed a tenant-shared strategy (userId NONE); a private
--               one only ever feeds its own user's strategies.
--   createdAt, distilledAt (NONE until the distill pass has read it).
--
-- strategy_memory — the client dimension.
--   userId      option<string>; the owner of a client strategy. NONE on
--               every admin row and on tenant-shared client rows.
--   agentRole   option<string>; the client agent role it was distilled for.
--   source      option<string>; NONE or 'admin' = Brain's own inward lane
--               (every row today), 'client' = distilled from
--               agent_experience. The inward lane and the admin routes read
--               NONE/'admin' only (src/auth/experience-scope.ts), so a
--               client row never reaches Brain's synthesize prompt or
--               another user.
--   nHelpful / nHarmful  option<int>, >= 0; feedback from served outcomes
--               (rate_strategy, N+1). NOT folded into evidence.nSupport /
--               nContradict: those count distillation evidence (how many
--               experiences agreed or disagreed when the item was
--               distilled), these count what happened after it was served.
--               Separate typed columns also take an atomic `+= 1`, where
--               the distiller's mergeUpdate rewrites the whole FLEXIBLE
--               evidence object and would drop a concurrent rating.
--
-- EXPAND → MIGRATE → CONTRACT. Release N (this file) ships the columns,
-- the read fences and the forget cascade; nothing writes a client row or
-- an experience. Release N+1 ships the tools (record_experience,
-- recall_strategies, rate_strategy) and the distill pass. A rollback from
-- N+1 re-pins N, whose reads already keep client rows out of the inward
-- lane and whose forget already erases them.
--
-- ADDITIVE. A new table, new optional fields, new indexes, IF NOT EXISTS,
-- DDL only, no backfill: every existing strategy_memory row reads
-- source = NONE, which is exactly what the inward fence admits. The
-- previous release ignores all of it.

DEFINE TABLE IF NOT EXISTS agent_experience SCHEMAFULL;
DEFINE FIELD IF NOT EXISTS userId ON agent_experience TYPE option<string>;
DEFINE FIELD IF NOT EXISTS agentRole ON agent_experience TYPE string;
DEFINE FIELD IF NOT EXISTS runId ON agent_experience TYPE option<string>;
DEFINE FIELD IF NOT EXISTS runAgent ON agent_experience TYPE option<string>;
DEFINE FIELD IF NOT EXISTS task ON agent_experience TYPE string;
DEFINE FIELD IF NOT EXISTS taskEmbedding ON agent_experience TYPE option<array<float>>;
DEFINE FIELD IF NOT EXISTS embeddingSpaceId ON agent_experience TYPE option<string>;
DEFINE FIELD IF NOT EXISTS outcome ON agent_experience TYPE string
    ASSERT $value INSIDE ['success', 'failure', 'partial'];
DEFINE FIELD IF NOT EXISTS verifiedBy ON agent_experience TYPE string
    ASSERT $value INSIDE ['tests', 'user', 'checker', 'none'];
DEFINE FIELD IF NOT EXISTS verifiedRef ON agent_experience TYPE option<string>;
DEFINE FIELD IF NOT EXISTS steps ON agent_experience TYPE option<array<object>>
    ASSERT $value = NONE OR array::len($value) <= 50;
DEFINE FIELD IF NOT EXISTS steps[*].tool ON agent_experience TYPE string;
DEFINE FIELD IF NOT EXISTS steps[*].ok ON agent_experience TYPE bool;
DEFINE FIELD IF NOT EXISTS steps[*].note ON agent_experience TYPE option<string>
    ASSERT $value = NONE OR string::len($value) <= 200;
DEFINE FIELD IF NOT EXISTS lesson ON agent_experience TYPE option<string>;
DEFINE FIELD IF NOT EXISTS share ON agent_experience TYPE string DEFAULT 'private'
    ASSERT $value INSIDE ['private', 'tenant'];
DEFINE FIELD IF NOT EXISTS createdAt ON agent_experience TYPE datetime DEFAULT time::now();
DEFINE FIELD IF NOT EXISTS distilledAt ON agent_experience TYPE option<datetime>;

-- A user's experiences of one role, newest first (recall's raw-RAG
-- fallback, the distill pass's per-(user, role) grouping, forget).
DEFINE INDEX IF NOT EXISTS agent_experience_user_role_idx ON agent_experience
    FIELDS userId, agentRole, createdAt;
-- One run's experiences, optionally one slot's (run fence, run retention).
DEFINE INDEX IF NOT EXISTS agent_experience_run_idx ON agent_experience
    FIELDS runId, runAgent;

DEFINE FIELD IF NOT EXISTS userId ON strategy_memory TYPE option<string>;
DEFINE FIELD IF NOT EXISTS agentRole ON strategy_memory TYPE option<string>;
DEFINE FIELD IF NOT EXISTS source ON strategy_memory TYPE option<string>
    ASSERT $value = NONE OR $value INSIDE ['admin', 'client'];
DEFINE FIELD IF NOT EXISTS nHelpful ON strategy_memory TYPE option<int>
    ASSERT $value = NONE OR $value >= 0;
DEFINE FIELD IF NOT EXISTS nHarmful ON strategy_memory TYPE option<int>
    ASSERT $value = NONE OR $value >= 0;

-- NO new strategy_memory index, on purpose. Both a compound
-- (userId, agentRole, status) and a single-field userId index made the
-- inward lane's read (`companyId = … AND userId IS NONE … AND status
-- INSIDE …`, ORDER BY the cosine) match zero rows on 3.3.5 in this PR's
-- e2e: the planner class 0120 documents. The table keeps exactly the
-- indexes its readers had before; recall (N+1) reads one user's O(10^1)
-- rows and brings its own measured index if it needs one.
