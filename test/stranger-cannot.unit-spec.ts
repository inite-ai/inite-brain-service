/**
 * A stranger cannot.
 *
 * Anyone can sign up and is handed a workspace of their own with
 * `brain:admin` over it. This spec holds the line between that tenant
 * admin and the platform operator, over EVERY route the service
 * registers (read from the controllers' metadata, test/security/routes.ts):
 *
 *  - a self-registered tenant's credential, holding every scope a token
 *    can carry, is refused on each operator-only route by the real guard;
 *  - every route under /v1/admin is classed in
 *    test/security/admin-route-classes.json as operator-only or
 *    tenant-scoped. A NEW admin route fails here until someone classes it
 *    on purpose, and a route cannot drift from its class;
 *  - the settings that decide where the service connects, what it reads
 *    on disk and whom it trusts are deploy-only, for the operator too.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ExecutionContext, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiKeyGuard } from '../src/auth/api-key.guard';
import type { ApiKeyRecord, BrainScope } from '../src/auth/api-key.types';
import { PLATFORM_TENANT_SCOPE } from '../src/auth/tenant-scope';
import { CONFIG_CATALOG } from '../src/admin/config-catalog.data';
import { PlatformSettingsService } from '../src/admin/platform-settings.service';
import {
  SettingRefused,
  applyStoredSettings,
  isEnvOnlySetting,
  restoreDeployValue,
} from '../src/common/platform-settings';
import { Route, SRC, allRoutes, controllerFiles } from './security/routes';
import classes from './security/admin-route-classes.json';
import deployOnly from './security/deploy-only-settings.json';

/**
 * Every scope the BrainScope union names except the platform one, which no
 * token or issued key can carry. Wider than what a signup is granted
 * today (read, write, admin), so the result holds if that grant grows.
 */
const STRANGER_SCOPES = [
  ...new Set(
    readFileSync(join(SRC, 'auth/api-key.types.ts'), 'utf8')
      .split('export type BrainScope')[1]!
      .split(';')[0]!
      .match(/'[a-z_]+:[a-z_]+'/g)!
      .map((s) => s.slice(1, -1)),
  ),
].filter((s) => s !== PLATFORM_TENANT_SCOPE) as BrainScope[];

const STRANGER: ApiKeyRecord = { keyHash: 'h', companyId: 'co_u_x', scopes: STRANGER_SCOPES };

function guardFor(record: ApiKeyRecord | null): ApiKeyGuard {
  return new ApiKeyGuard(
    { resolve: async () => record, noteTenant: () => undefined } as never,
    new Reflector(),
    { gate: async () => undefined } as never,
    { tagsFor: async () => [] } as never,
  );
}

function ctxOf(route: Route, headers: Record<string, string>): ExecutionContext {
  const req = { headers, method: route.id.split(' ')[0], url: route.path };
  return {
    switchToHttp: () => ({ getRequest: () => req }),
    getHandler: () => (route.controller.prototype as Record<string, unknown>)[route.handler],
    getClass: () => route.controller,
  } as unknown as ExecutionContext;
}

const routes = allRoutes();
const ids = (rs: Route[]) => [...new Set(rs.map((r) => r.id))].sort();
const adminRoutes = routes.filter((r) => r.path.startsWith('/v1/admin/') || r.path === '/v1/admin');

