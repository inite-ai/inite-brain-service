/**
 * brain:forget and brain:retention — the narrow scopes an operator service
 * holds to forget named entities or people, or to set the retention rule,
 * without brain:admin.
 *
 * The guard is driven with the REAL controller metadata, and the tenant
 * test runs the real guard then the real controller, so a decorator or a
 * tenant derivation that drifts fails here, not in production. The same
 * properties against a real database: test/narrow-scopes-tenancy.e2e-spec.ts.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiKeyGuard } from '../src/auth/api-key.guard';
import type { ApiKeyRecord, AuthenticatedRequest, BrainScope } from '../src/auth/api-key.types';
import type { CredentialResolverService } from '../src/auth/credential-resolver.service';
import type { PolicyGateService } from '../src/policy/policy-gate.service';
import type { MembershipService } from '../src/auth/membership.service';
import { runWithRequestContext } from '../src/common/request-context';
import { UserForgetController } from '../src/entities/user-forget.controller';
import type { UserForgetService } from '../src/entities/user-forget.service';
import { UserRetentionController } from '../src/entities/user-retention.controller';
import type { UserRetentionService } from '../src/entities/user-retention.service';
import { EntitiesController } from '../src/entities/entities.controller';
import type { EntitiesService } from '../src/entities/entities.service';
import { AffectController } from '../src/affect/affect.controller';
import { SafetyController } from '../src/affect/safety.controller';
import { IngestController } from '../src/ingest/ingest.controller';
import { FactsController } from '../src/facts/facts.controller';
import { issuableFor, ISSUABLE_SCOPES } from '../src/keys/issuable-scopes';
import { IssuableScopeSchema } from '../src/contracts/keys/keys.schema';

type Handler = (...args: never[]) => unknown;

const TENANT_A = 'co_tenant_a';
const TENANT_B = 'co_tenant_b';

function guardFor(scopes: BrainScope[], companyId = TENANT_A): ApiKeyGuard {
  const record: ApiKeyRecord = { keyHash: 'sha256:test', companyId, scopes };
  const credentials = {
    resolve: async () => record,
    noteTenant: () => undefined,
  } as unknown as CredentialResolverService;
  const policyGate = { gate: async () => undefined } as unknown as PolicyGateService;
  const membership = { tagsFor: async () => [] } as unknown as MembershipService;
  return new ApiKeyGuard(credentials, new Reflector(), policyGate, membership);
}

function contextFor(
  cls: object,
  handler: Handler,
  headers: Record<string, string> = {},
): { ctx: ExecutionContext; req: Record<string, unknown> } {
  const req: Record<string, unknown> = {
    headers: { authorization: 'Bearer test', ...headers },
    method: 'POST',
    url: '/',
  };
  const ctx = {
    switchToHttp: () => ({ getRequest: () => req }),
    getHandler: () => handler,
    getClass: () => cls,
  } as unknown as ExecutionContext;
  return { ctx, req };
}

async function admits(scopes: BrainScope[], cls: object, handler: Handler): Promise<boolean> {
  try {
    return await guardFor(scopes).canActivate(contextFor(cls, handler).ctx);
  } catch (e) {
    if (e instanceof ForbiddenException) return false;
    throw e;
  }
}

const FORGET: BrainScope[] = ['brain:forget'];
const RETENTION: BrainScope[] = ['brain:retention'];

const entityForget = EntitiesController.prototype.forget as Handler;
const userForget = UserForgetController.prototype.forget as Handler;
const retentionGet = UserRetentionController.prototype.get as Handler;
const retentionSet = UserRetentionController.prototype.set as Handler;

describe('brain:forget — what it opens', () => {
  it('POST /v1/entities/:id/forget admits brain:forget alone', async () => {
    await expect(admits(FORGET, EntitiesController, entityForget)).resolves.toBe(true);
  });

  it('POST /v1/users/:userId/forget admits brain:forget alone', async () => {
    await expect(admits(FORGET, UserForgetController, userForget)).resolves.toBe(true);
  });

  it('both still admit brain:admin; user forget still admits brain:erase', async () => {
    await expect(admits(['brain:admin'], EntitiesController, entityForget)).resolves.toBe(true);
    await expect(admits(['brain:admin'], UserForgetController, userForget)).resolves.toBe(true);
    await expect(admits(['brain:erase'], UserForgetController, userForget)).resolves.toBe(true);
  });

  it('entity forget still refuses brain:erase (one person is not any entity)', async () => {
    await expect(admits(['brain:erase'], EntitiesController, entityForget)).resolves.toBe(false);
  });
});

describe('brain:retention — what it opens', () => {
  it.each([
    ['GET /v1/admin/retention', retentionGet],
    ['PUT /v1/admin/retention', retentionSet],
  ])('%s admits brain:retention alone, and still brain:admin', async (_name, handler) => {
    await expect(admits(RETENTION, UserRetentionController, handler)).resolves.toBe(true);
    await expect(admits(['brain:admin'], UserRetentionController, handler)).resolves.toBe(true);
  });

  it('refuses a key with neither scope (brain:read + brain:write + brain:erase)', async () => {
    await expect(
      admits(
        ['brain:read', 'brain:write', 'brain:erase', 'brain:forget'],
        UserRetentionController,
        retentionSet,
      ),
    ).resolves.toBe(false);
  });
});

describe('what neither narrow scope opens', () => {
  const refused: Array<[string, object, Handler]> = [
    [
      'read: GET /v1/entities/:id',
      EntitiesController,
      EntitiesController.prototype.getProfile as Handler,
    ],
    ['read: GET /v1/facts/:id', FactsController, FactsController.prototype.get as Handler],
    [
      'read: GET /v1/users/:userId/affect',
      AffectController,
      AffectController.prototype.exportAffect as Handler,
    ],
    [
      'write: POST /v1/ingest/fact',
      IngestController,
      IngestController.prototype.ingestFact as Handler,
    ],
    [
      'erase: DELETE /v1/users/:userId/affect',
      AffectController,
      AffectController.prototype.eraseAffect as Handler,
    ],
    [
      'erase: DELETE /v1/users/:userId/consents/:purpose',
      AffectController,
      AffectController.prototype.revokeConsent as Handler,
    ],
    [
      'admin: GET /v1/admin/safety/report',
      SafetyController,
      SafetyController.prototype.report as Handler,
    ],
  ];

  it.each(refused)('%s refuses brain:forget and brain:retention', async (_name, cls, handler) => {
    expect(typeof handler).toBe('function');
    await expect(admits(FORGET, cls, handler)).resolves.toBe(false);
    await expect(admits(RETENTION, cls, handler)).resolves.toBe(false);
  });

  it('brain:retention forgets nothing; brain:forget sets no retention', async () => {
    await expect(admits(RETENTION, EntitiesController, entityForget)).resolves.toBe(false);
    await expect(admits(RETENTION, UserForgetController, userForget)).resolves.toBe(false);
    await expect(admits(FORGET, UserRetentionController, retentionGet)).resolves.toBe(false);
    await expect(admits(FORGET, UserRetentionController, retentionSet)).resolves.toBe(false);
  });
});

/**
 * Tenant A's token, with the override switched on and tenant B named in
 * X-Brain-Tenant: the guard still stamps A, and the controller hands the
 * service A. Only brain:platform_admin crosses tenants (the control case).
 */
