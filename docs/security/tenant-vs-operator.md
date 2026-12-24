# Tenant and operator

Who can reach what on a Brain deployment, and which settings only the
deploy can change. The specs that hold this are
`test/stranger-cannot.unit-spec.ts` and
`test/stranger-cannot-paths.socket-spec.ts`.

## Background

Anyone can sign up and receives a workspace of their own, with
`brain:admin` over it. Some routes under `/v1/admin` read or change
things every tenant shares, and were fenced by that scope alone, so a
tenant's admin could change platform configuration, including the
switches that decide what the server may reach. Those routes now take
the platform operator, and those switches are no longer in the runtime
store at all.

## Three levels

| Level        | Credential                                                                                                                                                                                                  | Reaches                                                                                                                                                                                                                                                      |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Tenant user  | A token or key of one tenant with `brain:read` / `brain:write` (user-bound tokens are pinned to their own `userId`)                                                                                         | That tenant's memory through the REST and MCP surfaces. No `/v1/admin` route.                                                                                                                                                                                |
| Tenant admin | The same tenant, plus `brain:admin`. Every self-registered workspace's owner is one.                                                                                                                        | The tenant-scoped admin routes for the credential's **own** tenant: keys, packs, source connections (not a server-hosted `fs` one), policies, retention, maintenance and inspection of its own database. Naming another tenant needs `brain:platform_admin`. |
| Operator     | A credential holding `brain:platform_admin` (configured by the deploy, never minted through a token or an issued key), or a `brain:admin` credential whose own tenant is listed in `BRAIN_OPERATOR_TENANTS` | Everything a tenant admin reaches, plus the operator-only routes below.                                                                                                                                                                                      |

`brain:admin` never means "operator". The operator check reads the
credential's own tenant, before any child-tenant or override header is
applied, and is enforced by `ApiKeyGuard` on routes marked
`@RequirePlatformOperator()`. Route paths are matched case-insensitively
by the HTTP router, so a proxy rule on the path is not a fence; the guard
on the handler is.

### Operator-only routes

- `DELETE /v1/admin/config/:key`
- `GET /v1/admin/baselines`
- `GET /v1/admin/calibration`
- `GET /v1/admin/config`
- `GET /v1/admin/cost`
- `GET /v1/admin/health/components`
- `GET /v1/admin/leases`
- `GET /v1/admin/now`
- `GET /v1/admin/router/stats`
- `GET /v1/admin/scheduler`
- `GET /v1/admin/source-connections/browse`
- `GET /v1/admin/tenants/:companyid/status`
- `GET /v1/admin/throttler`
- `POST /v1/admin/baselines/:name`
- `POST /v1/admin/baselines/:name/diff`
- `POST /v1/admin/changefeed/drain`
- `POST /v1/admin/maintenance/calibration-refit`
- `POST /v1/admin/maintenance/scenarios/batch`
- `POST /v1/admin/reindex/embeddings`
- `POST /v1/admin/scenarios/:id/run`
- `POST /v1/admin/scenarios/run-batch`
- `POST /v1/admin/tenants/:companyid/resume`
- `POST /v1/admin/tenants/:companyid/suspend`
- `PUT /v1/admin/config/:key`

Every route under `/v1/admin` is listed in
`test/security/admin-route-classes.json` as operator-only or
tenant-scoped. A new admin route fails the spec until it is added to one
of the two lists. Put it in `operatorOnly` (and mark it
`@RequirePlatformOperator()`) if it reads or changes anything that is not
the caller's own tenant.

A server-hosted `fs` source connection reads the host's disk: creating or
syncing one takes the operator, even on a deploy that enables the kind.
An `fs` connection hosted by the tenant's own agent reads the tenant's
machine and stays the tenant admin's. Connections that already exist keep
being synced by the scheduler: list them before enabling `SOURCE_KIND_FS`.

## Deploy-only settings

