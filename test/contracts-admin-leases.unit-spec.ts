/**
 * Wire-contract drift guard for GET /v1/admin/leases.
 *
 * The controller is `satisfies LeasesResponse` at the type level, which
 * is necessary but not sufficient — TypeScript doesn't catch shape
 * drift introduced through the spread on `...row` (when row carries
 * extra fields the schema doesn't declare, ts is fine; when row is
 * missing a field the schema requires, ts is also fine if the inferred
 * row type is broad enough). This test runs the controller against
 * mocked deps with realistic row payloads and feeds the result through
 * `LeasesResponseSchema.parse()`. If the runtime payload diverges from
 * the schema, this fails — and the BFF would 502 in production.
 */
import { LeasesResponseSchema } from '../src/contracts/admin/leases.schema';
import { AdminSchedulerController } from '../src/admin/admin-scheduler.controller';
import { AdminLeasesService } from '../src/admin/admin-leases.service';
import { AdminWorkerStateService } from '../src/admin/admin-worker-state.service';
import type { ConfigService } from '@nestjs/config';
import type { ApiKeyService } from '../src/auth/api-key.service';
import type { JobClaimService } from '../src/jobs/job-claim.service';
import type { LeaderLeaseService } from '../src/jobs/leader-lease.service';
import type { WorkerLoopService } from '../src/jobs/worker-loop.service';
import type { JobWorkerPool } from '../src/jobs/job-worker-pool.service';
import type { AuthenticatedRequest, BrainScope } from '../src/auth/api-key.types';
import { PLATFORM_TENANT_SCOPE } from '../src/auth/tenant-scope';

const ADMIN: BrainScope[] = ['brain:admin'];
const PLATFORM: BrainScope[] = ['brain:admin', PLATFORM_TENANT_SCOPE];

function req(scopes: BrainScope[], companyId = 'tenant-a'): AuthenticatedRequest {
  return { brainAuth: { companyId, scopes, keyHash: 'h' } } as unknown as AuthenticatedRequest;
}

const OLD_GATE = process.env.BRAIN_TENANT_OVERRIDE_ENABLED;
afterEach(() => {
  if (OLD_GATE === undefined) delete process.env.BRAIN_TENANT_OVERRIDE_ENABLED;
  else process.env.BRAIN_TENANT_OVERRIDE_ENABLED = OLD_GATE;
});

function makeController(): AdminSchedulerController {
  const claim = {
    identity: () => 'pod-1#42',
    listActiveClaims: async () => [
      {
        runId: 'run-abc',
        jobType: 'dreams',
        companyId: 'tenant-a',
        claimedBy: 'pod-1#42',
        claimedAt: new Date(Date.now() - 60_000).toISOString(),
        leaseUntil: new Date(Date.now() + 30_000).toISOString(),
        heartbeatAt: new Date(Date.now() - 5_000).toISOString(),
        attempts: 1,
      },
    ],
  } as unknown as JobClaimService;

  const leaderLease = {
    list: async () => [
      {
        name: 'worker_loop',
        leaderId: 'pod-1#42',
        leaseUntil: new Date(Date.now() + 60_000).toISOString(),
        heartbeatAt: new Date().toISOString(),
        acquiredAt: new Date(Date.now() - 120_000).toISOString(),
      },
    ],
  } as unknown as LeaderLeaseService;

  const workerLoop = {
    leader: () => true,
    registeredTypes: () => ['dreams', 'compaction'],
  } as unknown as WorkerLoopService;

  const workerPool = {
    enabled: () => true,
    stats: () => ({ size: 4, idle: 3, busy: 1, waiters: 0 }),
  } as unknown as JobWorkerPool;

  const apiKeys = {
    knownCompanyIds: () => ['tenant-a', 'tenant-b'],
    fanOutRoster: () => ['tenant-a', 'tenant-b'],
  } as unknown as ApiKeyService;

  const config = {
    get: <T>(_key: string, dflt?: T) => dflt,
  } as unknown as ConfigService;

  const undef = undefined as unknown as never;

  return new AdminSchedulerController(
    undef,
    new AdminLeasesService(
      leaderLease,
      claim,
      new AdminWorkerStateService(workerLoop, workerPool, config),
    ),
    apiKeys,
  );
}

