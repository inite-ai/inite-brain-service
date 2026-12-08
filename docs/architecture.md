# Architecture

How Brain's read path, background plane, and serving surfaces fit
together — the developer's mental model of the service.

Brain has four moving parts: a layered **retrieval pipeline**, an
optional **multi-hop planner** that chains it, a **synthesize**
guardrail on top, and a **dreams + jobs** background plane — served
over REST and a per-tenant [MCP endpoint](#mcp-surface), with CPU-heavy
work pushed to [worker threads](#worker-threads--process-roles).

## Retrieval pipeline

`POST /v1/search` runs a layered pipeline. Each stage is optional /
env-flagged and tracked in metrics so an operator can A/B per-tenant
impact without redeploying. Production defaults in
[DEPLOY.md](DEPLOY.md); per-flag tuning in [Operations](operations.md).

> [!NOTE]
> **Graph-first, with vector as the door.** The unit of retrieval is a
> typed fact on the knowledge graph — never a text chunk. The vector and
> BM25 legs exist for one job: mapping a free-text query onto candidate
> facts (you need _some_ way into the graph from natural language).
> Everything downstream is graph-native — the router works over the
> predicate ontology, candidates bucket per entity with a degree boost,
> edge expansion and PPR are literal graph walks, and the bitemporal
> closure + trust/corroboration multipliers are graph semantics. Queries
> that already carry their anchors take the graph-first entrances
> instead: `graph_retrieve` (named entities → 1-hop neighbourhood), the
> multi-hop planner (entity anchoring → chained hops), and the
> profile/timeline reads, which never touch a vector at all.

> [!IMPORTANT]
> This diagram is checked against the code by
> `test/conveyor.unit-spec.ts`, which compares it to the numbered stages
> of `SearchService.runPipeline` and to the stage declaration in
> `src/search/conveyor.ts`. It used to describe two links that had been
> deleted — a predicate + type router as the first stage (removed in the
> S1 "delete measurement-killed forks" refactor, which is why the stage
> numbering skips 3) and a HyPE alt-embedding leg (retired by migration
> 0143). A specification of how the memory works is load-bearing; it
> does not get to drift.

```
                 query
                   │
     ┌─────────────┴─────────────┐
     ▼                           ▼
vector leg                  lexical leg
(HNSW cos)                  (BM25)
     │                           │
     └─────────────┬─────────────┘
                   ▼
     convex-fusion (CombMNZ-flavoured, w=0.5)
                   │
                   ▼
     decay × confidence × predicate-boost-α
       (per class; PII discriminators α=1.5)
                   │
                   ▼
     group-by-entity ──→ PPR prior (HippoRAG-style, opt-in)
                   │
                   ▼
     cross-encoder (Cohere Rerank v3.5 when keyed, else the
                    local ONNX worker; identity-fallback on error;
                    the entity pass runs only when it DECIDES —
                    it narrows the wide set to the rerank window,
                    or no LLM reranker follows; a set that fits
                    the caller's limit is never reranked)
                   │
                   ▼
     listwise LLM reranker
       (RankGPT-style + 1-hop SubgraphRAG neighbour context
        + type-prior hint, N=3 self-consistency by Borda count;
        the fact-level cross-encoder pass runs beside it)
                   │
                   ▼
     entity-fact backfill (native Surreal inline subquery
                           via $parent.id; per-entity LIMIT 50;
                           predicate-diverse top-N merge)
                   │
                   ▼
     identity-merge re-attribution
                   │
                   ▼
                 results
```

### Notable design points

- **Backfill is a single SurrealDB SELECT with inline subquery** — not
  a second round-trip. Solves the "leg returned the right entity but
  the matching dob/address fact wasn't in top-K candidates" mode that
  buried predicate-match-rate at 0.4 before.
- **Per-class boost α** — most predicates get 0.5 (soft); PII
  discriminators (`dob`, `email`, `phone`) get 1.5 because a router
  call "this is a dob lookup" should reliably win against a same-
  entity name fact.
- **Every facet of a question gets its fact** (profile `facetCoverage`,
  on by default, no env flag; `src/search/internals/query-structure.ts`,
  `facet-coverage.ts`). "People reached by my Facebook ad campaign and
  Instagram influencer collaboration" or "per night in Hawaii compared
  to Tokyo" is also retrieved once per facet, the shared frame
  distributed over each conjunct ("… reached by my Instagram influencer
  collaboration"). Rows both passes found keep the better fused score
  (CombMAX), and each facet's top fact is pinned through the fact
  cross-encoder window, the fact-centric budget and the focus view —
  ranked against the whole question, the facet the wording leans on
  took every slot. English coordinators only; anything else is
  untouched.
- **A period named relative to the question is a facet too**
  (`src/search/internals/relative-period.ts`). "What did I buy four
  weeks ago?" asked as of 1 April is retrieved once more over the facts
  that hold from inside 28 days back ± half a week, ranked by meaning
  alone, with the words naming the period taken out; its top fact is
  pinned like a conjunct facet's. Covered: "N days/weeks/months ago",
  "last/past week, weekend, month", "yesterday". The window only adds
  candidates; unlike an absolute period (`time-range.ts`) it multiplies
  no fact's score.
- **What happened in a session reaches the answer as a scene**
  (`src/synthesize/scene-lane.service.ts`, profile `sceneLane`, on in
  the default `assistant_chat` genre). The three scenes whose enriched
  summary best matches the question (BM25 over `enrichedGist` and
  `gist`, dense over the gist vector) are rendered beside the facts:
  "On 2023-03-10 the user had just returned from a family day hike at
  Muir Woods …". A caller that names no user reads only the
  tenant-shared scenes. A world built while the lane was off serves
  after one composer re-run (`POST /v1/admin/maintenance/scenes`).
- **A series is shown whole for an ordinal question.** "The chorus in
  the second song" keeps every retrieved value of a kept fact's
  entity + predicate beside it, oldest first, in the focus view
  (`src/mcp/compact-read.ts`). An ordinal naming the conversation or a
  period ("our previous chat", "last week") does not count.
- **Bitemporal cutoff is in WHERE** — `validFrom <= asOf < validUntil`
  and `retractedAt IS NONE OR retractedAt > asOf` push down into the
  leg query, no JS post-filter.
- **PII gating** — enforced at the APPLICATION layer (the policy row/PII
  filter): scope-less callers still see that a PII-classed predicate
  (`address` / `dob`) exists, but not its `object` value. A mirrored
  DB-level `PERMISSIONS WHERE $caller_scopes CONTAINS 'brain:read_pii'`
  fence is declared on those fields (migrations 0005/0057) but is **inert
  today** — SurrealDB skips PERMISSIONS for the system `brain_caller` user,
  so it enforces nothing until callers move to Record Access (future). See
  [ABAC § DB-level fence status](abac.md#db-level-fence-status-migration-0057).

Full feature-flag matrix → [Operations § Retrieval feature flags](operations.md#retrieval-feature-flags).

## Multi-hop search

`POST /v1/search/multi-hop` runs a CHAINED search: a planner LLM
decomposes the free-text query into ≤ `maxHops` sub-queries with
combination semantics, then the executor runs them in sequence — each
later hop optionally anchored to the running entity set so the search
engine never wastes work on candidates already disqualified upstream.

Combination modes (planner-emitted, per hop):

- **seed** — first hop, no prior set
- **subset_of_previous** — search is anchored via `entityIds` to the
  running set; result is a strict subset. Most chained reasoning
  ("FROM the previous result, KEEP those that ALSO …") uses this.
- **intersect** — hop runs unconstrained; intersect with running set
  after the fact (preserves recall when the prior set is small).
- **union** — hop runs unconstrained; union with running set (rare;
  included for completeness).

When the planner reports `isMultiHop=false`, the executor falls back to
a single-shot search — same shape as `POST /v1/search` but with the
planner's potentially refined `subQuery` / predicate / asOf.

Set `synthesize: true` to feed the final entity set into
`/v1/synthesize` and get a grounded answer alongside the per-hop
trace.

```bash
curl -X POST http://localhost:3000/v1/search/multi-hop \
  -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "query": "tenants who complained in April and upgraded to platinum after",
    "maxHops": 3,
    "synthesize": true
  }'
```

The response carries `hops[]` (per-hop sub-query + entity-id list +
supportingFactIds) plus an aggregated top-level `supportingFactIds`
(de-duped, in execution order). The supporting-facts shape is what
HotpotQA-style **Joint F1** scoring compares against the gold evidence
chain — see `test/eval/metrics/joint-f1.ts`. Use it to catch the
failure mode end-to-end recall@k cannot see: a system that produces the
right answer via the wrong reasoning chain.

## Synthesize (corrective-RAG)

`POST /v1/synthesize` is `/v1/search` with one extra step: the
retrieved facts get fed to a generator LLM that produces a grounded,
citation-bearing answer (each claim ends with `[factId]`), and then a
verifier LLM judges whether every claim is supported by the source
facts. Three modes:

- **strict** (default) — verifier must return `supported`. A `partial`
  verdict whose evidence answers the question gets ONE revision round
  (the generator rewrites with the auditor's named claims, the auditor
  judges the rewrite — see [extraction-with-memory.md](extraction-with-memory.md));
  anything still not `supported` collapses to `answer: null` with a
  `reason` field. Fail-closed on verifier outage too.
- **lenient** — verifier still runs, but the answer is returned
  regardless. The verifier's verdict is exposed via `reason` so the
  caller can decide.
- **off** — skip verifier (cheapest; for callers that do their own
  grounding).

Hallucinated `factId` citations (the LLM cited an id not in the
retrieved set) are filtered before the response leaves the server. The
`results` field carries the raw `SearchHit[]` so callers can fall back
to manual synthesis when the answer is null.

For continuous quality measurement, score synthesize outputs against
the retrieved context with `computeFaithfulness` (RAGAS convention —
see `test/eval/metrics/faithfulness.ts`). It decomposes the answer into
atomic claims and returns a 0..1 score plus the per-claim verdicts, so
a regression report points at _which_ sentence hallucinated, not just
"this answer was wrong".

## Dreams (off-hours self-improvement)

A daily cron (04:00 UTC, 43 min after compaction) that walks every
tenant and runs three optional sub-passes over the post-compaction
state. Each is independently env-gated; `DREAMS_ENABLED=1` is the
master switch.

| Sub-op      | Env flag                       | What it does                                                                                                                                                                                                                                                                                                                                        |
| ----------- | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `summarize` | `DREAMS_LLM_SUMMARY_ENABLED=1` | Replaces the no-LLM concat summarizer in compaction with an LLM-backed version. Produces 1-2 sentence summaries that capture the trajectory ("upgraded from gold to platinum in April") instead of a verbatim concat. Falls back to concat on any LLM error — compaction never breaks.                                                              |
| `dedup`     | `DREAMS_DEDUP_ENABLED=1`       | Two-stage dedup: (1) cosine-similarity over name embeddings finds suspect pairs (threshold `DREAMS_DEDUP_COSINE_THRESHOLD`, default 0.92); (2) LLM judge with both entities' top facts as context decides `same` / `different` / `unsure`. `same` → emits `identity_of` edge automatically. Bounded by `DREAMS_DEDUP_MAX_PAIRS` per tenant per run. |
| `resolve`   | `DREAMS_RESOLVE_ENABLED=1`     | Auto-resolves `competing` fact pairs aged past `DREAMS_RESOLVE_MIN_AGE_DAYS` (default 7). LLM judge picks a winner using surrounding entity context; loser marked `superseded` with `retractionReason='dreams_resolution'`. Conservative — `unsure` verdict leaves both for human review.                                                           |

Manual trigger (scope `brain:admin`):

```bash
curl -X POST http://localhost:3000/v1/dreams/run \
  -H "Authorization: Bearer $ADMIN_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "operations": ["dedup", "resolve"] }'
```

Metrics: `brain_dreams_total{outcome=ok|failed}`,
`brain_dreams_emitted_total{kind=identity_link|resolution|summary}`.
The emitted ratio against ok-runs tells the operator whether dreams is
doing useful work or just spinning.

## Job queue (Phase J/K) — SurrealDB-native, multi-pod safe

Cron-driven work (dreams, compaction, calibration refit, source-trust
refit, reindex) used to execute inline on every brain process — fine
for single-pod deploys, broken under horizontal scale-out where two
pods would double-run the same daily pass. The Phase J/K stack
replaces that with an enqueue/claim model living entirely in
SurrealDB:

```
 cron tick (any pod)
       │ enqueue (UNIQUE jobType, dedupKey)
       ▼
 job_run row {status:'pending', visibleAfter}
       │
       ▼
 WorkerLoopService (leader pod only —
                    gated by 'worker_loop' leader_lease)
       │ claimNext (CAS: status='pending' → 'running',
       │            claimedBy=hostname#pid)
       │ renew every ttl/3 (also: reads cancelRequested
       │                    → propagates AbortSignal)
       │
       ▼
 handler dispatch — in-thread OR JobWorkerPool worker_thread
                    (if cpuBound)
       │
       ▼
 complete / fail (requeue with exponential backoff) / cancelled
       │
       ▼
 LeaseManagerService cron (every 10s)
   reapZombies: status='running' AND leaseUntil < now
                → requeue or terminal-fail
```

### Design notes

- **Why Surreal-native** instead of Redis / pg-boss / k8s Lease — all
  three need a new dependency. Brain already pays for SurrealDB;
  `leader_lease` + `job_run` ride the existing SSI + OCC under
  `retryOnUniqueViolation`. At current scale (~10 jobs/min, 5 cron
  families) it's enough — the migration path to a real queue is open
  if we ever cross 50 jobs/sec.
- **Leader-elected** — one pod runs the polling loop at a time, gated
  by the `worker_loop` lease (ttl=90s, renewed every 30s). On lease
  loss the loop pauses; on re-acquire it resumes. CAS on `claimNext`
  is the ultimate safety net — even during a heartbeat window where
  two pods both think they're leader, only one wins the row.
- **Fairness** — per-poll tenant ordering is weighted by recent-claim
  counter: `weight = 1/(1+recentClaims[jobType::tenant])`. A tenant
  that's just landed N claims gets weight `1/(N+1)` for the next
  cycle; quiet neighbours get tried first. Counter decays by 50%
  every 30s. Phase K2.
- **CPU-bound dispatch** — handlers can opt in via `register(jobType,
handler, { cpuBound: true, workerModule: '…' })` to be routed
  through `JobWorkerPool` — a fixed-size `node:worker_threads` pool.
  Code default `JOB_WORKER_POOL_SIZE=2`; the prod compose and
  `PROCESS_ROLE=api` pin it to `0` (no current handler is cpuBound;
  BGE-M3 already owns its own worker, every other handler is
  IO-bound). Scaffolding ships for future heavy work. Phase K1.
- **Tracing** — Enqueue → OTel PRODUCER span (`jobs.enqueue`,
  `messaging.system=surrealdb`, traceparent injected into the row).
  Dispatch → CONSUMER span (`jobs.process <jobType>`) linked as a
  child via the row's traceparent. With `OTEL_ENABLED=1` an OTLP
  backend shows the full publish→queue→process waterfall. Phase K3.

### Kill switch — `JOBS_QUEUE_MODE`

Default `enqueue`. Set to `inline` and restart the container —
every cron-decorated handler falls back to the pre-Phase-J path
(`DistributedLeaseGuard.run('dreams_all', () => runAll())` — works
on single pod, no job_run rows written). Use when an unexpected
backlog accumulates in `pending` and the worker loop won't drain
(handler not registered, lease acquire fails, any unforeseen prod
issue). No redeploy needed.

### Admin cockpit

`GET /v1/admin/leases` returns the full picture: which pod holds each
`leader_lease` (with `expired` + `expiresInSeconds`), which job_run
rows are currently in `running` state (with `claimedBy` / `attempts`
/ `lastHeartbeatSecondsAgo`), plus this pod's identity and
`worker_loop` leader flag. The admin UI page at `/admin/leases` auto-
refreshes every 5s and colour-codes stale heartbeats / expired
leases. See [Operator playbook § Drain a stuck queue](operator-playbook.md).

## Worker threads + process roles

Everything CPU-shaped runs off the main event loop in
`node:worker_threads`, so a burst of embeddings or a rerank never
starves HTTP: the BGE-M3 embedder (`BGE_M3_WORKER=1`), the local
ONNX cross-encoder, the NLI intent classifier behind chat routing,
local NER, community label propagation, and tiktoken token counting.
Models lazy-load where they're used, so a pod only pays for what its
role touches.

When one process stops being enough, `PROCESS_ROLE=api|worker|all`
splits the same image into an HTTP-only pod and a jobs pod against the
same SurrealDB — no new infrastructure, just a flag bundle over the
existing worker-loop kill switch and leader leases. Semantics, compose
recipe, and when to actually split:
[Operations § Splitting API and worker roles](operations.md#splitting-api-and-worker-roles).
(A dedicated workflow engine was evaluated and deliberately not
adopted — see [platform-gap-2026-07.md](roadmap/platform-gap-2026-07.md).)

## MCP surface

Every tenant gets a Streamable HTTP MCP endpoint (`ALL /mcp/:companyId`)
serving the same knowledge over agent-native tools: 28 static tools
across read / write / community / procedural / source families
(`ingest_document` registers unless `DOCUMENT_INGEST_ENABLED=0`),
gated by the caller key's scopes (and, when enabled, per-key
[ABAC policies](abac.md) — enforce-denied tools vanish from
`tools/list`). Two MCP resources (`brain://entity/...`) and sampling
round out the surface; REST and MCP share one action namespace, so a
policy written once gates both.

Installed Domain Packs can extend the surface with consented,
flag-gated tools of their own — declarative query tools over the
pack's predicates or HMAC-proxied external tools. Model + security
posture: [mcp-pack-tools.md](mcp-pack-tools.md).

## See also

- [Data model](data-model.md) — the facts the pipeline retrieves.
- [Bitemporal semantics](bitemporal-semantics.md) — the two clocks behind `asOf`.
- [Document pipeline](document-pipeline.md) — the ingestion plane.
- [Extraction with memory](extraction-with-memory.md) — what the extractor reads before it extracts, and the `known` / `supersedes` / `eventTime` contract.
- [Operations](operations.md) — every flag named above, with rollout guidance.