`PUT /v1/admin/config/:key` writes a runtime override of a catalogued
setting (`platform_setting`). The settings below cannot be written there
by anyone, the operator included, and a row for one of them that is
already in the table is ignored at boot and at every refresh, with a
warning that names the key. They are set in the deploy's environment.

The reason is the same for all of them: each decides where the service
connects, what it may read on the host's disk, or whom it trusts. A
runtime switch with that power turns one leaked or over-granted
credential into access to the host and its network.

The rule is `isEnvOnlySetting()` in `src/common/platform-settings.ts`:

- by name: the egress switches (`SOURCE_EGRESS_ALLOW_PRIVATE`,
  `EVIDENCE_PARSER_REMOTE_ALLOW_PRIVATE`, `MCP_PACK_TOOLS_ALLOW_HTTP`),
  the host filesystem (`SOURCE_KIND_FS`, `SOURCE_FS_ROOTS`,
  `EVIDENCE_FS_ROOT`, `EVIDENCE_STORAGE_SCHEME`,
  `EVIDENCE_RAW_READ_ENABLED`), trust (`TRUST_PROXY`,
  `BRAIN_TENANT_OVERRIDE_ENABLED`, `ABAC_*`, `BRAIN_OPERATOR_TENANTS`,
  `EVIDENCE_SIGNED_URL_SECRET`) and the bootstrap keys (database
  connection, encryption keys, `PROCESS_ROLE`, `NODE_ENV`, `PORT`);
- by shape: any key ending in `_URL`, `_URI`, `_ENDPOINT`, `_API_BASE`,
  `_HOST`, `_API_KEY`, `_TOKEN`, `_PASSWORD`, `_ACCESS_KEY(_ID)`,
  `_PROXY`, and any key starting with `EVIDENCE_S3_`, `SURREALDB_`,
  `NODE_`, `LD_`. A setting added later under such a name is deploy-only
  without further work.

Catalogued keys that are deploy-only today
(`test/security/deploy-only-settings.json`, 64 keys):

`ABAC_DB_FENCE_ENABLED`, `ABAC_ENABLED`, `ABAC_FORCE_REPORT_ONLY`, `BGE_M3_REMOTE_API_KEY`, `BGE_M3_REMOTE_URL`, `BILLING_SERVICE_API_KEY`, `BILLING_SERVICE_URL`, `BRAIN_OPERATOR_TENANTS`, `BRAIN_TENANT_OVERRIDE_ENABLED`, `EVIDENCE_FS_ROOT`, `EVIDENCE_PARSER_REMOTE_ALLOW_PRIVATE`, `EVIDENCE_PARSER_REMOTE_TOKEN`, `EVIDENCE_PARSER_REMOTE_URL`, `EVIDENCE_RAW_READ_ENABLED`, `EVIDENCE_S3_ACCESS_KEY_ID`, `EVIDENCE_S3_BUCKET`, `EVIDENCE_S3_ENDPOINT`, `EVIDENCE_S3_FORCE_PATH_STYLE`, `EVIDENCE_S3_PREFIX`, `EVIDENCE_S3_REGION`, `EVIDENCE_S3_SECRET_ACCESS_KEY`, `EVIDENCE_SIGNED_URL_SECRET`, `EVIDENCE_STORAGE_SCHEME`, `JWKS_URL`, `MCP_PACK_TOOLS_ALLOW_HTTP`, `MINICHECK_URL`, `MODEL_SERVICE_TOKEN`, `MODEL_SERVICE_URL`, `OPENAI_API_KEY`, `OPENAI_BASE_URL`, `OPENAI_FALLBACK_API_KEY`, `OPENAI_FALLBACK_BASE_URL`, `PROCESS_ROLE`, `REGISTRY_UPSTREAM_TOKEN`, `REGISTRY_UPSTREAM_URL`, `SOURCE_CREDENTIAL_ENCRYPTION_KEY`, `SOURCE_CREDENTIAL_ENCRYPTION_KEY_PREVIOUS`, `SOURCE_EGRESS_ALLOW_PRIVATE`, `SOURCE_FS_ROOTS`, `SOURCE_KIND_FS`, `SOURCE_OAUTH_ATLASSIAN_BASE_URL`, `SOURCE_OAUTH_BITRIX24_BASE_URL`, `SOURCE_OAUTH_BITRIX24_LOGIN_URL`, `SOURCE_OAUTH_DROPBOX_BASE_URL`, `SOURCE_OAUTH_GITHUB_BASE_URL`, `SOURCE_OAUTH_GITLAB_BASE_URL`, `SOURCE_OAUTH_GITLAB_LOGIN_URL`, `SOURCE_OAUTH_GOOGLE_BASE_URL`, `SOURCE_OAUTH_HUBSPOT_BASE_URL`, `SOURCE_OAUTH_KOMMO_BASE_URL`, `SOURCE_OAUTH_KOMMO_LOGIN_URL`, `SOURCE_OAUTH_MICROSOFT_BASE_URL`, `SOURCE_OAUTH_NOTION_BASE_URL`, `SOURCE_OAUTH_PIPEDRIVE_BASE_URL`, `SOURCE_OAUTH_REDIRECT_URL`, `SOURCE_OAUTH_SALESFORCE_BASE_URL`, `SOURCE_OAUTH_SALESFORCE_LOGIN_URL`, `SOURCE_OAUTH_SLACK_BASE_URL`, `SOURCE_TELEGRAM_API_BASE`, `TRUST_PROXY`, `TYPESAFE_API_KEY`, `TYPESAFE_BASE_URL`, `VOICE_AFFECT_TOKEN`, `VOICE_AFFECT_URL`