describe('AdminSchedulerController.leases() — wire contract', () => {
  it('matches LeasesResponseSchema', async () => {
    const controller = makeController();
    const payload = await controller.leases(req(ADMIN));
    const parsed = LeasesResponseSchema.safeParse(payload);
    if (!parsed.success) {
      throw new Error(
        `controller drifted from LeasesResponseSchema: ${JSON.stringify(
          parsed.error.issues,
          null,
          2,
        )}`,
      );
    }
    expect(parsed.success).toBe(true);
  });

  it('handles empty leases/claims gracefully', async () => {
    const controller = new AdminSchedulerController(
      undefined as never,
      new AdminLeasesService(
        { list: async () => [] } as unknown as LeaderLeaseService,
        {
          identity: () => 'pod-x#1',
          listActiveClaims: async () => [],
        } as unknown as JobClaimService,
        new AdminWorkerStateService(
          {
            leader: () => false,
            registeredTypes: () => [],
          } as unknown as WorkerLoopService,
          {
            enabled: () => false,
            stats: () => ({ size: 0, idle: 0, busy: 0, waiters: 0 }),
          } as unknown as JobWorkerPool,
          { get: () => 'inline' } as unknown as ConfigService,
        ),
      ),
      { knownCompanyIds: () => [] } as unknown as ApiKeyService,
    );
    const payload = await controller.leases(req(ADMIN));
    const parsed = LeasesResponseSchema.safeParse(payload);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.leaderLeases).toHaveLength(0);
      expect(parsed.data.activeClaims).toHaveLength(0);
      expect(parsed.data.queueMode).toBe('inline');
    }
  });
});

/** Controller whose claim.listActiveClaims records the tenant scope it got. */
function capturingController() {
  const seen: { tenants: readonly string[] } = { tenants: [] };
  const claim = {
    identity: () => 'pod-1#42',
    listActiveClaims: async (tenants: readonly string[]) => {
      seen.tenants = tenants;
      return [];
    },
  } as unknown as JobClaimService;
  const leaderLease = { list: async () => [] } as unknown as LeaderLeaseService;
  const workerLoop = {
    leader: () => true,
    registeredTypes: () => [],
  } as unknown as WorkerLoopService;
  const workerPool = {
    enabled: () => false,
    stats: () => ({ size: 0, idle: 0, busy: 0, waiters: 0 }),
  } as unknown as JobWorkerPool;
  const apiKeys = {
    knownCompanyIds: () => ['tenant-a', 'tenant-b'],
    fanOutRoster: () => ['tenant-a', 'tenant-b'],
  } as unknown as ApiKeyService;
  const config = { get: () => 'enqueue' } as unknown as ConfigService;
  const undef = undefined as unknown as never;
  const ctrl = new AdminSchedulerController(
    undef,
    new AdminLeasesService(
      leaderLease,
      claim,
      new AdminWorkerStateService(workerLoop, workerPool, config),
    ),
    apiKeys,
  );
  return { ctrl, seen };
}

describe('AdminSchedulerController.leases() — tenant isolation (P0)', () => {
  it('plain brain:admin → own tenant claims only', async () => {
    const { ctrl, seen } = capturingController();
    await ctrl.leases(req(ADMIN));
    expect(seen.tenants).toEqual(['tenant-a']);
  });

  it('platform scope + gate → all-tenant claim scan', async () => {
    process.env.BRAIN_TENANT_OVERRIDE_ENABLED = '1';
    const { ctrl, seen } = capturingController();
    await ctrl.leases(req(PLATFORM));
    expect(seen.tenants).toEqual(['tenant-a', 'tenant-b']);
  });
});
