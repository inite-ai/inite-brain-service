/**
 * `brain:admin` is a tenant's own admin, and a personal workspace's owner
 * holds it. The routes that read or change what tenants share name the
 * platform operator on top of it. This runs the real ApiKeyGuard over the
 * real controllers' metadata, with only the credential source faked.
 */
import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { ApiKeyGuard } from '../src/auth/api-key.guard';
import { ApiKeyService } from '../src/auth/api-key.service';
import type { ApiKeyRecord, BrainScope } from '../src/auth/api-key.types';
import { CredentialResolverService } from '../src/auth/credential-resolver.service';
import type { JwksService } from '../src/auth/jwks.service';
import { isPlatformOperator, operatorTenants } from '../src/auth/platform-operator';
import { TenantRegistryService } from '../src/auth/tenant-registry.service';
import { AdminConfigController } from '../src/admin/admin-config.controller';
import { AdminInfraController } from '../src/admin/admin-infra.controller';
import { AdminSchedulerController } from '../src/admin/admin-scheduler.controller';
import { AdminTenantsController } from '../src/admin/admin-tenants.controller';
import { AdminController } from '../src/admin/admin.controller';
import { AdminChangefeedController } from '../src/admin/admin-changefeed.controller';
import { AdminEvalController } from '../src/admin/admin-eval.controller';
import { AdminMaintenanceController } from '../src/admin/admin-maintenance.controller';
import { AdminScenariosBatchController } from '../src/admin/admin-scenarios-batch.controller';
import { AdminPredicatesController } from '../src/admin/admin-predicates.controller';
import { AdminSourceConnectionsController } from '../src/source-plane/admin-source-connections.controller';
import { SETTINGS_ENV_ONLY } from '../src/common/platform-settings';

const TENANT_ADMIN: BrainScope[] = ['brain:read', 'brain:write', 'brain:admin', 'brain:read_pii'];
const OPERATOR_ORG = 'co_admin';
const PERSONAL = 'co_u_9f2c1d0e4b7a8c33';

type Ctor = { prototype: object };

function guardFor(record: ApiKeyRecord): ApiKeyGuard {
  const credentials = { resolve: async () => record, noteTenant: () => undefined };
  return new ApiKeyGuard(
    credentials as never,
    new Reflector(),
    { gate: async () => undefined } as never,
    { tagsFor: async () => [] } as never,
  );
}

function ctxOf(controller: Ctor, handler: string): ExecutionContext {
  const fn = (controller.prototype as Record<string, unknown>)[handler];
  if (typeof fn !== 'function') throw new Error(`no handler ${handler}`);
  const req = { headers: { authorization: 'Bearer t' }, method: 'GET', url: '/x' };
  return {
    switchToHttp: () => ({ getRequest: () => req }),
    getHandler: () => fn,
    getClass: () => controller,
  } as unknown as ExecutionContext;
}

const call = (
  controller: Ctor,
  handler: string,
  who: { companyId: string; scopes: BrainScope[] },
) => guardFor({ keyHash: 'h', ...who }).canActivate(ctxOf(controller, handler));