Every other catalogued key is an operator runtime setting: feature flags,
limits, model names, thresholds, and each OAuth app's
`SOURCE_OAUTH_*_CLIENT_ID` / `_CLIENT_SECRET` (which registered app the
service presents; the provider's URLs are deploy-only).

## Audit and alerting

All at `warn` level, never with a value:

- `platform operator refused: tenant=… METHOD path` (ApiKeyGuard): a
  credential that is not the operator asked for an operator-only route.
  More than a handful from one tenant is worth an alert.
- `platform config set|clear: key=… outcome=allowed|refused|absent|failed tenant=… actor=…`
  for every write that reached the handler.
- `tenant suspended: …` / `tenant resumed: …` with the acting tenant.
- `<KEY>: stored override ignored — this key is deploy-only …` at boot or
  refresh: a row exists that the API would not have written.

Calls that pass the guard are also recorded in `operator_action`
(`GET /v1/admin/operator-actions`), whatever the case of the path.

## Suspending a tenant

```
POST /v1/admin/tenants/<companyId>/suspend
POST /v1/admin/tenants/<companyId>/resume
GET  /v1/admin/tenants/<companyId>/status
```

Operator only. While suspended, every credential of the tenant is refused
with 401 at resolution, whichever service issued it; the keys Brain
issued for it are revoked for good; the worker and the sync scheduler
skip it. Nothing is deleted. The pod that takes the call applies it at
once, other pods within a minute, and a restarted pod reads the status
before it serves the tenant's first request. An operator tenant cannot be
suspended. A token signed by the auth-service stays valid there: disable
the account at the auth-service as well.

## Deploy step

Set `BRAIN_OPERATOR_TENANTS` in the deploy's environment to the
comma-separated tenant id(s) of the organisation the admin panel signs in
as. Unset or empty, no tenant is the operator and only a
`brain:platform_admin` credential passes: the panel's configuration page
answers 403 until it is set. A personal workspace id (`co_u_…`) does not
belong in it.

After deploying, read the boot log for `stored override ignored` lines
and delete those rows (`DELETE /v1/admin/config/<KEY>`); if the deploy
relied on one of them, set the value in the environment instead.
