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
import { RequirePlatformOperator } from '../auth/platform-operator';
import type { AuthenticatedRequest } from '../auth/api-key.types';
import { JobRunService } from '../jobs/job-run.service';
import { ApiKeyService } from '../auth/api-key.service';
import { platformTenantCapable } from '../auth/tenant-scope';
import { ScenarioRunnerService, ScenarioRunOutcome } from './scenario-runner.service';
import type { AcceptedScenariosBatchResponse } from '../contracts/admin/write-responses.schema';

/**
 * The background scenario-batch job family:
 * POST /v1/admin/maintenance/scenarios/batch. Split out of
 * AdminJobsController (#1002), same path, guards and scopes; 202 + runId
 * like every maintenance trigger (see AdminMaintenanceController).
 */
@Controller('v1/admin')
@UseGuards(ApiKeyGuard)
export class AdminScenariosBatchController {
  constructor(
    private readonly jobs: JobRunService,
    private readonly scenarios: ScenarioRunnerService,
    private readonly apiKeys: ApiKeyService,
  ) {}

  /**
   * Async batch scenarios. The synchronous /scenarios/run-batch
   * endpoint stays for back-compat (it caps at 10 and is used by the
   * eval UI); this version is for "run my entire 50-scenario regression
   * suite in the background" workflows.
   */
  @Post('maintenance/scenarios/batch')
  @HttpCode(202)
  @RequireScopes('brain:admin')
  @RequirePlatformOperator()
  async triggerScenariosBatch(
    @Req() req: AuthenticatedRequest,
    @Body()
    body: {
      ids?: string[];
      vertical?: string;
      keepTenant?: boolean;
    } = {},
  ): Promise<AcceptedScenariosBatchResponse> {
    const all = this.scenarios.list();
    const candidates = body.ids?.length
      ? body.ids
      : body.vertical
        ? all.filter((s) => s.vertical === body.vertical).map((s) => s.id)
        : all.map((s) => s.id);
    // Tenant isolation: a plain brain:admin books the batch job under its
    // own tenant; a platform operator may host it on the first registered
    // tenant. The scenarios themselves run against synthetic scratch
    // tenants — hostTenant only carries the job_run bookkeeping row.
    const hostTenant = platformTenantCapable(req.brainAuth.scopes)
      ? this.apiKeys.hostTenant()
      : req.brainAuth.companyId;
    if (!hostTenant) {
      throw new BadRequestException('No registered tenant to run scenarios');
    }
    const row = await this.jobs.start({
      jobType: 'scenarios_batch',
      companyId: hostTenant,
      triggeredBy: 'manual',
      triggeredByActor: req.brainAuth.companyId,
      initialProgress: { scenarioCount: candidates.length, processed: 0 },
    });
    void (async () => {
      const outcomes: ScenarioRunOutcome[] = [];
      try {
        for (const id of candidates) {
          if (await this.jobs.isCancelRequested(row.runId, hostTenant)) {
            await this.jobs.finish(row, {
              status: 'cancelled',
              result: { processed: outcomes.length, outcomes },
            });
            return;
          }
          try {
            outcomes.push(
              await this.scenarios.runOne(id, {
                keepTenant: body.keepTenant === true,
              }),
            );
          } catch (e) {
            await this.jobs.updateProgress(row, {
              processed: outcomes.length + 1,
              lastError: (e as Error).message,
            });
          }
          await this.jobs.updateProgress(row, {
            processed: outcomes.length,
            total: candidates.length,
          });
        }
        await this.jobs.finish(row, {
          status: 'succeeded',
          result: {
            processed: outcomes.length,
            outcomes: outcomes.map((o) => ({
              scenarioId: o.scenarioId,
              passed: o.passed,
              recallAt1: o.metrics?.recallAt1,
              recallAt5: o.metrics?.recallAt5,
            })),
          },
        });
      } catch (e) {
        await this.jobs.finish(row, {
          status: 'failed',
          error: { message: (e as Error).message },
        });
      }
    })();
    return {
      accepted: true,
      runId: row.runId,
      scenarioCount: candidates.length,
    } satisfies AcceptedScenariosBatchResponse;
  }
}
