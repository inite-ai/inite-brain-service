# Operations

Every env var and feature flag, queue tuning, the api/worker role
split, staged enablement runbooks, boot validation, and test commands —
the operator's reference for running Brain.

**Contents:**
[Required env vars](#required-env-vars) ·
[Optional env vars](#optional-env-vars) ·
[Brain v2 flag families](#brain-v2-flag-families) ·
[Job queue](#job-queue-phase-jk--env-vars) ·
[Splitting API and worker roles](#splitting-api-and-worker-roles) ·
[Retrieval feature flags](#retrieval-feature-flags) ·
[Enabling the document pipeline + external indexers](#enabling-the-document-pipeline--external-indexers) ·
[Enabling MCP pack tools](#enabling-mcp-pack-tools) ·
[Enabling marketplace billing](#enabling-marketplace-billing-paid-packs) ·
[Boot-time validation](#boot-time-validation) ·
[Tests](#tests)

## Required env vars

| Var                                         | Notes                                                                                                                                                                                                                                                                       |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SURREALDB_URL`                             | `ws://` / `wss://` (or `http(s)://`)                                                                                                                                                                                                                                        |
| `SURREALDB_USERNAME` / `SURREALDB_PASSWORD` | Root credentials for the DB.                                                                                                                                                                                                                                                |
| `OPENAI_API_KEY`                            | `sk-...` — LLM extraction, generation, verification + (with `EMBEDDER_PROVIDER=openai`) embeddings. Required at boot **even on `EMBEDDER_PROVIDER=bge-m3`**: the local embedder replaces the key's embedding role only, and every LLM path still builds its client eagerly. |
| `BRAIN_API_KEYS`                            | JSON array of `{ keyHash, companyId, scopes }`. Plaintext keys are NEVER stored — `keyHash` is `sha256:<hex>` of the plaintext you give a caller.                                                                                                                           |
| `FORGET_HMAC_KEY`                           | Secret used to HMAC-hash entity ids in `forgotten_entity` tombstones. **MUST be set in production** — using the default lets anyone forge tombstone hashes. Validation hard-fails the service in `NODE_ENV=production` when missing.                                        |

## Optional env vars

| Var                                                       | Default                                   | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| --------------------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PORT`                                                    | `3000`                                    |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `NODE_ENV`                                                | unset                                     | Set `production` to enable strict env checks (FORGET_HMAC_KEY required, empty BRAIN_API_KEYS warned).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `FORGET_MAX_TX_RECORDS`                                   | `10000`                                   | Max records a single entity-forget erase may touch in ONE atomic transaction (facts + edges + episodes + segments + audit-mirror rows). The GDPR erase is all-or-nothing (one `BEGIN`/`COMMIT`); an entity whose fan-out exceeds this is refused with `413` **before any mutation** rather than building an oversized transaction that risks the server write-key limit — use whole-tenant offboarding (drop database) for that case, or raise the cap deliberately.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `EXTRACTION_SOURCE`                                       | `server`                                  | Who does the reading the server's model would do (#819). `server`: the server calls its models. `harness`: the server makes no model call. Background reading is handed to the connected agent in batches through the MCP tools `take_memory_work` / `submit_memory_work`: extraction, new-attribute cardinality, same-entity, competing-fact and corroboration judgements, scene summaries and belief sentences. Each batch's reply is applied by the server's own writes (grounding, supersede, identity link, memo), and an item whose evidence moved since it was handed out is skipped. Nightly passes defer to the agent instead of memoizing a refused judgement. Every other chat call is refused before the network: `synthesize` returns `reason: harness_mode` with its evidence, and Jev and Cohere are skipped. `OPENAI_API_KEY` may be unset when `EMBEDDER_PROVIDER=bge-m3`. Refusals show as `errors` in `brain_llm_tokens`. Token key: `SOURCE_CREDENTIAL_ENCRYPTION_KEY`, else `FORGET_HMAC_KEY`, else per process (single replica only).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `MODEL_PLATFORM_ENTITLEMENTS`                             | `plan:pro,plan:team`                      | Comma list of entitlements whose tenants may use the operator's server models (#945 phase 2); `*` = every tenant. See [Model source per tenant](#model-source-per-tenant).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `MODEL_PLATFORM_GATE`                                     | `observe`                                 | `observe`: count and log chat calls the plan gate would refuse, refuse nothing. `enforce`: refuse them. See [Model source per tenant](#model-source-per-tenant).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `OPENAI_CHAT_MODEL`                                       | `gpt-4o-mini`                             | Used by `ingest-mention` extraction.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `CONFLICT_*`                                              | per spec                                  | Override the resolution weights at runtime; defaults match `core/capabilities/knowledge.yaml`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `OPENAI_OFFLINE_TIMEOUT_MS`                               | `180000`                                  | Timeout of a call on the offline tier (`OPENAI_OFFLINE_SERVICE_TIER=flex`: background extraction, scenes, beliefs, dreams). Flex is slow by design; under the 30 s request-path `OPENAI_TIMEOUT_MS` long conversation groups timed out on every attempt. A failed extraction group is also re-read in halves.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `LLM_TENANT_DAILY_TOKEN_BUDGET`                           | `0`                                       | Daily model budget per tenant in chat tokens (input + output, UTC day). Past it a tenant gets no model call until the next day: background reading waits, synthesis answers from retrieval with `reason: model_budget`. Counted per replica, shared through `llm_tenant_spend` in the system database once a minute. `0` = no budget; harness mode never spends. Metrics: `brain_llm_tenant_tokens_today{tenant_bucket}`, `brain_llm_budget_refusals`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `LLM_BREAKER_FAILURES`                                    | `5`                                       | Consecutive provider-side failures of one (provider, model) route that open its circuit breaker; calls then go to the fallback provider, or fail fast (`provider_circuit_open`, 503) without one. Flex-tier capacity refusals do not count. Metric: `brain_llm_breaker_state{route}` (0 closed, 1 probing, 2 open).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `LLM_BREAKER_COOLDOWN_MS`                                 | `30000`                                   | How long an open breaker waits before one probe call; success closes it, failure re-opens it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `MULTI_HOP_PLANNER_MODEL`                                 | `OPENAI_CHAT_MODEL`                       | Override the chat model for the multi-hop planner LLM call.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `MULTI_HOP_PLANNER_CONCURRENCY`                           | `4`                                       | Max in-flight planner calls.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `AUTH_SERVICE_JWKS_URL`                                   | unset                                     | Enables JWKS-based verification of user JWTs (unset = static keys only, dev). In prod the JWKS document lives at `https://auth.inite.ai/.well-known/jwks.json`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `AUTH_SERVICE_ISSUER`                                     | unset                                     | Expected `iss` claim for JWKS-verified JWTs (comma-separated list during an issuer migration; a trailing slash is ignored); production refuses to boot with JWKS on and this unset. MUST equal the auth-service's REAL issuer — `https://auth-api.inite.ai` in prod, NOT the `auth.inite.ai` host the JWKS document is fetched from. A mismatch rejects EVERY JWT as "Invalid credentials"; grep the boot log for `[JwksService]` `issuer=` to confirm the running value.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `AUTH_SERVICE_INTROSPECTION_CLIENT_ID` / `_SECRET`        | unset                                     | Enables RFC 7662 resolution of auth-service `ik_…` API keys (brain-service M2M client credentials).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `AUTH_SERVICE_INTROSPECTION_URL`                          | `AUTH_SERVICE_URL`+`/v1/oauth/introspect` | Endpoint override.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `AUTH_SSF_POLL_URL`                                       | unset                                     | CAEP revocation stream poll endpoint (RFC 8936); enables the deny-list that rejects IdP-revoked tokens before `exp`. `AUTH_SSF_CLIENT_ID/SECRET` default to the introspection client; `AUTH_SSF_POLL_SCOPE` default `admin`; `AUTH_SSF_POLL_INTERVAL_MS` default `30000`. An `account-disabled` or `account-purged` event also revokes, for good, the API keys brain issued to that person (bound to them or created by them): an issued key is verified here, so without the stream nothing done to the account at the auth-service reaches it. A denial is a moment: a JWT signed before it is refused, one signed after it is admitted; the entry is kept for a day, longer than any access token. A key, which carries no issue time, is refused for 15 minutes after the moment. |
| `THROTTLE_INGEST_LIMIT`                                   | `600`                                     | Per-caller `POST /v1/ingest/mention` per minute while mentions are queued through the document pipeline (`INGEST_MENTION_VIA_DOCUMENT=1`). Such a request stores the turn, the document and its chunks (a few indexed inserts; no model, no embedder) and queues the read; the model call and the bge-m3 CPU embeddings run in the extraction batch job, so the shared host's CPU is bounded by that job's concurrency, not by this rate, and a burst only lengthens the queue. One family product sends every inbox message through one machine credential, which the old 10/min refused. The direct path (flag off) extracts in the request and keeps 10/min. `THROTTLE_TIER_MULTIPLIERS` scales it like every bucket. Rationing in general: `default` (`THROTTLE_LIMIT`, 120/min) counts every route; `expensive` counts ONLY the routes that declare `@Throttle({ expensive })` (search, synthesize, multi-hop, agent QA, document ingest, demo, dreams, MCP), each with its own per-credential bucket. Before this, Nest applied `expensive` to every route, so cheap routes such as `/v1/ingest/fact` were held to 10/min per credential too. A caller is the end-user of a credential that names one (tenant + user, so every token and issued key of one person shares a window), else the credential itself. |
| `THROTTLE_TIER_MULTIPLIERS`                               | unset                                     | JSON map entitlement→rate-limit multiplier applied after credential verification, e.g. `{"plan:pro":2}`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `BRAIN_PUBLIC_URL`                                        | derived from Host                         | Canonical resource URL advertised in RFC 9728 metadata + WWW-Authenticate challenges.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `SYNTHESIZE_MODEL`                                        | `OPENAI_CHAT_MODEL`                       | Override the chat model for `/v1/synthesize` generator + verifier calls.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `SYNTHESIZE_DEFAULT_GUARDRAILS`                           | `strict`                                  | `strict` / `lenient` / `off`. Caller can override per-request via `synthesisGuardrails`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `SYNTHESIZE_CONCURRENCY`                                  | `4`                                       | Max in-flight LLM calls across synthesize requests. Each request makes 2 calls (generator + verifier in strict/lenient).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `DREAMS_ENABLED`                                          | `1`                                       | Master switch for the daily dreams cron. Each sub-op has its own gate (`DREAMS_DEDUP_ENABLED`, `DREAMS_RESOLVE_ENABLED`, `DREAMS_LLM_SUMMARY_ENABLED`). Manual `POST /v1/dreams/run` works regardless of this flag.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `DREAMS_DEDUP_ENABLED`                                    | `1`                                       | Enable near-duplicate entity finder (cosine + LLM judge). Cost: 1 cosine-kNN per active-named entity (cheap) + 1 LLM call per suspect pair. Bounded by `DREAMS_DEDUP_MAX_PAIRS` (default 50).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `DREAMS_RESOLVE_ENABLED`                                  | `1`                                       | Enable competing-fact auto-resolver. Only resolves pairs aged past `DREAMS_RESOLVE_MIN_AGE_DAYS` (default 7). Bounded by `DREAMS_RESOLVE_MAX_PAIRS` (default 20).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `DREAMS_CORROBORATE_ENABLED`                              | `1`                                       | Enable fuzzy cross-source corroboration: same-(entity, predicate) active pairs from different origins, cosine ≥ `DREAMS_CORROBORATE_COSINE_THRESHOLD` (0.9), LLM confirms same assertion → younger row becomes `corroborating`, incumbent's counter bumped with the 0051 origin-dedup shape. Only `bitemporal`-semantics predicates; exact-equal objects skip the LLM. Bounded by `DREAMS_CORROBORATE_MAX_PAIRS` (default 20).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `DREAMS_LLM_SUMMARY_ENABLED`                              | `1`                                       | Swap the compaction summary generator from concat to LLM-backed. The LlmSummaryGenerator falls back to concat on any LLM error, so flipping the flag is safe.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `COMPACTION_PROMOTION_ENABLED`                            | `1`                                       | Episodic→semantic promotion, rides the compaction cron: ≥`COMPACTION_PROMOTION_MIN_GROUP` (5) active `append_only` facts per (entity, predicate), all older than `COMPACTION_PROMOTION_AGE_DAYS` (180) → one embedded `summary_<predicate>` fact (`derivedFrom` originals), originals become `compacted`. Fresh group members stay active. ≤`COMPACTION_PROMOTION_MAX_GROUPS` (20) groups/run.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `EMBEDDER_PROVIDER`                                       | `openai`                                  | `openai` (text-embedding-3-small, 1536d) or `bge-m3` (local, 1024d multilingual, ~150MB ONNX). Production ships `bge-m3` via the deploy workflow. Switching providers requires a re-embed — old vectors don't match new queries. On the next boot the vector-corpus repair does it per tenant once the primary is warm: it removes any HNSW index still declared at the old width (that index rejects every write of the new width, the re-embed included), re-embeds the non-conforming rows, then hands the tenant to HNSW provisioning, which defines the indexes at the new width. By hand: `POST /v1/admin/maintenance/hnsw {action:'drop'}` → `POST /v1/admin/reindex/embeddings?allTables=true` (or the job form `POST /v1/admin/maintenance/reindex`) → `{action:'create'}`. **Warmup window:** with `bge-m3` the ONNX model takes ~10-20s to load. During that window `/ready` is 503 (it tracks the PRIMARY provider only), embedding requests for reads and writes are refused with 503 instead of sending incompatible vectors to the database. Hybrid `/v1/search` keeps answering lexical-only and marks the response `degraded: ["vector_leg"]` (metric `brain_search_vector_leg_degraded_total`); vector-only searches fail. A failed warmup is **retried** (5s, doubling, capped at 5 min) and re-armed by every `/ready` poll and embed attempt, so a transient model-download failure or a dead inference worker heals without a restart; `warmupStatus()` (failures, last error, next retry) is what the health surfaces read. The read guard is default-on (`EMBEDDING_SPACE_STRICT`; explicit `0`/`false` restores unsafe legacy read fallback); vector writes are always guarded. The write refusal is deliberate and unconditional: vector columns are `option<array<float>>` with no width, so a fallback-width vector persists silently and permanently, after which `vector::similarity::cosine` errors for **every** row of that table and the HNSW index can no longer be built (verified on SurrealDB 3.2.4). Do not start the reindex until `/ready` is 200. |
| `BGE_M3_WORKER`                                           | `1`                                       | When `1` (and provider=bge-m3), runs ONNX inference inside a dedicated model process so the main event loop keeps serving HTTP while embeds compute. `0` falls back to in-thread inference (~80-800ms event-loop pauses under concurrent embeds; tests use this).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `CALIBRATION_NIGHTLY_REFIT`                               | `true`                                    | Master switch for the nightly source-trust refit crons (03:42 enqueue / 03:51 inline). Enabled ONLY on literal `true` — any other value disables.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `CALIBRATION_REFIT_WINDOW_DAYS`                           | unset (`0`)                               | Optional recency window for the nightly source-trust refit. A positive integer N limits both refit scans (facts by `recordedAt`, feedback by `createdAt`) to the last N days; unset, `0` or a non-number scans without a time bound, capped at the newest 50 000 rows per scan (which on a large tenant already acts as an implicit sliding window). Read on every refit, so a change applies from the next run without a restart.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `SEARCH_TRUST_BETA`                                       | `0`                                       | fact_trust in ranking (source-reputation Phase 5): search scores ×= `1 + β·(sourceReputation − 0.5)` from the write-time trust snapshot. `0` = byte-identical ranking; snapshot-less facts sit on the neutral 0.5 at any β.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `SEARCH_CORROBORATION_GAMMA`                              | `0`                                       | Search scores ×= `1 + γ·min(corroborationCount, 3)` — independently confirmed facts rank higher. `0` = off.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `SEARCH_AUTHORITY_DELTA`                                  | `0`                                       | Search scores ×= `1 + δ·authority` from the registry-declared source authority in the write-time trust snapshot. Facts from unregistered sources (authority 0) are unaffected at any δ. `0` = off.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `SEARCH_CHATTER_PENALTY`                                  | `1.0`                                     | Sub-1.0 ranking multiplier on low-value `said` chatter facts ("Hey!", "That's great!") so substantive facts of the same entity aren't buried. `1.0` = off; a demotion needs a value in `(0,1)`, e.g. `0.35`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `INGEST_CONTEXTUAL_FACT_EMBEDDING`                        | `1`                                       | Contextual fact embedding (Anthropic Contextual Retrieval, fact-level): embed each mention-extracted fact with a compact context stamp (speaker + session date) prepended to `predicate: object`, so the stored vector is closer to context-referencing queries. `0` = bare text (byte-identical embeddings). Changes the embedding basis → requires re-ingest to take effect.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `INGEST_EVENT_TIME_EXTRACTION`                            | `1`                                       | Event-time extraction: when a mention clause carries a relative temporal expression (`yesterday`, `last year`, `3 weeks ago`, RU `вчера`/`три недели назад`), resolve the occurrence date against the message time and stamp the fact's `validFrom` with it instead of the message time — so "went to the group yesterday" (said 8 May) records the event on 7 May. Multilingual via `chrono-node`, dispatched by the clause's detected language (en/ru/fr/de/es/pt/nl/ja/…) with an English fallback; no LLM call. A clause with no resolvable expression falls back to the message time unchanged. Changes stored `validFrom` → requires re-ingest to take effect. **Prod prerequisite:** a backdated `validFrom` can make a bitemporal supersede stamp `validUntil` earlier than the incumbent's `validFrom` (inverted interval → fact hidden from `asOf`). `single_active` is guarded (out-of-order → `INSERTED_HISTORICAL`); the bitemporal path is not. Keep OFF in prod until the supersede clamps `validUntil ≥ validFrom` (or restrict event-time to episodic/append_only predicates). Safe for benchmark tenants.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `INGEST_BATCH_EDGES`                                      | `1`                                       | Batched edge persistence. Collapses a mention's per-edge `RELATE` round-trips into TWO queries — one multi-statement existence check, then one multi-statement `RELATE` for only the edges that don't already exist; a re-ingest with all edges present is a SINGLE round-trip. Same observable outcome as the per-edge loop (idempotent RELATE on `UNIQUE(in,out,kind)`, in-batch `(from,to,kind)` dedup). The existence check makes the RELATE batch collision-free in the common case; a concurrent writer creating one of the missing edges between check and RELATE trips the batch atomically → caught and redone through the per-edge idempotent primitive. `0` = per-edge loop (byte-identical). Read at boot.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `SEARCH_COMBINED_VECTOR_GRAPH`                            | `1`                                       | Combined vector+graph retrieval — SurrealDB's native hybrid strength. Folds each fact's entity neighbourhood (`->knowledge_edge->`) into the vector KNN query as a co-equal projection, so candidate generation is ONE SurrealQL round-trip instead of a vector query plus a separate edge-expansion lookup. Edge-expansion then reuses the prefetched neighbours and only queries seeds the vector leg didn't cover. `0` = empty projection + legacy separate lookup (byte-identical). Read at boot. A latency/architecture win (fewer round-trips, DB-side traversal); ranking is unchanged. Pairs well with `SEARCH_HNSW_ENABLED` (native ANN index) at scale.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `SEARCH_HIGHLIGHT_ENABLED`                                | `1`                                       | BM25 match snippets. The FULLTEXT indexes are defined with `HIGHLIGHTS` but `search::highlight` was never queried; when on, the lexical leg projects `search::highlight('<em>','</em>',1)` and search responses carry a `highlight` field on lexically-matched facts (matched terms wrapped in `<em>…</em>`). `0` = no `highlight` field (byte-identical payload). Read at boot.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `SEARCH_USAGE_RECORDING_ENABLED`                          | `1`                                       | Stamp the facts each search surfaces into `fact_usage` (readCount + lastReadAt), fire-and-forget after the response. Prerequisite for usage-aware decay — enable this first and let usage accumulate.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `SEARCH_USAGE_DECAY_ENABLED`                              | `1`                                       | Restart the ranking decay clock at `max(recordedAt, lastReadAt)` — facts that keep getting retrieved stay fresh. Off (or no usage row) = decay from `recordedAt`, byte-identical.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `SEARCH_HNSW_ENABLED`                                     | `1`                                       | Approximate-KNN vector leg over the per-tenant HNSW indexes (create first: `POST /v1/admin/maintenance/hnsw`, per tenant, after any embedder reindex). Tenants without indexes soft-fall back to the exact full scan, so the flag is safe to flip globally mid-rollout. `SEARCH_HNSW_OVERFETCH` (4) × k candidates are pulled before WHERE filters (KNN filters post-hoc); `SEARCH_HNSW_EF` (100) is the search width. Re-run the quality eval after enabling — approximate recall is a trade. Worth it past ~50k active facts per tenant. Every build is `CONCURRENTLY` (the synchronous DDL was a measured failure: 20 000 × 1024-d aborts after ~133 s with a RocksDB transaction conflict, while `CONCURRENTLY` reaches `ready` in 4.2 s), so a build is asynchronous: `{action:'create'}` holds the request for `waitMs` (body field, default `60000`, `0` = answer with the first probe, max `600000`) and then answers with the per-index build state it reached; `{action:'status'}` re-reads it. **Check `ready` before flipping this for a tenant**: an index that exists but is still `indexing` answers the KNN operator with the same unranked, null-distance rows a missing index does. The same switch governs the entity-name reads (inline entity resolution, the dreams dedup) over `entity_embedding_hnsw`: KNN pool of 400, then the exact type and scope fence over those rows, and the exact scan whenever the pool cannot prove it holds every entity above the caller's cosine floor.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `HNSW_PROVISION_ENABLED`                                  | _follows `SEARCH_HNSW_ENABLED`_           | Unset, provisioning is on exactly when the KNN leg is on; set it explicitly only to build ahead of flipping the search flag (`1`) or to hold provisioning back while the search flag is on (`0`). It closes the process hole behind #506: production sets the KNN leg on globally while index creation was a manual per-tenant admin call with exactly one caller in the codebase and nothing recording which tenants had indexes — so every tenant onboarded since the last manual sweep was served k arbitrary rows with a null distance rather than an error. On, three things exist: (1) a hook on `SurrealService.ensureSchema()` — the one place a tenant database is created, since there is no onboarding route — notes each new tenant and provisions it off the request path (a tenant whose schema was applied during boot, before the hook subscribed, is replayed to it — such a tenant used to get no index until the nightly sweep); (2) a leader-elected nightly sweep at **05:10 UTC** reconciles the whole roster; (3) every observation is recorded in `tenant_registry` (`indexState` / `indexDetail` / `indexStateAt` / `embeddingSpace`, migrations 0104 + 0133), so `GET /v1/admin/maintenance/hnsw/roster` answers "which tenants have a ready index" with no DDL and no per-tenant round trip. Provisioning uses the idempotent `ensure` action — defines only **absent** indexes, always `CONCURRENTLY`, never `REMOVE`s, never restarts a build in flight, never waits — so it is safe on every pass and cannot drop a working index. Measured on SurrealDB 3.2.4 over 20 000 × 1024-d: a probe-only pass is ~0.2 ms of engine time per index; the `DEFINE … CONCURRENTLY` returns in 2.4 ms and the build reaches `ready` in under 4 s.                                                                                                                                                                                                                                                                                                                         |
| `HNSW_PROVISION_MAX_BUILDS_PER_RUN`                       | `5`                                       | How many tenants may START index builds in one reconciliation run. Bounds the blast radius of the FIRST run after enablement — the only one that finds a backlog. Tenants held back by the cap are still probed and recorded, so the roster tells the truth about them the same night; only the DDL waits. `HNSW_PROVISION_TIME_BUDGET_MS` (`600000`) bounds the walk (keep it under the 20-minute lease TTL); a 250 ms pause after each tenant that actually emitted DDL keeps five builds from landing in the same millisecond.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `RETRIEVAL_COVERAGE_SCAN_MODE`                            | `brute`                                   | Dense-leg mode of the two coverage-first scan lanes — mention-scan over `episode_segment` (`RETRIEVAL_TIMELINE_EVIDENCE=scan`) and query_arc over `knowledge_fact` (`RETRIEVAL_INSIGHT_EVIDENCE=query_arc`). `brute` = exact full-table cosine (correct at eval scale by design). `hnsw` = approximate KNN against the per-tenant indexes (`segment_embedding_hnsw` / `fact_embedding_hnsw`; `create` builds every owned index) with `RETRIEVAL_SCAN_HNSW_OVERFETCH` (4; query_arc doubles it internally) × k candidates pulled before the WHERE gates and `RETRIEVAL_SCAN_HNSW_EF` clamped up to the overfetched k. Falls back to the brute scan on error OR an empty post-filter pool. **Enable gate per tenant:** build indexes, then `npx tsx scripts/scan-hnsw-parity.ts --tenant <id>` must show recall ≥ 0.98 before flipping the tenant's override. Segment-index embedder-swap caveat: reindex-embeddings does NOT rewrite segments — drop → re-segment → create.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `RETRIEVAL_COVERAGE_LEX_MODE`                             | `phrase`                                  | Lexical-leg (BM25) query shape of the same two scan lanes. `phrase` = one matcher per indexed field fed the whole extracted topic phrase — the matches operator (`@N@`) is AND-semantics over analyzed tokens on SurrealDB 3.x, so a multi-word topic must appear IN FULL and the lexical leg rarely fires (V11 audit A2). `or_terms` = per-term matchers over the stripped topic terms OR-ed with unique match refs (bounded at 8 terms), scored as the sum over terms of the best per-field BM25 — a row mentioning ANY topic word is a lexical hit, and rows covering more topic words rank higher. Overlayable per tenant (`coverageLexMode`). Measured-behavior change: flip after an eval pair, not by default.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `SYNTHESIZE_MIN_FACT_TRUST`                               | `0`                                       | Citation floor on write-time source reputation (beside `SYNTHESIZE_MIN_CONFIDENCE`). `0` = off; floors ≤ 0.5 never drop unscored facts.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `DOCUMENT_INGEST_ENABLED`                                 | `1`                                       | Master switch for the [document pipeline](document-pipeline.md) (`POST /v1/ingest/document` + `/v1/documents/*`) and the MCP `ingest_document` tool. Set `0` = every route answers 503, the tool is not registered, and the legacy mention/fact paths behave byte-identically.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `DOCUMENT_MULTI_INDEXER_ENABLED`                          | `0`                                       | Dedicated per-pack indexer runs + relevance router + async (queue-driven) document ingest. Off = only the `'_general'` union pass runs.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `REINDEX_ON_PACK_INSTALL`                                 | `0`                                       | Enqueue a pack-scoped backfill over stored documents at the end of every pack install/upgrade.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `INGEST_MENTION_VIA_DOCUMENT`                             | `0`                                       | Route `POST /v1/ingest/mention` through the document pipeline (response contract preserved; user-scoped mentions keep their `userId` on the document, committed facts and projected scenes — 0127). Off = legacy mention path, untouched.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `DOCUMENT_ALLOW_UNGROUNDED_EXTERNAL`                      | `0`                                       | Allow external indexers to stage candidates against `storeContent:false` documents. Off = rejected — with no stored text there is nothing to re-ground against, so spans are unverifiable (arbitrary fact fabrication). Opt-in only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `DOC_MAX_CHARS` / `DOC_CHUNK_TARGET_CHARS`                | `512000` / `12000`                        | Document size cap (413 above; enforced on both the REST and MCP `ingest_document` paths) and chunker target (hard max 16K = the extractor clamp).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `CANDIDATE_MIN_CONFIDENCE`                                | `0`                                       | Brain-side prefilter: merged facts below this never reach the resolver.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `CANDIDATE_RETENTION_DAYS` / `CANDIDATE_PENDING_TTL_DAYS` | `30` / `7`                                | Nightly candidate sweeper: delete decided rows after / expire stuck pending rows after.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `REINDEX_MAX_DOCS_PER_RUN`                                | `500`                                     | Backfill batch budget per `reindex_documents` job (batches self-chain).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `MAX_DEDICATED_INDEXERS_PER_DOC`                          | `8`                                       | Upper bound on dedicated indexers a single document routes to (LLM fan-out = chunks × packs × sc-passes). Router keeps the most relevant; the drop is logged.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `INDEXER_RUN_STALE_MINUTES`                               | `30`                                      | How long an `indexer_run` may sit `running` before the nightly sweep reaps it as crashed (unblocking a wedged commit). Must exceed the job lease (600s) + longest extraction. Also the external work-claim lease (heartbeat renews; expired claims release back to `pending`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `INDEXER_EXTERNAL_PENDING_TTL_DAYS`                       | `7`                                       | How long an unclaimed external work item (`pending` external `indexer_run`, served by `GET /v1/indexer/work`) stays pollable before the nightly sweep expires it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `ABAC_ENABLED`                                            | `1`                                       | Master switch for [per-key ABAC policies](abac.md) (migration 0056). Off = the resolver never runs, byte-identical behavior. On = keys referencing policy sets get action-level gating (REST + MCP tools) and row-level read filtering; keys without policies stay unchanged. Values outside `1/0/true/false` fail boot.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `ABAC_FORCE_REPORT_ONLY`                                  | `0`                                       | Emergency demote-all: every enforce-mode policy set behaves as report_only (decisions logged, nothing blocked). The rollback lever for a bad policy. Same strict value set.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `POLICY_CACHE_TTL_MS` / `POLICY_CACHE_CAP`                | `60000` / `500`                           | Per-tenant compiled-policy snapshot cache. CRUD invalidates in-process; other instances converge within the TTL (document the staleness bound to tenants). Cap = tenants held in the LRU.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `POLICY_DECISION_SAMPLE_RATE`                             | `0.01`                                    | `policy_decision` stream sampling for enforce-mode _allows_. Denies and report_only divergences are always written.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `POLICY_DECISION_RETENTION_DAYS`                          | `30`                                      | Decision rows older than this are pruned lazily on flush (at most once per 6 h per tenant).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `SOURCE_META_STRICT`                                      | `1`                                       | Document `meta` / direct-fact `metadata` is sanitized (snake_case keys, short scalars, ≤16) before landing as ABAC-matchable `source.meta` on facts. **Strict unless explicitly disabled** (`0`/`false`): the ingest answers 400 with `code: "invalid_meta"` and the reasons under `issues` — a silently-dropped `data_class` would silently widen access; disabled = drop-and-warn. One code for every route (`src/common/caller-meta-gate.ts`); the fact route's `error` member still reads the pre-unification `invalid_metadata` (deprecated alias, removed in a `!` release), so match on `code`. Scope: **caller-supplied meta only**. Brain's own document-header provenance (the mention wrapper's `contextRef` identifiers, the 0111 tool-observation hop) rides a separate internal channel (`src/documents/document-meta.ts`), is never projected onto `source.meta`, and is not forgeable by a caller — those keys are stripped from a caller's bag.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `ABAC_DB_FENCE_ENABLED`                                   | `1`                                       | Binds the request's pushdown-safe deny rules to `$caller_policy_deny` on scoped connections for the 0057 field-PERMISSIONS fence. **Currently inert**: SurrealDB skips PERMISSIONS for the `brain_caller` system user (same applies to the 0005 PII fence) — see the finding in [`docs/abac.md`](abac.md#db-level-fence-status-migration-0057) and the canary in `test/abac-db-fence.e2e-spec.ts`. Keep off until callers move to record users.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `POLICY_META_UNION_ENABLED`                               | `1`                                       | Effective-meta union: corroborated facts also inherit their confirming documents' meta for DENY evaluation (most-restrictive union, Zep's episode-union equivalent). One batched `contentHash` lookup per request behind a 10k/5min process LRU; applies on search fusion + `graph_retrieve` (supplementary legs evaluate own-meta only). Facts committed before the projection: run `POST /v1/admin/policy-sets/backfill-meta` until `remaining=0`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `DOMAIN_PACK_TRUSTED_KEYS`                                | unset                                     | Pack-install trust store: JSON object mapping `publisher` → ed25519 PEM public key. Malformed JSON fails boot (env validation) — a typo would silently empty the store and every signed pack would fail as "unknown publisher".                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `DOMAIN_PACK_REQUIRE_SIGNATURE`                           | `0`                                       | When `1`/`true`, `POST /v1/admin/packs` rejects unsigned manifests. Values outside `1/0/true/false` fail boot — an unrecognized value would silently disable enforcement.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `PACK_REGISTRY_REQUIRE_SIGNATURE`                         | `0`                                       | Same policy for `POST /v1/admin/registry/packs` (publish into the global catalogue). Same strict value set.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `PACK_SEED_INGEST_ENABLED`                                | `1`                                       | Ingest a pack's `seedDocuments` through the document pipeline on install (`pack_seed_ingest` job). Requires `DOCUMENT_INGEST_ENABLED`; when either is off the install response reports a skip — install never fails because of seeds.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `PACK_MEMORY_PROJECTIONS_ENABLED`                         | `1`                                       | Pack memory projections (migration 0110) — **two producers, one shadow world**. **Document origin:** external candidate submissions (`POST /v1/documents/:id/candidates`) may carry `scenes`/`stateDeltas` arrays — validated against the submitting pack's own `memoryModel` declarations (`sceneSchemas`/`stateModels`) — staged as candidate kinds `scene`/`state_delta` and projected at commit time. **Capture origin:** each `POST /v1/ingest/mention` turn is matched against the _installed_ packs' declared `sceneSchemas.cues` (literal substrings — model-free: no LLM, no embedding, no extra read) and `stateModels.states`, and projected inline; the row carries a `memory_episode_member` edge to its L0 turn, which is both its erasure anchor (the existing forget cascades take it) and the reason the capture producer needs `EPISODE_SUBSTRATE_ENABLED` — an uncaptured turn is skipped. Capture rows are idempotent per (turn, pack, `schemaId`), so replays converge instead of duplicating. Both origins write **shadow** `memory_episode` rows under `segmenterVersion` `pack:<packId>+<fp>` (projection-ledger name `scenes:<packId>`; purge a world via `DELETE /v1/admin/maintenance/scenes/versions/:v`). Off = submissions carrying either array are rejected 400, the capture producer returns before any read, nothing is staged or projected — byte-identical. Scene/state_delta payloads in the candidates audit view are default-deny: content opens only under `brain:read_pii`. The GDPR forget cascades for projected rows run regardless of this flag.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `PACK_MEMORY_MODEL_CACHE_TTL_MS`                          | `30000`                                   | How long (ms) the per-tenant cache of installed domain packs' `memoryModel` declarations lives before the next read reloads it from `domain_pack`. Installing or uninstalling a pack on this instance drops the tenant's entry immediately; the TTL bounds how long another instance keeps serving the old declarations. Anything that is not a positive number falls back to `30000`. Read on every cache check, no restart needed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `INDEXER_WEBHOOK_PUSH_ENABLED`                            | `1`                                       | Signed `work_available` webhook hints to external packs declaring `indexer.external.callbackUrl`. Best-effort (retries + per-URL circuit breaker; `INDEXER_WEBHOOK_RETRY_BASE_MS` tunes backoff); polling stays the source of truth.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `REGISTRY_SEED_FIRST_PARTY`                               | `1`                                       | At boot, publish the image's first-party packs (`packs/*.pack.json`, copied into the image) into the global registry through the normal publish path, so `POST /v1/admin/packs/from-registry` finds them after any deploy. Off the request path (not awaited; failures are logged, counts only). Idempotent: an identical version is left alone, replicas race safely on the UNIQUE index, and a pack edited without a version bump is refused (409, logged) and the published row stays. `0` = off; `pnpm registry:seed` remains for an instance run from elsewhere.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `REGISTRY_UPSTREAM_URL`                                   | unset                                     | Pull-only registry mirroring: pull the upstream catalogue and republish missing versions locally through the normal publish path. Unset = off, no job registered. Optional `REGISTRY_UPSTREAM_TOKEN` (a `brain:read` key on the upstream); cadence via `REGISTRY_MIRROR_INTERVAL_HOURS` (default 24).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `TRUST_PROXY`                                             | unset (off)                               | How much of `X-Forwarded-For` to believe, in Express's `trust proxy` form. **Off means every anonymous caller behind the proxy shares one rate-limit bucket** — the mechanism behind the 2026-09-10 outage. `1` for one reverse proxy in front of the app (the production value), `2` for two, `loopback` or a CIDR list for named ranges, `true` only on a closed network. Read once at boot.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `MCP_TOOL_PROFILE_DEFAULT`                                | `full`                                    | How much of the MCP tool surface a connection lists when its URL does not say. `full` lists everything the credential unlocks (20 read-only, up to 32 with write + admin). `core` lists six — `search_knowledge`, `synthesize`, `memory_diff`, `get_entity_timeline`, `record_fact`, `workspace_status` — plus `find_tool` / `run_tool`, which reach the rest on demand at roughly a quarter of the `tools/list` context cost. A `?tools=core` parameter on the MCP URL overrides this per connection; an unrecognised value is a 400.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `MCP_TOOL_PROFILE_OVERRIDES`                              | unset                                     | Per-tenant MCP tool profile: JSON mapping `companyId` → `full` \| `core` \| `chatgpt`, the `RETRIEVAL_PROFILE_OVERRIDES` idiom — read at call time, and a malformed or unknown entry falls open to `MCP_TOOL_PROFILE_DEFAULT` for that tenant rather than failing its requests. `?tools=` on the MCP URL still wins.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `MCP_PACK_TOOLS_ENABLED`                                  | `0`                                       | Master switch for [pack-declared MCP tools](mcp-pack-tools.md). Off = the MCP surface is exactly the static tool families. Sub-flags: `MCP_PACK_QUERY_TOOLS_ENABLED` (default `1`), `MCP_PACK_EXTERNAL_TOOLS_ENABLED` (default `0`), `MCP_PACK_TOOLS_ALLOW_HTTP` (dev/test ONLY — disables the SSRF egress guard), `MCP_PACK_TOOLS_CACHE_TTL_MS` (default 30000).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `DOMAIN_PACK_BILLING_ENABLED`                             | `0`                                       | Paid packs via the central billing service — see [Enabling marketplace billing](#enabling-marketplace-billing-paid-packs). Off (the self-hosted posture) = pricing metadata is ignored, every pack installs free. Requires `BILLING_SERVICE_URL` + `BILLING_SERVICE_API_KEY` when on (boot-validated); `BILLING_TIMEOUT_MS` / `BILLING_ENTITLEMENT_CACHE_TTL_MS` tune the client.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `OTEL_ENABLED`                                            | `0`                                       | Enable OpenTelemetry tracing. When `1`, exports OTLP/HTTP traces with auto-instrumentation for `http` (so OpenAI + JWKS calls show up) + `express` (Nest). The pipeline emits explicit child spans under `search`: `vector_leg`, `lexical_leg`, `route`, `ppr`, `fetch_neighbours`, `rerank` — each annotated with candidate counts. Plus Phase K3 queue handoff spans: `jobs.enqueue` (PRODUCER) + `jobs.process <jobType>` (CONSUMER, linked via traceparent on the row). Bring-your-own backend via `OTEL_EXPORTER_OTLP_ENDPOINT` (base URL, no path — the exporter appends `/v1/traces`; prod points it at the monitoring stack's Alloy, see `monitoring/README.md`). Service name defaults to `inite-brain-service`; override via `OTEL_SERVICE_NAME`. No-op when off — zero cost.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

Retired (delete from deployment env — they are inert but lie):
`INGEST_INLINE_RESOLUTION_HNSW`, `INGEST_INLINE_RESOLUTION_HNSW_OVERFETCH`
and `INGEST_INLINE_RESOLUTION_HNSW_EF`. They routed the inline
entity-resolution name scan through the HNSW index; that fact-table scan
was removed, and nothing reads the three variables any more.

Prod observability (metrics scrape, log shipping, trace storage,
Grafana dashboards + alert rules) is the `monitoring/` compose stack on
the droplet — entry point [`monitoring/README.md`](../monitoring/README.md),
Grafana at `https://brain.inite.ai/grafana`.

## Brain v2 flag families

The Brain v2 waves (evidence plane, scenes/beliefs, fovea optics,
outcome/decision telemetry, tool observations, privacy fences) shipped
default-off behind these families. `GET /v1/admin/config` is the live
catalogue (effective values + defaults); this section is the operator
overview — one line per flag, plus the orderings that matter.

### `EVIDENCE_*` — evidence plane + claim grounding (Brain v2.1)

| Flag                                                                     | Default  | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------ | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `EVIDENCE_SUBSTRATE_ENABLED`                                             | `1`      | Master switch for the multimodal evidence substrate writers (evidence_asset / evidence_fragment / derived_representation, 0109); set `0` = every write 503s. GDPR cascade + retention run regardless.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `EVIDENCE_STORAGE_SCHEME`                                                | `fs`     | Which blob adapter NEW uploads land in: `fs` (local disk) or `s3` (the shared object store every replica sees). Reads always resolve by the row's own `storageRef` scheme. See [Evidence blob storage](#evidence-blob-storage-fs-vs-s3).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `EVIDENCE_S3_*` (7 keys)                                                 | unset    | Bucket / endpoint / region / prefix / credentials / path-style for the `s3://` storage adapter. Setting `EVIDENCE_S3_BUCKET` is what REGISTERS it at boot. See [Evidence blob storage](#evidence-blob-storage-fs-vs-s3).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `EVIDENCE_FS_ROOT`                                                       | unset    | Directory root for the `fs://` storage adapter; unset = the adapter throws a clear unconfigured error. Local disk — correct only with ONE replica or a volume every replica mounts.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `EVIDENCE_MAX_BYTES`                                                     | 1 GiB    | Sanity cap on a registered asset's DECLARED byteLength, and the transfer bound of the blob upload surface — applied there as `min(this, 64 MiB)`, so raising it past that memory-storage ceiling raises nothing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `EVIDENCE_BLOB_UPLOAD_ENABLED`                                           | `0`      | The byte surface: `POST /v1/ingest/evidence-blob` (multipart) — bytes into the content-addressed storage adapter, server-computed `byteHash`/`byteLength`/`storageRef`, asset registered `hot` and SCANNED before it is dispatchable. Media types are a conservative allowlist checked against the declared modality (no SVG/HTML/archives/octet-stream). Off = a bare 404 raised BEFORE the body is parsed. Requires `EVIDENCE_FS_ROOT`, the substrate flag, and `EVIDENCE_QUARANTINE` (uploaded bytes are external ingest — see the quarantine order below).                                                                                                                                                                                                                                                                          |
| `EVIDENCE_PROCESSOR_BROKER`                                              | `0`      | Trusted platform-owned processor adapters over registered assets, each run an idempotent `processing_run` row (0121). Requires the substrate flag.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `EVIDENCE_QUARANTINE`                                                    | `0`      | External-ingest quarantine seam (0121): assets get `quarantineStatus` (`clean` internal / `quarantined` external_ingest); the broker refuses non-clean assets. **Off = `origin:'external_ingest'` is rejected 503 outright (fail closed)** — enable BEFORE accepting any externally-sourced media.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `EVIDENCE_DOCUMENT_BRIDGE`                                               | `0`      | Evidence → document bridge: the words a processor run read off an asset (a document's text layer, an image's OCR, every region in reading order) are ingested through the ordinary document pipeline as kind `evidence_text`, with an `evidenceAssetId` provenance hop on every committed fact — an uploaded PDF or screenshot yields facts, not only fragments. One `evidence_document_bridge` job per run; replayed runs enqueue too, so the dispatch sweep is the backfill. Requires the broker, `DOCUMENT_INGEST_ENABLED` and the jobs queue.                                                                                                                                                                                                                                                                                       |
| `EVIDENCE_ASR_ENABLED`                                                   | `0`      | Local speech to text (#900): the `asr` processor transcribes audio assets and the sound of video ones. The shipped `ffmpeg-static` binary decodes any accepted container to 16 kHz mono; Whisper via transformers.js (`EVIDENCE_ASR_MODEL`, default `Xenova/whisper-small`, downloaded once into the transformers cache, a few hundred MB resident once loaded) transcribes in the tenant's most common turn language, since Whisper here does not detect it and otherwise translates to English. One output per minute of audio with a `timeRange` locator; the words reach memory through `EVIDENCE_DOCUMENT_BRIDGE`. Recordings over two hours are refused. Needs the broker and a pack declaring an audio/video → `asr` processor with current consent. `pnpm eval:media-asr` measures it.                                          |
| `SOURCE_PLANE_ENABLED`                                                   | `0`      | Source plane master switch (raw-evidence-sources-2026-09.md, W0): `/v1/admin/source-connections`, the `source_sync` job handler and the 5-minute scheduler. A connection instantiates a pack's declared `sources` entry and runs a platform connector; every fetched item enters the existing door for its shape. Off = 404 / no handler / nothing enqueued. The handler registers at boot — flip, then restart.                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `SOURCE_KIND_FS`                                                         | `1`      | The `fs` source connector: a directory on the brain host (mounted volume, OS-mounted share, a local brain's laptop) walked every run; text-like files become documents, PDFs/images go to the evidence plane. Needs `SOURCE_PLANE_ENABLED` and `SOURCE_FS_ROOTS`. Off = the connector is "not installed".                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `SOURCE_FS_ROOTS`                                                        | unset    | `:`-separated absolute directories the `fs` connector may read under (realpath jail). Unset = no directory is permitted.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `SOURCE_KIND_URL`                                                        | `1`      | The `url` source connector: pages and sitemaps reduced to text (PDFs to the evidence plane), every hop through the SSRF egress guard, robots honoured, revision = lastmod / ETag / Last-Modified / time bucket. Off = "not installed".                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `SOURCE_KIND_S3`                                                         | `1`      | The `s3` source connector: objects under a bucket prefix (S3 / MinIO / R2 / B2), ETag as revision; credential `accessKeyId:secretAccessKey` or the SDK chain. Off = "not installed".                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `SOURCE_KIND_MCP`                                                        | `1`      | The `mcp` source connector (W2): an MCP server's resources over Streamable HTTP — `resources/list` as catalogue, `resources/read` as fetch, `lastModified` as revision; the pack pins the server or the operator names it (`config.url`, egress-guarded). Off = "not installed".                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `SOURCE_EGRESS_ALLOW_PRIVATE`                                            | `0`      | Operator half of the double opt-in letting a network source connection (with its own `allowPrivate: true`) reach loopback / private / link-local hosts and plain http. Lowers the SSRF fence for that connection only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `SOURCE_KIND_GDRIVE` / `SOURCE_KIND_ONEDRIVE` / `SOURCE_KIND_DROPBOX`    | `0`      | The cloud-drive source connectors (W4): a Google Drive folder (changes feed), a OneDrive folder / SharePoint library (Graph delta), a Dropbox folder (cursor) — text-like files as documents, PDFs / office documents / images to the evidence plane. Each runs as a connected account and needs `SOURCE_OAUTH_CLIENT`. Off = "not installed".                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `SOURCE_KIND_PIPEDRIVE`                                                  | `1`      | The `pipedrive` CRM connector (W4.2, records contract): deals / persons / organizations as deterministic facts (`crm_memory`). Connected account (needs `SOURCE_OAUTH_CLIENT` + `SOURCE_OAUTH_PIPEDRIVE_CLIENT_ID`/`_SECRET`) or an API token. Off = "not installed".                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `SOURCE_KIND_HUBSPOT`                                                    | `1`      | The `hubspot` CRM connector (W4.2b, records contract): deals / contacts / companies through the Search API in last-modified windows. Connected account (`SOURCE_OAUTH_HUBSPOT_CLIENT_ID`/`_SECRET`) or a private-app access token. Off = "not installed".                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `SOURCE_KIND_NOTION`                                                     | `1`      | The `notion` wiki connector (W4.5): the pages a connected Notion integration can see, block tree → markdown-shaped text, a database row's properties as lines; `rootPageIds` narrows to subtrees. Connected workspace (`SOURCE_OAUTH_NOTION_CLIENT_ID`/`_SECRET`; no refresh token — Notion tokens do not expire). Off = "not installed".                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `SOURCE_KIND_CONFLUENCE`                                                 | `1`      | The `confluence` wiki connector (W4.5): a Confluence Cloud site's pages (and blog posts) by space through the v2 API, storage format → text, the version as revision. Connected Atlassian account (`SOURCE_OAUTH_ATLASSIAN_CLIENT_ID`/`_SECRET`, 3LO with `offline_access`). Off = "not installed".                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `SOURCE_KIND_GMAIL`                                                      | `1`      | The `gmail` mail connector (W4.6): a Gmail mailbox as the connected Google account (`gmail.readonly`), one row per message, `messages.list` with the connection's own query + `after:<since>`, deletions from the history feed; a message enters the mention door as one turn of its thread (`mail_memory`), the `gmail_attachments` entry hands attachments to the evidence plane. Off = "not installed".                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `SOURCE_KIND_IMAP`                                                       | `1`      | The `imap` mail connector (W4.6): any mailbox over IMAP — host + user in the config, the app password as the credential — read-only with the brain's own minimal client (LOGIN / EXAMINE / UID SEARCH / UID FETCH; TLS, or a plain socket under the private opt-in); one row per Message-ID, an incremental run reads above the last UID. Off = "not installed".                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `SOURCE_KIND_GITHUB`                                                     | `1`      | The `github` forge connector (W4.8): one GitHub repository over the REST API as a connected GitHub account (`SOURCE_OAUTH_GITHUB_CLIENT_ID`/`_SECRET`) or a token that can read it. `code_memory/github_issues` — every issue and pull request as one conversation (body + comments) through the mention door; `code_memory/github_docs` — the text files of the tree, the blob sha the revision. GitHub Enterprise through `config.baseUrl`. Off = "not installed".                                                                                                                                                                                                                                                                                                                                                                    |
| `SOURCE_KIND_GITLAB`                                                     | `1`      | The `gitlab` forge connector (W4.9): one GitLab project over the v4 API as a connected GitLab account (`SOURCE_OAUTH_GITLAB_CLIENT_ID`/`_SECRET`, PKCE + a rotating refresh token; `SOURCE_OAUTH_GITLAB_LOGIN_URL` moves the whole provider — API included — to a self-managed instance) or an access token with `read_api`. `code_memory/gitlab_issues` — every issue AND merge request as one conversation (description + notes, the activity feed dropped, an issue #5 kept apart from a merge request !5) through the mention door; `code_memory/gitlab_docs` — the text files of the tree, the blob id the revision. A self-managed instance read with a pasted token is `config.baseUrl`. Off = "not installed".                                                                                                                  |
| `SOURCE_PRINCIPALS`                                                      | `0`      | The membership plane (source plane W5, G6 steps 3–5): after each sync of an ORG connection, the connector's `principals()` walk records the source's groups and accounts (`external_identity`, `external_principal`, `scope_epoch` — migration 0169) and an item's `acl.groups` become `team:<connection>:<group>` tags on the document, asset, episode and facts it produces. An account nobody linked grants nothing; a link is an operator's (`POST …/principals/link`) or an address another linked identity carries. Revocation is a timestamp and moves the tenant's epoch, so a cached expansion cannot outlive it. An ACL too large to mirror is a sync ERROR. The READ half is `SCOPE_TAGS_ENABLED` — switch this on first. Off = "not installed".                                                                             |
| `SOURCE_PROGRESSIVE`                                                     | `0`      | Progressive indexing (source plane W6, doctrine 5): a connection with `contentPolicy: manifest` catalogues everything and reads nothing until a query matches one of its rows by TITLE or PATH — then that row alone is fetched, as a `source_sync` job with a `deepen` payload (`ranBy: deepen`), and the NEXT query sees the content. The probe runs after retrieval, off the answer's path, and never throws. A hit is not a read: `hitCount` is the evidence, and only `SOURCE_DEEPEN_PER_QUERY` rows per query are fetched. Off = "not installed".                                                                                                                                                                                                                                                                                 |
| `SOURCE_LINKED`                                                          | `0`      | The linked lane (source plane W7): a connection in `mode: linked` is never walked or catalogued (a sync of it is refused, `skipped: linked_mode`) — its connector's `search()` is called at QUERY time and the hits ride in the search response's `linked` section, beside the ranking and never mixed into it. Every call writes a content-free `tool_observation` (0111) and the hits carry its ref, so a document made of them and every fact derived from it point back at the call; a hit whose observation could not be written is NOT served, so this needs `TOOL_OBSERVATIONS_ENABLED` as well. Bounded: 25 connections, `SOURCE_LINKED_PER_QUERY` hits each (default 5), an 8s deadline, every failure named rather than raised. Off = "not installed".                                                                        |
| `SOURCE_DEEPEN_PER_QUERY`                                                | `3`      | How many catalogue rows one query may send for deepening (hard cap 20).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `EVIDENCE_PARSER_REMOTE`                                                 | `0`      | The quality tier of document text (evidence plane W6): a document-understanding service (docling, marker, unstructured, a vendor's) as the first platform processor allowed a network call. `EVIDENCE_PARSER_REMOTE_URL` is the endpoint, `_TOKEN` the bearer (never in an error, never in the fingerprint), `_MEDIA_TYPES` what it may see (default `application/pdf`), `_PROFILE` its mode (rides the fingerprint), `_ALLOW_PRIVATE` the connection half of the egress opt-in. The adapter is FIRST in the registry, so for those types it wins and the local floor is untouched; a failure is a RUN failure, never a fallthrough. The wire contract is ours (`POST { mediaType, profile?, contentBase64 }` → `{ text \| markdown \| content }`) and needs a small shim in front of a real parser. Off = the adapter accepts nothing. |
| `SOURCE_KIND_SLACK`                                                      | `1`      | The `slack` chat connector (W4.7): the channels a Slack app is a member of, through the Web API as the workspace's bot token (a connected workspace — `SOURCE_OAUTH_SLACK_CLIENT_ID`/`_SECRET`, OAuth v2 with no refresh and no PKCE — or a pasted `xoxb-…`). One row per message, `conversations.history` from `since` then from the checkpoint, threads followed; every message enters the mention door as one turn of its channel or thread (`chat_memory`). Off = "not installed".                                                                                                                                                                                                                                                                                                                                                  |
| `SOURCE_KIND_TELEGRAM`                                                   | `1`      | The `telegram` chat connector (W4.7): the groups and channels a bot is in, through `getUpdates` with the bot token as the credential — a FEED (`readsOnlyNew`): updates are acknowledged as they are read, never re-read, and nothing is ever marked gone. Every message enters the mention door as one turn of its chat or topic (`chat_memory`). A bot with a webhook set answers 409 — remove it to poll. Off = "not installed".                                                                                                                                                                                                                                                                                                                                                                                                     |
| `SOURCE_TELEGRAM_API_BASE`                                               | —        | Dev/test only: points the Bot API at a fake for the `telegram` connector; its calls then need `SOURCE_EGRESS_ALLOW_PRIVATE`. Unset in production.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `SOURCE_KIND_BITRIX24`                                                   | `1`      | The `bitrix24` CRM connector (W4.2b): deals / leads / contacts / companies through `crm.item.list`; a connected account (`SOURCE_OAUTH_BITRIX24_CLIENT_ID`/`_SECRET`, W4.3b — the portal from the grant; `SOURCE_OAUTH_BITRIX24_LOGIN_URL` = the portal's origin for a one-portal local app) or an inbound webhook URL (stored encrypted). A self-hosted portal on the LAN needs `config.allowPrivate` + `SOURCE_EGRESS_ALLOW_PRIVATE`. Off = "not installed".                                                                                                                                                                                                                                                                                                                                                                          |
| `SOURCE_KIND_KOMMO`                                                      | `1`      | The `kommo` CRM connector (W4.2b): Kommo / amoCRM leads / contacts / companies through API v4; a connected account (`SOURCE_OAUTH_KOMMO_CLIENT_ID`/`_SECRET`, W4.3b — the account's host from the callback; `SOURCE_OAUTH_KOMMO_LOGIN_URL=https://www.amocrm.ru` for amoCRM) or a long-lived token of a private integration + `config.baseUrl`. Off = "not installed".                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `SOURCE_KIND_SALESFORCE`                                                 | `1`      | The `salesforce` CRM connector (W4.2c, records contract): opportunities / contacts / accounts / leads / cases through SOQL over REST (`LastModifiedDate > since`, `nextRecordsUrl`, the deleted-ids feed), Bulk API 2.0 for a large org's first walk (`config.bulk`). Connected account (`SOURCE_OAUTH_SALESFORCE_CLIENT_ID`/`_SECRET`; the org from the grant's `instance_url`) or a JWT bearer for an integration user. `SOURCE_OAUTH_SALESFORCE_LOGIN_URL` names a sandbox / My Domain login host. Off = "not installed".                                                                                                                                                                                                                                                                                                            |
| `SOURCE_KIND_REST_RECORDS`                                               | `1`      | The `rest_records` connector (W4.2b′): any JSON list API described as config — endpoints, paging style, updated-since parameter, field paths; the assistant proposes, the preview verifies. Off = "not installed".                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `SOURCE_WEBHOOKS`                                                        | `0`      | Inbound webhooks on the records connectors (W4.2c): `POST /v1/admin/source-connections/:id/webhook` hands out a signed address + secret; the public `POST /v1/source-connections/webhook/:address` takes the vendor's call (HubSpot v3 signature, Pipedrive basic auth, Bitrix24 application token, Kommo / custom `?token=` or HMAC) and fetches the named records through the records door. Needs `SOURCE_CREDENTIAL_ENCRYPTION_KEY`. Off = both routes 404.                                                                                                                                                                                                                                                                                                                                                                          |
| `SOURCE_MAPPING_ASSISTANT`                                               | `0`      | The model half of the mapping assistant: refine the deterministic proposal with `MAPPING_ASSISTANT_MODEL` (default `gpt-5.6-luna`) under a strict schema. Off = heuristics only, no model call.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `SOURCE_OAUTH_CLIENT`                                                    | `0`      | The brain as an outbound OAuth 2.1 client (W4): connected accounts (`/v1/admin/source-connections/oauth/*`), the public callback (`/v1/source-connections/oauth/callback`, HMAC-signed state), grants refreshed before a run. Needs `SOURCE_CREDENTIAL_ENCRYPTION_KEY`. Off = 404, no provider ever contacted.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `SOURCE_MCP_OAUTH`                                                       | `0`      | The brain as an OAuth client of any MCP server (W4.3): `POST /v1/admin/source-connections/oauth/mcp/start` discovers the server's authorization server (RFC 9728 → RFC 8414), registers a client (RFC 7591) or takes the operator's, PKCE + RFC 8707 `resource`; a pack's `auth: 'oauth'` MCP source runs as the grant. Needs `SOURCE_OAUTH_CLIENT`. Off = 404, nothing discovered.                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `SOURCE_CREDENTIAL_ENCRYPTION_KEY`                                       | unset    | 32-byte key (base64 / hex) source credentials and OAuth grants are encrypted with at rest (AES-256-GCM, `enc:v1:<kid>:…`). Unset = operator secrets stored as-is, no grant possible. Rotate via `SOURCE_CREDENTIAL_ENCRYPTION_KEY_PREVIOUS`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `SOURCE_OAUTH_<GOOGLE\|MICROSOFT\|DROPBOX>_CLIENT_ID` / `_CLIENT_SECRET` | unset    | The operator's app at each provider (redirect URI = `<public base>/v1/source-connections/oauth/callback`, or `SOURCE_OAUTH_REDIRECT_URL`). Unset = the provider is "not configured" in the catalogue. `_BASE_URL` is a dev/test override (with the private-egress opt-in) that points every URL of the provider at one fake origin.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `EVIDENCE_DERIVED_MAX_BYTES`                                             | 1 MiB    | Cap on what an adapter may read from a blob and on any single derived output (reject, never truncate).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `EVIDENCE_GROUNDING_STAMP`                                               | `0`      | Write-side: stamp `knowledge_fact.groundingStatus` (`grounded`/`ungrounded`) from the presence of observational source (episode ids / `evidence[]` / conversationId). Absent field = legacy row, never backfilled.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `EVIDENCE_FAIL_CLOSED_CAPTURE`                                           | `0`      | ingestMention REQUIRES the L0 episode write to succeed and stamps the episode id into every extracted fact — no extraction without a stored observation. Requires `EPISODE_SUBSTRATE_ENABLED`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `EVIDENCE_UNGROUNDED_EXCLUDE`                                            | `0`      | Consolidation gate: the promotion runner excludes `ungrounded` members from summary groups (legacy rows still promote).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `EVIDENCE_UNGROUNDED_SERVING_GATE`                                       | `0`      | Strict serving: a supported answer whose EVERY citation is `ungrounded` abstains with reason `ungrounded_evidence`; mixed/legacy support serves.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `EVIDENCE_FRAGMENT_CITATIONS`                                            | `0`      | Fragment-arm evidence citations: rendered media evidence carries `[evidence_fragment:...]` headers, the generator may cite fragments (rendered-set fenced), citations carry assetId + capability — how `FOVEA_EVIDENCE_CAPABILITY` passes for non-text.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `EVIDENCE_RAW_READ_ENABLED`                                              | `1`      | The raw-read gateway (`/v1/evidence/*` — see [api.md](api.md#evidence-raw-read-gateway)); set `0` = bare 404s. Streaming needs nothing configured; the signed-URL mint stays 503 until `EVIDENCE_SIGNED_URL_SECRET` is set (boot warns).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `EVIDENCE_SIGNED_URL_SECRET`                                             | unset    | HMAC secret for signed raw URLs; boot hard-errors when shorter than 32 chars while the gateway is on. No default on purpose.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `EVIDENCE_SIGNED_URL_TTL_SECONDS`                                        | `300`    | Signed-URL lifetime — deliberately short; expiry + the live-grant re-check at redeem are the only revocation levers.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `EVIDENCE_GRANTS_API_ENABLED`                                            | `1`      | The sharing surface (`/v1/evidence/*/grants` — see [api.md](api.md#evidence-sharing-surface)): grant, list and revoke the ownership rows (0122) the read side spends. Requires the substrate flag (boot warns on the pair); off = bare 404s raised in a guard, so not even a malformed body reveals the route.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `EVIDENCE_ORPHAN_BLOB_GC`                                                | `0`      | Orphan-blob GC, stage one: `POST /v1/admin/maintenance/evidence/orphan-blob-gc` exists and REPORTS blobs no `evidence_asset` row references (plus interrupted-write debris), deleting nothing. Off = a bare 404, no store walk, no query. Deliberately NOT gated on `EVIDENCE_SUBSTRATE_ENABLED` — a delete-side pass must stay usable after the writers are turned off.                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `EVIDENCE_ORPHAN_BLOB_GC_DELETE`                                         | `0`      | Stage two: actually unlink what stage one reports. Off = every run is a dry run, whatever the caller asks for. **Read a dry run before enabling this** — a wrong orphan sweep is unrecoverable.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `EVIDENCE_ORPHAN_BLOB_GC_SCHEDULED`                                      | `0`      | Run the sweep nightly at 04:35 UTC over the tenant roster (lease-guarded). The admin route works without it; this is the separate decision to let the pass run itself.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `EVIDENCE_ORPHAN_BLOB_GC_GRACE_HOURS`                                    | `24`     | A blob younger than this is never a candidate — the upload path stores bytes before their row exists, and a sweep that raced it would delete a live upload. Generous on purpose: waiting costs disk, being wrong costs evidence.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `EVIDENCE_ORPHAN_BLOB_GC_MAX_DELETIONS`                                  | `500`    | Per-tenant deletions in ONE run — the blast radius of a wrong answer. A capped run still REPORTS the whole backlog.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `EVIDENCE_ORPHAN_BLOB_GC_TIME_BUDGET_MS`                                 | `600000` | Wall-clock budget for one run; the roster stops starting new tenants once spent. Nothing is lost — an orphan is rediscovered by enumeration next run.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

**Grounding order:** stamp before you gate. Enable
`EVIDENCE_GROUNDING_STAMP` first and let writes accrue stamps; only
then consider `EVIDENCE_UNGROUNDED_EXCLUDE` / `_SERVING_GATE` (both
treat legacy unstamped rows leniently, but a gate enabled on a corpus
with zero stamps protects nothing). **Quarantine order:** enable
`EVIDENCE_QUARANTINE` before any external media ingest — while it is
off, external-origin registration is refused entirely. That is also why
`EVIDENCE_BLOB_UPLOAD_ENABLED` needs it: bytes arriving over HTTP are
external ingest by definition, so with the seam off every upload answers
503 (boot warns on the pair). Note the scan hook shipped today is the
ALLOW-ALL stub — it exercises the quarantined → scanning → clean
lifecycle but passes everything; install a real scanner before trusting
uploads from untrusted callers. **Sharing order:** the sharing surface
hands out the very grants the raw-read gateway spends, so turn
`EVIDENCE_GRANTS_API_ENABLED` on only once you are satisfied with who
holds `brain:write` — a caller who can already read an asset can hand it
to anyone, and revoking the LAST grant kills the asset for everyone
(minted signed URLs included, by design).

**Orphan-GC order: look, then delete.** The sweep is staged because its
failure mode is destroyed evidence, not a bad answer. Turn on
`EVIDENCE_ORPHAN_BLOB_GC` alone, run the route with the tenant you care
about, and read `orphans` / `bytesReclaimable` / `sampleOrphans` in the
response (the same numbers reach `brain_evidence_orphan_blobs_total`, so
`orphan` with a flat `deleted` is the "still looking" state). Only when
the sample is bytes you recognise as leaked should
`EVIDENCE_ORPHAN_BLOB_GC_DELETE` go on. A run can always be forced back
to report-only per call (`{"dryRun": true}`) or tightened
(`{"maxDeletions": 10}`) — the body can only make a run MORE
conservative; whether a byte may be destroyed at all is the flag's
decision. Note what the sweep will NOT collect, by design: a blob any row
still points at (any tenant, any row state — a quarantined row, a `gone`
tombstone whose blob delete failed), a blob younger than the grace
window, and a ref the 0114 hard-erasure outbox has already claimed (that
drainer owns it). What it DOES collect beyond orphaned blobs is
interrupted-write debris — the `.tmp-…` files a process killed between
write and rename leaves behind, which no ref can address.

### `TOOL_OBSERVATION*` — MCP tool-call observations (0111)

| Flag                              | Default | Purpose                                                                                                                                                                                  |
| --------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TOOL_OBSERVATIONS_ENABLED`       | `1`     | Per-request MCP builds apply the content-free observation wrapper (tool, digests, ok, durationMs); ingest accepts `toolObservationRef`; nightly prune runs. Denied calls record nothing. |
| `TOOL_OBSERVATION_CONTENT`        | `1`     | The ONE content-bearing column (`contentExcerpt`, sanitized, ≤512 chars) on top of the master flag. `0` = digest-only rows (the content-free contract).                                  |
| `TOOL_OBSERVATION_RETENTION_DAYS` | `30`    | Days raw observation rows are kept (03:41 UTC prune).                                                                                                                                    |

### `SCENES_*` — scene substrate + belief promotion (Brain v2)

Construction is shadow: these flags build the episodic/belief substrate
without touching serving. Serving FROM `semantic_belief` is its own
opt-in lane — see [`BELIEFS_*`](#beliefs_--belief-serving-lane-0126)
below (the beliefs READ API is also its own flag,
`BELIEFS_API_ENABLED`).

| Flag                            | Default | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SCENES_SEGMENTATION_ENABLED`   | `1`     | Master: scene composer + `POST /v1/admin/maintenance/scenes` (0106).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `SCENES_TOPIC_BOUNDARY`         | `1`     | Within-session topic split (one embedding batch per conversation — the surface's only paid step; no LLM anywhere).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `SCENES_TOPIC_MIN_COSINE`       | `0.55`  | Cosine floor for the topic split.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `SCENES_MAX_TURNS`              | `40`    | Force a scene boundary at this many turns.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `SCENES_LLM_ENRICHMENT`         | `1`     | ONE structured LLM call per scene (gist, memoryValue vector, stateDeltas); idempotent per enrichment-version composite.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `SCENES_FACT_BACKLINK`          | `1`     | Reconcile `source.memoryEpisodeIds` on facts to the live scene membership of the effective version (stale pointers removed on re-run) — facts become pointers into the episodic plane.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `SCENES_VERSION_FINGERPRINT`    | `1`     | Fingerprint the segmenter config into the version so a config change forks a NEW coexisting scene world instead of overwriting in place.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `SCENES_BELIEF_PROMOTION`       | `1`     | Belief promotion (Belief-A, 0120): fold ENRICHED scenes into `semantic_belief` supersede-chain revisions via `…/scenes/beliefs`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `SCENES_BELIEF_MIN_SCENES`      | `0`     | Corroboration floor: promote a (subject, field) only when the winning value spans at least this many DISTINCT conversations (0 = off).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `SCENES_VALUE_GATE_ENABLED`     | `0`     | Memory-value promotion gate — the first consumer of the 0106 value vector beyond `explicitness`. A scene promotes UNLESS `novelty` AND `contradiction` AND `stateChange` are all PRESENT and all below `SCENES_VALUE_GATE_MIN`. "Promote unless demonstrably noise", never "promote only if demonstrably valuable": an UNDEFINED dimension is an unknown, not a confident zero, so an unscored world (pack scenes, legacy rows, enrichment off) promotes exactly as with the gate off — and a scene with HIGH contradiction always promotes, since it is the one that changes the world model. Refusals land in `skippedLowValue` (run summary + API response) and one log line per scene.                                                                                                                                |
| `SCENES_VALUE_GATE_MIN`         | `0.05`  | Noise floor for the gate, in `[0,1]`. `0` makes the gate a no-op — turn the flag on at `0` first and watch `skippedLowValue` before choosing a floor. Ignored unless the gate is on.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `SCENES_BELIEF_LLM_SYNTHESIS`   | `1`     | ONE LLM call per belief create/revise to phrase the statement; any failure degrades to the deterministic template.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `SCENES_BELIEF_NEGATION_DELTAS` | `1`     | Fold state REMOVALS (sold / quit / ended): a stateDelta with empty `to` + non-empty `from` becomes a belief contribution with the sentinel value `none` (`priorValue` = the removed state). Both-ends-empty deltas stay dropped.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `SCENES_BELIEF_FIELD_FOLD`      | `1`     | Deterministic field-name folding: an enricher-re-coined field name folds onto an existing `(userId, subject)` field when its extra tokens are all generic modifiers; the EXISTING name wins; more than one match folds nothing and warns loudly. No embeddings, no LLM.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `SCENES_PACK_DELTA_PROMOTION`   | `0`     | Also promote the PACK-PROJECTION scene worlds (`pack:<packId>+<fp>`, written by BOTH 0110 projectors — the document scene-candidate writer and the capture-path mention producer — under `PACK_MEMORY_PROJECTIONS_ENABLED`). Their deltas carry `field` = `<packId>__<stateModel.field ?? stateModelId>`, so a document ingested — or a turn captured — for a tenant with an installed pack finally reaches the belief plane; the pack namespace keeps two packs that share a local attribute name in SEPARATE belief groups. Pack scenes have no `enrichmentVersion` (their deltas come from the pack's own reading, not the enricher), so that requirement is dropped for `pack:` worlds only. The `#387` single-user fence is unchanged — a TENANT-GLOBAL document's scenes carry no `userIds` and promote for no one. |

Order: master flag → compose → (`SCENES_LLM_ENRICHMENT` → enrich) →
(`SCENES_BELIEF_PROMOTION` → beliefs). Enrichment is a prerequisite for
promotion — the belief fold reads enriched fields only.

Exception: `SCENES_PACK_DELTA_PROMOTION` admits pack-projected scenes
WITHOUT enrichment (the pack indexer already read them). Two operator
notes for that lane: the pack world must exist first
(`PACK_MEMORY_PROJECTIONS_ENABLED` + an installed pack whose manifest
declares `memoryModel.stateModels`), and `SCENES_BELIEF_MIN_SCENES` is a
distinct-CONVERSATION floor — DOCUMENT scenes carry no conversation, so
any non-zero floor excludes document-projected beliefs entirely (a
capture-origin scene carries its turn's conversation and is unaffected).

### `BELIEFS_*` — belief serving lane (0126)

The first serving path over `semantic_belief`: an extra evidence lane in
`/v1/synthesize` alongside the fact lanes.

| Flag                               | Default | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BELIEFS_SERVING_LANE`             | `0`     | Serve beliefs in synthesize: BM25 over `semantic_belief.statement` (0126), top-3, rendered into the evidence set; the generator may cite them via `citedBeliefIds`, which resolve through the rendered-set fence into belief-arm `evidenceCitations` (`beliefId` + rendered excerpt). Fail-closed single-user scope: no `userId` → no query, `active` + visibility re-check per belief.                                                                                                                                     |
| `BELIEFS_LANE_DATE_DISAMBIGUATION` | `0`     | Render belief lines as `belief current since <day>` instead of `as of <day>` — a belief line's date is the belief REVISION's `validFrom`, not the event date. ONE render site, so generator, verifier, and fragment-zoom re-verify read identical lines. No-op without the serving lane.                                                                                                                                                                                                                                    |
| `BELIEFS_FACT_DAMPING`             | `0`     | Suffix (`(superseded by current belief: <field> = <value>)`) and stably demote fact lines that a lane-matched CURRENT belief contradicts — same (subject, field) key as the fact's (canonicalName, predicate) after trim/case normalization, different value; equal values and belief lines untouched. ONE computation feeds generator, verifier, and fragment-zoom re-verify; outcomes on `brain_belief_damping_total`. No-op without the serving lane's matched beliefs (boot validation warns on the inconsistent pair). |

### `FOVEA_*` — focus calibration + serving integrity

| Flag                                            | Default | Purpose                                                                                                                                                                            |
| ----------------------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FOVEA_FOCUS_CAPTURE`                           | `1`     | Capture the per-query focus signal at the synthesize verdict point + the admin fit/measure surface. Serving-neutral — the prerequisite for every adaptive flag below.              |
| `FOVEA_ADAPTIVE_L3` (+`_THRESHOLD`, `0.5`)      | `0`     | L3 escalation trigger + session count adapt to the calibrated focus confidence (needs a fitted per-class model; without one, byte-identical to static).                            |
| `FOVEA_ADAPTIVE_ABSTAIN` (+`_THRESHOLD`, `0.5`) | `0`     | Pre-generation coverage abstention adapts to the calibrated PRE-ANSWER confidence (only where `RETRIEVAL_ABSTENTION_CALIBRATION=coverage`).                                        |
| `FOVEA_LENS_SUPPRESS` (+`_MIN_COSINE`, `0.5`)   | `0`     | Subtractive per-class lane suppression before retrieval (never adds, never reorders; needs a fitted model).                                                                        |
| `FOVEA_PLAUSIBILITY_CHECK`                      | `0`     | ONE extra LLM judge over CITED premises after a supported verdict; implausible → abstain. Adds one paid call per supported answer.                                                 |
| `FOVEA_REQUIRE_CITATIONS`                       | `1`     | A supported answer with ZERO citations becomes low_coverage/abstain. Live-behavior change — validate before enabling.                                                              |
| `FOVEA_L3_EPISODE_CITATIONS`                    | `1`     | L3 transcript renders per-turn `[episode:...]` headers; transcript-grounded claims come back as span-verified `evidenceCitations`.                                                 |
| `FOVEA_EVIDENCE_CAPABILITY`                     | `1`     | Verdict gate (0113): a supported answer citing a predicate that REQUIRES non-text evidence abstains with `evidence_capability_unmet` unless matching-capability evidence is cited. |
| `FOVEA_ATTENTION_HINTS`                         | `1`     | Pack attention hints as an ordering-only L3 anchor boost.                                                                                                                          |

### `PRIVACY_*` — user-scope security fences (0117)

| Flag                          | Default    | Purpose                                                                                                                                                                                                                                     |
| ----------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PRIVACY_SEGMENT_USER_FENCE`  | `1` (code) | Per-member fence for verbatim windows: a user-scoped caller is admitted to a mixed-user (`userId=NONE`) window only when its persisted `userIds` set is empty or CONTAINS the caller. **Fail-closed on pre-0117 rows (`userIds IS NONE`).** |
| `PRIVACY_COMPOSER_USER_SCOPE` | `1` (code) | Write-time composers stamp single-user-derived summary rows with that userId (≥2 users → proposal dropped); off = single-user content keeps folding into tenant-global rows.                                                                |

**Privacy fence order (existing deployments): migrate → backfill →
enable.** Run migrations through 0117, then
`POST /v1/admin/maintenance/segments/backfill-user-ids` once per
tenant, THEN flip `PRIVACY_SEGMENT_USER_FENCE` — the fence hides
un-backfilled legacy windows from user-scoped callers. Scenes need no
backfill — re-run the scene composer. For the composer rule there is no
backfill either: re-run the composers after enabling to rebuild the
derived set under the rule. `.env.example` ships BOTH fences `=1` on
purpose (default-off in code is for byte-identity only; they will
default on in a future release). While the segment fence is off and any
segment-serving mode is on, cross-user verbatim disclosure is possible.

### `OUTCOME_*` — outcome + decision telemetry (0107 / 0119)

| Flag                              | Default | Purpose                                                                                                                                                                                                           |
| --------------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OUTCOME_TELEMETRY_ENABLED`       | `1`     | Writers append `memory_outcome` events + fold the `memory_outcome_stat` rollup; nightly raw-log prune. Feeds the verified-use activation of ranking (`RETRIEVAL_VERIFIED_USE_*`, search/internals/activation.ts). |
| `OUTCOME_RETRIEVED_EVENTS`        | `1`     | Extra gate on the high-volume `retrieved` stream (one event per surfaced fact per search).                                                                                                                        |
| `OUTCOME_EVENT_RETENTION_DAYS`    | `30`    | Raw event log retention (the stat rollup is never pruned).                                                                                                                                                        |
| `OUTCOME_DECISION_CAPTURE`        | `1`     | Content-free `memory_decision` rows at the abstain gate + L3 trigger (0119); independent master, not coupled to `OUTCOME_TELEMETRY_ENABLED`.                                                                      |
| `OUTCOME_DECISION_RETENTION_DAYS` | `30`    | Decision-row retention (03:41 UTC prune, gated on the capture flag).                                                                                                                                              |

Related read-surface flags documented in [api.md](api.md):
`FACTS_API_ENABLED` (fact read + provenance, also registers the MCP
`get_fact` / `get_fact_provenance` tools), `BELIEFS_API_ENABLED`
(belief read API), `PROVENANCE_RECURSIVE_CLOSURE` /
`PROVENANCE_SUPPORT_GRAPH_READ` (provenance response extensions).

## Job queue (Phase J/K) — env vars

The queue is on by default. Every var has a safe default; tune below.

| Var                            | Default   | Notes                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------ | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `JOBS_QUEUE_MODE`              | `enqueue` | `enqueue` (queue mode) or `inline` (legacy guarded inline path — kill switch). Set + restart to roll back queue mode without a redeploy.                                                                                                                                                                                                                                                       |
| `WORKER_LOOP_ENABLED`          | `1`       | Master switch for the per-pod worker loop. Set `0` to disable claim/dispatch entirely (cron still enqueues; rows stay pending).                                                                                                                                                                                                                                                                |
| `WORKER_LOOP_POLL_MS`          | `1000`    | Inter-cycle sleep between claim attempts. Tighter → faster pickup, more Surreal load.                                                                                                                                                                                                                                                                                                          |
| `WORKER_LOOP_EMPTY_BACKOFF_MS` | `5000`    | Sleep when the queue is empty across every known tenant. Prevents idle pods from hammering Surreal.                                                                                                                                                                                                                                                                                            |
| `WORKER_LOOP_LEASE_RENEW_MS`   | `30000`   | How often `worker_loop` leader lease is re-acquired. Lease ttl is 3× this — a crashed leader's lease expires in ~90s.                                                                                                                                                                                                                                                                          |
| `LEASE_MANAGER_ENABLED`        | `1`       | Master switch for the housekeeping cron (zombie reaper every 10s + stale-lease janitor every 60s).                                                                                                                                                                                                                                                                                             |
| `JOB_RUN_MAX_ATTEMPTS`         | `3`       | After this many failures the row goes terminal-fail instead of requeueing.                                                                                                                                                                                                                                                                                                                     |
| `JOB_RUN_BACKOFF_BASE_MS`      | `30000`   | Exponential-backoff base for failed/zombie-reaped jobs. Cap is 1h regardless of base × `2^(attempts-1)`.                                                                                                                                                                                                                                                                                       |
| `JOB_WORKER_POOL_SIZE`         | `2`       | `node:worker_threads` pool size: `cpuBound: true` job handlers, community label propagation and search `tokenBudget` shaping. `0` disables the pool and runs them in-thread. Not pinned in prod: `PROCESS_ROLE=api` sets `1`, the worker keeps `2`.                                                                                                                                            |
| `JOB_RUN_PERSIST`              | `1`       | Set `0` only in unit tests to disable job_run persistence entirely. Never in prod.                                                                                                                                                                                                                                                                                                             |
| `WORKER_LOOP_MAX_CONCURRENT`   | `1`       | In-flight dispatch bound per job type on this pod. Override per type with `WORKER_LOOP_MAX_CONCURRENT_<JOBTYPE>` (job type upper-cased, e.g. `WORKER_LOOP_MAX_CONCURRENT_DREAMS=2`, `WORKER_LOOP_MAX_CONCURRENT_INDEX_DOCUMENT=2`). `WORKER_LOOP_TENANT_MAX_CONCURRENT` (default 1) bounds per-tenant fan-out; `WORKER_LOOP_GLOBAL_MAX_CONCURRENT` (default 0 = unbounded) caps the pod total. |
| `PROCESS_ROLE`                 | `all`     | One-env role split: `all` / `api` / `worker` / `models` (the [model host](#the-model-host)). Maps to the flag bundle described in [Splitting API and worker roles](#splitting-api-and-worker-roles). Explicitly-set flags always win over the role defaults.                                                                                                                                   |
| `MODEL_SERVICE_URL`            | unset     | Base URL of the [model host](#the-model-host) on the internal network. Set ⇒ this process loads no local ONNX model and calls the host; unset ⇒ in-process models, unchanged. Refused on `PROCESS_ROLE=models`; env-only.                                                                                                                                                                      |
| `MODEL_SERVICE_TOKEN`          | unset     | Shared secret for the model host's `/internal/*` routes: required by the host and sent by api/worker when set. Env-only.                                                                                                                                                                                                                                                                       |
| `MODEL_IDLE_UNLOAD_MS_<KIND>`  | see notes | Model host only. Ms without a call before the host ends that model's process: `EMBED` 1800000, `NLI`, `NER`, `RERANK` 600000; `0` = never. See [Load on demand](#the-model-host).                                                                                                                                                                                                              |

## Evidence blob storage (`fs` vs `s3`)

Evidence bytes never live in the DB — an `evidence_asset` row points at
its blob through a `storageRef` (`<scheme>://<companyId>/<byteHash>`),
and `EVIDENCE_STORAGE_SCHEME` picks which store NEW uploads land in:
`fs` (the default) writes `<EVIDENCE_FS_ROOT>/<companyId>/<hash[0..1]>/<hash>`
on the local disk of the process that took the upload, which is correct
only for a SINGLE replica or a volume every replica mounts — with
per-pod roots a blob uploaded through one pod is a bare 404 on every
other, and the leader-elected orphan sweep only ever sees the leader's
disk. Choose `s3` for anything else (more than one replica, an autoscaled
or rolling deployment, or a pod whose disk is ephemeral): it needs
`EVIDENCE_S3_BUCKET` (which is what REGISTERS the adapter at boot, so a
deployment that never mentions S3 has nothing that could throw), plus
`EVIDENCE_S3_ENDPOINT` for a non-AWS store, `EVIDENCE_S3_REGION`
(default `us-east-1`), an optional `EVIDENCE_S3_PREFIX` key namespace so
one bucket can host several environments,
`EVIDENCE_S3_ACCESS_KEY_ID` + `EVIDENCE_S3_SECRET_ACCESS_KEY` together
(or neither, for the instance role / SDK credential chain), and
`EVIDENCE_S3_FORCE_PATH_STYLE=1` for MinIO-class hosts. Object key is
`<prefix>/<companyId>/<byteHash>`; bucket, prefix and endpoint are NOT
part of the ref, so relocating the store is configuration and never a
row rewrite — but rows written under an old prefix are unreachable until
it is restored. Reads resolve by each row's own `storageRef` scheme, so a
store switched `fs`→`s3` keeps serving its existing `fs://` rows and only
new uploads move; nothing migrates the old bytes for you. The orphan-blob
GC lists THROUGH the adapter (`ListObjectsV2` under the tenant prefix,
plus abandoned multipart uploads), so with `s3` the leader sweeps the
shared bucket instead of one pod's disk — the same per-tenant fence, cap
and grace window apply. `/ready` and the `evidence_store` capability
probe run a live `HeadBucket` while `s3` is selected (`fs` reports
`disabled` — local disk has nothing remote to ask), and boot refuses
`s3` without a bucket, a malformed bucket name or endpoint, and half a
credential pair.

## Splitting API and worker roles

By default one Node process does everything: HTTP API, crons, the
job_run queue loop, and the `worker_threads` pool. `PROCESS_ROLE`
bundles the existing split machinery (worker-loop kill switch, leader
leases, dedupKey-idempotent cron enqueues) behind a single env so you
can run one HTTP-only pod and one jobs pod against the same SurrealDB.

### Role semantics

Applied at boot, **before** Nest module init, and only for flags you
did NOT set explicitly — an explicit env always wins over the role
default. Each applied (or skipped-because-explicit) default is logged
under the `ProcessRole` context.

| Role            | Flag defaults applied                             | Meaning                                                                                                                                                                                                                                        |
| --------------- | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `all` (default) | none                                              | Byte-identical single-process behavior.                                                                                                                                                                                                        |
| `api`           | `WORKER_LOOP_ENABLED=0`, `JOB_WORKER_POOL_SIZE=1` | Serves HTTP; never claims/dispatches queued jobs. Keeps one `worker_threads` slot: search output shaping (`tokenBudget` counting) runs on the pool from the request path.                                                                      |
| `worker`        | none                                              | Runs the queue loop, the crons and the pool on their defaults. Keeps the HTTP server up (healthcheck, readiness gate, `/metrics`) but nothing routes traffic to it. Keeps the NLI model: extraction grounds open-vocabulary values through it. |
| `models`        | none (boots no job loop)                          | The [model host](#the-model-host): boots `ModelHostModule` instead of `AppModule` — the four local ONNX models and their internal routes, no job loop, crons, tenant database or public routes.                                                |

**`JOBS_QUEUE_MODE=enqueue` is required** (it is the default) on
`api` and `worker`: `PROCESS_ROLE=api|worker` combined with `JOBS_QUEUE_MODE=inline` fails
boot-time validation — inline mode executes compaction/dreams/refit
inside whatever process fired the cron, which defeats the split.

### What still runs on an api-role pod

`@Cron` registrations are not gated by `WORKER_LOOP_ENABLED`, so the
api pod still fires them — by design, all of them are either
enqueue-only or lease-arbitrated:

- **Enqueue-only nightly crons** (compaction 03:17, calibration/source-
  trust refit 03:42/03:51, candidate sweeper 03:45, dreams 04:00): in queue
  mode they only insert `job_run` rows with date-keyed dedupKeys; the
  rows sit pending until the worker pod's loop claims them. Double
  firing across pods collapses on the UNIQUE(jobType, dedupKey) index.
- **Memory-quality gauge cron (03:35)**: computes per-pod Prometheus
  gauges locally on every pod — intentionally lease-less.
- **Changefeed consumer (every minute, off by default)** and the
  **lease-manager janitor (10s/60s)**: gated by leader leases, so ONE
  pod runs them — and that can be the api pod if it wins the lease.
  Both are light (IO-bound drain / zombie-reap writes). To pin them to
  the worker, set `AUDIT_CHANGEFEED_ENABLED=0` /
  `LEASE_MANAGER_ENABLED=0` explicitly on the api pod.

The worker pod runs everything: queue loop (it should win the
`worker_loop` lease since the api pod no longer competes), all crons,
and the cpuBound `worker_threads` pool.

Evidence processing follows the queue as well. In queue mode an evidence
blob upload with a `packId` does not run the processor broker in the api
pod that took the bytes. It enqueues an `evidence_dispatch` job (no
dedupKey: each upload dispatches once, and the keyed processing runs
underneath make a repeat idempotent). The worker pod claims that job, and
the PDF text adapter decodes in its own dedicated `worker_threads` thread,
and the speech-recognition adapter in its own child process. Neither is
part of the pool. The decode deadline (30 s for a PDF parse; 2 min plus 4×
the duration for a recording) terminates the thread or kills the process,
which a timer on the main thread could not do. Whisper runs in a process
because onnxruntime-node cannot load again in a process whose loading
thread was terminated (the [model host](#the-model-host) failure of
04.12.2026). Its samples reach the process through a private temp file,
which is removed when the call settles. `JOBS_QUEUE_MODE=inline` keeps the old
in-process fire-and-forget dispatch. After a rollback to a release that
predates `evidence_dispatch`, its rows stay pending, neither failed nor
lost. A release that knows the type runs them, and
`POST /v1/admin/maintenance/evidence/dispatch` reaches the same assets
idempotently.

### Production

Production runs the split. `deploy-brain.yml` writes three services into the
generated compose, all on the same digest:

| Service                      | Role (role file)                                                                               | Replicas                            | Memory limit / reservation |
| ---------------------------- | ---------------------------------------------------------------------------------------------- | ----------------------------------- | -------------------------- |
| `inite-brain-service`        | `api` (`role-api.env`), behind Traefik                                                         | `BRAIN_REPLICAS`                    | 1g / 384m                  |
| `inite-brain-service-worker` | `worker` (`role-worker.env`), no edge route, `cpu_shares: 512` so requests win contended cores | `BRAIN_WORKER_REPLICAS` (default 1) | 1280m / 512m               |
| `inite-brain-service-models` | `models` (`role-models.env`), no edge route                                                    | 1 with workers, else 0              | 5g / 3g                    |

The api and worker role files carry `MODEL_SERVICE_URL` and
`MODEL_SERVICE_TOKEN`, so neither process loads a model. The token is
generated once per host and kept in the deploy directory
(`.model-service-token`), so it stays the same across deploys and
rollbacks. The api (and, through the compose anchor, the worker) starts
after the model host is healthy. The deploy's replica count, image
identity check, `/health` and `/ready` gates and rollback cover all three
services. The model host's `/ready` is green once its embedder has loaded
(NLI, NER and the reranker are reported, not gated). After the readiness
gate, `memory_report` prints each container's usage against its limit.

The budget comes from the host and from one measurement. The host has
4 vCPU and 16 GB, shared with SurrealDB and other projects, and on
2026-11-29 it had 3.9 GB available while the old 4g api ran. The three
limits together (6.25g) stay below the 4g + 4g that api and worker were
given before:

- **Model host (5g).** This is measured, not estimated. On the 2.14.0
  rollout (2026-11-30) the warm host sat at 3.77 GiB of a 4g limit with
  `memory.peak` at the limit before any traffic; api and worker measured
  226 / 235 MiB warm. Earlier, on 2026-11-29, a
  process warming these same four models was OOM-killed at 3g every ~35 s
  before `/ready`; its log ends right after the cross-encoder warmed, with
  BGE-M3 still loading. The api warming the same four became ready under
  4g. The ~1.3 GB of int8 weights on disk badly underestimate one ORT
  session arena per worker_thread. `test/deploy-model-host-truth.unit-spec.ts`
  pins the limit at 4g or more.
- **api (1g) and worker (1280m).** Node only. The worker also runs the
  per-job speech/PDF decode thread.

Tune any of these from `memory_report` after a deploy, never from
weight-size arithmetic. It prints, per container, the usage and percentage
of the limit, the cgroup's peak since start (the warmup high-water mark),
and the restart and OOM-kill counts.

`BRAIN_WORKER_REPLICAS=0` is the escape hatch. There is then no model host,
the HTTP replicas go back to `PROCESS_ROLE=all` with their own models, and
the in-process budget (4g / 1536m) applies. A deploy or rollback onto a
release from before the model host gets the same treatment. The deploy
asks the image whether it knows `PROCESS_ROLE=models`. If it does not, the
deploy drops the URL from the role files, drops the dependency, restores
the in-process budget and scales the host to 0 (`match_models_topology`
in the generated `deploy-lib.sh`). A `restart` runs the same check against
the pinned image.

**Rollout order when the topology changes** (`stage_topology_change`).
Two full sets of models must never load side by side on the shared host:

1. **Entering the model host** (the first rollout, or coming back from
   in-process models). The old worker holds its own copy of every model,
   so it stops first. The host then starts and warms while the old api,
   which also holds its own copy, keeps serving. Only after the host is
   ready does the final `up` replace the api and start the worker. Jobs
   pause for the host's warmup.
2. **Leaving it** (a rollback onto a release from before the model host).
   The host and the worker stop first. The in-process api then starts and
   warms alone, and the worker, which loads its own copy too, comes back
   in the final `up` once the api is ready. Until the old api is replaced
   it stays in rotation without vectors, because its `/ready` does not
   gate on the host.

A deploy that keeps the same topology stages nothing.

Role-sensitive values (`PROCESS_ROLE`, `MODEL_SERVICE_URL`,
`MODEL_SERVICE_TOKEN`, `JOB_WORKER_POOL_SIZE`, `WORKER_LOOP_ENABLED`) are
never pinned in the shared `environment:` block, because it beats
`env_file` and would override the role.

### Compose recipe

`docker-compose.yml` ships an opt-in `brain-worker` service under the
`split` profile. Uncomment `PROCESS_ROLE=api` on the `brain` service,
then:

```bash
docker compose --profile split up -d
```

Default `docker compose up` is unchanged — the profile keeps the
worker service out of the single-process deployment.

### Memory notes

- A second pod is a second full Node + Nest RSS (~200-300MB baseline
  before models) plus its own SurrealDB connection pool
  (`SURREALDB_POOL_SIZE` per pod). Budget both against the host.
- With `MODEL_SERVICE_URL` set, api and worker load no model at all; the
  [model host](#the-model-host) holds the only copy of each. The rest of
  this note is for processes that load their own.
- Every local ONNX model runs in its own process with its own ORT
  session and warms at BOOT (not on first use), so each one a role loads
  but never calls is resident memory for nothing. The role decides
  (`roleWarmsAtBoot` in `src/common/process-role.ts`):

  | Model (int8)                                 | api  | worker | Why                                                                           |
  | -------------------------------------------- | ---- | ------ | ----------------------------------------------------------------------------- |
  | BGE-M3 embedder (`EMBEDDER_PROVIDER=bge-m3`) | warm | warm   | query embeds and inline fact writes; every job write                          |
  | NLI (`CHAT_ROUTE_NLI_ENABLED`)               | warm | warm   | claim check, MCP focus view, chat routing; extraction grounding               |
  | Local cross-encoder (no Cohere key)          | warm | cold   | search / synthesize / MCP relevance only; no job reranks                      |
  | Local NER (`EXTRACTOR_LOCAL_NER_ENABLED`)    | cold | warm   | extraction is queued; a rare inline `ingest/document mode=sync` lazy-loads it |

  A cold model still loads on first use if a caller needs it. On
  2026-11-29 both roles warmed all four and the worker crash-looped on
  its memory limit while loading a reranker no job calls.

### The model host

`PROCESS_ROLE=models` is a third process on the same image that loads the
local ONNX models **once per host** and serves them over internal HTTP;
api and worker set `MODEL_SERVICE_URL=http://<host>:<port>` and load
**none** — no local fallback copy, because a fallback copy is exactly the
memory the split gives back. Unset, every process loads its own models as
before (and `roleWarmsAtBoot` below still applies).

Why: each model runs in its own process with its own ORT session,
so every process that loads it pays for it. On 2026-11-29 the api/worker
split made two processes each warm all four, and the worker crash-looped
on its memory limit before `/ready`.

| Route                   | What                                                                                                                                                                                                                                                                                                                                                                                          |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /health`           | Liveness (the container healthcheck).                                                                                                                                                                                                                                                                                                                                                         |
| `GET /metrics`          | Process metrics (`brain_` RSS, event-loop lag, GC), scraped with `role=models`.                                                                                                                                                                                                                                                                                                               |
| `GET /ready`            | 200 when the **embedder** can serve: warm, or cold after it has loaded once since boot (or the deploy serves no embeddings); else 503. NLI, NER and rerank degrade instead of failing the gate. The body is the per-model report either way (`enabled`, `ready` = warm, `state`, `loading`, `loadedOnce`, `idleUnloadMs`, `model`, embed `spaceId`/`dim`, `inFlight`, `queued`, `lastError`). |
| `POST /internal/embed`  | OpenAI-compatible `{model, input[]}` → vectors. A `model` other than the host's own is refused (400).                                                                                                                                                                                                                                                                                         |
| `POST /internal/nli`    | `{op: 'classify', text, labels, hypothesisTemplate}` (zero-shot intent) or `{op: 'entail', premise, hypotheses}`.                                                                                                                                                                                                                                                                             |
| `POST /internal/ner`    | `{text}` → entity spans above `EXTRACTOR_LOCAL_NER_MIN_SCORE`.                                                                                                                                                                                                                                                                                                                                |
| `POST /internal/rerank` | `{query, documents}` → raw cross-encoder logits (null where the deadline left a document unscored).                                                                                                                                                                                                                                                                                           |

Each model keeps its in-process switch on the host (`EMBEDDER_PROVIDER=bge-m3`,
`CHAT_ROUTE_NLI_ENABLED`, `EXTRACTOR_LOCAL_NER_ENABLED`, no `COHERE_API_KEY`
for the local reranker); the host warms exactly what its configuration
enables. The host keeps no caches of its own: the caller's caches stay
where the forget path's eviction reaches them.

**Bounds and priority.** Every request carries a budget (`budgetMs`;
embed 30 s), and time spent waiting for a slot counts against it. A
request that expired while it waited never reaches the model (504). Each
model runs at most `BGE_M3_CONCURRENCY` (embed) or 2 (NLI, NER and
rerank, one process each) requests at once.

Calls carry a priority in `x-model-priority`: `request` from the api (and
`all`), `background` from the worker. Request calls are always served
first. Background calls hold at most half of a model's slots, so a night
of bulk embeds cannot starve a search's query embed or rerank. Each
priority has at most 64 waiting; past that the host answers 429 at once. A
request caller then degrades, and a background caller waits and retries
(100 ms doubling to 2 s) inside its own deadline.

Parallel single embeds from one caller coalesce into one request. Batches
are split by bytes as well as count, under the host's explicit 8 MB body
limit, so a large `embedMany` never fails whole with a 413.

**Load on demand.** The host does not keep its models resident. The
first rollout measured it warm at 3.77 GiB of its 4g limit, with
`memory.peak` at the limit, while traffic was mostly idle. ORT arenas never
shrink while a session lives, so the host gives the memory back the only
way it can: it ends the model's process after the model has gone
`MODEL_IDLE_UNLOAD_MS_<KIND>` without a call, and the next call loads it
again.

Each model runs in a child process of its own (`spawnModelProcess`,
`src/ai/model-process.ts`), not a worker_thread. onnxruntime-node 1.14
registers its native binding once per process: after the thread that
loaded it had ended, every later load in that process failed with
"Module did not self-register". From #1022 until 04.12.2026 the first idle
unload on the host was therefore the last load that worked: the embedder
fell back to OpenAI and the write guard refused every fact for 35 h. A
process gives its whole address space back when it ends, and the next
fork loads the binding clean. `test/model-process-reload.unit-spec.ts`
loads, kills and reloads a real ORT session that way. Each model process
costs a Node baseline (~40-60 MB) on top of what its thread cost. Memory is now mostly idle-sized. A quiet host holds Node and
whichever models were called recently.

| Variable                      | Default            | Model                                   |
| ----------------------------- | ------------------ | --------------------------------------- |
| `MODEL_IDLE_UNLOAD_MS_EMBED`  | `1800000` (30 min) | BGE-M3. Every write and query needs it. |
| `MODEL_IDLE_UNLOAD_MS_NLI`    | `600000` (10 min)  | NLI (intent, entailment).               |
| `MODEL_IDLE_UNLOAD_MS_NER`    | `600000` (10 min)  | Local NER.                              |
| `MODEL_IDLE_UNLOAD_MS_RERANK` | `600000` (10 min)  | Local cross-encoder.                    |

`0` means never unload, and so does a value too large for a timer
(above 2147483647 ms, about 24.8 days). Only the host reads these. A process with
in-process models (`all`, or api/worker without `MODEL_SERVICE_URL`) never
unloads anything.

Each enabled model is in one of three states, reported on `/ready` and
in `brain_model_host_model_state{model,state}`:

- **`warm`**: loaded, and the next call runs it.
- **`cold`**: not loaded and loadable. It was never loaded, was unloaded
  after idling, or its process died. A call starts the load.
- **`failed`**: the last load attempt failed. The state stays latched until
  a load succeeds. The host retries at most every 30 s, and the model's own
  backoff still decides whether a retry loads anything. A retry the
  model's backoff refused counts as `loads_total{result="skipped"}`, not
  `failed`.

Every enabled model loads once at boot. The embedder's boot load is the
deploy gate: `/ready` stays 503 until it has loaded once, so a fresh deploy
proves the embedder can load. After that, an unloaded embedder keeps
`/ready` green, and the worker's claim gate open. Idle unloading starts
after the first load.

A call on a cold model starts its load. Concurrent calls share one load,
so a burst on a cold model never starts a load storm. At most 64 calls
wait on one load; past that the host answers 429 at once. What the caller
does while the model loads depends on the path:

| Path                                                                                                                                     | Cold model                                                                                                                                                                                                                                          |
| ---------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Worker (`background`): every model                                                                                                       | Waits for the load within its deadline. Embeds and NER wait up to 60 s (embeds inside a 90 s client deadline), so a cold start never fails a job, and extraction never persists facts without their NER entities because NER was loading.           |
| api query embed (search vector leg, MCP reads)                                                                                           | Waits up to ~2 s, then degrades: hybrid search answers lexical-only with `degraded: ["vector_leg"]`. All query embeds of one cold spell share that one ~2 s window.                                                                                 |
| api write embed (`/v1/ingest/fact`, link, MCP `record_fact`)                                                                             | Waits up to 20 s for the load, inside a 50 s client deadline. A write has no degraded answer. It answers 503 (retry), as before, only if the load fails or outlasts the wait.                                                                       |
| api write-deciding embed (entity name scan, predicate canonicalization, the slot gate, extraction's predicate ranking, document routing) | The write lane too. A degraded answer here is durable damage (a duplicate entity, a near-duplicate predicate), so these wait like a write (`embed(text, 'write')`).                                                                                 |
| api rerank / NLI / NER                                                                                                                   | Degrade at once (fusion order, punctuation / `undefined`, `[]`). The call that found the model cold started its load. The degrade is logged once per model per 5 min, not per call.                                                                 |
| Capability probe (every 60 s per pod)                                                                                                    | Not a use (`x-model-probe: 1`): it never pushes back the idle clock and never loads a cold model. An idle embedder that has loaded before reads `serving` ("model host embedder idle"). Failed, unreachable or another space still fails the probe. |

The cold wait travels as `x-model-cold-wait-ms`. A call without it waits
for nothing if it is `request` traffic, and within its whole budget if it
is `background`.

The cost is the cold start: the first call after an idle spell pays one
model load from the local model cache. It has not been measured in
production yet; `brain_model_host_cold_start_seconds{model}` measures it, and
`brain_model_host_loads_total{model,result}` and
`brain_model_host_unloads_total{model}` count the cycle. State changes are
logged, by model name only and never with content. If a path's cold start
hurts more than its memory, raise that model's idle time or set it to `0`.

**Memory return (to be verified on prod).** The image is glibc
(`node:24-slim`), and glibc keeps one malloc arena per thread that ever
allocated. Memory freed when a model's thread ends can stay in those
arenas instead of going back to the OS, so the models service runs with
`MALLOC_ARENA_MAX=2` (written to `role-models.env` only; api and worker
keep the default). Whether an unload/reload cycle actually returns memory
has not been measured yet. Check it with `memory_report`'s `anon=` line
(cgroup anonymous memory, without the page cache of the model files) and
`brain_process_resident_memory_bytes{role="models"}` before and after an
idle spell.

**Mixed versions.** api, worker and models run the same image digest in
one deploy (one compose, one image identity check), and a rollback
re-pins all three. The only mixed window is inside a rollout, between the
host's recreate and the api/worker's. A new host boots warm and nothing
unloads for at least its idle time, so an old client (which knows only
`ready`) sees warm models throughout. A new client on an old host falls
back to `ready` because the lifecycle fields are absent. An old host
ignores the new headers.

**Failure semantics are the callers' own, unchanged** (a cold model
is a load in progress, see the table above):

| Caller                   | Host failed / unreachable / error / deadline                                   |
| ------------------------ | ------------------------------------------------------------------------------ |
| Embedder                 | not ready → 503 on the request path, writes refused (as during a local warmup) |
| Cross-encoder rerank     | identity (fusion) order, no relevance                                          |
| Local NER                | `[]` — the extractor stays LLM-only for NER                                    |
| NLI (intent, entailment) | punctuation intent; `undefined` labels (facts kept, quote not trusted)         |

**Readiness, and where a dead host shows up.** With `MODEL_SERVICE_URL`
set, api/worker `/ready` does **not** gate on the host. It stays db +
scoped pool + evidence store, and the embedder is reported, not required
(`checks.embedder: "model host unavailable"`,
`detail.embedderServedByModelHost`). A down host must degrade the replicas,
with no vectors and hybrid search falling back to lexical. It must not
pull every api replica out of Traefik, which would be a total outage for
traffic that needs no model.

The host's state is in `brain_model_host_ready{model}`: 1 when usable
(warm, or cold and loadable), 0 when enabled but failed or unreachable.
An idle-unloaded model is not an outage, so it does not read 0. It is
exported by each caller and by the host itself, and it is what alerts. The deploy still
gates on the host's own `/ready`, so a release cannot go green with a dead
host.

`embedderReady` itself is true only while the host is reachable, its
embedder is warm or cold after a first load (not booting, not `failed`), and it is in
**this process's** embedding space. The client re-reads the host's `/ready` every 2 s while it is not ready and
every 10 s once it is, and drops to not-ready at once on a network
failure.

The worker's job loop holds every claim until the remote embedder is
ready, through a claim gate the embedder registers with
`WorkerLoopService`. A worker that boots before the host is warm waits
instead of failing its write jobs. The gate opens on a cold embedder
that has loaded once (the host's own readiness predicate). The first
job's embed loads it and waits for it, so the gate cannot deadlock on an
embedder the host has unloaded. A host still booting (cold, never loaded),
`failed`, or unreachable keeps it shut. A single-process deployment with local
models keeps today's semantics: `/ready` waits for the local embedder.

**Embedding-space safety.** The host reports its embedder's canonical
space id; a client whose configured space differs (a host started with
another `EMBEDDER_PROVIDER`) refuses it — not ready, 503, nothing sent —
and the host refuses an embed request naming another model. Every vector
is width-checked on arrival, and the write guard still runs on both
sides. A misconfigured host cannot put vectors from another space beside
a tenant's rows.

**Network and credential.** The host has no edge route. Its model routes
take memory content, so with `MODEL_SERVICE_TOKEN` set (the same value on
the host and on api/worker) a request without `Authorization: Bearer
<token>` gets 401. A caller that is refused treats the host as unusable:
readiness drops and the callers degrade, so a token mismatch is loud
rather than half-working. `/health`, `/ready` and `/metrics` carry no
content and stay open for the healthcheck, the readiness gate and the
scraper. Unset, the routes are open; that is only for a private network.
Request bodies are memory content, and neither side logs them.

### When to actually split

Stay single-process until at least one of these holds:

- **≥4 CPUs** available — below that the two pods just contend.
- **p95 event-loop lag** on the API during the nightly cron window
  (03:00-05:00 UTC) — the queue work is starving request latency.
- **HA / ≥2 pods**: you are scaling the API horizontally anyway; give
  every API pod `PROCESS_ROLE=api` and run exactly one (or a few —
  leases arbitrate) `PROCESS_ROLE=worker` pod.

## Running more than one replica

N identical replicas behind a plain load balancer — no sticky sessions —
against one SurrealDB. Anything two replicas must agree on lives in the
database; what stays in a process is listed below with the staleness an
operator can expect.

### Shared through the database

| State                                   | Where                                              | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| --------------------------------------- | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Leader leases                           | `leader_lease` (system DB)                         | Crons, boot hooks and the worker loop are lease-arbitrated; ownership identity is `hostname#pid`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Job queue                               | `job_run` (per-tenant DB)                          | Claim / lease / heartbeat / cancel are all persisted. `updatedAt` (0140) is a `VALUE time::now()` column, so the database stamps it on every write whichever process performs it.                                                                                                                                                                                                                                                                                                                                                                                                 |
| Admin job + trace streams               | `job_run`, `debug_trace`                           | `/v1/admin/jobs/stream` and `/v1/admin/traces/stream` merge this replica's in-process events with a 1.5 s poll of the table, so a job running on the worker replica shows up on whichever replica the admin connected to. Traces cross replicas only with `DEBUG_TRACE_PERSIST=1`; without it the stream is what this replica served. Each stream's cursor is anchored at the instant the client subscribed, not at the instant the first poll got through, so a transition written while the replica is paying a cold tenant's schema bootstrap is replayed rather than skipped. |
| Calibration map                         | `calibration_table` (per-tenant DB, host tenant)   | The nightly refit runs on the lease holder; every replica polls the table every 3 minutes and swaps in a newer version, so one raw confidence calibrates identically everywhere within that window.                                                                                                                                                                                                                                                                                                                                                                               |
| Eval baselines, MRI snapshot            | `admin_baseline`, `mri_snapshot` (system DB, 0140) | No cwd-relative `var/` writes, so a read-only root filesystem is fine and "save on A, diff on B" works.                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Answer cache                            | `answer_cache` (per-tenant DB)                     | A write on any replica invalidates it for all of them.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Tenant roster, policies, registries     | `tenant_registry`, policy tables, registry tables  | The durable truth is shared; each replica reads it through a bounded cache (below).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Evidence object store                   | `EVIDENCE_FS_ROOT`                                 | A filesystem path today: it must be ONE volume mounted by every replica. Becomes a shared object store when that change lands.                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Throttle counters, revocation deny-list | —                                                  | Per process today (below); shared tables once the shared auth-limit state lands.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

### Per-process, with a bounded staleness

| Component                                                          | Bound                                                            | Why it is acceptable                                                                                                                                                                                         |
| ------------------------------------------------------------------ | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Pack tool circuit breaker (`PackToolProxyService`)                 | latches 60 s after 3 consecutive transport failures, per replica | Each replica learns an outage within three calls; a latched replica only fails fast, it never hides a healthy endpoint from the others.                                                                      |
| Indexer webhook breaker (`IndexerWebhookService`)                  | 5 min per callback URL, per replica                              | The webhook is a best-effort hint; the indexer polls for work regardless.                                                                                                                                    |
| KNN index memo (`src/db/knn-index.ts`)                             | 60 s                                                             | Only suppresses a re-probe of a KNN statement already observed to come back unranked; at worst one extra probe per replica per minute.                                                                       |
| Tenant registry roster                                             | 60 s refresh                                                     | A tenant is touched on its first authenticated request, so the replica serving it knows it at once; the others converge within a refresh.                                                                    |
| Policy cache (`POLICY_CACHE_TTL_MS`)                               | that TTL                                                         | A policy edit takes effect on every replica within the TTL.                                                                                                                                                  |
| Meta-union cache (`policy/meta-union.ts`)                          | 5 min                                                            | Derived from the policy set; same convergence argument.                                                                                                                                                      |
| Predicate registry + extraction-pattern snapshots                  | 60 s                                                             | A registry edit reaches every extractor within the TTL; the versionHash makes a stale snapshot detectable, not wrong.                                                                                        |
| Pack tools reader mirror (`MCP_PACK_TOOLS_CACHE_TTL_MS`)           | 30 s                                                             | A pack install surfaces on every replica within the TTL.                                                                                                                                                     |
| Collapse-pattern snapshot                                          | 60 s                                                             | Same.                                                                                                                                                                                                        |
| Token introspection cache (`IntrospectionClient`)                  | 60 s positive, 15 s negative                                     | A revoked key keeps working on a replica for at most the positive TTL; that window is what the revocation deny-list closes.                                                                                  |
| Live subscriptions (`LIVE_MAX_SUBSCRIBERS_PER_TENANT`, default 20) | per replica                                                      | The cap bounds sockets per process, so the tenant-wide ceiling is 20 × N. The manager is a single-pod prototype behind `LIVE_SUBSCRIPTIONS_ENABLED` (default on) — do not rely on it in a scaled deployment. |
| Trace ring buffer (`GET /v1/admin/traces`)                         | 100 entries per replica                                          | The list is this replica's traces; `get` and the stream fall through to `debug_trace` with `DEBUG_TRACE_PERSIST=1`.                                                                                          |
| In-process cancel hints (`JobRunService`)                          | none needed                                                      | The durable signal is `job_run.cancelRequested`, read on every lease renew.                                                                                                                                  |
| Throttler (`THROTTLE_LIMIT` / `THROTTLE_TTL_MS`)                   | per replica                                                      | Until the shared state lands, the effective limit is N × the configured limit per window — size it accordingly.                                                                                              |
| Revocation deny-list (`RevocationCacheService`)                    | per replica, fed by the SSF receiver                             | Until the shared state lands, only the replica that received the SSF event denies the subject ahead of the introspection TTL.                                                                                |
| Revocation feed (`revocation-reader.ts`, read by `JwksService`)   | per replica, read from `AUTH_SERVICE_URL` + `/v1/oauth/revocations` at the interval the feed states (5 s by default), on demand | A JWT signed before the moment listed for its `sub`, its client or the client in `act` is refused within about two intervals. Needs no setting. Feed unreachable: tokens are admitted on the list as last read and one error line a minute is logged; a token with `brain:admin`, `brain:erase`, `brain:forget`, `brain:retention` or `brain:tenants` is admitted for the grace the feed states (60 s by default) and then answered 503 until the feed answers. An auth-service with no feed (404) refuses nothing. |
| Prometheus registry                                                | per replica                                                      | Counters and gauges describe one process; see the scrape invariant below.                                                                                                                                    |

### Invariants the operator must keep

- **A distinct hostname per replica.** Lease and job-claim ownership is
  `hostname#pid`, and in a container the pid is 1, so two replicas
  sharing a hostname are one identity to the lease tables — they would
  steal each other's leases instead of arbitrating. Docker's default
  (the container id) is unique; do not pin `hostname:` on a scaled
  service.
- **One `PROCESS_ROLE=worker` replica** (or a few — leases arbitrate) with
  `PROCESS_ROLE=api` on every other replica and `JOBS_QUEUE_MODE=enqueue`
  (the default). See [Splitting API and worker roles](#splitting-api-and-worker-roles).
- **One shared evidence store.** `EVIDENCE_FS_ROOT` must point at a volume
  every replica mounts: a write on one replica must be readable on the
  next request wherever it lands.
- **Scrape every replica**, not one DNS name. Metrics are per process, so
  a scrape that resolves to one replica reports one replica's traffic.
  The compose monitoring stack discovers containers by label, so a scaled
  service is picked up as long as every replica carries the label.
- **`DEBUG_TRACE_PERSIST=1`** if operators must see traces from every
  replica on the admin traces page. A trace of a request made with a
  user-bound token is that end user's: it stays in the replica's memory
  (never written to `debug_trace`) and only a key bound to the same user
  sees it.

## Second SurrealDB node

Production runs one SurrealDB server on RocksDB. A RocksDB directory
belongs to one process, so a second node means changing the storage
layer. SurrealDB's high-availability shape is stateless `surreal`
servers over a shared distributed key-value store, TiKV. The recipe in
[`deploy/surreal-ha/`](../deploy/surreal-ha/docker-compose.yml) runs that
shape on one host for rehearsal:

| Service                  | Role                                                                                                           |
| ------------------------ | -------------------------------------------------------------------------------------------------------------- |
| `pd`                     | TiKV placement driver: decides where each region lives.                                                        |
| `tikv1..3`               | Three stores. Every region is kept three times (Raft), so one store can fail without losing a committed write. |
| `surreal-a`, `surreal-b` | Two SurrealDB 3.3.5 servers on `tikv://pd:2379`. No state of their own.                                        |
| `surreal`                | HAProxy (TCP, `/health` check). Brain's single `SURREALDB_URL`. A failed node leaves the pool.                 |

```bash
docker compose -f deploy/surreal-ha/docker-compose.yml -p surreal-ha up -d
pnpm ha:verify                      # HA_URL=ws://127.0.0.1:8030 by default
SRC=http://127.0.0.1:8000 DST=http://127.0.0.1:8030 SURREAL_PASS=… \
  scripts/surreal-ha-migrate.sh     # RocksDB → cluster, with proof
```

### What `pnpm ha:verify` proved (local rehearsal, 2026-11-02)

| Check                                                       | Result                                                                                                                 |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Brain migrates a fresh tenant through the balanced address  | all 183 migrations, 93 tables                                                                                          |
| A row written on node A, read on node B                     | ✓                                                                                                                      |
| A BM25 index fed on A answers on B                          | ✓                                                                                                                      |
| An HNSW index fed on A answers a KNN on B, and the reverse  | ✓                                                                                                                      |
| `SHOW CHANGES` on B lists a write made on A                 | ✓                                                                                                                      |
| The same row incremented 20 times from both nodes at once   | 20/20, through `retryOnReadConflict`                                                                                   |
| Brain's pool while node A is stopped and restarted          | 89 of 90 queries answered; the one in flight on the dying socket failed, and the next one was served by B 0.26 s later |
| `LIVE SELECT` on B hears a write made on A                  | **no**. See below.                                                                                                     |
| Brain's live subscription on B delivers a fact written on A | ✓ via the changefeed catch-up, after `LIVE_CATCHUP_INTERVAL_MS` (10 s by default)                                      |

### Live queries across nodes

SurrealDB 3.2 delivers a `LIVE SELECT` notification only on the node
that ran the write. On one node it arrives in 2 ms; across nodes it does
not arrive at all. Brain's `LiveSubscriptionManager` already replays
anything LIVE did not deliver from the changefeed on its catch-up tick,
so subscribers still get every fact. Across nodes that takes up to one
tick. On a two-node deployment, set `LIVE_CATCHUP_INTERVAL_MS` to the
latency subscribers can accept, for example `2000`.

### Sizing

TiKV assumes a dedicated machine. Out of the box each store sized itself
to the host and was OOM-killed inside a 1.5 GiB container.
`deploy/surreal-ha/tikv.toml` caps the block cache, the memtables and
the importer cache (`[import] memory-use-ratio = 0`: Brain restores
through `surreal import`, not BR). Even so, an idle store held about
2 GiB resident on the rehearsal. Three stores, PD and two `surreal`
servers come to about 7 GiB before any data. The current single droplet
cannot host that next to Brain. Plan three hosts, each running one TiKV
store, with PD and a `surreal` server on two of them.

### Moving production

1. Stand up the cluster on the new hosts and run `pnpm ha:verify`
   against it (`HA_URL`, `HA_NODE_A`, `HA_NODE_B`).
2. Stop Brain's writers (maintenance), then run
   `scripts/surreal-ha-migrate.sh` with `SRC` set to the RocksDB server
   and `DST` set to the cluster. It exports and imports every database
   of the namespace and fails unless every database has identical
   definitions and identical per-table row counts on both sides.
3. Point `SURREALDB_URL` at the balanced address and start Brain. The
   migrator records checksums of the files it finds already applied
   (`brain_migration_drift` stays 0). `brain_caller` is re-provisioned on
   the first tenant request.
4. Keep the RocksDB server stopped but intact until the next day's
   checks pass. It is the rollback.

## Retrieval profile (per-tenant configuration)

The genre-dependent retrieval dimensions are NOT feature flags — they
are per-tenant configuration, resolved once per request into a
`RetrievalProfile` object (the platform directive 2026-08-03 replaced
the old per-lane flag forks with this surface). Env sets the boot
default; `RETRIEVAL_PROFILE_OVERRIDES` overlays per tenant. Resolution
order per key: explicit env var → the `RETRIEVAL_GENRE` preset
(`src/search/genre-presets.ts`; the genre defaults to `assistant_chat`)
→ the code fallback — so for an unset var the EFFECTIVE default is the
`assistant_chat` preset value, not necessarily the code fallback listed
below.

| Key                                | Default                                                                                                                                     | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RETRIEVAL_GENRE`                  | `assistant_chat`                                                                                                                            | Names the corpus shape (`dialogue` \| `assistant_chat` \| `documents`) so per-tenant overrides read as intent. The dimensions the engine actually branches on are the two below.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `RETRIEVAL_VERBATIM_EVIDENCE`      | `shape_conditioned`                                                                                                                         | How verbatim L0 evidence reaches answers: `off` (facts only), `shape_conditioned` (episode quotes + provenance excerpts only when the question asks for conversational content — the engine default), `always` (all verbatim lanes unconditionally as a prompt appendix; the diary-genre profile), `fused` (segments become scored, reranked, citable SearchHits inside the search pipeline instead of an appendix), `routed` (per-query dispatch: verbatim-shaped questions take the fused path, everything else stays shape_conditioned).                                                                                                                                                                                                              |
| `RETRIEVAL_INSIGHT_EVIDENCE`       | `off`                                                                                                                                       | How derived insight rows (aspect aggregates + `summary_*` promotion/compaction summaries) reach answers: `off` (they ride the fact legs as ordinary rows), `routed` (fact legs exclude them; summarization/enumeration-routed questions retrieve them as their own dense+BM25 fused pool under a separate prompt slot — `INSIGHT_TOP_K`, not the fact budget).                                                                                                                                                                                                                                                                                                                                                                                           |
| `RETRIEVAL_TIMELINE_EVIDENCE`      | `off`                                                                                                                                       | `routed`: ordering/sequence-shaped questions (the order-lexicon) also get the chronological segment appendix — the occurredAt-ordered mention record. Event-time extraction collapses a session's mentions onto one `validFrom` date, so mention order is unrecoverable from facts alone. Skipped when the query's resolved verbatim mode is `fused`. `scan`: the mention record is built by the topic-scan lane instead of the top-K appendix — topic phrase extracted from the question, the segment record scanned per session (BM25+embedding against the TOPIC), one dated line per session-mention in occurredAt order; coverage bounded by session count, not top-K.                                                                              |
| `RETRIEVAL_ABSTENTION_CALIBRATION` | `verifier` (effective — set by the default `assistant_chat` genre preset in `src/search/genre-presets.ts`; the bare-code fallback is `off`) | `coverage`: in strict/lenient guardrails, evidence must clear the coverage floor (best fact score ≥ `RETRIEVAL_ABSTENTION_MIN_SCORE`, default 0.35; fact count ≥ `RETRIEVAL_ABSTENTION_MIN_EVIDENCE`, default 2) before generation — below it synthesize returns an explicit not-in-my-memory answer (reason `low_coverage`). Note: retrieval-level floors cannot detect answer-absence on topically-adjacent questions (measured non-discriminative) — use for genuinely off-topic traffic. `verifier`: answer-level coverage — in lenient guardrails an unsupported/partial verifier verdict returns the explicit decline instead of ungrounded text (no extra LLM cost). `answer` guardrails are always exempt (caller-level never-abstain contract). |
| `RETRIEVAL_CLAIM_CHECK`            | `1`                                                                                                                                         | Claim-level check of a synthesized answer (#877): each cited sentence is put to the local NLI model against exactly the facts it cites, plus a number check; a sentence the facts contradict is removed with the citations only it carried. Neutral (paraphrase, inference) stands. Runs after the verifier and alone in harness/keyless mode; no model call. Battery: `pnpm eval:claim-check`.                                                                                                                                                                                                                                                                                                                                                          |
| `RETRIEVAL_COMMUNITY_EVIDENCE`     | `1`                                                                                                                                         | Community lane (#876): a question routed to the summary lane also reads the top 3 community summaries the dreams pass builds (BM25 + summary-embedding cosine, RRF, one round-trip; freshness computed in the database). A summary whose members gained an edge after its build is skipped. Factoid questions are untouched. Battery: `pnpm eval:community-evidence`.                                                                                                                                                                                                                                                                                                                                                                                    |
| `RETRIEVAL_SALIENCE_SCORING`       | off                                                                                                                                         | Fold the deriver-stamped `source.salience` (0-3, written under `DERIVER_SALIENCE_STAMP`) into ranking — weights [0.8, 1.0, 1.1, 1.25] per grade. Unstamped rows sit on the neutral grade and are unaffected. Enable only against a salience-stamped derived world.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `RETRIEVAL_DATE_ANCHORING`         | `absolute`                                                                                                                                  | How the generator's "today" anchors: `none` (session-date-convention golds, e.g. the LoCoMo eval profile), `session_date` (only when the caller sends `asOf`), `absolute` (asOf, else wall clock).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `RETRIEVAL_TEMPORAL_MODE`          | `filter`                                                                                                                                    | How an explicit `asOf` shapes retrieval: `filter` (strict bitemporal point-in-time closure), `overlap_boost` (the validity gate is relaxed; facts outside the interval survive with an exponential distance decay on their score — a slightly-wrong asOf degrades results instead of emptying them).                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `RETRIEVAL_ENTITY_EXPANSION`       | off                                                                                                                                         | Second retrieval pass anchored on the top entities the first pass discovered and the query never named. Costs one extra embedding + two leg queries when it fires; enable per genre after measuring.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `RETRIEVAL_PROFILE_OVERRIDES`      | —                                                                                                                                           | JSON object mapping companyId → partial profile (`lanes` as an array of lane ids). Malformed per-tenant entries are ignored; the JSON shape is boot-validated.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

Introspection: `GET /v1/admin/retrieval-profile` (brain:admin) returns
the profile the calling tenant actually resolves to — use it to verify
an override took. The eval harness stamps the same object into every
report header.

Removed in the same refactor (delete from deployment env — they are
inert but lie): `SEARCH_RERANKER_ENABLED`, `SEARCH_HYPE_ENABLED`,
`SEARCH_QUERY_EXPANSION_N`. The LLM reranker is now a CAPABILITY: it
runs wherever an OpenAI key is configured, bounded by the stage budget
and `SEARCH_RERANK_SKIP_MARGIN`. After deploying this fold, expect the
`brain_search_rerank_total{outcome=invoked}` rate to rise; watch it and
OpenAI spend for a day, and tune the skip margin rather than looking
for the deleted kill switch.

## Retrieval feature flags

Infra-shaped knobs (budgets, windows, iteration counts) stay
individual env vars: flipping one is a service restart, not a schema
change.

| Flag                                | Default | What it does                                                                                                                                                                                         | When to enable                                                                                                                                   |
| ----------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `SEARCH_CROSS_ENCODER_WINDOW`       | `50`    | Wide-window size that the cross-encoder reorders. Larger → more recall headroom, more Cohere tokens.                                                                                                 | Long-tailed candidate distributions where the gold answer often sits beyond rank-20 from fusion alone.                                           |
| `SEARCH_CROSS_ENCODER_LOCAL_WINDOW` | `20`    | Window the LOCAL path reranks (it scores pairs sequentially, so it uses a tighter window than Cohere's `_WINDOW`). Bounded by the stage budget.                                                      | Rarely — raise only if local rerank latency is comfortably under `SEARCH_STAGE_BUDGET_CROSS_ENCODER_MS`.                                         |
| `SEARCH_STAGE_BUDGET_CROSS_ENCODER_ANSWER_MS` | `8000` | Cross-encoder budget for an answer read (`synthesize`); a hit list (`search`) keeps `SEARCH_STAGE_BUDGET_CROSS_ENCODER_MS` (2000). The local reranker scores ~110 ms/pair on a 2-vCPU host, so 2 s covered ~18 of the 64-fact window; LongMemEval-S (70 q, majority-of-3 judge) went 58/70 → 63/70 with the window scored. | Lower it if answer latency matters more than ranking on slow hosts. |
| `SEARCH_RERANKER_SC_N`              | `1`     | Permutation Self-Consistency: runs the reranker `N` times in parallel with shuffled orderings, aggregates via Borda count. `3` is the literature default.                                            | Run-to-run jitter on the reranker. Costs N× LLM tokens (latency ~constant via the parallel limiter).                                             |
| `SEARCH_RERANK_SKIP_MARGIN`         | `0`     | Relative-gap gate: skip the reranker when `(top1 − top2) / top1 ≥ M`. Cuts LLM cost on queries where the leader is already obvious. Tracked via `brain_search_rerank_total{outcome=skipped_margin}`. | After enabling the reranker, when `invoked` rate is high and recall has headroom. Start at `0.5` and tune via the metric. See operator playbook. |
| `SEARCH_PPR_AUTO_THRESHOLD`         | `0`     | Personalized PageRank prior (HippoRAG-style, 3 iterations, α=0.85, rankScore × `(1 + 0.5·rNorm)`) runs when the candidate set ≥ N; 0 = never. Production: 25.                                        | Mixed-tenancy deployment (fat + lean tenants on the same service). Set `~50` and let it gate per-query.                                          |
| `COMPACTION_HOT_RETENTION_DAYS`     | `90`    | Days kept in the searchable hot tier before compaction strips embedding + indexes.                                                                                                                   | Storage cost vs historical-search depth.                                                                                                         |
| `COMPACTION_SUMMARIES`              | `1`     | Roll up compacted facts into one summary per `(entityId, predicate)` cluster. The summary keeps a fresh embedding and is searchable.                                                                 | Long-history tenants where the warm tier needs to stay queryable.                                                                                |

## Which embedding space a row is in

Every table that stores a vector also has an `embeddingSpaceId` column
(migration 0101): the canonical `provider:model:dim:norm` of the embedder
that produced the vector, e.g. `bge-m3:Xenova/bge-m3:1024:l2`. **Rows written
from this release on declare their space.** Each vector write sets it
together with the vector: facts, entities, predicates, episode segments,
scene gists, strategy and procedural memory, community summaries,
representations, composed rows (arcs, aggregates, promotion summaries) and
every reindex rewrite. There is no flag for it: the `EMBEDDING_SPACE_TRACKING`
switch that used to gate the stamp on the reindex rewrite and scene gists is
gone. A leftover `EMBEDDING_SPACE_TRACKING` in an env file has no effect.

**Older rows are `NONE`.** `NONE` means the space is legacy or unknown. No
backfill runs, because the vector's width does not prove which model
produced it. Readers treat `NONE` exactly as before: the vector-corpus
census and repair judge conformance by width, and the strict serving guard
(`EMBEDDING_SPACE_STRICT`) compares the query's space against the
configured primary, not against row stamps. When the embedder model changes,
stamped rows can be re-embedded by their declared space. `NONE` rows can only
be re-embedded wholesale, because their space is unknown.

## Language stems (0184)

The lexical (BM25) legs over facts and conversation turns also match a
word by its stem **in the row's own language**: "Марией Петровой" finds a
turn about "Мария Петрова", "contrato" finds "contratos". The database
computes the stems itself (`haystackStem` on `knowledge_fact`,
`textStem` on `episode`) through a Snowball analyzer per language
(17 languages) or character bigrams for zh/ja/ko, keyed on the row's
`lang`. The query is stemmed in its detected language (or the caller's
`queryLang`); a query the detector cannot place confidently is matched
unstemmed only. The original indexes are unchanged, so exact tokens
(codes, ids) match as before. No flag.

Rows written before 0184 have no stems until written again. Backfill
once per tenant, repeating while `remaining` is non-zero:

```
POST /v1/admin/maintenance/backfill-stems   {"tenant": "<companyId>", "maxRows": 5000}
```

Measured by `test/eval/lexical-stems` (MIRACL, README).

## Emotion inference (#909)

Brain infers how a person seemed to feel from their own words only when two
consents hold, and never from voice:

1. **The operator's.** A pack declares `memoryModel.affectInference` (the
   `relationship` pack does: text, 90 days); installing or upgrading it needs
   `acceptModalities: true`, and the declaration rides the modality consent
   checksum (any change re-asks).
2. **The person's.** `POST /v1/users/:userId/consents` with purpose
   `affect_inference` (basis `explicit_consent`, the notice version they saw).
   Withdrawal (`DELETE …/consents/affect_inference`) erases every inference.

The reader runs as the `read_affect` job, scheduled when an extraction pass
read a conversation that went quiet; it reads each consenting person's unread
turns with the tenant's chat model (`OPENAI_CHAT_MODEL`) and writes
`affect_observation` rows that quote the person's exact words. In harness mode
the connected agent reads (`take_memory_work`, kind `affect_reading`) and the
job only sweeps retention: observations older than the declaration's
`retentionDays` are deleted. A person's emotional data — `affect`-classed
facts, beliefs and observations — is exported, erased and contested under
`/v1/users/:userId/affect` (docs/api.md), needs `brain:read_pii` to read, and
goes with user forget.

## Safety monitoring (#916)

A pack that declares `memoryModel.safetyMonitoring` (`basis`: `vital_interests`
or `legal_obligation`, `retentionDays`) — the `relationship` pack does, 180
days — asks brain to read people's own words for a risk of suicide or
self-harm (concern / urgent, after the C-SSRS ideation ladder), for the
operator's crisis protocol under CA SB 243 and NY GBL art. 47. The operator
accepts it at install (`acceptModalities: true`); no per-person consent is
asked (the basis is the operator's), and minors are read too. The job
`read_safety` runs beside `read_affect`, with the tenant's chat model at the
normal (not flex) tier; in harness mode the connected agent reads
(`safety_reading`). Signals are class `health` (`brain:read_pii`), served in
`relationship_context.safety`, deleted after `retentionDays` and by user
forget. Brain never contacts anyone: the agent's protocol acts, and records
what it showed in the safety-event log, whose identifier-free counts
(`GET /v1/admin/safety/report`) survive user forget.

## Public demo workspace

The INITE family has one demo tenant in auth.inite.ai: «Atlântica Group
(demo)», org id `a7a71c00-de00-4000-8000-000000000001` (pinned in
`src/demo/demo-tenant.ts`). In Brain it is the tenant
`co_a7a71c00-de00-4000-8000-000000000001`, holding Ana's workspace: a small
made-up hospitality group, its people, its Lisbon opening, the sources the
graph was built from.

- **Data.** `dist/demo/demo-seed.cli.js` writes the demo pack
  (`src/demo/atlantica-pack.ts`) into that tenant and nowhere else: fixed
  record ids, no model call, no embedding, idempotent. Dry run by default;
  it writes only with `DEMO_SEED_WRITE=1` and `--apply`, and refuses any
  `--tenant` other than the demo tenant.

  ```bash
  docker exec <brain container> node dist/demo/demo-seed.cli.js            # dry run
  docker exec -e DEMO_SEED_WRITE=1 <brain container> node dist/demo/demo-seed.cli.js --apply
  ```

- **Reads.** `BRAIN_DEMO_WORKSPACE_ENABLED=1` opens
  `GET /v1/demo/workspace/graph` and `POST /v1/demo/workspace/chat` to any
  `brain:read` caller. Both read only the demo tenant, whatever the caller's
  own tenant. Chat is the operator demo's chat path cut down to its
  deterministic part: the router's local pre-pass (always an ask) and graph
  retrieval, no vector leg, no tell, no model call. There is no write route.
  Off (default), both answer 404.
- **Who calls it.** brain-landing, for a visitor signed in through its
  `/api/auth/demo` (auth's demo grant, off unless the landing has
  `DEMO_ENABLED=1`), over the landing's own service credential with
  `brain:read` only.
- **The door.** `/api/auth/demo` takes a same-origin `POST` only (the demo
  button is a form): any other method is 405, a `POST` from another site or
  from no page is 403. A demo session lasts 30 minutes from the token's
  `iat`, has no refresh token and is never an admin.

## Data residency (#916)

A tenant's memory lives — and is processed — in one region. Residency is a
**cell**: one brain deployment per region, with its own SurrealDB
(`SURREALDB_URL`), blob store (`EVIDENCE_STORAGE*`) and model endpoint
(`OPENAI_BASE_URL`, or harness mode so no text leaves for a model), and
`BRAIN_REGION` naming the region. Routing one process to several regional
clusters is deliberately not supported: a tenant's turns would still pass
through a server abroad.

Each deployment keeps a directory of pins (`tenant_residency`, in its system
database — company ids and regions, no personal data), read before any tenant
database is created or opened:

- a tenant pinned to this deployment's region is served;
- a tenant pinned to another region gets **421 Misdirected Request** with
  `region` in the body, and nothing is created or read here;
- a tenant with no pin is served only by the default deployment (no
  `BRAIN_REGION`); a regional cell refuses it, so a misrouted first request
  cannot start a tenant abroad;
- if the directory has never been read, the check fails closed.

A fresh cell serves no tenant yet, so no key can authenticate through one:
its first pins are the ops path, run on the cell with its own environment —
`pnpm residency:pin <companyId> ru` (`--show <companyId>` to read). After
that, pin with a platform-operator key (`brain:platform_admin` +
`BRAIN_TENANT_OVERRIDE_ENABLED`): `PUT /v1/admin/residency/:companyId
{ "region": "ru" }` — on the tenant's regional cell **and** on the default
deployment (which must refuse it). A tenant that already has data on a
deployment cannot be pinned elsewhere there (409): moving a tenant is an
export and an import. `GET /v1/admin/residency/:companyId` shows the pin and
the deployment's region. The edge (DNS / gateway) routes each tenant's host
to its cell; the 421 is the backstop when it does not.

Adding a region: provision the cell (hosts in the region), deploy brain with
`BRAIN_REGION`, pin the region's tenants on it and on the default deployment,
then route their traffic.

## Voice affect (#916 step 4) — high-risk

Inferring emotion from voice is **biometric emotion recognition** under the
EU AI Act: prohibited at work and in education (art. 5(1)(f)), high-risk
elsewhere (Annex III, conformity obligations from 2027-12-02), and the people
exposed must be told (art. 50(3)). The code ships; **enabling it for a tenant
needs counsel's sign-off**.

Brain reads a person's arousal / energy from a recording only when every gate
holds, re-checked each pass:

1. a pack declares `memoryModel.voiceAffectInference` (and `audio` among its
   modalities), the operator accepted it (`acceptModalities: true`) and declared
   `deploymentContext: consumer | other` at install — `workplace` and
   `education` are refused at install and at run time;
2. the person's own consent to purpose `voice_affect_inference` (a minor's
   counts only from a guardian);
3. the person's emotion-recognition notice recorded
   (`POST /v1/users/:userId/safety-events`, type `emotion_recognition_notice_shown`);
4. the recording was uploaded with `speaker=self` (the person's own voice —
   recordings of several speakers are never read);
5. `VOICE_AFFECT_URL` is set: the operator's own service, brain hosts no model.
   Contract: `POST { mediaType, contentBase64 }` →
   `{ segments: [{ startMs, endMs, arousal 0..1, confidence }] }`.

The job `read_voice_affect` runs beside the text reader. A voice observation is
an `affect_observation` with `modality: "voice"`: arousal and a time range, no
words, no valence. Withdrawing `voice_affect_inference` erases voice readings
only; retention follows the declaration; export / erase / forget cover them.

## Enabling the document pipeline + external indexers

The Source → Indexer → Candidates → Brain pipeline shipped complete but
**dark** — every route answers `503 feature_disabled` until you flip the
flags. Turn it on in stages, soaking each one:

**Prerequisites**

- Migrations current (`schema_migrations` through at least 0065).
- Job queue running in `enqueue` mode (`JOBS_QUEUE_MODE=enqueue`, the
  default) with a healthy worker (`brain_worker_is_leader == 1`) — async
  ingest, reindex backfills, and the nightly candidate sweeper are jobs.
- `OPENAI_API_KEY` with budget headroom: in-process indexer runs are
  per-chunk LLM extraction.

**Step 1 — `DOCUMENT_INGEST_ENABLED=1`.** Opens the REST surface with
the generalist (union) pass only. Soak: watch
`brain_indexer_runs_total{outcome}` (should be `succeeded`-dominated),
`brain_documents_total`, and ingest latency (`mode` unset runs
extraction inside the HTTP request — long documents block their caller;
prefer `mode:'async'` for anything beyond a page).

**Step 2 — `DOCUMENT_MULTI_INDEXER_ENABLED=1`.** Enables the relevance
router, dedicated per-pack runs, async fan-out, and external work-item
production. Soak: router fan-out warnings ("capped ... indexers"),
`MAX_DEDICATED_INDEXERS_PER_DOC` (default 8) as the LLM-cost backstop.

**Step 3 — connect an external indexer.** Install the pack
(`POST /v1/admin/packs`, `indexer.mode: 'external'`), mint an
`indexer:write` key (bind it to the pack via `packIds` — see api.md),
relay the `webhookSecret` from the install response if the pack declares
a `callbackUrl`, and point the integration at `GET /v1/indexer/work`
(protocol: [indexer-protocol.md](indexer-protocol.md), reference client:
`pnpm indexer:reference`). Soak: work items appear on ingest
(`external=true` runs), claims heartbeat within
`INDEXER_RUN_STALE_MINUTES`, unclaimed items expire per
`INDEXER_EXTERNAL_PENDING_TTL_DAYS`.

**Step 4 (only if consciously accepted) —
`DOCUMENT_ALLOW_UNGROUNDED_EXTERNAL=1`.** Lets external indexers stage
candidates for `storeContent:false` documents. With no stored text
there is nothing to re-ground against: spans are unverifiable and
auto-commit into the graph flagged `ungrounded`. This is a trust
decision, not a tuning knob.

**PII note.** An `indexer:write` key can read the verbatim stored text
of documents routed to its pack(s) via `/v1/indexer/work/:id/content`
(post-redaction, but redaction is best-effort). Mint per-integration
keys, bind them to their packs, and treat external indexers as data
processors.

**Rollback.** Flip the flags off — the surface returns to 503 with no
data loss. Staged candidates expire per `CANDIDATE_PENDING_TTL_DAYS`;
stuck runs are reaped per the stale window; committed facts stay (they
are ordinary memory — retract/forget applies as usual).

## Letting clients connect over OAuth (no pasted key)

An MCP client that supports remote servers can onboard itself: it hits
`/mcp`, gets a 401 naming the RFC 9728 document, registers with the
auth-service (public RFC 7591), runs PKCE, and comes back with a token
whose `org` claim is the tenant. Nobody copies a key anywhere. Four
things have to be true, and three of them are configuration.

**On brain:**

| Setting                                                  | Why                                                                                                                                                                                                                                                                                                                                                              |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BRAIN_PUBLIC_URL`                                       | The `resource` identifier the discovery document advertises, and the source of the extra accepted audiences. A client asking with RFC 8707 `resource=` gets `aud = <that URL>`; unset, the accepted list is only the vertical name and every such token is refused. Set in the production deploy.                                                                |
| `AUTH_SERVICE_AUDIENCES`                                 | Optional. Replaces the derived list (vertical name + public URL + `<url>/mcp`) outright for a deployment that needs something else. With `BRAIN_PUBLIC_URL` set, `<url>/mcp/<companyId>` — the resource the per-tenant RFC 9728 document advertises — is accepted too, for that tenant's tokens only. Introspected `ik_…` keys are checked against the same set. |
| Edge routing for `/.well-known/oauth-protected-resource` | The 401 points at it. On a host that also serves a marketing site, the proxy must route this prefix to the API — otherwise discovery dead-ends on an HTML 404 and the client shows nothing useful. The deploy workflow's Traefik rule covers it, and the post-deploy smoke asserts the JSON body.                                                                |

The rules every Auth / Billing / Brain deployment shares (`iss`, `aud`, `sub`, `org`, scopes, upgrade order) are the
[Triad token contract](https://github.com/inite-ai/inite-triad/blob/main/docs/compatibility.md).

**On the auth-service** (both are settings, not env):

- `RBAC_TOKEN_CLAIMS_ENABLED` — puts `org` / `org_id` in issued tokens at
  all. Without it no token carries a tenant, and brain refuses every one
  of them.
- `PERSONAL_WORKSPACE_PROVISIONING_ENABLED` — gives a user with no
  organisation one (owner membership on `co_u_<hash>`) the first time
  they ask for `brain:*` scopes. Without it a brand-new user completes
  OAuth and still has no tenant, which reads to them as a broken login.

**Check it end to end:**

```bash
# 1. discovery resolves, and is JSON from the API (not the landing app)
curl -fsS https://brain.inite.ai/.well-known/oauth-protected-resource | jq .authorization_servers

# 2. the 401 points at it
curl -si -X POST https://brain.inite.ai/mcp -d '{}' | grep -i www-authenticate

# 3. the auth-service offers registration and the memory scopes
curl -fsS https://auth.inite.ai/.well-known/oauth-authorization-server \
  | jq '{registration_endpoint, scopes_supported}'
```

Then add `https://brain.inite.ai/mcp` as a custom connector in a client
that speaks OAuth and confirm `tools/list` comes back. A key remains the
right answer for CI, scripts and self-hosted deployments — anywhere there
is no browser to finish a flow in.

## Enabling MCP pack tools

Pack-declared MCP tools ([mcp-pack-tools.md](mcp-pack-tools.md)) ship
dark behind `MCP_PACK_TOOLS_ENABLED` (default off). Two-stage rollout:

1. **`MCP_PACK_TOOLS_ENABLED=1`** — query tools only (the
   `MCP_PACK_QUERY_TOOLS_ENABLED=1` default). Query tools are served
   entirely in-process, fenced to each pack's own predicates, and run
   under the caller's scopes + ABAC row filter — the low-risk half.
   Re-install (or install) packs with `acceptMcpTools: true`; without
   stored consent nothing is served.
2. **`MCP_PACK_EXTERNAL_TOOLS_ENABLED=1`** — only after reviewing each
   consented pack's declared endpoints (the install refusal message
   lists them). External calls are HMAC-signed, SSRF-fenced, budget- and
   size-capped, and carry an opaque `installId` — never the tenant id.

> [!WARNING]
> `MCP_PACK_TOOLS_ALLOW_HTTP=1` disables the SSRF egress guard (plain
> http + loopback endpoints allowed). Dev/test only — never in
> production.

Rollback: flip the master flag off — pack tools vanish from
`tools/list` on the next binding-cache refresh (≤ `MCP_PACK_TOOLS_CACHE_TTL_MS`).

## Enabling marketplace billing (paid packs)

The registry marketplace (docs/domain-packs.md "Marketplace") ships dark:
with `DOMAIN_PACK_BILLING_ENABLED` unset/`0` every pack installs free and
pricing metadata is ignored — the correct self-hosted posture.

**Prerequisites**

- Migrations current (`schema_migrations` through at least 0067).
- Brain registered as a `Service` in the billing-service admin; the
  service API key it issues is what brain sends as `x-api-key`.

**Env**

```bash
DOMAIN_PACK_BILLING_ENABLED=1
BILLING_SERVICE_URL=https://billing.inite.ai   # valid http(s) — fails boot otherwise
BILLING_SERVICE_API_KEY=<service key>          # required while the flag is on
#BILLING_TIMEOUT_MS=5000                       # per-request budget
#BILLING_ENTITLEMENT_CACHE_TTL_MS=60000        # entitlement cache; never served stale
```

Fail-closed: when billing is unreachable and the entitlement cache is
cold, PAID installs answer 503 (free packs are unaffected — they never
touch billing). Curation keys: `registry:curate` / `registry:publish`
never ride user JWTs (absent from the JWT `VALID_SCOPES`); carry them on
an operator-issued credential — an auth-service `ik_…` key (resolved via
RFC 7662 introspection) in production, or a static `BRAIN_API_KEYS` env
entry in dev (the static table is disabled in production).

**Admin UI (brain-landing)**

The admin panels Packs / Marketplace / Sources talk to brain through the
landing's BFF proxy, which mints an M2M JWT with the scopes in
`BRAIN_SCOPE` (default `brain:read brain:write brain:admin
brain:read_pii`). That covers everything on the Packs and Sources pages
plus all Marketplace _reads_; Marketplace _writes_ need more:

- feature / unfeature → `registry:curate`
- pricing, publisher profiles, yank / unyank → `registry:publish`

Missing scopes degrade gracefully — the Marketplace panel stays usable
read-only and shows an amber note naming the missing scope instead of a
generic error. The registry scopes never ride JWTs (absent from the JWT
`VALID_SCOPES` set in `src/auth/jwks.service.ts`), so the BFF's M2M
token can never carry them. To enable Marketplace writes from the admin
UI:

1. Issue an operator credential carrying
   `brain:admin registry:publish registry:curate`:
   - **production** — an auth-service API key (`ik_…`); brain resolves
     it via RFC 7662 introspection, which allows exactly these
     integration scopes;
   - **dev / self-hosted without auth-service** — a static
     `BRAIN_API_KEYS` env entry (the static table is disabled in
     production whenever a remote verifier is configured).
2. Set the plaintext key as `BRAIN_REGISTRY_API_KEY` in the
   brain-landing environment. The BFF proxy then sends it as the Bearer
   token on `v1/admin/registry/*` calls only; everything else stays on
   the JWT paths. Without the env var, marketplace writes keep the
   read-only degradation.

**Deliberately NOT in v1**

- No inbound billing webhooks — billing's outbound events are unsigned;
  entitlements are pull-only behind the TTL cache.
- No refund-driven uninstall: a refund revokes the entitlement (blocking
  REinstall), but packs already installed stay installed.
- No tax/VAT handling — amounts are passed to billing verbatim.
- Direct manifest install (`POST /v1/admin/packs` with a manifest body)
  is not fenced — the paywall guards the REGISTRY resolve path only; an
  operator who already has the manifest file can always install it.

## Long-lived DB sessions (why reads used to die after an hour)

`surrealdb-js` renews only the sessions it opened itself. When application
code calls `db.signin()`, the driver records `authOverriden` and its renewal
timer has nothing left to renew with — at `exp − 60s` it calls `invalidate()`
and the connection is **anonymous for the rest of the process**. Its own type
declarations say so: _"When this method is called, the `authentication`
property passed to `connect()` will be ignored. You will be responsible for
handling session invalidation."_

`DEFINE USER` issues a 1-hour access token by default, so any connection that
signs in once and lives forever goes anonymous about 59 minutes after boot.
Nothing expires server-side; `DURATION FOR SESSION NONE` does **not** help,
because the driver reads the JWT `exp` and never asks the server.

Every long-lived connection in brain therefore re-signs before that timer
fires. Both pools follow one discipline (`SurrealService.ensureSession`): on
every acquire, a connection whose socket is up and whose token has more than
5 minutes of life runs a `RETURN 1` probe (~0.3 ms; fails on a half-open
socket and on an anonymous session alike); otherwise it re-signs (~16 ms, the
server-side password KDF). If either fails the pool builds a replacement
first and closes the old connection only once the replacement signed in. The
root pool used to re-sign on every acquire instead — correct, but paying the
KDF on every write and admin query.

Round trips a connection has already paid are not paid again (#1001). Each
pooled connection remembers, on the connection object itself, when it last
answered one of the pool's own calls (probe, signin, `USE`, the scoped
`LET`s), which NS/DB it has selected, and which `$caller_scopes` /
`$caller_policy_deny` it last bound. An acquire then skips the `RETURN 1`
probe when that last success is under 2 s old (a session the driver dropped
or a token inside the re-auth margin still re-signs at once), skips `USE`
when the same NS/DB is selected (and the driver reports it selected too),
and skips the `LET`s only when the bindings are identical by full value.
Any error on the connection — a failed probe or `USE`, or an error thrown
out of the caller's work — forgets all three, so the next acquire probes,
re-selects and re-binds; a rebuilt connection starts with no memory.
`/ready` (`pingScoped`) always probes.

Inside one HTTP request, scopes also share a connection (the per-request
tenant lease, `src/db/tenant-lease.ts`): every `withCompany` /
`withScopedCompany` for the same tenant, role and caller bindings — nested
or running side by side in a `Promise.all`, like the evidence lanes of one
answer — runs on ONE pooled connection instead of taking a slot each.
surrealdb-js multiplexes concurrent queries over the connection's single
websocket, and everything connection-wide (the selected database, the
session, the bindings) is identical for every sharer by construction; two
credentials with different scopes or policy-deny in one request always get
separate connections. The lease goes back to the pool when its last user
ends; an error inside poisons it (nobody new joins, its remembered state is
forgotten). Work outside a request — cron, jobs, boot — takes one
connection per scope, as before. The effect on capacity: one synthesize
holds one slot per role and tenant rather than ten-plus, so two concurrent
answers no longer fill an 8-slot pool.

| Connection                                                                                  | Identity                                                                                                                                                                                                                                                                          | On failure                                                                                                                                                                                                     |
| ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Root pool (`withCompany`, `withAdminDb`, `dropCompanyDatabase`) and the migrator connection | root                                                                                                                                                                                                                                                                              | Error propagates.                                                                                                                                                                                              |
| Scoped pool (`withScopedCompany` — every caller-facing read)                                | `brain_caller`                                                                                                                                                                                                                                                                    | Fails **closed** with a 503 — never served root-authorized; the connection stays in the pool for the next acquire's retry.                                                                                     |
| LIVE subscription channels (`LIVE_SUBSCRIPTIONS_ENABLED`)                                   | `brain_caller` when `SURREALDB_SCOPED_USER`/`_PASS` are set, **root otherwise** — a caller-facing read path, so configure the scoped user wherever LIVE is on; every pushed row still passes the app-layer policy filter (docs/abac.md § Which connection carries which identity) | Renewed on the catch-up tick (bounded by a timeout, ticks never stack); whatever the driver-side invalidate does to the standing `LIVE` query, the changefeed replay on the next tick delivers what it missed. |
| `scripts/backfill-lang-attribution.ts`                                                      | root                                                                                                                                                                                                                                                                              | Re-signs per batch.                                                                                                                                                                                            |

Symptoms to recognise if this ever regresses: reads answer
`Anonymous access not allowed: Not enough permissions to perform this action`
while writes, `/health` and MCP keep working. `/ready` now catches it —
`pingScoped()` runs an authorization-gated statement on a scoped connection,
because `version()` (what `ping()` uses) is answered for anonymous sessions
too and reported "ok" throughout the original outage. `/ready` is only
polled at deploy time, though — the **continuous** signal is the
`scoped_read` capability probe (§ Capability probes), which runs the same
read path on a timer and alerts when it stops authorizing.

`SURREALDB_SCOPED_TOKEN_DURATION` declares the scoped user's token lifetime
(a SurrealDB duration literal; unset = the server's 1h default). It is a
tuning knob, not the fix — brain OVERWRITEs the user definition on every
boot, so it exists mainly so a duration set by hand on the server is not
silently discarded on the next deploy. A value at or below the 5-minute
re-auth margin is honoured but logged at error level: every scoped acquire
then re-signs, which only the expiry e2e wants.

## User retention (0201)

A person's memory can be erased automatically after a stretch without
contact (owner decision 2026-11-14: two years, 730 days, for the family
products). **Off for every tenant until it is set**: an existing tenant
never starts erasing because a release shipped, and nothing marks a tenant
as "family" reliably enough to switch it on by itself. Set it when a family
product is onboarded:

```bash
curl -X PUT https://brain.inite.ai/v1/admin/retention \
  -H "authorization: Bearer $TENANT_ADMIN_KEY" -H 'content-type: application/json' \
  -d '{"userInactiveDays": 730}'
```

`brain:admin` on the tenant itself (a platform operator reaches another
tenant through the usual tenant override); `GET` reads it; `null` turns it
off; 30..3650 days. Stored as `retention_policy:users` in the tenant's
database.

- **Last contact** is the latest write for the user: a turn (`episode`), a
  fact (`knowledge_fact.recordedAt`) or a stored document. A read made on
  the person's behalf is not contact.
- **The job** `user_retention`: a daily cron (04:41 UTC) enqueues one job
  per tenant, deduplicated per day; a tenant with no rule returns at once.
  The handler reads last contact with three `GROUP BY userId` passes (a
  whole-tenant read, so in the worker, never on a request path) and runs
  the **user forget** for each user past the window, oldest first, at most
  25 per run; more enqueue a continuation a minute later.
- **The erase is the user forget**, the same as `POST
/v1/users/:userId/forget`: documents, dead letters, episodes and every
  derived row go, and the forget's tombstone (0200) stops work still in
  flight from writing the person back.
- **Log** (counts only): `retention <tenant>: window=730d expired=N
forgotten=N failed=N remaining=N`.

## Run scope (0203, #1043)

Per-run memory for orchestrated subagents shipped in two releases (expand,
then use): the fence first, then the run tools and writers.

- **Columns.** `runId` and `runAgent` (both optional, indexed) on
  `knowledge_fact`, `knowledge_entity`, `knowledge_edge`, `episode` and
  `episode_segment`; `promotedAt` on `knowledge_fact`; the `agent_run`
  table, whose `expiresAt` is asserted to be at most 7 days after
  `createdAt`. Rows written outside a run have `runId = NONE`.
- **The fence.** `src/auth/run-scope.ts`. A read that is not acting in a run
  sees `runId IS NONE` only, whatever the caller's authority (tenant-wide
  keys included, unlike trust circles). It is composed into `scopeFenceSql`,
  so `userReadFence`, the search where-builder, the segment gate and every
  seam that appends the scope-tag fence carry it; the in-memory checks (fact
  and entity by id, live stream, episode lane, answer-cache dependencies)
  apply `visibleUnderRun`. Background passes (dreams, compaction,
  communities, aggregates, edge and fact resolution, windows, segments,
  scenes, affect) never read run rows. `test/fence-literal-gate.unit-spec.ts`
  refuses a hand-written `runId IS NONE` outside `src/auth/` and the
  where-builder.
- **Acting in a run** (`src/auth/acting-run.ts`). A run is in force for a
  request that names it (`Brain-Run` / `Brain-Agent`, `?run=&agent=`; the
  run-context interceptor) or for one MCP call (its `run` argument; the run
  gate in `src/mcp/run-context.ts`), and only after `agent_run` says it is
  the caller's (same acting client or key; a user-bound token's own user; a
  circle key's own circle) and not expired. The fences then also show the
  run's shared rows and the slot's own; `pinUserScope` reads and writes as
  the run's user.
- **Writers.** `runScopeForWrite()` stamps the run on facts (after
  `fn::settle_fact`, whose pool is run-local since 0204; a failed stamp
  deletes the rows and fails the write) and on turns (keyed inside the run so
  a run turn never deduplicates onto a durable one). Entities stay
  tenant-wide (identity is not scope, as for users) and a run writes no
  edges. A mention in a run is extracted inline, never through the
  document pipeline. A name stated in a run never renames an entity.
- **Promotion** (`src/runs/run-promotion.service.ts`): a copy through the
  normal resolver outside the run, recorded `mcp_agent:<client>`, with
  `meta.promotedFrom` / `promotedFromRun` / `promotedBy`; it keeps the
  fact's user and the credential's circle. The run fact is marked
  `promotedAt`. Pointers into the run's own turns are not carried, so
  `promotedFrom` dangles once the run is deleted; the copy stays grounded
  by its recorder.
- **Quotas.** 200 open runs per tenant; 5,000 facts plus turns per run.
- **The job** `run_retention`: an hourly cron (minute 17, UTC) enqueues one
  job per tenant; the handler deletes, for each run past `expiresAt`, every
  fact not promoted and every turn, segment, edge and entity of the run
  (`SELECT VALUE id … LIMIT 500` → `DELETE $ids`, the 3.2.4 planner trap),
  then the `agent_run` row. 20,000 rows per job at most; more waiting
  enqueues a continuation. `end_run` sets `expiresAt` to one hour from
  then. Scratch keeps no tombstone; the user tombstone (0200) still blocks
  writes into any run.
- **Caches.** A synthesize call in a run neither serves nor admits the
  answer cache; entity summaries are keyed by run and slot; dossiers
  (artifacts) compile from durable facts only.
- **Forget is run-blind.** User and entity forget see rows in every run.
- **Rollback.** A rollback from the release with the run tools re-pins the
  fence-only release, which still hides run rows, so scratch never reads as
  tenant memory.

## Client strategies (0206, #1059)

Experience memory for client agents shipped in two releases: 0205 (the
`agent_experience` table, the fences, user forget), then 0206 with the tools,
the REST routes and the distill pass.

- **Tables.** `agent_experience` (0205) holds a recorded task with its
  verified outcome; `client_strategy` (0206) holds the do/avoid lessons
  distilled from them, apart from Brain's own `strategy_memory` (whose
  0092 unique title index spans every row). One single-field index,
  `userId` (the 0120 rule). Neither table is read by fact retrieval, search,
  synthesize citations or the answer cache.
- **Fences** (`src/auth/experience-scope.ts`). `clientStrategyReadFence`:
  recall and rating see the user's own strategies plus the tenant-shared ones
  (`userId` NONE), never another user's; with no user, the shared ones only.
  `clientStrategyOwnedBy`: the distiller merges a user's experience only into
  that user's strategies and a shared one only into a shared one.
  `distillableExperienceCondition`: verified, undistilled, durable
  (`runId` NONE) experiences with an owner (a user, or `share = 'tenant'`).
- **Evidence.** The 04:00 UTC Dreams queue and manual runs take the same
  tenant lease. Queue attempts attach their audit rows to the existing run.
  Read `job_run.result.graphState` alongside `liveEdges`. A graph can be empty,
  unchanged since the prior build, evaluated, disabled or outside the request.
  Removal counts as a change. Reuse alone does not. An incomplete summary
  retains the completed graph work but counts as failed in runner metrics.
- **The pass.** `ClientStrategyCronService`, 04:20 UTC, independently scheduled
  (the 04:00 jobs may still be running). The aggregate `[client_strategy.pass]`
  log gives tenant, harness, experience, cluster, strategy and failure counts
  even on an idle pass. Runs under
  the lease `client_strategy_pass`; off with `DREAMS_ENABLED=0`. Per tenant:
  the sweep (an active strategy with harmful − helpful ≥ 2, or 90 days since
  it was created or last validated, is deprecated), then the distill: at
  most 200 experiences read, grouped per (owner, agent role) and task
  similarity (cosine ≥ 0.75, at most 8 per cluster), at most 8 clusters,
  one model call each (`src/strategy/client-strategy-model.service.ts`, its
  own site in the spend ledger, charged to the tenant's daily budget). An
  item names the records that back it; it merges into an existing strategy
  of the same owner, role and polarity (support is the union of
  experience ids; the text is never rewritten) or becomes a new strategy,
  active at once (verified-one: every distilled experience is verified; the
  battery's `support-two` trailed raw-rag by 2–11pp). Every experience of a cluster is stamped
  `distilledAt`. There is no flag: a tenant whose agents record no verified
  experience has nothing to distill.
- **Harness.** A tenant whose reading belongs to its agent (harness mode or
  no platform models) is skipped by the server pass; its agent takes
  `experience_distill` work (one cluster per batch, the server's prompt and
  schema) and the reply goes through the same apply. A user-bound taker
  gets its own private experiences, a tenant-wide taker the shared ones. A
  batch whose experiences were distilled meanwhile applies nothing.
- **Forget.** User forget deletes the user's experiences and client
  strategies. A tenant-shared strategy citing their experiences is deleted
  when its text was written from any of them (`textExperienceIds`: every
  experience the model was shown) or when no supporter remains;
  otherwise their ids are dropped and `nSupport` recounted.
- **Rollback.** The previous release never reads `client_strategy`; its
  forget does not erase the table, so roll forward or delete a forgotten
  user's rows by hand (`SELECT VALUE id FROM client_strategy WHERE userId =
$u` → `DELETE $ids`).

## Data migrations (0197)

Schema migrations (`src/db/migrations/`) define schema only, from 0197 on.
Fixes to existing rows are **data migrations** (`src/db/data-migrations/`),
run in the background by the job `data_migrations`:

- an hourly cron (`:23` UTC) enqueues one job per tenant on the fan-out
  roster, deduplicated per hour; a tenant this process has seen with every
  data migration verified done is not enqueued again until a deploy adds a
  new one;
- the job runs each data migration not yet done, 500 rows per step, within a
  20 s budget per tenant; a run cut off by the budget enqueues its own
  continuation 30 s later;
- after the steps it re-counts the rows still needing the fix, and the
  migration is marked done only when that count is 0.

Why: on SurrealDB 3.2.4 an `UPDATE t … WHERE` planned through an index on
the filtered field is a silent no-op. 0182's backfill left 20 closed edges
unchecked across 3 tenants and 0164's second backfill left one closed edge
without `validUntil`, both recorded as applied. A data migration selects ids
first and updates exactly those records.

Each tenant's ledger is the table `data_migration` (one row per id:
`status` pending/done, `fixed`, `remaining`, `lastRunAt`, `verifiedAt`):

```sql
SELECT * FROM data_migration;
```

`brain_data_migration_remaining{migration}` is the rows a data migration
still has to fix, summed over the tenants this process ran it for (no tenant
label). It should fall to 0; a value that stops falling with the log line
`a step fixed none of N pending rows` is a fix that does not take.

The data migrations shipped so far:

| id                                  | fixes                                                                     |
| ----------------------------------- | ------------------------------------------------------------------------- |
| `edge_valid_until_from_invalidated` | pre-0164 closed edges with no `validUntil` (re-applies 0164's second fix) |
| `edge_resolution_checked`           | closed edges never marked `resolutionCheckedAt` (re-applies 0182)         |
| `edge_valid_from_created`           | open edges written with no `validFrom` (dreams `identity_of` links)       |

They move ids, instants and flags the rows already hold and write no user
content, so the GDPR forget cascade is unchanged.

## Request metrics and SLOs

`/metrics` exports request RED metrics for every route and every MCP tool:
`brain_http_requests_total{method,route,status_class}`,
`brain_http_request_duration_seconds` (same labels),
`brain_mcp_tool_calls_total{tool,outcome}` and
`brain_mcp_tool_duration_seconds`. `route` is the matched route template
(`/v1/facts/:id`), never the raw path, and a request no route matched is
`unmatched`. An MCP call that fails inside the tool still answers HTTP 200,
so `outcome="internal_error"` is the only place it shows. The SLOs built on
them, their burn-rate alerts and the error budget policy are in
[slo.md](slo.md).

## Server model provider health

Every model-provider call records its outcome: the OpenAI chat router, the
decision plane (Jev), the remote bge-m3 embedder and the OpenAI embedder
(#945). A failure is classified as `billing` (402, or OpenAI's
`insufficient_quota` 429), `key` (401/403), `quota` (429), `outage` (5xx,
network, timeout, an open circuit) or `other`. Harness mode's deliberate
refusal is not counted.

- **Metric:** `brain_provider_failures_total{capability,class}`, where
  `capability` is `embed` or `chat`. Counted per call, so a primary refusal
  the fallback then served still shows.
- **Alert:** `ProviderBillingOrKeyFailing` (critical) fires when any
  `billing` or `key` failure happened in the last 10 minutes. Neither class
  heals by waiting.
- **Status:** `about_brain` and `workspace_status` report
  `serverModels: { state, capabilities: { embed, chat }, since? }`. A
  capability is `degraded` while one of its providers' latest outcome is an
  unavailability failure, and `ok` again after that provider's next success.
- **What callers see:** `synthesize` answers `reason: model_unavailable`
  with `degraded` and a `notice`, never `low_coverage`
  ([api.md § Server model outages](api.md#server-model-outages)). A hybrid
  search adds the notice to `degraded: ["vector_leg"]` when the embedder was
  refused for billing, key or quota reasons.

When the alert fires:

1. Read the `capability` label and the logs. `remote bge-m3 failed (billing: …)`
   is the embedder; `[decide.<lane>] billing: …` and
   `Synthesize verifier failed (billing)` are chat.
2. Top up the provider account, or rotate the key (`OPENAI_API_KEY`,
   `TYPESAFE_API_KEY`, `BGE_M3_REMOTE_API_KEY`).
3. For embeddings, the in-process model needs no key: with
   `EMBEDDER_PROVIDER=bge-m3`, unset `BGE_M3_REMOTE_API_KEY` and the local
   ONNX model serves in the same 1024-d space. No re-embed is needed. While
   the remote is failing, the local model already answers when it is warm.
4. For chat, `EXTRACTION_SOURCE=harness` stops every server-side chat call.
   Connected agents then read and answer with their own models.

## Platform operator and tenant suspension

The levels, the operator-only routes and the deploy-only settings are
listed in [security/tenant-vs-operator.md](security/tenant-vs-operator.md).

`brain:admin` is a tenant's own admin: every workspace's owner can hold it,
including a self-registered personal workspace (`co_u_…`). Routes that read
or change what tenants share additionally require the **platform operator**
(`src/auth/platform-operator.ts`), which is either

- a credential holding `brain:platform_admin` (never mintable through a
  token or an issued key), or
- a `brain:admin` credential whose own tenant is listed in
  `BRAIN_OPERATOR_TENANTS` (comma-separated companyIds; environment only,
  the settings store refuses it). Set it to the organisation the admin panel
  signs in as. Unset, no tenant is the operator.

Operator-only: `GET/PUT/DELETE /v1/admin/config`, the tenant suspension
routes below, `POST /v1/admin/reindex/embeddings`, `GET /v1/admin/router/stats`,
`/cost`, `/calibration`, `POST /v1/admin/maintenance/calibration-refit`,
`POST /v1/admin/changefeed/drain`, scenario runs and baselines,
`POST /v1/admin/maintenance/scenarios/batch`, `GET /v1/admin/health/components`,
`/throttler`, `/now`, `/scheduler`, `/leases` and
`GET /v1/admin/source-connections/browse`. Anyone else gets 403.

Because the platform configuration is the operator's, so are the switches
that widen what the server may reach: `SOURCE_EGRESS_ALLOW_PRIVATE`,
`SOURCE_FS_ROOTS`, `MCP_PACK_TOOLS_ALLOW_HTTP`, the model base URLs. On a
deployment that serves tenants you do not trust, leave the first three off:
they apply to every tenant.

**Suspend a tenant** (operator only):

```bash
curl -X POST -H "Authorization: Bearer $OPERATOR_TOKEN" \
  https://<brain>/v1/admin/tenants/<companyId>/suspend
curl -X POST -H "Authorization: Bearer $OPERATOR_TOKEN" \
  https://<brain>/v1/admin/tenants/<companyId>/resume
curl -H "Authorization: Bearer $OPERATOR_TOKEN" \
  https://<brain>/v1/admin/tenants/<companyId>/status
```

While suspended, every credential of the tenant is refused (401) on REST and
MCP, whoever issued it; the keys brain issued for it are revoked for good;
the tenant leaves the fan-out roster, so the worker claims none of its
queued jobs and no source sync is scheduled for it. Nothing is deleted.
The pod that took the call enforces it at once, other pods at their next
roster refresh (up to 60 s). Tokens are issued by the auth-service: disable
the account there as well.

## Model source per tenant

Server-side chat models are billed to the operator, so only a paid plan
includes them (#945 phase 2). Each tenant resolves to one source:

| Source         | When                                                                                                           | Chat calls                                                          |
| -------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `harness`      | `EXTRACTION_SOURCE=harness` (whole server), or the tenant's `modelSource: harness`                             | refused (`harness_mode`); reading goes to the agent                 |
| `platform`     | the tenant's plan holds an entry of `MODEL_PLATFORM_ENTITLEMENTS`, or the operator set `modelSource: platform` | served by the server's models                                       |
| `not_included` | anything else, including a tenant never seen with a user token                                                 | refused (`platform_models_not_included`); reading goes to the agent |

- **Where the plan comes from.** The `entitlements` claim of an Auth-signed
  user token, on every request. Brain remembers the last seen list on the
  tenant's registry row (`tenant_registry.modelEntitlements`, migration
  0199), written only when it changes, so background passes (dreams, the
  entity judge, extraction, readers) resolve the same answer without a
  request. M2M tokens and API keys carry no plan and never change it.
- **Unknown tenants are free.** A tenant Brain has never seen a user token
  for resolves as `not_included`: free accounts never spend platform
  credits. `MODEL_PLATFORM_ENTITLEMENTS=*` includes every tenant
  (self-hosting with static keys).
- **Rollout: `MODEL_PLATFORM_GATE=observe` (default).** Nothing is refused.
  A chat call the gate would refuse is counted per tenant and logged once
  (`model gate (observe): tenant … has no platform plan`). Before switching
  to `enforce`:
  1. Read the log lines, or `GET /v1/admin/model-source/:companyId`
     (`reason`, `observedRefusals`), for every active tenant.
  2. Grant server-to-server tenants that have no agent, such as a chat
     product ingesting documents with OAuth client credentials, platform
     models: `PUT /v1/admin/model-source/:companyId {"modelSource":"platform"}`
     with `brain:platform_admin`. That setting wins over entitlements.
  3. Set `MODEL_PLATFORM_GATE=enforce`.
- **Tenant's own choice.** A tenant admin (`brain:admin`) may set its own
  workspace to `harness` (its agent does all reading) or back to `auto`.
  `platform`, and any other tenant, is the platform operator's.
- **Not gated:** embeddings (the in-process bge-m3 has no bill, #947), and
  work outside any tenant.
- **What callers see.** `synthesize` answers `reason: model_unavailable`
  with `degraded: ["generator"]` and `notice.code:
platform_models_not_included`. `take_memory_work` / `submit_memory_work`
  are offered to that tenant's agent and carry its extraction and
  judgements. `about_brain` / `workspace_status` report
  `serverModels.source` (`platform` | `harness` | `not_included`) and
  `serverModels.sourceReason`.

## Capability probes

The failure class: **the service reports healthy while a whole capability is
dead.** Three instances in one week — the scoped pool going anonymous ~59
minutes after boot with `/health` green (#502), `/ready` green through
embedder warmup because it ORed in an always-ready fallback (#503), and
`POST /v1/ingest/mention` 400ing for six days from a two-flag interaction
(#510). The common property is a green signal that does not exercise the
thing it claims to cover.

`/ready` gained real checks in the first two fixes, but **readiness is polled
at deploy time**: a pool that lapses an hour after a successful deploy is
invisible to it by construction. The capability probe — on by default,
`CAPABILITY_PROBE_ENABLED=0` disables it — arms a timer (default 60s, every
pod, no leader lease — the failure is per-process) that RUNS each capability
and publishes what happened.

**Readiness vs traffic.** This is a single-replica deployment, and the
process degrades on its own: hybrid search answers lexical-only (marked
`degraded`) while the embedder warms or is down, scoped reads answer 503
while writes keep working. Traefik therefore health-checks `/health`
(liveness — a wedged process answers 503 at the edge instead of hanging
clients) and deliberately **not** `/ready`: pulling the only replica out of
rotation on a partial failure would turn it into a total one. `/ready` is the
deploy-time check (the workflow waits up to five minutes for it and fails
the job — not the rollout — if it never goes green) and the readinessProbe
for a multi-replica layout. The continuous signal between deploys is the
probe below; the actuator for what it finds is the runbook, because after
#502 every self-healable failure already heals itself.

| Capability    | What the probe actually does                                                                                                                                                                                                                                                                                               | Covers `/ready` check |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| `scoped_read` | `withScopedCompany(canary tenant, ['brain:read'], SELECT VALUE id FROM knowledge_fact LIMIT 1)` — acquire → renew-or-fail-closed → `use(co_<tenant>)` → schema check → scope binding → an authorization-gated read of a real table. An empty result is a pass: the question is "was this authorized", not "is there data". | `dbOk`, `scopedOk`    |
| `embed`       | Embeds a short string **uncached** and compares the width of the returned vector against the configured (primary) space. Not `isReady()` — that is the component's opinion of itself, and in #503 the opinion was green while every vector came back 1536 wide for a 1024-wide corpus.                                     | `embedderReady`       |

Outcomes, and why `busy` is not a failure:

| Outcome        | Meaning                                                                                   | Moves the up-gauge?                |
| -------------- | ----------------------------------------------------------------------------------------- | ---------------------------------- |
| `serving`      | Exercised end to end, produced the expected result.                                       | yes → 1                            |
| `unauthorized` | Alive but refusing — the session can no longer authorize. **This is #502's exact state.** | yes → 0                            |
| `degraded`     | Answered, wrong property — a vector outside the configured space. **#503's exact state.** | yes → 0                            |
| `busy`         | Pool acquire timed out. The pool is answering, just not us.                               | **no** — the previous value stands |
| `error`        | Anything else (unreachable, statement threw, probe deadline).                             | yes → 0                            |
| `skipped`      | Nothing to exercise (no tenant in the roster, no embedder in this process).               | no                                 |

A saturated pool must not page anyone — the same call `pingScoped()` makes
in readiness (#502) — so that distinction lives in the metric itself, not in
an alert threshold: `brain_capability_probe_ok` is written **only** on a
conclusive outcome.

### Metrics and alerts

| Series                                                              | Use                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `brain_capability_probe_ok{capability}`                             | 1/0 up-signal. Absent until the first conclusive probe, so a booting pod is _absent_, not _down_.                                                                                                                                                                                                                                       |
| `brain_capability_probe_total{capability,outcome}`                  | Rates per outcome. A steady `busy` rate is a capacity signal, not a health one.                                                                                                                                                                                                                                                         |
| `brain_capability_probe_last_success_timestamp_seconds{capability}` | Catches what the up-gauge cannot: a wedged prober, or a pool that has been nothing but busy.                                                                                                                                                                                                                                            |
| `brain_capability_probe_armed_timestamp_seconds{capability}`        | Written at bootstrap, before the first tick, so a capability that has **never** succeeded reads as a large age in `CapabilityProbeStale` (`last_success or armed`) instead of as absence. Withdrawn for a capability whose probe reports `skipped` (no embedder wired, no tenant yet), so a legitimately idle capability does not page. |

No `companyId` label anywhere (the standing cardinality rule): one scoped
session serves every tenant on the pod, so the canary tenant proves the
property for all of them and the scraper's `instance` label already pins
_which pod_. The tenant is named in the log line.

**The canary tenant** is the first (sorted) id of the tenant registry's
_active_ roster — the same roster provisioning and every sweep should use;
the static `BRAIN_API_KEYS` set stands in only where the registry knows
nothing (dev, a fresh install). `CAPABILITY_PROBE_TENANT` pins one, and it
**must name a tenant the process already knows**: the scoped path provisions
the database it is handed, so a typo used to create `co_<typo>` with the full
migration set on every boot. An unknown or suspended override is refused
before any connection is taken and reported as a conclusive `error` — it
pages, on purpose, as a configuration error.

**`degraded` is reachable both ways.** With the strict space guard on (the
default) a not-warm primary never returns a wrong-width vector — the
embedder refuses the call with its "embedding space strict-guard" 503, and
the probe reads that refusal as `degraded`. With the guard off the fallback
answers in its own space and the width measurement catches it.

**The admin cockpit shows the same thing.** `/v1/admin/health/components`
reads the readiness report `/ready` answers from (database, scoped pool with
its own row, embedder with the warmup bookkeeping — attempts, last error,
next retry) and annotates each row with the probe's last outcome (`probe
serving 12s ago`). It does not probe on its own, so the grid, `/ready` and
the alert cannot disagree.

Rules in `monitoring/grafana/provisioning/alerting/rules.yaml`:

- **ScopedReadCapabilityDead** (critical, `for: 5m`) — `min(brain_capability_probe_ok{capability="scoped_read"}) < 1`. Five consecutive conclusive failures at the default cadence. A lapsed session is no longer sticky (the pool re-signs on the next acquire), so five failures in a row mean the pool cannot sign in at all; the wait buys immunity from a single-tick blip.
- **CapabilityProbeFailing** (warning, `for: 20m`) — the same check for every _other_ capability, so a newly added one is alerted on without anyone remembering to write a rule. Long window because `embed` is legitimately 0 during a cold bge-m3 warmup.
- **CapabilityProbeStale** (warning) — no confirmed serve for 30m.

### When ScopedReadCapabilityDead fires

1. The `instance` label names the pod. Reads are failing **there** while
   writes, `/health` and MCP may still answer — see § Long-lived DB sessions
   for why.
2. **Do not start with a restart.** The pool re-signs a lapsed session on
   the next acquire and rebuilds a dead socket, so a probe that stays
   `unauthorized` means the pool cannot _sign in_ — a restart reproduces the
   same failure. Read the probe's error log: it carries the DB's own message.
3. `There was a problem with authentication` / `not found` → check
   `SURREALDB_SCOPED_USER` / `SURREALDB_SCOPED_PASS` against the server and
   that migration 0005's `brain_caller` still exists (`INFO FOR NS` on the
   brain namespace). Brain OVERWRITEs the user on boot from those two
   variables, so a rotated secret takes effect on the next deploy.
4. `timed out` → the rebuild could not replace a wedged socket (half-open
   TCP to the DB). Check the DB container and the network first; restart
   the pod only if the DB is healthy and the timeouts persist.
5. `brain_capability_probe_total{outcome="busy"}` climbing instead means
   saturation, not authorization — that is a pool-size / slow-query problem
   and never fires this alert.

## Boot-time validation

The service runs `validateEnv()` before NestJS starts. Missing or
malformed values produce a single multi-line error and exit code 1.
This is intentional — better to refuse to start than to dribble out
500s under load.

## Graceful shutdown

`SIGTERM` and `SIGINT` run Nest's shutdown lifecycle exactly once —
there is no second signal handler, and adding one races `app.close()`
with itself. `GracefulShutdownService` owns the sequence:

1. `/health` and `/ready` answer 503 immediately. Traefik health-checks
   `/health`, so this is what takes the replica out of rotation.
2. The process keeps serving for 6s while the balancer notices.
3. The worker loop stops claiming, waits up to 12s for in-flight
   dispatches, hands any claim that outlived that back to the queue
   (`status='pending'`, visible now, `error.name='PodShutdown'`) rather
   than leaving it `running` until its lease expires, then releases the
   `worker_loop` lease.
4. HTTP close, OTel flush, SurrealDB pool close.

A 25s deadline forces `exit(1)` if any of that hangs, inside compose's
`stop_grace_period: 30s`, so docker / fly / k8s never `SIGKILL` you with
no log line.

## A least-privilege database user

On a SurrealDB server shared with other applications, brain should not hold a root user. Set `SURREALDB_AUTH_LEVEL=namespace` and give brain a namespace owner:

```sql
-- as root, once
DEFINE NAMESPACE IF NOT EXISTS inite;
DEFINE USER brain_app ON NAMESPACE inite PASSWORD '<generated>' ROLES OWNER;
```

`SURREALDB_USERNAME` and `SURREALDB_PASSWORD` are then that user. Brain creates each tenant's database, the namespace-scoped `brain_caller` user (0005) and runs every migration within those rights. It never defines the namespace itself, so the namespace must exist first. A leaked brain credential then opens brain's namespace only. Other applications on the same server get their own users, for example `DEFINE USER app ON DATABASE app_db ROLES OWNER`.

## Schema migrations

Every database (each tenant's `co_<companyId>`, and the platform's
`system`) is migrated lazily: the first request that enters it runs
`SurrealService.ensureSchema`, which applies every pending file in
`src/db/migrations/` in order on a dedicated root connection. Each file
lands together with its `schema_migrations` row in one transaction.

**Across replicas** a per-database lease (`leader_lease` in `system`, TTL
30 s) decides who applies. A replica that loses the race waits up to 60 s
for the holder, then re-reads the ledger and applies only what is left. The
holder renews the lease on a timer every 10 s **while a file runs**, not
only between files, so a single long data leg keeps the lease. If a
renewal finds another holder, or keeps failing until the lease would
expire, the run stops at the next file boundary with `Lost migration lock`.
A transaction already in flight cannot be cancelled, but no new file starts.

**Checksums** are validated once per database per process (not once per
connection): a ledger row whose recorded checksum differs from the shipped
file is counted in `brain_migration_drift` and logged by migration id, and
is never re-applied.

**A failing migration does not storm.** When a schema apply fails for a
database, that database enters a cooldown of 30 s, doubling with each
consecutive failure up to 15 min. During the cooldown every request for
that tenant answers **503** at once (`Workspace schema migration is
failing; retrying in Ns`, with no tenant data) instead of re-running the
failing file inside the global schema queue. The first request after the
cooldown retries once; a success clears the state. The cooldown is per
replica, held in memory. A restart clears it. `/ready` is unchanged: one
failing tenant does not take a replica out of rotation.

| Metric                                      | Meaning                                                                                                                                                      |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `brain_migration_failures_total{migration}` | Failed schema applies since boot, by migration id. `none` = not attributable to one file (lease wait timeout, dropped connection). Never labelled by tenant. |
| `brain_migration_blocked{migration}`        | Tenants whose next migration fails to apply, by the file that fails. They answer 503 while their backoff runs.                                               |
| `brain_migration_drift{migration}`          | Tenants whose applied file differs from the shipped one (an edited shipped migration).                                                                       |

The **`MigrationBlocked`** alert (critical) fires when
`brain_migration_blocked` stays above 0 for 5 minutes. To act on it: find the
migration id in `brain_migration_failures_total` and the cause in the log
line `Schema apply failed for <ns>/<db>`. Fix the file's problem by shipping
a NEW migration (never edit a shipped one), or repair the tenant's data by
hand, then wait for the next retry or restart the replica.

**Numbering has gaps on purpose: 0194 and 0196 do not exist, and must
never be filled.** On 2026-11-13 a wave of parallel PRs was handed
migration numbers in advance, each to be used only if the change turned
out to need one: `0194_record_id_two_arg` for #940 (record ids bound as
table + key) and `0196_embedding_space_on_write` for #942 (every vector
write declares its embedding space). Both changes landed in code alone, so
neither file was ever written, while 0195, 0197, 0198 and 0199 shipped
around them. The migrator applies every file a database has not recorded,
in name order, so a file numbered 0194 or 0196 today would run on
production tenants AFTER 0199, out of the order its number claims, and
on a fresh tenant BEFORE 0195: two different histories for one file. A
new migration takes the number one above the highest file in
`src/db/migrations/`, never a free slot below it.

`GET /v1/admin/migrations` reads each tenant's ledger **as it is**, without
migrating it first. A tenant behind the manifest shows its pending files. A
tenant whose ledger cannot be read is listed with `error: "ledger read
failed"` and empty `applied`/`pending` (the cause is in the server log).
Either case sets `driftDetected`.

## Deploys, and how to undo one

The engine deploy does not build. CI builds the image once, pushes it,
pulls the published **digest** back, smoke-tests that, and records it in a
`deploy-manifest` artifact. `deploy-brain.yml` waits for CI's verdict on
its own commit, reads that manifest, and pins
`inite-brain-service@sha256:…` in the compose file. A tag is never
deployed: `:latest` resolves to whatever the registry holds at pull time
and cannot carry the claim "this is what CI tested".

Consequences worth knowing:

- **A red `main` does not deploy.** The `verify` job fails and nothing
  downstream runs. So does "CI never ran for this commit" and "CI is still
  running 45 minutes later" — not being able to confirm green is not
  permission to ship.
- **The commit and the running image are the same thing.**
  `docker inspect $(docker-compose ps -q inite-brain-service) --format '{{.Config.Image}}'`
  on the box gives you the digest of every replica, to match against the
  CI run that produced it. The containers are no longer named
  `inite-brain-service` (a fixed name allows only one), so reach one by
  index instead: `docker-compose exec --index=2 inite-brain-service sh`.

### Verifying the image

Every image Brain publishes carries an SPDX SBOM and SLSA v1 build
provenance (BuildKit attestations) and a keyless Sigstore signature made
with the publishing workflow's GitHub OIDC identity — there is no signing
key to leak or rotate. The deploy runs `cosign verify` on the digest it is
about to pull and stops if the signature is missing or names another
workflow.

To check an image yourself (replace the digest or tag):

```bash
# who built it: the production image (CI publish on main)…
cosign verify mikefluff/inite-brain-service@sha256:<digest> \
  --certificate-identity-regexp '^https://github\.com/inite-ai/inite-brain-service/\.github/workflows/ci\.yml@refs/heads/main$' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
# …or a versioned release (multi-arch manifest list)
cosign verify mikefluff/inite-brain-service:v2.7.0 \
  --certificate-identity-regexp '^https://github\.com/inite-ai/inite-brain-service/\.github/workflows/release-image\.yml@' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com

# what is inside and how it was built
docker buildx imagetools inspect mikefluff/inite-brain-service:v2.7.0 --format '{{ json .SBOM }}'
docker buildx imagetools inspect mikefluff/inite-brain-service:v2.7.0 --format '{{ json .Provenance }}'

# GitHub's own attestation of the same build
gh attestation verify oci://docker.io/mikefluff/inite-brain-service:v2.7.0 --owner inite-ai
```

The release workflow is called from `release-please.yml`, so its
certificate names that ref; the regexp above accepts any ref of
`release-image.yml` in this repository and nothing else.

### Verification after a deploy

Two internal gates on the box (`/health` for liveness, `/ready` for the
database, scoped authorization and the primary embedder), then an external
`smoke` job that goes through DNS, the certificate and Traefik —
`scripts/ci/smoke.mjs`, surface `brain`. It asserts more than liveness: an
unauthenticated `POST /v1/search` must return **401**. A 404 means the API
is not mounted; a 200 means auth is not enforced. Only 401 says the
surface is there and fail-closed.

The landing has its own surface (`/en`, `/skills.tar.gz`, `/install.sh`,
`/openapi.json`) and deliberately does **not** assert `/health` — Traefik
routes that path to the engine, so asserting it made the landing's release
gate on a different service's health.

Both internal gates now run **per replica** (`docker-compose exec
--index=N`) and pass only when _every_ replica answers. One healthy
container out of three is a fraction of production serving 503s, not a
successful deploy.

### What the deploy assumes about replicas

**`BRAIN_REPLICAS`** is a repository _variable_ (Settings → Actions →
Variables), read by `deploy-brain.yml`; unset means **1**. It is written
into the generated compose file as `deploy.replicas` and passed to
`docker-compose up -d --scale`, so both the v1 and v2 compose CLIs land on
the same count, and it is the number every post-deploy check counts
against (`running_replicas` in the generated `deploy-lib.sh`). A
non-integer value fails the deploy rather than silently scaling to 1.
Changing it takes effect on the next deploy; `action: restart` restarts the
containers that already exist, so the count check will fail the run if you
raise the variable and only restart.

**The load balancer contract is `/ready`, not `/health`.** Traefik polls
`/ready` every 3s (2s timeout) per replica and takes an unready one out of
rotation; `/health` stays the _liveness_ probe that Docker restarts on.
The interval is not cosmetic: SIGTERM flips readiness to 503 and waits ~6s
before draining, so one probe has to land inside that window for the
replica to leave rotation before it stops accepting work — raising the
interval past ~5s puts connection errors back into a rolling deploy.
This matters because `/health` returns 200 while the process reports
itself `degraded`, so a replica with a broken scoped pool or a cold
embedder used to keep its full share of traffic. Both Traefik routers
carry `PathPrefix(/ready)`, so readiness is reachable through the domain —
without that the healthcheck would 404 and every replica would look dead.
The corollary: if _all_ replicas are unready the edge returns 503, which
is what a readiness failure means; the deploy gates exist so a release
never reaches that state unnoticed.

**The model cache is one shared volume** (`brain-model-cache` at
`/app/.cache`, where the image points `TRANSFORMERS_CACHE`, `HF_HOME` and
`XDG_CACHE_HOME`). Without it every replica downloads its own ~700MB of
BGE-M3 + NER + reranker weights on first boot, against a 300s readiness
gate — the second and third replicas would simply never make it. The image
creates the directory owned by `node` (uid 1000), so a fresh named volume
inherits that ownership and the non-root container can write it. Wiping it
is safe (the next warmup re-downloads) but costs that download.

**Every replica names itself.** `PROCESS_IDENTITY`
(`src/common/process-identity.ts`) — `<hostname>#<pid>#<uuid>`, where the
hostname is the container id — is a default label on all Prometheus
series, a field on every JSON request line, and `service.instance.id` on
OTel spans, so a metric spike, the log lines behind it and its traces can
be tied to one process. Alloy discovers brain containers over the Docker
socket and labels each _target_ with its container name
(`<project>-<service>-<n>`, so replica 2 is
`inite-brain-service-inite-brain-service-2`), which is the label to filter
on in Grafana (the app's own value arrives alongside it as
`exported_instance`, and is what you see when you curl one replica's
`/metrics` directly). Gauges that only the lease holder writes (changefeed
lag, corpus census) export _nothing_ on the other replicas rather than a
boot zero — so alert rules aggregate them with `max()`, not `avg()`.

### Rollback

State files live in `/opt/projects/inite-brain-service/`:

| File                  | Meaning                                                                                    |
| --------------------- | ------------------------------------------------------------------------------------------ |
| `.deploy-txn`         | run id, attempt, action, image and previous image of the run that currently owns this host |
| `.pending-image`      | the digest this run is deploying                                                           |
| `.previous-image`     | whatever was pinned before this run started                                                |
| `.last-good-image`    | the last digest that passed **both** the readiness gate and the external smoke test        |
| `.good-image-history` | the last five such digests, oldest first — what a manual rollback picks from               |

`.last-good-image` and `.good-image-history` are written only by the
`finalize` job, only when the smoke test passed. They are known-good
targets rather than merely previous ones — which matters, because rolling
back to a previous deploy that was itself broken achieves nothing.

**Runs queue, and each one only resolves its own transaction.** Every run
of the workflow shares one concurrency group and never cancels an
in-flight one, so a push deploy and a manual dispatch cannot interleave
over these files. On top of that, `finalize` reads `.deploy-txn` and
refuses to promote or roll back unless the run id is its own _and_ the
containers are running the image it deployed; otherwise it exits
successfully with `superseded by run <id>, not touching state`. Seeing
that line means another run owns production — read its logs, not this
one's.

**Automatic.** If the deploy job or the smoke job fails, `finalize`
rewrites the compose image to `.last-good-image` (falling back to
`.previous-image`), pulls, restarts, and then waits for `/ready` on the
rolled-back container. It reports the run as **failed** even when the
rollback succeeds — production is safe, but the commit on `main` is still
broken and needs a fix-forward or a revert.

**By hand.** Actions → _Deploy brain.inite.ai_ → Run workflow →
`action: rollback`. This skips verification entirely (it must work while
CI is red — that is what it is for) and steps **back**: the target is the
newest digest in `.good-image-history` that is not the one running, or the
`image_digest` input if you name one, which must itself appear in that
history.
It deliberately does not read `.last-good-image` — after a green release
that file holds the release you are trying to leave, so a rollback for a
latent regression used to redeploy the same image and then overwrite
`.previous-image` with it, destroying the only pointer to the version
before. The `.previous-image` pointer is now written only _after_ the
rolled-back release answers `/ready`, and the rejected digest is dropped
from the history so a second rollback goes further back instead of
returning to it.

**When there is nothing to roll back to** — a first deploy, a host whose
state files were wiped, or a history holding only the running image — the
step says so and exits 1 rather than pretending. Recover by pinning a
digest by hand:

```bash
cd /opt/projects/inite-brain-service
sed -i 's|^\( *image:\).*|\1 <user>/inite-brain-service@sha256:…|' docker-compose.yml
docker-compose pull inite-brain-service
# --scale matches deploy.replicas in the file; pass it explicitly because
# compose v1 ignores that key.
docker-compose up -d --scale "inite-brain-service=$(awk '/replicas:/ {print $2}' docker-compose.yml)"
```

A `rollback` cannot cross a database migration. Migrations run forward on
boot and are not reversed by pinning an older image; if the bad deploy
introduced a schema change, roll back the image to stop the bleeding and
then handle the schema deliberately.

## Tests

| Command                    | What it does                                                                                                                                                     | When to run                                                                                             |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `pnpm test`                | Jest unit suite — fast (no Surreal container, no real OpenAI).                                                                                                   | Every commit (CI runs this on push).                                                                    |
| `pnpm test:e2e`            | testcontainers SurrealDB + in-process NestJS app + stub embedder/extractor.                                                                                      | Every commit (CI runs this on push).                                                                    |
| `pnpm test:e2e:real`       | Spawns brain as a separate node process, hits it via `@inite/knowledge` SDK over HTTP, MCP client roundtrip, **real OpenAI**.                                    | Manual / pre-release; needs `OPENAI_API_KEY`.                                                           |
| `pnpm test:eval`           | Multi-vertical retrieval + memory-lifecycle eval; hard-thresholds enforced (recall@1 ≥ 0.6, MRR ≥ 0.5, memory-lifecycle-correctness = 1.0, …).                   | Post-merge to main (CI gates), pre-release.                                                             |
| `pnpm test:eval:fat`       | Spawns a ~500-customer tenant via the generator and asserts retrieval thresholds at scale (`FAT_TENANT_RUN=1` implied).                                          | When you've changed retrieval scoring and need to confirm the small-graph regression is gone.           |
| `pnpm test:eval:directory` | Jumbo eval — 1k customers with retracts, GDPR forgets, temporal tier trajectories, competing status; asserts memory-lifecycle correctness AND recall@3 at scale. | When you've touched ingest / lifecycle code; before signing off on a release.                           |
| `pnpm test:eval:json`      | Loads a directory from `BRAIN_DIRECTORY_JSON=…/file.json` and runs retrieval + lifecycle assertions; same runner, your data.                                     | Bringing up brain on a real customer dataset; smoke-testing a CSV→JSON export against the eval harness. |
| `pnpm test:e2e:jobs`       | Real-Surreal e2e: enqueue → claim → renew → complete cycle, dedup collision, fail+requeue, zombie reap, leader_lease in `system` DB.                             | After touching anything in `src/jobs/` or migrations 0028-0031.                                         |
| `pnpm lint`                | ESLint flat config.                                                                                                                                              | Every commit.                                                                                           |

## Eval stand

Idioms for accelerated benchmark legs (LoCoMo / LongMemEval / BEAM)
against a local stand — mistakes here burn paid multi-hour runs:

- **`THROTTLE_DISABLED=1` is REQUIRED for accelerated ingest legs.**
  The per-route `@Throttle` decorators do NOT read the env rate-limit
  values — only the throttler master switch disables them. Without it
  the brain's own throttler 429s the eval runner at ~120 req/min
  (`ThrottlerException` — easily misread as an OpenAI 429) and a
  multi-hour ingest dies mid-flight. Never set it in production.
- One heavy chain (ingest or QA) per SurrealDB stand container at a
  time — two concurrent chains have OOM'd a 4-GB stand repeatedly.
- Fresh tenant per write-leg attempt (mint a new single-tenant API
  key), so lazy per-tenant migrations and half-written substrates can
  never contaminate a pair.
- Gate chain steps on CHECKPOINT COMPLETENESS (row count in the
  `--resume` file), not runner exit codes — the runners exit 0 with
  errored rows.

## See also

- [Operator playbook](operator-playbook.md) — day-2 troubleshooting runbooks.
- [Deploy runbook](DEPLOY.md) — the production deployment + observability stack.
- [API reference](api.md) — the endpoint families these flags gate.
- [Document pipeline](document-pipeline.md) — the architecture behind the pipeline flags.

### Cold graph reads

Connection filters load persisted tenant policies, including proposed predicates,
with seed defaults for missing definitions. They do not wait for embedding
backfill. Full registry use still performs bootstrap and refreshes the snapshot.
When investigating graph latency, compare the link receipt and directed readback
separately. A disconnected caller can leave an HTTP 200 in the request log.

### Dreaming community refresh

The communities pass rechecks bounded visible facts and labels per cluster even
when edges stay unchanged. This adds database reads. The first pass replaces
legacy IDs once. Later passes reuse summaries and embeddings when membership,
visible input, latest internal edge timestamp and derived version match.
A fact change outside the selected input does not trigger a model call.

Compare `entitiesClustered` with stored memberships. `candidateEntities`
also includes candidates with no publishable summary. `communitiesSkipped`
counts clusters skipped during generation. A gap can be expected when a
cluster has no visible facts.

### Independent support for machine advice

Use evidenceScope from @inite/knowledge. The role ev1.{s|d}.{scope} binds
the unit and opaque policy identity. The checker supplies a corresponding
ev1:{s|d}:{scope}:{key} reference. Two distinct source fingerprints or two
completed UTC dates within that scope qualify. Do not mix units. Machine
lessons without provenance stay historical, including on unfiltered recall.
Private lessons and ordinary user-authored shared lessons retain their policy.

A missing or partial source, a user-owned record in this machine pipeline,
or a recorded contradiction blocks serving. Rating requires another
eligible origin outside the support and wording inputs. Ordinary client roles
keep their existing activation policy. A cited input cannot rate itself.
The stored status and nSupport are internal lifecycle and row counts, not
certification. The check trusts the product checker to issue truthful
identifiers. It does not prove that different publishers are unrelated,
authenticate the upstream source or turn a forecast into a causal result.

### Dreaming corroboration under concurrent changes

Only original rows without staleAt or derivedFrom qualify as independent
support in the nightly sweep. The final write checks both rows together,
including entity, owner and distinct origin. The resolution pass can also
compare competing rows. A skipped write creates no support edge or success
count. The explicit fact retract cascade follows derivedFrom (0069).
Corroboration points the other way via corroborates. Explicit withdrawal recomputes the remaining support of affected records
in the same transaction as the root and cascade. It retains only previously
counted origins backed by independent live primary witnesses of the same
entity, owner, run and agent. Removing a duplicate does not remove its
origin while another valid witness remains. The original withdrawal and
support links stay available for audit. This does not backfill historical
withdrawals or change the paths for automatic expiry and supersession.