const PLATFORM_ROUTES: Array<[string, Ctor, string]> = [
  ['GET /v1/admin/config', AdminConfigController, 'configList'],
  ['PUT /v1/admin/config/:key', AdminConfigController, 'configSet'],
  ['DELETE /v1/admin/config/:key', AdminConfigController, 'configClear'],
  ['POST /v1/admin/tenants/:id/suspend', AdminTenantsController, 'suspend'],
  ['POST /v1/admin/tenants/:id/resume', AdminTenantsController, 'resume'],
  ['GET /v1/admin/tenants/:id/status', AdminTenantsController, 'status'],
  ['POST /v1/admin/reindex/embeddings', AdminController, 'reindexEmbeddings'],
  ['GET /v1/admin/router/stats', AdminController, 'routerStats'],
  ['GET /v1/admin/cost', AdminController, 'cost'],
  ['GET /v1/admin/calibration', AdminController, 'calibrationStats'],
  [
    'POST /v1/admin/maintenance/calibration-refit',
    AdminMaintenanceController,
    'triggerCalibrationRefit',
  ],
  ['POST /v1/admin/changefeed/drain', AdminChangefeedController, 'drainChangefeed'],
  ['POST /v1/admin/scenarios/:id/run', AdminEvalController, 'runScenario'],
  ['POST /v1/admin/scenarios/run-batch', AdminEvalController, 'runBatch'],
  ['GET /v1/admin/baselines', AdminEvalController, 'listBaselines'],
  ['POST /v1/admin/baselines/:name', AdminEvalController, 'saveBaseline'],
  ['POST /v1/admin/baselines/:name/diff', AdminEvalController, 'diffBaseline'],
  [
    'POST /v1/admin/maintenance/scenarios/batch',
    AdminScenariosBatchController,
    'triggerScenariosBatch',
  ],
  ['GET /v1/admin/health/components', AdminInfraController, 'healthComponentsView'],
  ['GET /v1/admin/throttler', AdminInfraController, 'throttlerView'],
  ['GET /v1/admin/now', AdminInfraController, 'now'],
  ['GET /v1/admin/scheduler', AdminSchedulerController, 'scheduler_'],
  ['GET /v1/admin/leases', AdminSchedulerController, 'leases'],
  ['GET /v1/admin/source-connections/browse', AdminSourceConnectionsController, 'browse'],
];

describe('platform-wide admin routes take the operator, not any tenant’s admin', () => {
  const saved = process.env.BRAIN_OPERATOR_TENANTS;
  beforeEach(() => {
    process.env.BRAIN_OPERATOR_TENANTS = OPERATOR_ORG;
  });
  afterAll(() => {
    if (saved === undefined) delete process.env.BRAIN_OPERATOR_TENANTS;
    else process.env.BRAIN_OPERATOR_TENANTS = saved;
  });

  it.each(PLATFORM_ROUTES)('%s: a personal workspace’s brain:admin is 403', async (_n, c, h) => {
    await expect(call(c, h, { companyId: PERSONAL, scopes: TENANT_ADMIN })).rejects.toThrow(
      ForbiddenException,
    );
  });

  it.each(PLATFORM_ROUTES)('%s: the operator tenant’s brain:admin passes', async (_n, c, h) => {
    await expect(call(c, h, { companyId: OPERATOR_ORG, scopes: TENANT_ADMIN })).resolves.toBe(true);
  });

  it.each(PLATFORM_ROUTES)('%s: brain:platform_admin passes from any tenant', async (_n, c, h) => {
    await expect(
      call(c, h, { companyId: 'ops', scopes: ['brain:admin', 'brain:platform_admin'] }),
    ).resolves.toBe(true);
  });

  it('the operator tenant without brain:admin is still refused', async () => {
    await expect(
      call(AdminConfigController, 'configSet', {
        companyId: OPERATOR_ORG,
        scopes: ['brain:read', 'brain:write'],
      }),
    ).rejects.toThrow(ForbiddenException);
    expect(isPlatformOperator({ companyId: OPERATOR_ORG, scopes: ['brain:read'] })).toBe(false);
  });

  it('with no operator tenant configured nobody passes by tenant (fail closed)', async () => {
    delete process.env.BRAIN_OPERATOR_TENANTS;
    await expect(
      call(AdminConfigController, 'configSet', { companyId: OPERATOR_ORG, scopes: TENANT_ADMIN }),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      call(AdminConfigController, 'configSet', {
        companyId: OPERATOR_ORG,
        scopes: ['brain:admin', 'brain:platform_admin'],
      }),
    ).resolves.toBe(true);
  });

  it('a child tenant id or a look-alike never matches the operator tenant', () => {
    for (const companyId of [`${OPERATOR_ORG}__x`, 'co_admin2', 'CO_ADMIN', ' co_admin', '']) {
      expect(isPlatformOperator({ companyId, scopes: TENANT_ADMIN })).toBe(false);
    }
  });

  it('the operator list is parsed strictly and cannot come from the settings store', () => {
    expect(operatorTenants({ BRAIN_OPERATOR_TENANTS: ' co_admin , acme,,bad id,*' })).toEqual([
      'co_admin',
      'acme',
    ]);
    expect(operatorTenants({})).toEqual([]);
    expect(SETTINGS_ENV_ONLY.has('BRAIN_OPERATOR_TENANTS')).toBe(true);
  });

  it('a tenant-scoped admin route still opens for a personal workspace’s admin', async () => {
    await expect(
      call(AdminPredicatesController, 'list', { companyId: PERSONAL, scopes: TENANT_ADMIN }),
    ).resolves.toBe(true);
  });
});

