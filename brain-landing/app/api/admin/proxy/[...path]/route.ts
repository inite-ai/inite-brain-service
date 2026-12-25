import { NextRequest, NextResponse } from 'next/server'
import { extractAccessToken } from '@/lib/server-auth'
import { access, type Asked, type Scope } from '@/lib/access'
import type { Section } from '@/lib/access-policy'
import { brainFetch } from '@/lib/brain-api'
import { extractProxyPath, collectQuery, sectionOfPath } from '@/lib/bff-proxy'
import { LeasesResponseSchema } from '@/lib/contracts/admin-leases'
import { SchedulerResponseSchema } from '@/lib/contracts/admin-scheduler'
import { ChangefeedStateResponseSchema } from '@/lib/contracts/admin-changefeed-state'
import { JobsListResponseSchema } from '@/lib/contracts/admin-jobs'
import { OverviewResponseSchema } from '@/lib/contracts/admin-overview'
import { AuditPageResponseSchema } from '@/lib/contracts/admin-audit-page'
import { DlqResponseSchema } from '@/lib/contracts/admin-dlq'
import { ForgottenResponseSchema } from '@/lib/contracts/admin-forgotten'
import { OperatorActionsResponseSchema } from '@/lib/contracts/admin-operator-actions'
import { MigrationsResponseSchema } from '@/lib/contracts/admin-migrations'
import { ThrottlerResponseSchema } from '@/lib/contracts/admin-throttler'
import { NowResponseSchema } from '@/lib/contracts/admin-now'
import { HealthComponentsResponseSchema } from '@/lib/contracts/admin-health-components'
import { PiiInventoryResponseSchema } from '@/lib/contracts/admin-pii'
import { ConfigResponseSchema } from '@/lib/contracts/admin-config'
import { CostResponseSchema } from '@/lib/contracts/admin-cost'
import { CalibrationResponseSchema } from '@/lib/contracts/admin-calibration'
import { RouterStatsResponseSchema } from '@/lib/contracts/admin-router-stats'
import { PredicatesListResponseSchema } from '@/lib/contracts/admin-predicates'
import {
  AdminKeysResponseSchema,
  PolicyBindingsResponseSchema,
  PolicyDecisionsResponseSchema,
  PolicyDecisionsStatsResponseSchema,
  PolicyExplainResponseSchema,
  PolicyRegistryResponseSchema,
  PolicySetDeleteResponseSchema,
  PolicySetResponseSchema,
  PolicySetsListResponseSchema,
  PreviewRuleResponseSchema,
  SimulateActionsResponseSchema,
  SimulateSearchResponseSchema,
} from '@/lib/contracts/admin-policies'
import { ScenariosResponseSchema } from '@/lib/contracts/admin-scenarios'
import { BaselinesResponseSchema } from '@/lib/contracts/admin-baselines'
import { TracesResponseSchema } from '@/lib/contracts/admin-traces'
import { DreamsSummaryResponseSchema } from '@/lib/contracts/admin-dreams-summary'
import { DreamsEmitsResponseSchema } from '@/lib/contracts/admin-dreams-emits'
import { TraceDetailResponseSchema } from '@/lib/contracts/admin-trace-detail'
import { ScenarioDetailResponseSchema } from '@/lib/contracts/admin-scenario-detail'
import { JobRowSchema } from '@/lib/contracts/admin-jobs'
import {
  DropTenantResponseSchema,
  DlqDeleteResponseSchema,
  PredicateDeprecateResponseSchema,
  JobCancelResponseSchema,
  AcceptedDreamsResponseSchema,
  AcceptedCompactionResponseSchema,
  AcceptedCalibrationRefitResponseSchema,
  AcceptedReindexResponseSchema,
  AcceptedScenariosBatchResponseSchema,
  ChangefeedDrainResponseSchema,
  PredicateMutationResponseSchema,
  DreamsRunResponseSchema,
  ReindexRunResponseSchema,
  ScenarioRunOutcomeSchema,
  ScenariosBatchResponseSchema,
  BaselineSaveResponseSchema,
  BaselineDiffResponseSchema,
} from '@/lib/contracts/admin-write-responses'
import {
  InstallPackResponseSchema,
  PackEvalReportSchema,
  PacksListResponseSchema,
  UninstallPackResponseSchema,
} from '@/lib/contracts/admin-packs'
import {
  CheckoutResponseSchema,
  FeatureResponseSchema,
  PackPricingResponseSchema,
  PublisherProfileSchema,
  PublisherResponseSchema,
  RegistryListResponseSchema,
  RegistryVersionsResponseSchema,
  YankPackResponseSchema,
} from '@/lib/contracts/admin-marketplace'
import {
  DeclareSourceResponseSchema,
  SourceDetailResponseSchema,
  SourcesListResponseSchema,
} from '@/lib/contracts/admin-sources'
import {
  DeleteConnectionResponseSchema,
  SourceCatalogResponseSchema,
  SourceConnectionSchema,
  BrowseResponseSchema,
  SourceAgentsResponseSchema,
  SourceConnectionStatsSchema,
  SourceConnectionsListResponseSchema,
  SourceItemInspectResponseSchema,
  SourceItemsListResponseSchema,
  SourceRunsResponseSchema,
  SyncNowResponseSchema,
  SourceOAuthGrantsResponseSchema,
  SourceOAuthStartResponseSchema,
  RevokeGrantResponseSchema,
  RecordsPreviewResponseSchema,
  MappingAssistResponseSchema,
  WebhookSetupResponseSchema,
  WebhookDisableResponseSchema,
} from '@/lib/contracts/admin-source-connections'
import {
  IssuedKeyResponseSchema,
  KeyListResponseSchema,
  RevokeKeyResponseSchema,
} from '@/lib/contracts/admin-keys'
import type { ZodType } from 'zod'