describe('a token for tenant A cannot touch tenant B', () => {
  let previous: string | undefined;
  beforeAll(() => {
    previous = process.env.BRAIN_TENANT_OVERRIDE_ENABLED;
    process.env.BRAIN_TENANT_OVERRIDE_ENABLED = '1';
  });
  afterAll(() => {
    if (previous === undefined) delete process.env.BRAIN_TENANT_OVERRIDE_ENABLED;
    else process.env.BRAIN_TENANT_OVERRIDE_ENABLED = previous;
  });

  async function authenticate(
    scopes: BrainScope[],
    cls: object,
    handler: Handler,
  ): Promise<AuthenticatedRequest> {
    const { ctx, req } = contextFor(cls, handler, { 'x-brain-tenant': TENANT_B });
    await expect(guardFor(scopes, TENANT_A).canActivate(ctx)).resolves.toBe(true);
    return req as unknown as AuthenticatedRequest;
  }

  it('the control: brain:platform_admin with the header does reach B', async () => {
    const req = await authenticate(
      ['brain:admin', 'brain:platform_admin'],
      UserRetentionController,
      retentionGet,
    );
    expect(req.brainAuth.companyId).toBe(TENANT_B);
  });

  it('brain:forget: entity forget runs in A', async () => {
    const forget = jest.fn(async () => ({}));
    const controller = new EntitiesController({ forget } as unknown as EntitiesService);
    const req = await authenticate(FORGET, EntitiesController, entityForget);
    expect(req.brainAuth.companyId).toBe(TENANT_A);
    await controller.forget(req, 'knowledge_entity:b_thing', {
      reason: 'operator_request',
      requestId: 'r1',
    });
    expect(forget).toHaveBeenCalledWith(expect.objectContaining({ companyId: TENANT_A }));
    expect(forget).not.toHaveBeenCalledWith(expect.objectContaining({ companyId: TENANT_B }));
  });

  it('brain:forget: user forget runs in A', async () => {
    const forgetUser = jest.fn(async (_companyId: string, userId: string) => ({ userId }));
    const controller = new UserForgetController({ forgetUser } as unknown as UserForgetService);
    const req = await authenticate(FORGET, UserForgetController, userForget);
    await runWithRequestContext({} as never, () => controller.forget(req, 'someone'));
    expect(forgetUser).toHaveBeenCalledWith(TENANT_A, 'someone');
  });

  it('brain:retention: read and set run in A', async () => {
    const setPolicy = jest.fn(async () => undefined);
    const policy = jest.fn(async () => null);
    const controller = new UserRetentionController({
      setPolicy,
      policy,
    } as unknown as UserRetentionService);

    const getReq = await authenticate(RETENTION, UserRetentionController, retentionGet);
    const got = await controller.get(getReq);
    expect(policy).toHaveBeenCalledWith(TENANT_A);
    expect(got.companyId).toBe(TENANT_A);

    const setReq = await authenticate(RETENTION, UserRetentionController, retentionSet);
    const set = await controller.set(setReq, { userInactiveDays: 730 });
    expect(setPolicy).toHaveBeenCalledWith(TENANT_A, 730);
    expect(setPolicy).not.toHaveBeenCalledWith(TENANT_B, expect.anything());
    expect(set.companyId).toBe(TENANT_A);
  });
});

