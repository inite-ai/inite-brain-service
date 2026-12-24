import { Body, Controller, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import { ApiKeyGuard, RequireScopes } from '../auth/api-key.guard';
import { RequirePlatformOperator } from '../auth/platform-operator';
import type { AuthenticatedRequest } from '../auth/api-key.types';
import { CalibrationRefitService } from '../ai/calibration/calibration-refit.service';
import { CompactionService } from '../compaction/compaction.service';
import { ApiKeyService } from '../auth/api-key.service';
import { resolvePlatformTenant, platformTenantCapable } from '../auth/tenant-scope';
import type {
  AcceptedCompactionResponse,
  AcceptedCalibrationRefitResponse,
} from '../contracts/admin/write-responses.schema';

/**
 * Manual maintenance triggers for compaction and calibration refit. The
 * dreams, reindex and scenario-batch triggers live with their own job
 * families (AdminDreamsController, AdminReindexController,
 * AdminScenariosBatchController); all were one controller until #1002.
 *
 * All maintenance endpoints follow the 202 + runId pattern: kick the
 * work into the JobRunService loop, drop the await, return the runId
 * so the UI can subscribe to /jobs/stream + open /jobs?runId=… for
 * drill. Returning sync would hold a Surreal pool connection for
 * minutes and block the browser tab.
 */
@Controller('v1/admin')
@UseGuards(ApiKeyGuard)
export class AdminMaintenanceController {
  constructor(
    private readonly compaction: CompactionService,
    private readonly calibrationRefit: CalibrationRefitService,
    private readonly apiKeys: ApiKeyService,
  ) {}

  /**
   * Manual compaction trigger. Under queue mode this still goes through
   * the normal cron path (each tenant's compactCompany runs inline here
   * — same code path the cron uses). For a queue-routed run, drop a
   * `compaction` row into job_run via `claim.enqueue` directly — but
   * that's a power-user move; the normal operator workflow is "trigger
   * → see it in /admin/jobs → done".
   */
  @Post('maintenance/compaction')
  @HttpCode(202)
  @RequireScopes('brain:admin')
  triggerCompaction(
    @Req() req: AuthenticatedRequest,
    @Body() body: { companyId?: string } = {},
  ): AcceptedCompactionResponse {
    // Tenant isolation: a specific companyId resolves through the platform
    // gate (own tenant always ok; a foreign one is a 403 without the
    // platform scope + gate). Omitted → a platform operator fans out over
    // every tenant; a plain brain:admin compacts only its own tenant.
    const requested = body.companyId?.trim();
    const target = requested
      ? [
          resolvePlatformTenant(req, requested, {
            knownTenants: () => this.apiKeys.knownCompanyIds(),
          }),
        ]
      : platformTenantCapable(req.brainAuth.scopes)
        ? this.apiKeys.fanOutRoster()
        : [req.brainAuth.companyId];
    void (async () => {
      for (const companyId of target) {
        try {
          await this.compaction.compactCompany(companyId);
        } catch (e) {
          // compactCompany logs internally; swallow so one bad tenant
          // doesn't stop the rest of the fan-out.
          void e;
        }
      }
    })();
    return {
      accepted: true,
      jobType: 'compaction',
      tenants: target,
    } satisfies AcceptedCompactionResponse;
  }

  @Post('maintenance/calibration-refit')
  @HttpCode(202)
  @RequireScopes('brain:admin')
  @RequirePlatformOperator()
  triggerCalibrationRefit(@Req() req: AuthenticatedRequest): AcceptedCalibrationRefitResponse {
    const trigger = {
      triggeredBy: 'manual' as const,
      triggeredByActor: req.brainAuth.companyId,
    };
    void this.calibrationRefit.refitCalibration(trigger).catch(() => {});
    void this.calibrationRefit.refitSourceTrust(trigger).catch(() => {});
    return {
      accepted: true,
      jobs: ['calibration_refit', 'source_trust_refit'],
    } satisfies AcceptedCalibrationRefitResponse;
  }
}