/**
 * Boundary parse for endpoints we have wire contracts for. Match by
 * method + subpath. If the upstream payload no longer satisfies the
 * schema, we 502 with the issue list — that's the whole point of G2:
 * silent drift becomes a loud failure visible to the operator instead
 * of a stale field on a panel nobody notices.
 *
 * Maps are intentionally tight — adding a new endpoint requires
 * shipping a schema first.
 */

type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

const RESPONSE_SCHEMAS: Partial<
  Record<HttpMethod, Record<string, ZodType>>
> = {
  GET: {
    'v1/keys': KeyListResponseSchema,
    'v1/admin/leases': LeasesResponseSchema,
    'v1/admin/scheduler': SchedulerResponseSchema,
    'v1/admin/changefeed/state': ChangefeedStateResponseSchema,
    'v1/admin/jobs': JobsListResponseSchema,
    'v1/admin/overview': OverviewResponseSchema,
    'v1/admin/audit': AuditPageResponseSchema,
    'v1/admin/dlq': DlqResponseSchema,
    'v1/admin/forgotten': ForgottenResponseSchema,
    'v1/admin/operator-actions': OperatorActionsResponseSchema,
    'v1/admin/migrations': MigrationsResponseSchema,
    'v1/admin/throttler': ThrottlerResponseSchema,
    'v1/admin/now': NowResponseSchema,
    'v1/admin/health/components': HealthComponentsResponseSchema,
    'v1/admin/pii': PiiInventoryResponseSchema,
    'v1/admin/config': ConfigResponseSchema,
    'v1/admin/cost': CostResponseSchema,
    'v1/admin/calibration': CalibrationResponseSchema,
    'v1/admin/router/stats': RouterStatsResponseSchema,
    'v1/admin/predicates': PredicatesListResponseSchema,
    'v1/admin/scenarios': ScenariosResponseSchema,
    'v1/admin/baselines': BaselinesResponseSchema,
    'v1/admin/traces': TracesResponseSchema,
    'v1/admin/dreams/summary': DreamsSummaryResponseSchema,
    'v1/admin/policy-sets': PolicySetsListResponseSchema,
    'v1/admin/policy-sets/bindings/all': PolicyBindingsResponseSchema,
    'v1/admin/policy/registry': PolicyRegistryResponseSchema,
    'v1/admin/policy/decisions': PolicyDecisionsResponseSchema,
    'v1/admin/policy/decisions/stats': PolicyDecisionsStatsResponseSchema,
    'v1/admin/keys': AdminKeysResponseSchema,
    'v1/admin/packs': PacksListResponseSchema,
    'v1/registry/packs': RegistryListResponseSchema,
    'v1/admin/sources': SourcesListResponseSchema,
    'v1/admin/source-connections': SourceConnectionsListResponseSchema,
    'v1/admin/source-connections/catalog': SourceCatalogResponseSchema,
    'v1/admin/source-connections/agents': SourceAgentsResponseSchema,
    'v1/admin/source-connections/browse': BrowseResponseSchema,
    'v1/admin/source-connections/oauth/grants': SourceOAuthGrantsResponseSchema,
  },
  POST: {
    'v1/keys': IssuedKeyResponseSchema,
    'v1/admin/dreams/run': DreamsRunResponseSchema,
    'v1/admin/reindex/embeddings': ReindexRunResponseSchema,
    'v1/admin/maintenance/dreams/run': AcceptedDreamsResponseSchema,
    'v1/admin/maintenance/compaction': AcceptedCompactionResponseSchema,
    'v1/admin/maintenance/calibration-refit':
      AcceptedCalibrationRefitResponseSchema,
    'v1/admin/maintenance/reindex': AcceptedReindexResponseSchema,
    'v1/admin/maintenance/scenarios/batch':
      AcceptedScenariosBatchResponseSchema,
    'v1/admin/changefeed/drain': ChangefeedDrainResponseSchema,
    'v1/admin/scenarios/run-batch': ScenariosBatchResponseSchema,
    'v1/admin/predicates': PredicateMutationResponseSchema,
    'v1/admin/policy-sets': PolicySetResponseSchema,
    'v1/admin/policy-sets/explain': PolicyExplainResponseSchema,
    'v1/admin/policy/simulate/search': SimulateSearchResponseSchema,
    'v1/admin/policy/simulate/actions': SimulateActionsResponseSchema,
    'v1/admin/policy/preview-rule': PreviewRuleResponseSchema,
    'v1/admin/packs': InstallPackResponseSchema,
    'v1/admin/packs/from-registry': InstallPackResponseSchema,
    'v1/admin/source-connections': SourceConnectionSchema,
    'v1/admin/source-connections/oauth/start': SourceOAuthStartResponseSchema,
    'v1/admin/source-connections/oauth/mcp/start': SourceOAuthStartResponseSchema,
    'v1/admin/source-connections/preview': RecordsPreviewResponseSchema,
    'v1/admin/source-connections/assist': MappingAssistResponseSchema,
  },
  PATCH: {},
  DELETE: {},
}

