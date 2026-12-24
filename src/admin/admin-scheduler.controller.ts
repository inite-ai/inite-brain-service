import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { ApiKeyGuard, RequireScopes } from '../auth/api-key.guard';
import { RequirePlatformOperator } from '../auth/platform-operator';
import type { AuthenticatedRequest } from '../auth/api-key.types';
import { ApiKeyService } from '../auth/api-key.service';
import { platformTenantCapable } from '../auth/tenant-scope';
import { AdminLeasesService } from './admin-leases.service';
import type { LeasesResponse } from '../contracts/admin/leases.schema';
import type { SchedulerResponse } from '../contracts/admin/scheduler.schema';

/**
 * /v1/admin/scheduler and /v1/admin/leases — what will run next, and who
 * holds the leases to run it: registered cron entries with last/next fire,
 * leader leases and active job claims. Split out of AdminJobsController
 * (#1002), same paths, guards and scopes.
 */
@Controller('v1/admin')
@UseGuards(ApiKeyGuard)
export class AdminSchedulerController {
  constructor(
    private readonly scheduler: SchedulerRegistry,
    private readonly leasesCockpit: AdminLeasesService,
    private readonly apiKeys: ApiKeyService,
  ) {}

  /**
   * List @Cron / @Interval / @Timeout entries registered on the Nest
   * scheduler at boot. last-run / next-run come from CronJob.lastDate /
   * nextDate so we don't need a separate persistence layer.
   */
  @Get('scheduler')
  @RequireScopes('brain:admin')
  @RequirePlatformOperator()
  scheduler_(): SchedulerResponse {
    const cronEntries: Array<{
      name: string;
      cronTime: string;
      lastFireAt: string | null;
      nextFireAt: string | null;
      running: boolean;
    }> = [];
    try {
      const all = this.scheduler.getCronJobs();
      for (const [name, job] of all.entries()) {
        // CronJob from `cron` package — runtime shape; loosely typed.
        const j = job as unknown as {
          cronTime?: { source?: string };
          lastDate?: () => Date | null;
          nextDate?: () => unknown;
          running?: boolean;
        };
        const lastDate = (() => {
          try {
            const d = j.lastDate?.();
            return d ? new Date(d).toISOString() : null;
          } catch {
            return null;
          }
        })();
        const nextDate = (() => {
          try {
            const n = j.nextDate?.() as { toJSDate?: () => Date } | Date | null;
            if (!n) return null;
            const d =
              n instanceof Date
                ? n
                : typeof (n as { toJSDate?: () => Date }).toJSDate === 'function'
                  ? (n as { toJSDate: () => Date }).toJSDate()
                  : null;
            return d ? d.toISOString() : null;
          } catch {
            return null;
          }
        })();
        cronEntries.push({
          name,
          cronTime: j.cronTime?.source ?? '',
          lastFireAt: lastDate,
          nextFireAt: nextDate,
          running: j.running === true,
        });
      }
    } catch {
      // SchedulerRegistry is best-effort; empty list on failure.
    }
    return {
      cron: cronEntries,
      intervals: [...this.scheduler.getIntervals()],
      timeouts: [...this.scheduler.getTimeouts()],
    } satisfies SchedulerResponse;
  }

  /**
   * Leader-election + active-claim cockpit. One screen that answers:
   *
   *   - which pod holds each named lease (dreams_all, compaction_*,
   *     worker_loop, lease_manager_cron, changefeed_consumer …)
   *   - how long is each lease good for, when was it last heartbeated
   *   - which job_run rows are CURRENTLY claimed: which pod, attempt,
   *     leaseUntil, heartbeatAt — surfacing stuck workers before the
   *     reaper kicks in
   *   - this pod's role: leader / follower, registered handler types
   *
   * Read-only. Cross-tenant scan of running rows is capped at 50 per
   * tenant inside JobClaimService.listActiveClaims so a noisy tenant
   * can't crowd the screen.
   */
  @Get('leases')
  @RequireScopes('brain:admin')
  @RequirePlatformOperator()
  async leases(@Req() req: AuthenticatedRequest): Promise<LeasesResponse> {
    // Tenant isolation: the active-claim scan is tenant-scoped data — a
    // plain brain:admin sees only its own tenant's claims; a platform
    // operator keeps the all-tenant cockpit. Leader leases + pod identity
    // are cluster-orchestration state (no tenant dimension), shown as-is.
    const claimTenants = platformTenantCapable(req.brainAuth.scopes)
      ? this.apiKeys.fanOutRoster()
      : [req.brainAuth.companyId];
    return this.leasesCockpit.snapshot(claimTenants);
  }
}