describe('a suspended tenant', () => {
  const PLAINTEXT = 'k-suspended-tenant';
  function world() {
    const registry = new TenantRegistryService();
    const apiKeys = new ApiKeyService(
      new ConfigService({
        BRAIN_API_KEYS: JSON.stringify([
          { keyHash: ApiKeyService.hash(PLAINTEXT), companyId: PERSONAL, scopes: TENANT_ADMIN },
          { keyHash: ApiKeyService.hash('k-other'), companyId: 'acme', scopes: TENANT_ADMIN },
        ]),
      }),
      registry,
    );
    apiKeys.onModuleInit();
    const jwks = {
      enabled: () => false,
      subjectDenied: async () => false,
    } as unknown as JwksService;
    const resolver = new CredentialResolverService(apiKeys, jwks, new ConfigService({}));
    const revoked: string[] = [];
    const keyStore = {
      revokeAll: async (companyId: string) => {
        revoked.push(companyId);
        return 2;
      },
    };
    const controller = new AdminTenantsController(registry, keyStore as never);
    const operatorReq = { brainAuth: { companyId: OPERATOR_ORG, scopes: TENANT_ADMIN } } as never;
    return { registry, apiKeys, resolver, controller, operatorReq, revoked };
  }

  it('every credential of the tenant is refused until it is resumed; other tenants are untouched', async () => {
    const w = world();
    expect((await w.resolver.resolve(PLAINTEXT))?.companyId).toBe(PERSONAL);

    const out = await w.controller.suspend(w.operatorReq, PERSONAL);
    expect(out).toEqual({ companyId: PERSONAL, status: 'suspended', keysRevoked: 2 });
    expect(w.revoked).toEqual([PERSONAL]);
    expect(w.controller.status(PERSONAL)).toEqual({ companyId: PERSONAL, status: 'suspended' });

    expect(await w.resolver.resolve(PLAINTEXT)).toBeNull();
    // Still refused after being seen again: activity never lifts a suspension.
    expect(await w.resolver.resolve(PLAINTEXT)).toBeNull();
    expect((await w.resolver.resolve('k-other'))?.companyId).toBe('acme');

    await w.controller.resume({ brainAuth: { companyId: OPERATOR_ORG } } as never, PERSONAL);
    expect((await w.resolver.resolve(PLAINTEXT))?.companyId).toBe(PERSONAL);
  });

  it('leaves the roster the worker and the sync scheduler walk', async () => {
    const w = world();
    await w.resolver.resolve(PLAINTEXT);
    await w.resolver.resolve('k-other');
    expect(w.apiKeys.fanOutRoster()).toEqual(['acme', PERSONAL].sort());
    await w.controller.suspend(w.operatorReq, PERSONAL);
    await w.resolver.resolve(PLAINTEXT);
    expect(w.apiKeys.fanOutRoster()).toEqual(['acme']);
    expect(w.apiKeys.knownCompanyIds()).not.toContain(PERSONAL);
  });

  it('the operator cannot suspend its own tenant, and a malformed id is refused', async () => {
    const w = world();
    await expect(w.controller.suspend(w.operatorReq, OPERATOR_ORG)).rejects.toThrow(/own tenant/);
    await expect(w.controller.suspend(w.operatorReq, 'a b')).rejects.toThrow(/invalid companyId/);
    expect(w.revoked).toEqual([]);
  });
});
