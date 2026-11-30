import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiKeyGuard, RequireScopes } from '../auth/api-key.guard';
import type { AuthenticatedRequest } from '../auth/api-key.types';
import { JobRunService } from '../jobs/job-run.service';
import { DreamsService } from '../dreams/dreams.service';
import { ApiKeyService } from '../auth/api-key.service';
import { resolvePlatformTenant, platformTenantCapable } from '../auth/tenant-scope';
import type { DreamsSummaryResponse } from '../contracts/admin/dreams-summary.schema';
import type { DreamsEmitsResponse } from '../contracts/admin/dreams-emits.schema';
import type { AcceptedDreamsResponse } from '../contracts/admin/write-responses.schema';

/**
 * Dreams, the background pass family: the manual trigger, the per-run
 * emit drill and the summary behind /admin/dreams. Split out of
 * AdminJobsController (#1002), same paths, guards and scopes.
 */
@Controller('v1/admin')
@UseGuards(ApiKeyGuard)
export class AdminDreamsController {
  constructor(
    private readonly dreams: DreamsService,
    private readonly jobs: JobRunService,
    private readonly apiKeys: ApiKeyService,
  ) {}

  // Like every maintenance trigger: 202 at once, the work runs in the
  // background and reports through job_run (see AdminMaintenanceController).
  @Post('maintenance/dreams/run')
  @HttpCode(202)
  @RequireScopes('brain:admin')
  triggerDreams(
    @Req() req: AuthenticatedRequest,
    @Body() body: { operations?: ('dedup' | 'resolve' | 'summarize')[] } = {},
  ): AcceptedDreamsResponse {
    void this.dreams
      .runForTenant(req.brainAuth.companyId, body.operations ?? ['dedup', 'resolve'], {
        triggeredBy: 'manual',
        triggeredByActor: req.brainAuth.companyId,
      })
      .catch(() => {
        /* DreamsService writes its own job_run row + logs */
      });
    return {
      accepted: true,
      jobType: 'dreams',
      companyId: req.brainAuth.companyId,
    } satisfies AcceptedDreamsResponse;
  }

  /**
   * Per-run emit drill for Dreams. Returns the emit rows the specified
   * run produced (identity_link / resolution / summary). Tenant-scoped:
   * a caller-supplied companyId resolves through the platform gate (own
   * tenant always ok; a foreign one is a 403 without brain:platform_admin
   * + gate). Omitted → a platform operator scans every tenant; a plain
   * brain:admin sees only its own tenant's emits.
   */
  @Get('dreams/runs/:runId/emits')
  @RequireScopes('brain:admin')
  async dreamEmits(
    @Req() req: AuthenticatedRequest,
    @Param('runId') runId: string,
    @Query('companyId') companyIdQ?: string,
  ): Promise<DreamsEmitsResponse> {
    const requestedCompany = companyIdQ?.trim();
    const tenants: readonly string[] = requestedCompany
      ? [
          resolvePlatformTenant(req, requestedCompany, {
            knownTenants: () => this.apiKeys.knownCompanyIds(),
          }),
        ]
      : platformTenantCapable(req.brainAuth.scopes)
        ? this.apiKeys.fanOutRoster()
        : [req.brainAuth.companyId];
    const emits: Array<Record<string, unknown>> = [];
    for (const companyId of tenants) {
      try {
        const rows = await this.dreams.emitsForRun(companyId, runId, req.brainAuth.scopes);
        for (const r of rows) {
          emits.push({
            runId: r.runId,
            kind: r.kind,
            ts:
              typeof r.ts === 'string'
                ? r.ts
                : new Date(r.ts as string | number | Date).toISOString(),
            subject: r.subject ?? null,
            object: r.object ?? null,
            detail: r.detail ?? null,
            companyId,
          });
        }
      } catch {
        // tenant without the emit table or no match — skip silently
      }
    }
    return { runId, emits } satisfies DreamsEmitsResponse;
  }

  /**
   * Top-level Dreams summary: recent run list (filtered to jobType
   * 'dreams') + aggregate counters across the last 30 days. Cheap;
   * meant for the dedicated /admin/dreams page.
   */
  @Get('dreams/summary')
  @RequireScopes('brain:admin')
  async dreamsSummary(@Req() req: AuthenticatedRequest): Promise<DreamsSummaryResponse> {
    // Tenant isolation: a plain brain:admin sees only its own tenant's
    // dreams runs + aggregates; a platform operator keeps the all-tenant
    // rollup.
    const runs = await this.jobs.list({
      jobType: 'dreams',
      limit: 100,
      ...(platformTenantCapable(req.brainAuth.scopes)
        ? {}
        : { companyId: req.brainAuth.companyId }),
    });
    let identityLinks = 0;
    let resolutions = 0;
    let totalRuns = 0;
    let failed = 0;
    const since = new Date(Date.now() - 30 * 24 * 3600_000).toISOString();
    for (const r of runs) {
      if (r.startedAt < since) continue;
      totalRuns += 1;
      if (r.status === 'failed') failed += 1;
      const res = r.result as Record<string, number> | null;
      identityLinks += Number(res?.identityLinksCreated ?? 0);
      resolutions += Number(res?.resolutionsApplied ?? 0);
    }
    return {
      runs,
      aggregates30d: {
        totalRuns,
        failed,
        identityLinksCreated: identityLinks,
        resolutionsApplied: resolutions,
      },
    } satisfies DreamsSummaryResponse;
  }
}
