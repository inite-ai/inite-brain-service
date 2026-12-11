-- 0207: a full-text index over the enriched scene gist.
--
-- WHY. The scene lane (src/synthesize/scene-lane.service.ts) searched and
-- rendered only `gist` (0106), the canonical deterministic line: "2023-03-10
-- 23:32–23:37 · user, assistant · 12 turns — opens: …". What a scene is
-- about lives in `enrichedGist` (0118), the summary the enricher writes per
-- scene ("On 2023-03-10 the user, who had just returned from a family day
-- hike at Muir Woods …"), and no reader on the serving path read it. On the
-- LongMemEval-S harness (2026-12-08, 70 questions, same frozen stand, sonnet
-- reader and judge) the lane over enrichedGist answered 64 against 60
-- without it, among them facts no other lane reached (a cancelled FarmFresh
-- subscription, a workshop date, a raised coffee limit).
--
-- WHAT. One FULLTEXT index on memory_episode.enrichedGist with the 0106
-- `scene_gist` analyzer, so the lane's BM25 leg can score it beside `gist`.
-- DDL only; NONE values are simply not indexed. The previous release's code
-- never queries this index.
DEFINE INDEX IF NOT EXISTS scene_enriched_gist_search ON memory_episode
  FIELDS enrichedGist FULLTEXT ANALYZER scene_gist BM25;