/**
 * Dynamic-path schemas — paths with :params (e.g. /jobs/:runId).
 * Patterns use `:placeholder` syntax that expands to a single
 * non-slash segment. Express-style; deliberately simple — no
 * wildcard or regex inside placeholders.
 */
const DYNAMIC_RESPONSE_SCHEMAS: Partial<
  Record<HttpMethod, Array<{ pattern: string; schema: ZodType }>>
> = {
  GET: [
    { pattern: 'v1/admin/jobs/:runId', schema: JobRowSchema },
    { pattern: 'v1/admin/scenarios/:id', schema: ScenarioDetailResponseSchema },
    {
      pattern: 'v1/admin/traces/:requestId',
      schema: TraceDetailResponseSchema,
    },
    {
      pattern: 'v1/admin/dreams/runs/:runId/emits',
      schema: DreamsEmitsResponseSchema,
    },
    { pattern: 'v1/admin/policy-sets/:name', schema: PolicySetResponseSchema },
    {
      pattern: 'v1/registry/packs/:packId',
      schema: RegistryVersionsResponseSchema,
    },
    {
      pattern: 'v1/registry/publishers/:publisher',
      schema: PublisherResponseSchema,
    },
    {
      pattern: 'v1/admin/sources/:sourceKey',
      schema: SourceDetailResponseSchema,
    },
    {
      pattern: 'v1/admin/source-connections/:id',
      schema: SourceConnectionSchema,
    },
    {
      pattern: 'v1/admin/source-connections/:id/items',
      schema: SourceItemsListResponseSchema,
    },
    {
      pattern: 'v1/admin/source-connections/:id/stats',
      schema: SourceConnectionStatsSchema,
    },
    {
      pattern: 'v1/admin/source-connections/:id/runs',
      schema: SourceRunsResponseSchema,
    },
    {
      pattern: 'v1/admin/source-connections/:id/items/:itemId',
      schema: SourceItemInspectResponseSchema,
    },
  ],
  POST: [
    { pattern: 'v1/keys/:id/revoke', schema: RevokeKeyResponseSchema },
    { pattern: 'v1/admin/jobs/:runId/cancel', schema: JobCancelResponseSchema },
    {
      pattern: 'v1/admin/policy-sets/:name/attachments',
      schema: PolicySetResponseSchema,
    },
    {
      pattern: 'v1/admin/scenarios/:id/run',
      schema: ScenarioRunOutcomeSchema,
    },
    { pattern: 'v1/admin/baselines/:name', schema: BaselineSaveResponseSchema },
    {
      pattern: 'v1/admin/baselines/:name/diff',
      schema: BaselineDiffResponseSchema,
    },
    {
      pattern: 'v1/admin/predicates/:predicateId/promote',
      schema: PredicateMutationResponseSchema,
    },
    {
      pattern: 'v1/admin/predicates/:predicateId/alias',
      schema: PredicateMutationResponseSchema,
    },
    { pattern: 'v1/admin/packs/:packId/eval', schema: PackEvalReportSchema },
    {
      pattern: 'v1/admin/registry/packs/:packId/feature',
      schema: FeatureResponseSchema,
    },
    {
      pattern: 'v1/admin/registry/packs/:packId/unfeature',
      schema: FeatureResponseSchema,
    },
    {
      pattern: 'v1/admin/registry/packs/:packId/checkout',
      schema: CheckoutResponseSchema,
    },
    {
      pattern: 'v1/admin/registry/packs/:packId/:version/yank',
      schema: YankPackResponseSchema,
    },
    {
      pattern: 'v1/admin/registry/packs/:packId/:version/unyank',
      schema: YankPackResponseSchema,
    },
    {
      pattern: 'v1/admin/source-connections/:id/sync',
      schema: SyncNowResponseSchema,
    },
    {
      pattern: 'v1/admin/source-connections/:id/webhook',
      schema: WebhookSetupResponseSchema,
    },
  ],
  PATCH: [
    {
      pattern: 'v1/admin/predicates/:predicateId',
      schema: PredicateMutationResponseSchema,
    },
    {
      pattern: 'v1/admin/source-connections/:id',
      schema: SourceConnectionSchema,
    },
  ],
  PUT: [
    { pattern: 'v1/admin/policy-sets/:name', schema: PolicySetResponseSchema },
    {
      pattern: 'v1/admin/registry/packs/:packId/pricing',
      schema: PackPricingResponseSchema,
    },
    {
      pattern: 'v1/admin/registry/publishers/:publisher',
      schema: PublisherProfileSchema,
    },
    {
      pattern: 'v1/admin/sources/:sourceKey',
      schema: DeclareSourceResponseSchema,
    },
  ],
  DELETE: [
    { pattern: 'v1/admin/tenants/:companyId', schema: DropTenantResponseSchema },
    { pattern: 'v1/admin/dlq/:companyId/:id', schema: DlqDeleteResponseSchema },
    {
      pattern: 'v1/admin/predicates/:predicateId',
      schema: PredicateDeprecateResponseSchema,
    },
    {
      pattern: 'v1/admin/policy-sets/:name',
      schema: PolicySetDeleteResponseSchema,
    },
    {
      pattern: 'v1/admin/registry/packs/:packId/pricing',
      schema: PackPricingResponseSchema,
    },
    { pattern: 'v1/admin/packs/:packId', schema: UninstallPackResponseSchema },
    {
      pattern: 'v1/admin/source-connections/oauth/grants/:id',
      schema: RevokeGrantResponseSchema,
    },
    {
      pattern: 'v1/admin/source-connections/:id/webhook',
      schema: WebhookDisableResponseSchema,
    },
    {
      pattern: 'v1/admin/source-connections/:id',
      schema: DeleteConnectionResponseSchema,
    },
  ],
}

