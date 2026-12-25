# brain.inite.ai — deployment runbook

How the production instance is built, shipped, rolled back, and
observed — for whoever operates the deploy pipeline.

Production target: `brain.inite.ai`
Docker host: `inite-temporal` droplet (SFO), self-hosted GitHub runner `[self-hosted, sfo]`
Reverse proxy: Traefik global, automatic Let's Encrypt
Workflow: `.github/workflows/deploy-brain.yml` (on a release; manual dispatch)

## Stack

```
                 traefik (global)
                       │
                       ▼ Host(brain.inite.ai)
              inite-brain-service:3000   ← this repo
                       │
                       ▼ ws
              inite-surrealdb:8000       ← shared with gateway / orchestrator
                       │
                       └── NS=inite, DBs=co_<companyId>
                                  ↑ per-tenant; brain creates each on first request via ensureSchema
                                  ↑ knowledge_* tables are brain-owned and don't collide with gateway's tables in the same NS

                       │ JWT
                       ▼
              auth.inite.ai/.well-known/jwks.json (audience=brain)
```

The shared `inite-surrealdb` is **the** decision point — chosen for ops
simplicity over hard isolation. Brain shares the `inite` namespace with the
gateway but owns its per-tenant `co_<companyId>` databases and the
`knowledge_*` tables, so the two never collide data-wise. CPU/IO is shared.
Watch for hot-tenant contention if either side starts running heavy graph
queries.

Brain holds an **internal SQL connection pool** (root + scoped). The DB-
level PII fence (migration `0005_pii_permissions.surql`) creates the
`brain_caller` editor user that the scoped pool signs in as. First
ensureSchema run on a fresh `co_<companyId>` boots that user before
any caller-facing read.

## One-time GitHub secrets (repo: inite-brain-service)

The workflow already references these — wire them once before the first
deploy:

