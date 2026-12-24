import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import { ApiKeyGuard, RequireScopes } from '../auth/api-key.guard';
import { RequirePlatformOperator } from '../auth/platform-operator';
import type { AuthenticatedRequest } from '../auth/api-key.types';
import { getRequestContext } from '../common/request-context';
import { resolveRetrievalProfileFor } from '../search/retrieval-profile';
import { AdminInfraService } from './admin-infra.service';
import { HealthComponentsService } from './health-components.service';
import { LiveSnapshotService } from './live-snapshot.service';
import type { HealthComponentsResponse } from '../contracts/admin/health-components.schema';
import type { MigrationsResponse } from '../contracts/admin/migrations.schema';
import type { ThrottlerResponse } from '../contracts/admin/throttler.schema';
import type { NowResponse } from '../contracts/admin/now.schema';
import type { RetrievalProfileResponse } from '../contracts/admin/retrieval-profile.schema';

/**
 * Infra cockpit — deeper than /health. Per-component status grid,
 * migrations applied per tenant + drift detection, throttler
 * observability, in-flight HTTP requests.
 *
 *   /v1/admin/health/components — per-component grid for the sidebar
 *   /v1/admin/migrations        — applied vs pending per tenant
 *   /v1/admin/throttler         — top routes / actors / recent 429s
 *   /v1/admin/now               — currently in-flight HTTP requests
 *
 * HTTP plumbing only — the per-component probing lives in
 * HealthComponentsService, the live snapshots in LiveSnapshotService,
 * and the DB/migration reads in AdminInfraService.
 */
@Controller('v1/admin')
@UseGuards(ApiKeyGuard)
export class AdminInfraController {
  constructor(
    private readonly adminInfra: AdminInfraService,
    private readonly healthComponents: HealthComponentsService,
    private readonly liveSnapshot: LiveSnapshotService,
  ) {}

  /**
   * Per-component health grid. Each component reports status (ok |
   * warming | degraded | disabled | unreachable) + latency (when
   * cheap) + a short message. The database, scoped-pool and embedder rows
   * come from the same readiness report /ready answers from, annotated
   * with the capability probe's last outcome — one vocabulary, not a
   * second set of probes.
   */
  @Get('health/components')
  @RequireScopes('brain:admin')
  @RequirePlatformOperator()
  async healthComponentsView(): Promise<HealthComponentsResponse> {
    return this.healthComponents.build();
  }

  /**
   * Per-tenant migration audit. Lists every migration in the manifest
   * + which tenants have applied each one. Highlights drift (tenants
   * missing migrations the others have).
   */
  @Get('migrations')
  @RequireScopes('brain:admin')
  async migrations(@Req() req: AuthenticatedRequest): Promise<MigrationsResponse> {
    return this.adminInfra.migrationsAudit(req);
  }

  @Get('throttler')
  @RequireScopes('brain:admin')
  @RequirePlatformOperator()
  throttlerView(): ThrottlerResponse {
    return this.liveSnapshot.throttlerSnapshot();
  }

  @Get('now')
  @RequireScopes('brain:admin')
  @RequirePlatformOperator()
  now(): NowResponse {
    return this.liveSnapshot.now();
  }

  /**
   * The RetrievalProfile the calling tenant resolves to (boot default
   * overlaid with RETRIEVAL_PROFILE_OVERRIDES; X-Brain-Tenant override
   * respected — the guard resolved it into the request context). The
   * eval harness stamps this into report headers; operators use it to
   * see what a tenant's overrides actually amount to.
   */
  @Get('retrieval-profile')
  @RequireScopes('brain:admin')
  retrievalProfile(@Req() req: AuthenticatedRequest): RetrievalProfileResponse {
    const companyId = req.brainAuth.companyId;
    const profile = getRequestContext()?.retrievalProfile ?? resolveRetrievalProfileFor(companyId);
    return {
      companyId,
      profile: { ...profile, lanes: [...profile.lanes].sort() },
    } satisfies RetrievalProfileResponse;
  }
}