function placeholderToRegex(pattern: string): RegExp {
  const escaped = pattern
    .split('/')
    .map((seg) =>
      seg.startsWith(':') ? '[^/]+' : seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
    )
    .join('/')
  return new RegExp(`^${escaped}$`)
}

const DYNAMIC_SCHEMAS_COMPILED: Partial<
  Record<HttpMethod, Array<{ re: RegExp; schema: ZodType }>>
> = Object.fromEntries(
  (Object.entries(DYNAMIC_RESPONSE_SCHEMAS) as Array<
    [HttpMethod, Array<{ pattern: string; schema: ZodType }>]
  >).map(([method, entries]) => [
    method,
    entries.map((e) => ({ re: placeholderToRegex(e.pattern), schema: e.schema })),
  ]),
) as Partial<Record<HttpMethod, Array<{ re: RegExp; schema: ZodType }>>>

function findSchema(method: string, subpath: string): ZodType | undefined {
  const m = method.toUpperCase() as HttpMethod
  const exact = RESPONSE_SCHEMAS[m]?.[subpath]
  if (exact) return exact
  const dyn = DYNAMIC_SCHEMAS_COMPILED[m]
  if (!dyn) return undefined
  for (const { re, schema } of dyn) {
    if (re.test(subpath)) return schema
  }
  return undefined
}