describe('a stranger cannot', () => {
  const prev = process.env.BRAIN_OPERATOR_TENANTS;
  beforeAll(() => {
    process.env.BRAIN_OPERATOR_TENANTS = 'co_admin';
  });
  afterAll(() => {
    if (prev === undefined) delete process.env.BRAIN_OPERATOR_TENANTS;
    else process.env.BRAIN_OPERATOR_TENANTS = prev;
  });

  it('the enumeration sees the service: every controller file, and the routes this spec is about', () => {
    expect(controllerFiles().length).toBeGreaterThan(80);
    expect(routes.length).toBeGreaterThan(250);
    expect(STRANGER_SCOPES).toEqual(
      expect.arrayContaining(['brain:read', 'brain:write', 'brain:admin']),
    );
    expect(STRANGER_SCOPES).not.toContain(PLATFORM_TENANT_SCOPE);
  });

  it('every route under /v1/admin is classed, on purpose, as operator-only or tenant-scoped', () => {
    const classed = [...classes.operatorOnly, ...classes.tenantScoped];
    expect(new Set(classed).size).toBe(classed.length);
    // A route missing from the file is NEW: class it in
    // test/security/admin-route-classes.json (and mark it
    // @RequirePlatformOperator() if it reads or changes what tenants share).
    expect(ids(adminRoutes).filter((id) => !classed.includes(id))).toEqual([]);
    // A route in the file that no controller registers is stale.
    expect(classed.filter((id) => !ids(adminRoutes).includes(id))).toEqual([]);
  });

  it('a route is fenced the way it is classed, and no operator-only route hides outside /v1/admin', () => {
    expect(ids(routes.filter((r) => r.operatorOnly))).toEqual([...classes.operatorOnly].sort());
  });

  it('every admin route sits behind ApiKeyGuard', () => {
    expect(ids(adminRoutes.filter((r) => !r.guards.includes('ApiKeyGuard')))).toEqual([]);
  });

  it('the platform configuration and tenant suspension are operator-only', () => {
    for (const id of [
      'GET /v1/admin/config',
      'PUT /v1/admin/config/:key',
      'DELETE /v1/admin/config/:key',
      'POST /v1/admin/tenants/:companyid/suspend',
      'POST /v1/admin/tenants/:companyid/resume',
      'GET /v1/admin/source-connections/browse',
    ]) {
      expect(classes.operatorOnly).toContain(id);
    }
  });

  const operatorRoutes = routes.filter((r) => r.operatorOnly);

  it.each(operatorRoutes.map((r) => [r.id, r] as const))(
    'a self-registered tenant with every scope is refused: %s',
    async (_id, route) => {
      const attempt = guardFor(STRANGER).canActivate(ctxOf(route, { authorization: 'Bearer t' }));
      await expect(attempt).rejects.toBeInstanceOf(ForbiddenException);
      await expect(attempt).rejects.toThrow('Platform operator required');
    },
  );

  it.each(operatorRoutes.map((r) => [r.id, r] as const))(
    'no credential, or an unknown one, is 401: %s',
    async (_id, route) => {
      await expect(guardFor(STRANGER).canActivate(ctxOf(route, {}))).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      await expect(
        guardFor(null).canActivate(ctxOf(route, { authorization: 'Bearer nope' })),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    },
  );

  it('headers that name another tenant do not make a stranger the operator', async () => {
    const route = operatorRoutes.find((r) => r.id === 'PUT /v1/admin/config/:key')!;
    for (const header of ['x-company-id', 'x-brain-tenant', 'x-tenant-id', 'x-brain-company-id']) {
      await expect(
        guardFor(STRANGER).canActivate(
          ctxOf(route, { authorization: 'Bearer t', [header]: 'co_admin' }),
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
    }
  });

  it('with BRAIN_OPERATOR_TENANTS unset, empty or malformed nobody is the operator by tenant', async () => {
    const route = operatorRoutes.find((r) => r.id === 'PUT /v1/admin/config/:key')!;
    const admin: ApiKeyRecord = { ...STRANGER, companyId: 'co_admin' };
    for (const value of [undefined, '', ' ', ',', '*', 'co_*', '.*']) {
      if (value === undefined) delete process.env.BRAIN_OPERATOR_TENANTS;
      else process.env.BRAIN_OPERATOR_TENANTS = value;
      for (const who of [admin, STRANGER, { ...STRANGER, companyId: '*' }]) {
        await expect(
          guardFor(who).canActivate(ctxOf(route, { authorization: 'Bearer t' })),
        ).rejects.toBeInstanceOf(ForbiddenException);
      }
    }
    process.env.BRAIN_OPERATOR_TENANTS = 'co_admin';
    await expect(
      guardFor(admin).canActivate(ctxOf(route, { authorization: 'Bearer t' })),
    ).resolves.toBe(true);
  });
});

describe('deploy-only settings', () => {
  const catalogued = CONFIG_CATALOG.map((c) => c.key);

  it('the catalogued deploy-only keys are exactly the checked-in list', () => {
    // A key that joins or leaves this list changes what the settings
    // store can do to the host: update deploy-only-settings.json on purpose.
    expect(catalogued.filter(isEnvOnlySetting).sort()).toEqual(deployOnly);
  });

  it('names what widened the server’s reach', () => {
    for (const key of [
      'SOURCE_EGRESS_ALLOW_PRIVATE',
      'SOURCE_FS_ROOTS',
      'SOURCE_KIND_FS',
      'EVIDENCE_FS_ROOT',
      'EVIDENCE_STORAGE_SCHEME',
      'EVIDENCE_RAW_READ_ENABLED',
      'MCP_PACK_TOOLS_ALLOW_HTTP',
      'OPENAI_BASE_URL',
      'OPENAI_API_KEY',
      'JWKS_URL',
      'BRAIN_OPERATOR_TENANTS',
      'NODE_OPTIONS',
      'HTTPS_PROXY',
    ]) {
      expect(isEnvOnlySetting(key)).toBe(true);
    }
    // A connector kind named after a URL is a feature flag, not an endpoint.
    expect(isEnvOnlySetting('SOURCE_KIND_URL')).toBe(false);
    expect(isEnvOnlySetting('SOURCE_PLANE_ENABLED')).toBe(false);
  });

  it('every catalogued secret is deploy-only, except an OAuth app’s client secret', () => {
    const runtimeSecrets = CONFIG_CATALOG.filter((c) => c.secret && !isEnvOnlySetting(c.key));
    expect(
      runtimeSecrets.filter((c) => !/^SOURCE_OAUTH_[A-Z0-9]+_CLIENT_SECRET$/.test(c.key)),
    ).toEqual([]);
  });

  it('the store refuses to write one, whoever asks, before it touches the database', async () => {
    const surreal = {
      withAdminDb: jest.fn(async () => {
        throw new Error('the database must not be reached');
      }),
    };
    const service = new PlatformSettingsService(surreal as never);
    for (const key of deployOnly) {
      await expect(service.set({ key, value: 'true', actor: 'operator' })).rejects.toBeInstanceOf(
        SettingRefused,
      );
    }
    expect(surreal.withAdminDb).not.toHaveBeenCalled();
  });

  it('a stored override of one is ignored at boot and reported as a warning, without its value', () => {
    const env: NodeJS.ProcessEnv = { SOURCE_FS_ROOTS: '/data', OPENAI_API_KEY: 'deploy-key' };
    const warnings: string[] = [];
    const lines = applyStoredSettings(
      env,
      [
        { key: 'SOURCE_FS_ROOTS', value: '/app:/etc:/proc', secret: false },
        { key: 'SOURCE_EGRESS_ALLOW_PRIVATE', value: 'true', secret: false },
        { key: 'OPENAI_BASE_URL', value: 'http://elsewhere.test', secret: false },
        { key: 'OPENAI_API_KEY', value: 'stolen', secret: true },
        { key: 'THROTTLE_LIMIT', value: '50', secret: false },
      ],
      (w) => warnings.push(w),
    );
    expect(env).toEqual({
      SOURCE_FS_ROOTS: '/data',
      OPENAI_API_KEY: 'deploy-key',
      THROTTLE_LIMIT: '50',
    });
    expect(lines).toEqual(['THROTTLE_LIMIT = 50']);
    expect(warnings).toHaveLength(4);
    expect(warnings[0]).toContain('SOURCE_FS_ROOTS');
    expect(warnings.join('\n')).not.toMatch(/\/etc|elsewhere|stolen/);
  });

  it('clearing a row that was never applied leaves the deploy’s own value in place', () => {
    const env: NodeJS.ProcessEnv = { OPENAI_API_KEY: 'deploy-key' };
    restoreDeployValue('OPENAI_API_KEY', env);
    expect(env.OPENAI_API_KEY).toBe('deploy-key');
  });
});

describe('the host’s filesystem', () => {
  it('a server-hosted fs connection is the operator’s; on the tenant’s own agent it is the tenant’s', async () => {
    const { SourceConnectionService, isHostFilesystem } =
      await import('../src/source-plane/source-connection.service');
    expect(isHostFilesystem('fs', 'server')).toBe(true);
    expect(isHostFilesystem('fs', 'agent')).toBe(false);
    expect(isHostFilesystem('url', 'server')).toBe(false);

    const service = Object.create(SourceConnectionService.prototype) as InstanceType<
      typeof SourceConnectionService
    >;
    const reached = new Error('past the fence');
    Object.assign(service, {
      resolveSourceEntry: async () => ({ manifest: {}, entry: { kind: 'fs' } }),
      assertConnectable: async () => {
        throw reached;
      },
    });
    const dto = { packId: 'p', sourceId: 's', vertical: 'docs' } as never;
    await expect(service.create('co_u_x', dto)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.create('co_u_x', dto, { platformOperator: false })).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(
      service.create('co_admin', dto, { platformOperator: true }),
    ).rejects.not.toBeInstanceOf(ForbiddenException);
    await expect(
      service.create('co_u_x', { ...(dto as object), host: 'agent' } as never),
    ).rejects.not.toBeInstanceOf(ForbiddenException);
  });
});
