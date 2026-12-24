/**
 * A stranger cannot — by spelling the path differently.
 *
 * Express matches a route case-insensitively and tolerates a trailing
 * slash, so `/v1/Admin/config/X` reaches the same handler as
 * `/v1/admin/config/X`. A proxy rule or an audit that compares the path
 * as a string therefore protects nothing; the fence has to be the guard
 * on the handler. This serves the real AdminConfigController behind the
 * real ApiKeyGuard and asks for the configuration under every spelling
 * a client can send: whichever one routes is refused, and the settings
 * store is never called.
 */
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AdminConfigController } from '../src/admin/admin-config.controller';
import { ConfigInspectorService } from '../src/admin/config-inspector.service';
import { OperatorActionInterceptor } from '../src/admin/operator-action.interceptor';
import { PlatformSettingsService } from '../src/admin/platform-settings.service';
import { CredentialResolverService } from '../src/auth/credential-resolver.service';
import { MembershipService } from '../src/auth/membership.service';
import { PolicyGateService } from '../src/policy/policy-gate.service';

const VARIANTS = [
  '/v1/admin/config',
  '/v1/Admin/config',
  '/V1/ADMIN/CONFIG',
  '/v1/admin/Config',
  '/v1/admin/config/',
  '/v1//admin/config',
  '//v1/admin/config',
  '/v1/admin//config',
  '/v1/./admin/config',
  '/v1/x/../admin/config',
  '/v1/%61dmin/config',
  '/v1/admin%2Fconfig',
  '/v1/admin/config;x=1',
  '/v1/admin/config%00',
];

describe('a stranger cannot reach the platform configuration under any spelling of its path', () => {
  let app: INestApplication;
  let base: string;
  const settings = { set: jest.fn(), clear: jest.fn(), runtimeMutable: jest.fn(), rows: jest.fn() };
  const inspector = { list: jest.fn() };
  const recorded: Array<{ path: string; status: number }> = [];
  let who: { companyId: string; scopes: string[] };
  const prev = process.env.BRAIN_OPERATOR_TENANTS;

  beforeAll(async () => {
    process.env.BRAIN_OPERATOR_TENANTS = 'co_admin';
    const mod = await Test.createTestingModule({
      controllers: [AdminConfigController],
      providers: [
        { provide: PlatformSettingsService, useValue: settings },
        { provide: ConfigInspectorService, useValue: inspector },
        {
          provide: CredentialResolverService,
          useValue: {
            resolve: async () => ({ keyHash: 'h', ...who }),
            noteTenant: () => undefined,
          },
        },
        { provide: PolicyGateService, useValue: { gate: async () => undefined } },
        { provide: MembershipService, useValue: { tagsFor: async () => [] } },
      ],
    }).compile();
    app = mod.createNestApplication();
    app.useGlobalInterceptors(
      new OperatorActionInterceptor({
        record: (row: { path: string; status: number }) => recorded.push(row),
      } as never),
    );
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await app.close();
    if (prev === undefined) delete process.env.BRAIN_OPERATOR_TENANTS;
    else process.env.BRAIN_OPERATOR_TENANTS = prev;
  });

  beforeEach(() => {
    jest.clearAllMocks();
    recorded.length = 0;
    who = { companyId: 'co_u_x', scopes: ['brain:read', 'brain:write', 'brain:admin'] };
  });

  // Sent as written: fetch() would resolve `.` and `..` before the request leaves.
  async function send(method: string, path: string, body?: string): Promise<number> {
    const { request } = await import('node:http');
    return new Promise<number>((resolve, reject) => {
      const req = request(
        base + '/',
        {
          method,
          path,
          headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
        },
        (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode ?? 0));
        },
      );
      req.on('error', reject);
      req.end(body);
    });
  }

  it.each(VARIANTS)('GET %s', async (path) => {
    expect([400, 401, 403, 404]).toContain(await send('GET', path));
    expect(inspector.list).not.toHaveBeenCalled();
    expect(settings.rows).not.toHaveBeenCalled();
  });

  it.each(VARIANTS)('PUT and DELETE %s/SOURCE_FS_ROOTS', async (path) => {
    const [stem, tail = ''] = path.split(/(?=[;%]00$|;x=1$)/);
    const target = `${stem!.replace(/\/$/, '')}/SOURCE_FS_ROOTS${tail}`;
    expect([400, 401, 403, 404]).toContain(await send('PUT', target, '{"value":"/etc"}'));
    expect([400, 401, 403, 404]).toContain(await send('DELETE', target));
    expect(settings.set).not.toHaveBeenCalled();
    expect(settings.clear).not.toHaveBeenCalled();
  });

  it('the canonical path and its case variant do route, and both answer 403 from the operator fence', async () => {
    expect(await send('PUT', '/v1/admin/config/THROTTLE_LIMIT', '{"value":"1"}')).toBe(403);
    expect(await send('PUT', '/v1/Admin/config/THROTTLE_LIMIT', '{"value":"1"}')).toBe(403);
    expect(await send('PUT', '/V1/ADMIN/CONFIG/THROTTLE_LIMIT', '{"value":"1"}')).toBe(403);
  });

  it('the operator’s own write under a case variant still lands in the audit trail', async () => {
    who = { companyId: 'co_admin', scopes: ['brain:admin'] };
    settings.set.mockResolvedValue(false);
    expect(await send('PUT', '/v1/Admin/config/THROTTLE_LIMIT', '{"value":"1"}')).toBe(200);
    expect(settings.set).toHaveBeenCalledTimes(1);
    expect(recorded.map((r) => r.path)).toEqual(['/v1/Admin/config/THROTTLE_LIMIT']);
  });
});