describe('the narrow scopes are named only where the decorators show', () => {
  function walk(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const p = join(dir, name);
      return statSync(p).isDirectory() ? walk(p) : p.endsWith('.ts') ? [p] : [];
    });
  }
  const root = join(__dirname, '..');

  it('only the forget and retention routes name them in a scope decorator', () => {
    const hits: string[] = [];
    for (const file of walk(join(root, 'src'))) {
      const src = readFileSync(file, 'utf8');
      for (const m of src.matchAll(/@Require(?:Any)?Scopes?\(([^)]*)\)/g)) {
        if (/brain:(forget|retention)/.test(m[1]!)) hits.push(`${relative(root, file)}: ${m[0]}`);
      }
    }
    expect(hits.sort()).toEqual([
      "src/entities/entities.controller.ts: @RequireAnyScope('brain:admin', 'brain:forget')",
      "src/entities/user-forget.controller.ts: @RequireAnyScope('brain:admin', 'brain:erase', 'brain:forget')",
      "src/entities/user-retention.controller.ts: @RequireAnyScope('brain:admin', 'brain:retention')",
      "src/entities/user-retention.controller.ts: @RequireAnyScope('brain:admin', 'brain:retention')",
    ]);
  });

  it('no code path tests for them outside the scope catalogue', () => {
    const hits = walk(join(root, 'src')).filter((file) =>
      /includes\(\s*'brain:(forget|retention)'\s*\)/.test(readFileSync(file, 'utf8')),
    );
    expect(hits).toEqual([]);
  });
});

describe('registered where scopes are enumerated', () => {
  const root = join(__dirname, '..');
  const setBlock = (file: string, name: string): string =>
    new RegExp(`const ${name}[\\s\\S]*?\\]\\);`).exec(
      readFileSync(join(root, file), 'utf8'),
    )?.[0] ?? '';

  it.each(['brain:forget', 'brain:retention'])(
    '%s is accepted on JWTs and introspected keys',
    (scope) => {
      expect(setBlock('src/auth/jwks.service.ts', 'VALID_SCOPES')).toContain(`'${scope}'`);
      expect(setBlock('src/auth/introspection.client.ts', 'INTROSPECTED_SCOPES')).toContain(
        `'${scope}'`,
      );
    },
  );

  it('both are issuable; a brain:admin caller may grant them without holding them', () => {
    for (const scope of ['brain:forget', 'brain:retention'] as const) {
      expect(ISSUABLE_SCOPES).toContain(scope);
      expect(IssuableScopeSchema.options).toContain(scope);
    }
    expect(issuableFor(['brain:admin'])).toEqual([
      'brain:admin',
      'brain:erase',
      'brain:forget',
      'brain:retention',
    ]);
    expect(issuableFor(['brain:forget'])).toEqual(['brain:forget']);
    expect(issuableFor(['brain:retention'])).toEqual(['brain:retention']);
    // Neither implies the other, nor erase.
    expect(issuableFor(['brain:erase'])).toEqual(['brain:erase']);
  });
});
