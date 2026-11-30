import {
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  Sse,
  UseGuards,
} from '@nestjs/common';
import type { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { ApiKeyGuard, RequireScopes } from '../auth/api-key.guard';
import type { AuthenticatedRequest } from '../auth/api-key.types';
import { JobRunService, JobStatus, JobType } from '../jobs/job-run.service';
import { ApiKeyService } from '../auth/api-key.service';
import { resolvePlatformTenant, platformTenantCapable } from '../auth/tenant-scope';
import { JobStreamService } from './job-stream.service';
import type { JobsListResponse, JobRow } from '../contracts/admin/jobs.schema';
import type { JobCancelResponse } from '../contracts/admin/write-responses.schema';

/**
 * /v1/admin/jobs — list/get, cancel and the SSE stream of long-running
 * jobs: the "what's running right now" half of the operator cockpit.
 * The other job families moved to their own controllers (#1002): one per
 * job family, same paths, guards and scopes.
 */
@Controller('v1/admin')
@UseGuards(ApiKeyGuard)
export class AdminJobsController {
  constructor(
    private readonly jobs: JobRunService,
    private readonly apiKeys: ApiKeyService,
    private readonly jobStream: JobStreamService,
  ) {}

  // eslint-disable-next-line max-params -- decorated HTTP route handler; each param is a @Req/@Query binding, cannot be folded into an options object without breaking Nest param resolution
  @Get('jobs')
  @RequireScopes('brain:admin')
  async listJobs(
    @Req() req: AuthenticatedRequest,
    @Query('jobType') jobType?: string,
    @Query('status') status?: string,
    @Query('since') since?: string,
    @Query('companyId') companyId?: string,
    @Query('limit') limit?: string,
  ): Promise<JobsListResponse> {
    const parsedLimit = limit ? parseInt(limit, 10) : undefined;
    const jobTypeVal = (jobType?.trim() as JobType) || undefined;
    const statusVal = (status?.trim() as JobStatus) || undefined;
    const sinceVal = since?.trim() || undefined;
    // Tenant isolation: a caller-supplied companyId resolves through the
    // platform gate (own tenant always ok; a foreign one is a 403 without
    // brain:platform_admin + gate). Omitted → a platform operator lists
    // every tenant's jobs; a plain brain:admin sees only its own tenant.
    const requestedCompany = companyId?.trim();
    let companyIdVal: string | undefined;
    if (requestedCompany) {
      companyIdVal = resolvePlatformTenant(req, requestedCompany, {
        knownTenants: () => this.apiKeys.knownCompanyIds(),
      });
    } else if (platformTenantCapable(req.brainAuth.scopes)) {
      companyIdVal = undefined;
    } else {
      companyIdVal = req.brainAuth.companyId;
    }
    const limitVal =
      parsedLimit !== undefined && Number.isFinite(parsedLimit) ? parsedLimit : undefined;
    const rows = await this.jobs.list({
      ...(jobTypeVal !== undefined ? { jobType: jobTypeVal } : {}),
      ...(statusVal !== undefined ? { status: statusVal } : {}),
      ...(sinceVal !== undefined ? { since: sinceVal } : {}),
      ...(companyIdVal !== undefined ? { companyId: companyIdVal } : {}),
      ...(limitVal !== undefined ? { limit: limitVal } : {}),
    });
    return { jobs: rows } satisfies JobsListResponse;
  }

  /**
   * SSE stream of job_run transitions (start, progress update, finish),
   * scoped to the caller's tenant and covering every replica — jobs run
   * on whichever replica holds the lease, not the one the admin's
   * request landed on (JobStreamService).
   *
   * Declared BEFORE `jobs/:runId`: Express matches in registration order,
   * so the parameterised route would otherwise swallow `jobs/stream` and
   * answer 404.
   */
  @Sse('jobs/stream')
  @RequireScopes('brain:admin')
  streamJobs(@Req() req: AuthenticatedRequest): Observable<{ data: unknown }> {
    return this.jobStream.observe(req.brainAuth.companyId).pipe(map((j) => ({ data: j })));
  }

  @Get('jobs/:runId')
  @RequireScopes('brain:admin')
  async getJob(@Req() req: AuthenticatedRequest, @Param('runId') runId: string): Promise<JobRow> {
    // Scoped to the caller's own tenant: a job belonging to another tenant
    // reads as not-found. Cross-tenant reach is the platform-operator path
    // only (brain:platform_admin + gate), never plain brain:admin.
    const row = await this.jobs.get(runId, req.brainAuth.companyId);
    if (!row) throw new NotFoundException(`Job ${runId} not found`);
    return row satisfies JobRow;
  }

  @Post('jobs/:runId/cancel')
  @RequireScopes('brain:admin')
  async cancelJob(
    @Req() req: AuthenticatedRequest,
    @Param('runId') runId: string,
  ): Promise<JobCancelResponse> {
    const ok = await this.jobs.requestCancel(runId, req.brainAuth.companyId);
    return { cancelRequested: ok } satisfies JobCancelResponse;
  }
}