/**
 * /api/admin/proxy/[...path] — the operator console's BFF for the brain backend.
 *
 * The browser never sees BRAIN_SERVICE_KEY. Every method is behind the
 * access policy (lib/access.ts `access.route`): the path names the console
 * section it belongs to, the method says read or write, and the caller
 * must hold that section. Only the brain paths listed below can be
 * proxied — a defense layer in case of a path-traversal attempt or a
 * misuse of the proxy to reach an endpoint we never intended to expose
 * via the admin UI. A path with no section here is not offered.
 */

const SECTION_OF: ReadonlyArray<readonly [string, Section]> = [
  // Ops
  ['v1/admin/overview', 'ops'],
  ['v1/admin/audit', 'ops'],
  ['v1/admin/dreams', 'ops'],
  ['v1/admin/cost', 'ops'],
  ['v1/admin/jobs', 'ops'],
  ['v1/admin/scheduler', 'ops'],
  ['v1/admin/changefeed', 'ops'],
  ['v1/admin/maintenance/', 'ops'],
  ['v1/admin/operator-actions', 'ops'],
  ['v1/admin/router/stats', 'ops'],
  ['v1/admin/predicates', 'ops'],
  ['v1/admin/sources', 'ops'],
  // Platform: domain packs, the registry marketplace, and the source plane
  // (connections the brain reads existing evidence through)
  ['v1/admin/packs', 'platform'],
  ['v1/admin/registry', 'platform'],
  ['v1/registry', 'platform'],
  ['v1/admin/source-connections', 'platform'],
  // Self-serve keys: the Local agents section issues a brain:write key
  // for an agent. Narrowed server-side to what the admin credential holds.
  ['v1/keys', 'platform'],
  // ABAC (policy editor + Key Lens + decisions feed)
  ['v1/admin/policy-sets', 'policies'],
  ['v1/admin/policy/', 'policies'],
  ['v1/admin/keys', 'policies'],
  // Compliance
  ['v1/admin/config', 'compliance'],
  ['v1/admin/dlq', 'compliance'],
  ['v1/admin/forgotten', 'compliance'],
  ['v1/admin/pii', 'compliance'],
  // Infra
  ['health', 'infra'],
  ['v1/admin/health/components', 'infra'],
  ['v1/admin/migrations', 'infra'],
  ['v1/admin/throttler', 'infra'],
  ['v1/admin/now', 'infra'],
  ['v1/admin/leases', 'infra'],
  // Eval
  ['v1/admin/scenarios', 'evals'],
  ['v1/admin/baselines', 'evals'],
  ['v1/admin/calibration', 'evals'],
  ['v1/admin/traces', 'evals'],
  // Dev: reindex (and its tenant drop), and the brain user-facing
  // endpoints the Playground tabs and the graph explorer call
  ['v1/admin/reindex/', 'dev'],
  ['v1/admin/tenants/', 'dev'],
  ['v1/search', 'dev'],
  ['v1/synthesize', 'dev'],
  ['v1/entities/', 'dev'],
  ['v1/scenes', 'dev'],
  ['v1/beliefs', 'dev'],
  ['v1/ingest/mention', 'dev'],
  ['v1/ingest/fact', 'dev'],
  ['v1/ingest/link', 'dev'],
  ['v1/facts/', 'dev'],
  ['v1/dreams/run', 'dev'],
  // Live
  ['v1/admin/demo/', 'demoDeck'],
]