| Secret                      | Where it goes                                            | Notes                                                                                                                                             |
| --------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DOCKERHUB_USERNAME`        | docker login                                             | shared with other inite services                                                                                                                  |
| `DOCKERHUB_TOKEN`           | docker login                                             | —                                                                                                                                                 |
| `INITE_SHARED_PAT`          | `ci.yml` second checkout                                 | optional — CI workflow only, not read by `deploy-brain.yml`; falls back to `github.token` if same-org                                             |
| `BRAIN_SURREAL_USER`        | brain SURREALDB_USERNAME                                 | root user for the shared inite-surrealdb                                                                                                          |
| `BRAIN_SURREAL_PASS`        | brain SURREALDB_PASSWORD                                 | —                                                                                                                                                 |
| `BRAIN_SURREAL_SCOPED_PASS` | brain SURREALDB_SCOPED_PASS                              | password for `brain_caller` user. Brain auto-overwrites the placeholder password from migration 0005 with this secret on each ensureSchema cycle. |
| `BRAIN_OPENAI_API_KEY`      | OPENAI_API_KEY                                           | embeddings + extraction + faithfulness verifier                                                                                                   |
| `BRAIN_FORGET_HMAC_KEY`     | FORGET_HMAC_KEY                                          | ≥32 chars; used to mint opaque tombstone markers on GDPR forget                                                                                   |
| `BRAIN_EVIDENCE_URL_SECRET` | EVIDENCE_SIGNED_URL_SECRET (via the enablement env file) | ≥32 chars; signs evidence raw-serving URLs                                                                                                        |
| `BRAIN_BILLING_API_KEY`     | BILLING_SERVICE_API_KEY                                  | marketplace billing client credential                                                                                                             |

Optional feature env vars **not currently wired in `deploy-brain.yml`** —
setting these as repo secrets alone is inert; to enable one, add the
secret AND the corresponding env line to the workflow's compose /
enablement blocks (env-var semantics in [operations.md](operations.md)):

- `AUTH_SERVICE_INTROSPECTION_CLIENT_ID/SECRET` — auth-service `ik_…` API-key resolution (RFC 7662). Provision the `brain-service` client with `register-brain-clients` in the auth repo first.
- `AUTH_SSF_POLL_URL` — CAEP revocation stream (create a poll stream in the auth admin → Shared Signals); revoked IdP sessions then die within the poll interval instead of at token expiry. An account disabled or deleted there also loses the API keys brain issued to it; without the stream those keys keep working until revoked here.
- `THROTTLE_TIER_MULTIPLIERS` — per-plan rate-limit multipliers, e.g. `{"plan:pro":2}`.
- `COHERE_API_KEY` — cross-encoder reranker.
- `BRAIN_API_KEYS` — static `[{keyHash, companyId, scopes}]` JSON; only if you need a non-JWT fallback path. NODE_ENV=production + a remote verifier (JWKS/introspection) rejects static keys, so leaving this empty is correct.

Wired without any setting: the auth-service's revocation feed. With
`AUTH_SERVICE_JWKS_URL` set, brain reads `AUTH_SERVICE_URL` +
`/v1/oauth/revocations` and refuses a JWT signed before its account was
disabled, its sessions ended or its client suspended. The SSF stream above
is separate and stays unwired in `deploy-brain.yml`: what only it does is
revoke the API keys brain issued to a disabled or deleted account.

## DNS

Add A-record `brain.inite.ai → <droplet IP>`. Traefik picks up the
container's labels and provisions a Let's Encrypt cert on first request.
Cert provisioning typically takes ~30s; the workflow's health probe
retries for 2 minutes.

## First deploy

1. Wire the secrets above in **Settings → Secrets and variables → Actions**.
2. Confirm `inite-surrealdb` is reachable from the droplet's docker network
   (it lives in the temporal stack — should already be `traefik-global` +
   `default`).
3. Run **Actions → Deploy brain.inite.ai → Run workflow** with `action=deploy`.
4. Workflow flow:
   - **`verify`** — waits for the CI run on this exact commit and refuses
     to continue on anything but success. CI, not this workflow, builds
     and publishes the image; `verify` reads the digest CI recorded after
     smoke-testing it.
   - **`deploy`** (droplet) — writes
     `/opt/projects/inite-brain-service/docker-compose.yml` pinned to
     `dockerhub/inite-brain-service@sha256:…`, pulls, `docker-compose up -d`,
     then gates on `/health` (liveness) and `/ready` (database, scoped
     authorization, primary embedder) from inside the container.
   - **`smoke`** — external, through DNS + Traefik: asserts `/health` is
     200, an unauthenticated `POST /v1/search` is **401**, and `/mcp/…`
     refuses rather than 404s. Blocking.
   - **`finalize`** (droplet) — records `.last-good-image` on success, or
     rolls back to it on failure. See § Rollback.
5. First request to any tenant triggers `ensureSchema` — every numbered
   migration in `src/db/migrations/` (0001 through the current head) applies
   on the per-tenant `co_<companyId>` DB, including 0005 (PII PERMISSIONS +
   `brain_caller` user). No separate migration step needed. Replicas
   arbitrate through a per-database lease that is renewed while a file
   runs. A tenant whose migration fails answers 503 during a backoff
   (30 s doubling to 15 min) rather than retrying on every request, and
   shows up in `brain_migration_blocked{migration}` and the
   `MigrationBlocked` alert. See
   [operations.md § Schema migrations](operations.md#schema-migrations).
6. The global pack registry fills itself: at boot each replica publishes the
   image's first-party packs (`packs/*.pack.json`) through the normal publish
   path, off the request path and idempotently (`REGISTRY_SEED_FIRST_PARTY`,
   default on). A release that bumps a pack's version publishes the new
   version on its first boot; the log line `first-party packs: N published,
M already present, K failed` says what happened. No `pnpm registry:seed`
   step is needed.

## Subsequent deploys

**Deploy on release.** A merge into `main` runs CI and nothing else.
Production moves when a release is cut: merging the release-please PR
creates the release, and the same `release-please.yml` run calls
`deploy-brain.yml` at the release commit. The deploy waits for CI's
verdict on that commit and ships the image digest CI smoke-tested.
Deploys queue (one concurrency group, never cancelled mid-transaction).

`Run workflow → action=deploy` deploys the dispatched ref by hand —
CI must have gone green on that commit.

### What a deploy does to the containers

`deploy-lib.sh`'s `rollout` replaces one service at a time; nothing runs a
whole-stack `docker-compose up`.

1. **The model host**, if its definition changed, is recreated in place and
   waited for (as before). While it warms, the api serves without vectors.
2. **The api** is swapped with no gap (one replica, the production shape):
   the new container starts beside the old one, with Traefik routers of its
   own named `…-<SWAP_ID>` at a higher priority. Docker reports it healthy
   only once `/ready` answered (the healthcheck asks `/ready` until the first
   200, `/health` from then on); Traefik admits it at that moment and its
   routers take the traffic. The swap then waits for Traefik's access log to
   show a request through the new routers and for
   `https://brain.inite.ai/ready`, renames the containers (the live one is
   always `inite-brain-service-api`), sends the old one SIGTERM with 30 s for
   requests in flight, and removes it. If the new container is not healthy
   in 300 s, or the edge never switches, it is removed: the old one never
   stopped serving, the job fails, and `finalize` puts the worker and model
   host back on the previous image.
3. **The worker** is never doubled: the old one gets SIGTERM and its drain
   (`docker-compose stop`, 30 s), then the new one starts. Jobs enqueued in
   between wait in the queue.

The script is `deploy/gapless-swap.sh` (`--help` lists its options). It is
the family's swap script, the one inite-auth-service deploys with, carried in
this repository because a public repository cannot use an action from the
private inite-shared; from `set -euo pipefail` down it is that file byte for
byte and `test/deploy-replicas-truth.unit-spec.ts` pins its hash. The deploy
and finalize jobs check out that one file on the host. The compose service is
`inite-brain-service`, the live name `inite-brain-service-api`, the directory
`/opt/projects/inite-brain-service`; "When a deploy stops half-way" below has
the commands. With `BRAIN_REPLICAS` above 1 the swap
does not apply (it replaces one container) and compose recreates the
replicas as before. The automatic rollback in `finalize` and
`action: rollback` go through the same `rollout`; `action: restart` restarts
the containers in place and has a gap.

Rules this puts on a change:

- Two api versions run side by side for about a minute. Per-tenant
  migrations are applied on first request under a lease, so the old
  container meets the new schema: a migration must be one the previous
  release can work with.
- A new Traefik router or service label carries the `-${SWAP_ID:-0}` suffix,
  a router's priority is `1${SWAP_ID:-000000000}`. The landing's catch-all
  is 100, the host's edge rules 9·10¹⁵.
- Nothing else may run `docker-compose up` on the api service: without the
  deploy's `SWAP_ID` compose sees different labels and recreates the
  container in place.
- Inside the docker network, `inite-brain-service` (the compose alias) names
  every api container, also one that is still starting; the landing's BFF
  uses it. `inite-brain-service-api` names the live one only.

`test/deploy-swap/config.sh` reproduces the rollout under load with the
family's harness (`devops/gapless-swap/test/repro.sh` in inite-shared, for
members of the organisation) and this repository's script.

### When a deploy stops half-way

On the host, in `/opt/projects/inite-brain-service`:

```bash
docker ps -a --filter label=com.docker.compose.service=inite-brain-service \
  --format '{{.Names}}\t{{.Status}}\t{{.CreatedAt}}'
```

Running the deploy again is enough in every state: the swap keeps the
container called `inite-brain-service-api` as the live one (or the newest
running one if nothing carries the name), removes any other api container and
swaps afresh. By hand:

- Two running, the new one not yet named
  (`inite-brain-service-inite-brain-service-N`): Traefik already sends
  requests to the newer one. Back: `docker rm -f` the newer one. Forward:
  rename the old one to `inite-brain-service-api-retiring`, the new one to
  `inite-brain-service-api`, then `docker stop -t 30` and `docker rm` the
  retiring one.
- Renamed, the old one (`inite-brain-service-api-retiring-<id>`) still
  running: `docker stop -t 30` it, then `docker rm` it.
- Nothing running: `docker start` the newest stopped one; if none is left,
  `SWAP_ID=$(date +%s) docker-compose up -d --no-deps inite-brain-service`.

## Where the container's env comes from

The running container reads its environment from TWO places, both
written by the deploy workflow on every deploy:

- the `environment:` block of the generated
  `/opt/projects/inite-brain-service/docker-compose.yml` — secrets,
  infrastructure settings, and a few pinned overrides;
- `/opt/projects/inite-brain-service/enablement.env`, written by the
  workflow's **"Write enablement env file"** step and referenced from
  the compose file via `env_file:` — the full feature-flag enablement
  block.

Each service also reads its role file (`role-api.env`, `role-worker.env`,
`role-models.env`): `PROCESS_ROLE`, and on api/worker the model host's
`MODEL_SERVICE_URL` + `MODEL_SERVICE_TOKEN`. The token is generated once
per host into `.model-service-token` (mode 600) and reused by every
later deploy; delete it only together with a full redeploy of all three
services. See [operations.md § Production](operations.md#production).

Compose precedence: on a key collision `environment:` **wins** over
`env_file`, so a pinned value in the compose block overrides the
enablement file. The flag block lives in a separate file because
embedding ~190 flag lines in the compose heredoc pushed the workflow's
run script past GitHub's **21k max-expression-length limit** — a
failure mode worth knowing: the run then fails with **zero jobs** and
only a "workflow file issue" annotation, no logs at all. If a deploy
run shows no jobs, suspect run-script size before anything else.

## Operational dispatch actions

The workflow accepts three actions via `workflow_dispatch.inputs.action`:

- `deploy` (default) — full build + push + deploy.
- `restart` — skip build, restart the running container against the same
  image. Use for env-var rotations after editing `docker-compose.yml` or
  `enablement.env` on the droplet (rare — normal env changes go through
  the workflow, which rewrites both files).
- `logs` — print last 200 lines of the container log
  (`gh workflow run deploy-brain.yml -f action=logs`). Faster than SSH.

## Health check

Internal: `wget -qO- http://localhost:3000/health` (configured in the
container healthcheck — Docker marks unhealthy after 5 failures × 15s).

External: `https://brain.inite.ai/health` returns brain's standard
HealthController shape. The `smoke` job polls it after `up -d` — and
does not stop there: a 200 on `/health` only means Nest bound a port, so
the same job asserts that an unauthenticated `POST /v1/search` returns
**401** (404 would mean the API is not mounted; 200 would mean auth is
not enforced).

## Rollback

**The old recipe on this page no longer works and has been removed.** It
retagged a previous sha as `:latest` and relied on the compose file
pulling `:latest`. The compose file now pins an immutable digest, so
moving a tag changes nothing on the box.

Preferred: **Actions → Deploy brain.inite.ai → Run workflow →
`action: rollback`.** This skips CI verification entirely — it has to
work while `main` is red, which is the situation it exists for — and
redeploys `/opt/projects/inite-brain-service/.last-good-image`, the last
digest that passed both the readiness gate and the external smoke test.

It usually will not be needed: if a deploy fails its own verification,
the `finalize` job performs that rollback automatically and then reports
the run as **failed anyway** — production is back, but the commit on
`main` is still broken and wants a fix-forward or a revert.

By hand, when there is no recorded known-good image (a fresh host, wiped
state):

```bash
ssh root@<droplet>
cd /opt/projects/inite-brain-service
sed -i 's|^\( *image:\).*|\1 dockerhub/inite-brain-service@sha256:<digest>|' docker-compose.yml
docker-compose pull inite-brain-service && docker-compose up -d
```

Get `<digest>` from the CI run that built the commit you want (the
`docker` job's publish step), or from
`docker inspect --format '{{index .RepoDigests 0}}' <image-id>`.

**A rollback can cross the model host.** Both rollback paths ask the
target image whether it knows `PROCESS_ROLE=models`. A release from before
the model host gets in-process models back: no `MODEL_SERVICE_URL`, the
model host scaled to 0, and the 4g budget on api and worker. By hand onto
such an image, also delete the `MODEL_SERVICE_*` lines from the role files
and run `docker-compose up -d --scale inite-brain-service-models=0`.

**A rollback does not cross a migration.** Migrations run forward on boot
and pinning an older image does not reverse them. If the bad deploy
changed the schema, roll the image back to stop the bleeding and then
handle the schema deliberately.

See also § _Deploys, and how to undo one_ in
[`operations.md`](operations.md).

## Observability

The self-hosted monitoring stack (VictoriaMetrics + Loki + Tempo +
Alloy + Grafana) runs as its own compose project on the same droplet —
see [`monitoring/README.md`](../monitoring/README.md) and
`deploy-monitoring.yml`. Grafana lives at
**https://brain.inite.ai/grafana** (admin password in the
`GRAFANA_ADMIN_PASSWORD` repo secret).

- **Metrics**: Alloy scrapes `http://inite-brain-service:3000/metrics`
  every 15s over the shared docker network and remote-writes into
  VictoriaMetrics (30d). `/metrics` is intentionally NOT in the public
  Traefik rule — requests to `brain.inite.ai/metrics` fall through to
  the landing catch-all. Keep it that way: the endpoint is
  unauthenticated by design and leaks volumes/token-spend if exposed.
- **Traces**: `OTEL_ENABLED=1` + `OTEL_EXPORTER_OTLP_ENDPOINT=
http://inite-monitoring-alloy:4318` (base URL; the exporter appends
  `/v1/traces`). Alloy forwards to Tempo (7d). Per-leg search spans,
  gen_ai.* semconv spans and jobs.enqueue/process spans land there —
  browse via Grafana Explore → Tempo.
- **Logs**: Alloy tails the docker json logs of allowlisted containers
  into Loki (14d) — query `{container="inite-brain-service"} | json`
  in Grafana Explore.
- **Alerts**: provisioned Grafana rules (scrape down, no worker
  leader, policy resolution errors, job failure ratio, disk/mem low…);
  Telegram notifications activate when the `TELEGRAM_BOT_TOKEN` +
  `TELEGRAM_CHAT_ID` secrets are set.

## Surface-level invariants the deploy depends on

- `inite-surrealdb` container is alive and joined to the docker network
  the brain container will be on. The temporal-stack workflow brings it
  up; if it's down, `pnpm test:eval` against prod won't even reach
  brain's health endpoint because brain crash-loops on missing DB.
- `auth.inite.ai` JWKS endpoint is reachable from the droplet. The
  ApiKeyGuard refuses to start in NODE_ENV=production without a valid
  JWKS load (defense-in-depth).
- `AUTH_SERVICE_ISSUER` equals the auth-service's REAL `iss` claim —
  **`https://auth-api.inite.ai`**, NOT `https://auth.inite.ai` (the
  host the JWKS document is fetched from). A mismatch rejects EVERY
  JWKS-verified token as "Invalid credentials" while everything else
  looks healthy. Diagnose with
  `gh workflow run deploy-brain.yml -f action=logs`, then grep the
  output for `[JwksService]`: the boot line prints `issuer=…` and each
  rejection logs `JWT verification failed: …`.
- Flipping `PRIVACY_SEGMENT_USER_FENCE` on a deployment with existing
  data follows the order **migrate → backfill → flip**: deploy (0117
  applies lazily per tenant), then run
  `POST /v1/admin/maintenance/segments/backfill-user-ids` per tenant
  (`brain:admin`; body `{ tenant, maxRows? }`), then enable the flag.
  Scenes are not covered by the backfill — re-run
  `POST /v1/admin/maintenance/scenes` instead. Details:
  [operations.md](operations.md) § `PRIVACY_*`.
- Migration `0005_pii_permissions.surql` defines `brain_caller` with a
  static placeholder password (DDL doesn't bind to runtime variables).
  Right after the migration lands, brain runs
  `DEFINE USER OVERWRITE brain_caller PASSWORD $pass` against the root
  migrator connection using `SURREALDB_SCOPED_PASS`. If the secret is
  missing, the scoped pool gracefully degrades to root signin (defense-
  in-depth becomes app-only — DB-level fence not enforced). On password
  rotation: re-deploy. Brain's `ensureSchema` re-syncs the password
  once per process boot for any tenant DB that already has 0005 applied.

## See also

- [Operations](operations.md) — every env var the compose file sets.
- [Operator playbook](operator-playbook.md) — day-2 troubleshooting once deployed.
- [`monitoring/README.md`](../monitoring/README.md) — the observability stack in depth.
