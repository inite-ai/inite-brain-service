import { Injectable } from '@nestjs/common';
import { JobClaimService } from '../jobs/job-claim.service';
import { LeaderLeaseService } from '../jobs/leader-lease.service';
import { AdminWorkerStateService } from './admin-worker-state.service';
import type { LeasesResponse } from '../contracts/admin/leases.schema';

/**
 * The leader-election + active-claim cockpit behind GET /v1/admin/leases.
 * A service rather than controller code because it reads five job-runtime
 * collaborators, more than a controller may take under the max-params cap
 * (#1002); which tenants' claims to show stays the controller's decision.
 */
@Injectable()
export class AdminLeasesService {
  constructor(
    private readonly leaderLease: LeaderLeaseService,
    private readonly claim: JobClaimService,
    private readonly workerState: AdminWorkerStateService,
  ) {}

  async snapshot(claimTenants: readonly string[]): Promise<LeasesResponse> {
    const [leaderLeases, activeClaims] = await Promise.all([
      this.leaderLease.list(),
      this.claim.listActiveClaims(claimTenants),
    ]);
    const now = Date.now();
    return {
      generatedAt: new Date(now).toISOString(),
      podIdentity: this.claim.identity(),
      ...this.workerState.snapshot(),
      leaderLeases: leaderLeases.map((row) => {
        const expiresInMs = Date.parse(row.leaseUntil) - now;
        return {
          ...row,
          expired: expiresInMs < 0,
          expiresInSeconds: Math.round(expiresInMs / 1000),
        };
      }),
      activeClaims: activeClaims.map((row) => {
        const leaseInMs = Date.parse(row.leaseUntil) - now;
        const lastHeartbeatMs = now - Date.parse(row.heartbeatAt);
        return {
          ...row,
          leaseExpired: leaseInMs < 0,
          leaseExpiresInSeconds: Math.round(leaseInMs / 1000),
          lastHeartbeatSecondsAgo: Math.round(lastHeartbeatMs / 1000),
        };
      }),
    } satisfies LeasesResponse;
  }
}