const ADMIN_ROUTE_PREFIX = '/api/admin/proxy/'

const subpathOf = (request: NextRequest): string =>
  extractProxyPath(request, ADMIN_ROUTE_PREFIX).join('/')

/** The console section a request's path belongs to. */
function asked(request: NextRequest): Asked | null {
  const section = sectionOfPath(subpathOf(request), SECTION_OF)
  return section ? { section } : null
}

async function forward(_scope: Scope, request: NextRequest): Promise<NextResponse> {
  const subpath = subpathOf(request)

  const query = collectQuery(request)

  const body =
    request.method === 'GET' || request.method === 'HEAD'
      ? undefined
      : await request.json().catch(() => undefined)

  // When the caller appends ?debug=1, forward X-Brain-Debug:1 so the
  // backend writes a per-request span buffer + returns __trace in the
  // response body. Strip the marker from the upstream query so brain
  // doesn't see it.
  const debug = query.debug === '1'
  if (debug) delete query.debug

  // The registry catalogue scopes (registry:publish / registry:curate)
  // are env-key-only on the backend — JWT tokens get them stripped at
  // verification. When the operator provisions BRAIN_REGISTRY_API_KEY
  // (a BRAIN_API_KEYS entry with e.g. `brain:admin registry:publish
  // registry:curate`), marketplace admin calls ride it instead of the
  // M2M token; without it they degrade to the M2M path and the panel
  // shows its missing-scope note.
  const registryKey =
    subpath.startsWith('v1/admin/registry') && process.env.BRAIN_REGISTRY_API_KEY
      ? process.env.BRAIN_REGISTRY_API_KEY
      : undefined

  // Preserve the operator's identity downstream via token exchange —
  // brain's audit trail then names the real admin, not the anonymous
  // service credential. Fail closed, as the end-user proxy does: a session
  // whose exchange is refused must never ride the client_credentials token,
  // which carries brain:admin + brain:read_pii on brain-landing's own
  // tenant. `admin` in `roles` also marks admins scoped to some other
  // company, so the fallback handed them this tenant. Only a request with
  // no user token at all (dev bypass) keeps the M2M path.
  const userToken = await extractAccessToken(request)
  const res = await brainFetch(`/${subpath}`, {
    method: request.method as 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    body,
    query,
    userToken,
    requireUserIdentity: Boolean(userToken),
    headers: debug ? { 'X-Brain-Debug': '1' } : undefined,
    apiKey: registryKey,
  })

  const schema = res.ok ? findSchema(request.method, subpath) : undefined
  if (schema) {
    const parsed = schema.safeParse(res.data)
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: `wire-contract violation for /${subpath}`,
          issues: parsed.error.issues,
        },
        { status: 502 },
      )
    }
    return NextResponse.json(parsed.data, { status: 200 })
  }

  return NextResponse.json(res.data ?? { error: res.error, code: res.code }, {
    status: res.status || (res.ok ? 200 : 502),
  })
}

export const GET = access.route(asked, forward)
export const POST = access.route(asked, forward)
export const PUT = access.route(asked, forward)
// PATCH had schemas registered (predicates) but no handler — Next
// answered 405 before the proxy ever saw the call. The source-plane
// panel pauses/resumes/edits connections through it.
export const PATCH = access.route(asked, forward)
export const DELETE = access.route(asked, forward)
