import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiKeyGuard, RequireScopes } from '../auth/api-key.guard';
import type { AuthenticatedRequest } from '../auth/api-key.types';
import { JobRunService } from '../jobs/job-run.service';
import { ApiKeyService } from '../auth/api-key.service';
import { resolvePlatformTenant, platformTenantCapable } from '../auth/tenant-scope';
import { ReindexEmbeddingsService } from '../ai/embedder/reindex-embeddings.service';
import { REINDEX_SWEPT_COLUMNS } from '../ai/embedder/reindex-engine.service';
import { describeBatchOutcome, parseBatchKeys } from '../common/batch-outcome';
import type { AcceptedReindexResponse } from '../contracts/admin/write-responses.schema';

/**
 * The re-embed job family: POST /v1/admin/maintenance/reindex. Split out
 * of AdminJobsController (#1002), same path, guards and scopes; 202 +
 * runId like every maintenance trigger (see AdminMaintenanceController).
 */
@Controller('v1/admin')
@UseGuards(ApiKeyGuard)
export class AdminReindexController {
  constructor(
    private readonly jobs: JobRunService,
    private readonly reindex: ReindexEmbeddingsService,
    private readonly apiKeys: ApiKeyService,
  ) {}

  /**
   * Re-embed knowledge_fact across one or all tenants. Lifted from the
   * synchronous /v1/admin/reindex/embeddings handler so an operator
   * triggering a full re-embed doesn't have to keep their browser tab
   * open for the duration. Result lands in job_run with the same shape
   * the sync endpoint returned (tenantsScanned, factsScanned, factsUpdated)
   * plus `outcome`; a `failed` outcome fails the job row. `keys` is the
   * retry selector: sweep exactly these tables (the `failed[].key` of a
   * previous run) instead of the default knowledge_fact-only pass.
   */
  @Post('maintenance/reindex')
  @HttpCode(202)
  @RequireScopes('brain:admin')
  async triggerReindex(
    @Req() req: AuthenticatedRequest,
    @Body()
    body: { tenant?: string; dryRun?: boolean; maxFacts?: number; keys?: string[] } = {},
  ): Promise<AcceptedReindexResponse> {
    const sweptTables = new Set(REINDEX_SWEPT_COLUMNS.map((c) => c.table));
    const tables = parseBatchKeys(body.keys, {
      maxKeys: sweptTables.size,
      maxLength: 64,
      accept: (key) => sweptTables.has(key),
    });
    // Tenant isolation: a specific tenant resolves through the platform
    // gate (own tenant always ok; a foreign one is a 403 without the
    // platform scope + gate). Omitted → a platform operator re-embeds
    // every tenant (reindexTenant undefined); a plain brain:admin
    // re-embeds only its own tenant. hostTenant carries the job row.
    const requested = body.tenant?.trim();
    let reindexTenant: string | undefined;
    let hostTenant: string | undefined;
    if (requested) {
      reindexTenant = resolvePlatformTenant(req, requested, {
        knownTenants: () => this.apiKeys.knownCompanyIds(),
      });
      hostTenant = reindexTenant;
    } else if (platformTenantCapable(req.brainAuth.scopes)) {
      reindexTenant = undefined;
      hostTenant = this.apiKeys.hostTenant();
    } else {
      reindexTenant = req.brainAuth.companyId;
      hostTenant = req.brainAuth.companyId;
    }
    if (!hostTenant) {
      throw new BadRequestException('No registered tenant to reindex');
    }
    const row = await this.jobs.start({
      jobType: 'reindex_embeddings',
      companyId: hostTenant,
      triggeredBy: 'manual',
      triggeredByActor: req.brainAuth.companyId,
      initialProgress: {
        tenantFilter: reindexTenant ?? null,
        dryRun: body.dryRun === true,
        maxFacts: body.maxFacts ?? null,
        tables: tables ?? null,
      },
    });
    void (async () => {
      try {
        const result = await this.reindex.run({
          ...(reindexTenant !== undefined ? { tenant: reindexTenant } : {}),
          dryRun: body.dryRun === true,
          ...(body.maxFacts !== undefined ? { maxFacts: body.maxFacts } : {}),
          ...(tables !== undefined ? { tables } : {}),
        });
        const persisted = JSON.parse(JSON.stringify(result)) as Record<string, unknown>;
        // The terminal status follows the outcome: a sweep where nothing
        // succeeded is a failed job, not a succeeded one with sad numbers.
        await this.jobs.finish(row, {
          status: result.outcome.status === 'failed' ? 'failed' : 'succeeded',
          result: persisted,
          ...(result.outcome.status === 'failed'
            ? { error: { message: describeBatchOutcome(result.outcome), name: 'BatchFailed' } }
            : {}),
        });
      } catch (e) {
        await this.jobs.finish(row, {
          status: 'failed',
          error: { message: (e as Error).message, name: (e as Error).name },
        });
      }
    })();
    return {
      accepted: true,
      runId: row.runId,
    } satisfies AcceptedReindexResponse;
  }
}
