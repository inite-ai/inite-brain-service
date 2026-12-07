-- 0206: client strategies, release N+1 of #1059 (the tools and the
-- distill pass; release N, 0205, shipped agent_experience, the fences and
-- the forget cascade with nothing writing).
--
-- WHY A TABLE OF ITS OWN. 0205 gave strategy_memory client columns, but
-- 0092's UNIQUE (companyId, title) index spans every row of that table:
-- a client strategy titled like one of Brain's inward strategies would
-- collide with it, and the inward lane's distiller would see client rows
-- as merge neighbours unless every one of its reads stayed fenced. The
-- maintainer decided (#1059, decisions for N+1) that client strategies
-- live here and strategy_memory stays Brain's own. The strategy_memory
-- client columns from 0205 stay unused (expand-only); contracting them is
-- a later cleanup.
--
-- client_strategy — a short do/avoid lesson distilled from a client
-- agent's verified experiences (agent_experience, 0205), recalled by
-- recall_strategies at most two at a time above a similarity floor.
-- Advice, never evidence: no fact lane, search leg, citation or answer
-- cache reads this table.
--   userId      option<string>; the owner. NONE = tenant-shared, distilled
--               only from experiences recorded with share = 'tenant'.
--   agentRole   the client agent role it was distilled for ('coder', …).
--   polarity    'do' | 'avoid'.
--   title, content  the lesson. Written once, when the strategy is
--               created; a later experience that teaches the same thing
--               merges into the row (its evidence grows), it never
--               rewrites the text.
--   embedding + embeddingSpaceId  the recall key and its space (0101): the
--               centroid of the supporting experiences' task embeddings,
--               so recall matches a new task against the tasks the lesson
--               came from.
--   status      'candidate' | 'active' | 'deprecated'. Only active rows
--               are served; a strategy is active from nSupport >= 1
--               (verified-one, the rule the #1059 battery measured: every
--               distilled experience is verified); 'candidate' holds one
--               left with no supporter;
--               nHarmful - nHelpful >= 2, or 90 days unvalidated while
--               active, deprecates.
--   nSupport / nContradict  distillation evidence: how many experiences
--               backed or went against the lesson. nSupport is the length
--               of sourceExperienceIds.
--   nHelpful / nHarmful  served-outcome counters from rate_strategy,
--               moved with an atomic `+= 1` (typed columns, not a FLEXIBLE
--               object a concurrent merge would rewrite).
--   sourceExperienceIds  the supporting experiences. User forget drops the
--               forgotten user's ids from a tenant-shared row and recounts
--               nSupport (retiring the row with no supporter left).
--   textExperienceIds  every experience the model was shown when it wrote
--               title and content. A tenant-shared row whose text was
--               written from a forgotten user's experience is retired:
--               nothing of theirs survives in a strategy.
--   createdAt, updatedAt, lastValidatedAt (NONE until a merge or a helpful
--               rating validates it; the sweep then ages from createdAt).
--
-- ADDITIVE. A new table, IF NOT EXISTS, DDL only, no backfill. The
-- previous release (2.18.0) never reads or writes it, and its forget does
-- not need to: nothing writes a row before this release's code runs.

DEFINE TABLE IF NOT EXISTS client_strategy SCHEMAFULL;
DEFINE FIELD IF NOT EXISTS userId ON client_strategy TYPE option<string>;
DEFINE FIELD IF NOT EXISTS agentRole ON client_strategy TYPE string;
DEFINE FIELD IF NOT EXISTS polarity ON client_strategy TYPE string
    ASSERT $value INSIDE ['do', 'avoid'];
DEFINE FIELD IF NOT EXISTS title ON client_strategy TYPE string
    ASSERT string::len($value) <= 200;
DEFINE FIELD IF NOT EXISTS content ON client_strategy TYPE string
    ASSERT string::len($value) <= 1000;
DEFINE FIELD IF NOT EXISTS embedding ON client_strategy TYPE option<array<float>>;
DEFINE FIELD IF NOT EXISTS embeddingSpaceId ON client_strategy TYPE option<string>;
DEFINE FIELD IF NOT EXISTS status ON client_strategy TYPE string DEFAULT 'candidate'
    ASSERT $value INSIDE ['candidate', 'active', 'deprecated'];
DEFINE FIELD IF NOT EXISTS nSupport ON client_strategy TYPE int DEFAULT 0
    ASSERT $value >= 0;
DEFINE FIELD IF NOT EXISTS nContradict ON client_strategy TYPE int DEFAULT 0
    ASSERT $value >= 0;
DEFINE FIELD IF NOT EXISTS nHelpful ON client_strategy TYPE int DEFAULT 0
    ASSERT $value >= 0;
DEFINE FIELD IF NOT EXISTS nHarmful ON client_strategy TYPE int DEFAULT 0
    ASSERT $value >= 0;
DEFINE FIELD IF NOT EXISTS sourceExperienceIds ON client_strategy
    TYPE array<record<agent_experience>> DEFAULT [];
DEFINE FIELD IF NOT EXISTS textExperienceIds ON client_strategy
    TYPE array<record<agent_experience>> DEFAULT [];
DEFINE FIELD IF NOT EXISTS createdAt ON client_strategy TYPE datetime DEFAULT time::now();
DEFINE FIELD IF NOT EXISTS updatedAt ON client_strategy TYPE datetime DEFAULT time::now();
DEFINE FIELD IF NOT EXISTS lastValidatedAt ON client_strategy TYPE option<datetime>;

-- One single-field index, on userId: 0120's rule (a compound index puts
-- its fields into the 3.2.4 planner class where a WHERE can silently match
-- zero rows), and 0205's lesson that a second index beside an OR fence is
-- the same class. userId serves recall (the user's O(10^1) rows plus the
-- tenant-shared ones), the distiller's merge neighbours and user forget;
-- agentRole and status filter those few rows, and the deprecate sweep
-- reads a tenant's O(10^2) strategies whole.
DEFINE INDEX IF NOT EXISTS client_strategy_user_idx ON client_strategy FIELDS userId;
