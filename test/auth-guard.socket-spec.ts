/**
 * Unit-test for ApiKeyGuard's JWT verification path.
 *
 * Verifies the guard against a locally-served JWKS and a manually-minted
 * JWT, without spawning the full HTTP service or touching SurrealDB. This
 * is the right shape for the auth surface — pure validation logic, no IO.
 *
 * Static-key fallback is also covered.
 */
import * as http from 'node:http';
import { createHash } from 'node:crypto';
import { ExecutionContext, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose';
import { ApiKeyGuard } from '../src/auth/api-key.guard';
import { ApiKeyService } from '../src/auth/api-key.service';
import { CredentialResolverService } from '../src/auth/credential-resolver.service';
import { JwksService } from '../src/auth/jwks.service';
import { RevocationCacheService } from '../src/auth/revocation-cache.service';
import { DEMO_ORG_ID } from '../src/demo/demo-tenant';

const ISSUER = 'https://auth.test';
const AUDIENCE = 'brain';

function makeMockContext(headers: Record<string, string>) {
  const req: { headers: Record<string, string>; brainAuth?: unknown } = { headers };
  const ctx = {
    switchToHttp: () => ({
      getRequest: () => req,
    }),
    getHandler: () => ({}),
    getClass: () => ({}),
  } as unknown as ExecutionContext;
  return { ctx, req };
}

class StubConfig {
  constructor(private readonly map: Record<string, string>) {}
  get<T = string>(key: string, fallback?: T): T {
    return (this.map[key] as unknown as T) ?? (fallback as T);
  }
  getOrThrow<T = string>(key: string): T {
    const v = this.map[key];
    if (v === undefined) throw new Error(`missing ${key}`);
    return v as unknown as T;
  }
}

// ABAC gate stub: no policies resolve in these suites, so gate() is a
// pass-through returning "no context".
const stubPolicyGate = {
  gate: async () => undefined,
} as unknown as import('../src/policy/policy-gate.service').PolicyGateService;

// Membership stub: no tuples, so the scope-tag expansion is the user's
// own tag (and the guard only asks for it under SCOPE_TAGS_ENABLED).
const stubMembership = {
  tagsFor: async () => [],
} as unknown as import('../src/auth/membership.service').MembershipService;

describe('ApiKeyGuard — JWKS verification', () => {
  let jwksServer: http.Server;
  let jwksUrl: string;
  let publicJwk: JWK;
  let privateKey: CryptoKey;
  let guard: ApiKeyGuard;
  let jwks: JwksService;
  let apiKeys: ApiKeyService;
  let revocations: RevocationCacheService;

  function mintJwt(opts: {
    sub: string;
    scopes?: string[];
    policy?: unknown;
    issuer?: string;
    audience?: string;
    expiresIn?: string | number;
    issuedAt?: number;
    signWith?: CryptoKey;
    extraClaims?: Record<string, unknown>;
  }): Promise<string> {
    return new SignJWT({
      scopes: opts.scopes ?? ['brain:read', 'brain:write'],
      ...(opts.policy !== undefined ? { policy: opts.policy } : {}),
      ...(opts.extraClaims ?? {}),
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'test-key-1' })
      .setSubject(opts.sub)
      .setIssuer(opts.issuer ?? ISSUER)
      .setAudience(opts.audience ?? AUDIENCE)
      .setIssuedAt(opts.issuedAt)
      .setExpirationTime(opts.expiresIn ?? '5m')
      .sign(opts.signWith ?? privateKey);
  }

  beforeAll(async () => {
    const { publicKey, privateKey: priv } = await generateKeyPair('RS256', {
      extractable: true,
    });
    privateKey = priv;
    publicJwk = await exportJWK(publicKey);
    publicJwk.alg = 'RS256';
    publicJwk.use = 'sig';
    publicJwk.kid = 'test-key-1';

    jwksServer = http.createServer((req, res) => {
      if (req.url === '/.well-known/jwks.json') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ keys: [publicJwk] }));
      } else {
        res.writeHead(404);
        res.end();
      }
    });
    await new Promise<void>((r) => jwksServer.listen(0, '127.0.0.1', () => r()));
    const port = (jwksServer.address() as { port: number }).port;
    jwksUrl = `http://127.0.0.1:${port}/.well-known/jwks.json`;

    const config = new StubConfig({
      AUTH_SERVICE_JWKS_URL: jwksUrl,
      // The stub answers 404 there: an auth-service with no revocation feed.
      AUTH_SERVICE_URL: new URL(jwksUrl).origin,
      AUTH_SERVICE_ISSUER: ISSUER,
      AUTH_SERVICE_AUDIENCE: AUDIENCE,
      BRAIN_API_KEYS: JSON.stringify([
        {
          keyHash: 'sha256:' + createHash('sha256').update('static-test-key').digest('hex'),
          companyId: 'co_static',
          scopes: ['brain:read', 'brain:write'],
        },
      ]),
      NODE_ENV: 'test',
    });

    revocations = new RevocationCacheService();
    jwks = new JwksService(config as unknown as ConfigService, revocations);
    jwks.onModuleInit();

    apiKeys = new ApiKeyService(config as unknown as ConfigService);
    apiKeys.onModuleInit();

    const credentials = new CredentialResolverService(
      apiKeys,
      jwks,
      config as unknown as ConfigService,
    );
    guard = new ApiKeyGuard(credentials, new Reflector(), stubPolicyGate, stubMembership);
  });

  afterAll(async () => {
    if (jwksServer) {
      await new Promise<void>((r) => jwksServer.close(() => r()));
    }
  });

  it('accepts a valid JWT and stamps companyId from sub', async () => {
    const token = await mintJwt({ sub: 'jwt_co_alpha' });
    const { ctx, req } = makeMockContext({ authorization: `Bearer ${token}` });
    expect(await guard.canActivate(ctx)).toBe(true);
    expect((req.brainAuth as { companyId: string }).companyId).toBe('jwt_co_alpha');
    expect((req.brainAuth as { keyHash: string }).keyHash).toMatch(/^jwt:/);
  });

  it('user-bound token (org claim): tenant = org, end-user = sub', async () => {
    const token = await mintJwt({
      sub: 'did:key:z6MkUser',
      extraClaims: { org: 'co_acme', org_id: 'org-uuid-1' },
    });
    const { ctx, req } = makeMockContext({ authorization: `Bearer ${token}` });
    expect(await guard.canActivate(ctx)).toBe(true);
    const auth = req.brainAuth as { companyId: string; userId?: string };
    expect(auth.companyId).toBe('co_acme');
    expect(auth.userId).toBe('did:key:z6MkUser');
  });

  it('refuses a person token without org: a person is not a tenant (403)', async () => {
    const token = await mintJwt({
      sub: 'user_5f0c7a8e',
      extraClaims: {
        client_id: 'inite-cli',
        userId: '5f0c7a8e-3b7e-4d0a-9c55-2d3f1f6b9e10',
        email: 'ana@example.com',
        email_verified: true,
        roles: ['user'],
        scope: 'brain:read brain:write',
      },
    });
    const { ctx, req } = makeMockContext({ authorization: `Bearer ${token}` });
    const attempt = guard.canActivate(ctx);
    await expect(attempt).rejects.toBeInstanceOf(ForbiddenException);
    await expect(attempt).rejects.toThrow(/no organisation/);
    expect(req.brainAuth).toBeUndefined();
  });

  it.each([
    ['the demo claim', { org: 'co_acme', demo: true }],
    ['the demo organisation as org', { org: DEMO_ORG_ID }],
    ['the demo organisation as org_id', { org: 'co_acme', org_id: DEMO_ORG_ID }],
  ])('rejects a demo session token: %s (401)', async (_name, extraClaims) => {
    const token = await mintJwt({ sub: 'did:key:z6MkDemo', extraClaims });
    const { ctx } = makeMockContext({ authorization: `Bearer ${token}` });
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects a token whose subject is the demo tenant (401)', async () => {
    const token = await mintJwt({ sub: DEMO_ORG_ID });
    const { ctx } = makeMockContext({ authorization: `Bearer ${token}` });
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects a user-bound token whose org fails the tenant charset (401)', async () => {
    const token = await mintJwt({
      sub: 'did:key:z6MkUser',
      extraClaims: { org: 'co:bad:chars' },
    });
    const { ctx } = makeMockContext({ authorization: `Bearer ${token}` });
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('extracts the acting client: act wins over client_id, charset-bounded', async () => {
    const viaAct = await mintJwt({
      sub: 'did:key:z6MkUser',
      extraClaims: { org: 'co_acme', act: { sub: 'brain-landing' }, client_id: 'other' },
    });
    expect((await jwks.verify(viaAct))?.actorId).toBe('brain-landing');

    const viaClientId = await mintJwt({
      sub: 'jwt_co_m2m',
      extraClaims: { client_id: 'dcr_abc123' },
    });
    expect((await jwks.verify(viaClientId))?.actorId).toBe('dcr_abc123');

    const none = await mintJwt({ sub: 'jwt_co_m2m' });
    expect((await jwks.verify(none))?.actorId).toBeUndefined();
  });

  it('maps inite_mcp_resource grants to mcpGrantedActions (fail-closed on foreign location)', async () => {
    const granted = await mintJwt({
      sub: 'jwt_co_g',
      extraClaims: {
        authorization_details: [
          { type: 'inite_mcp_resource', actions: ['search_knowledge', 'BAD ACTION!'] },
          { type: 'payment_initiation', actions: ['initiate'] },
        ],
      },
    });
    expect((await jwks.verify(granted))?.mcpGrantedActions).toEqual(['search_knowledge']);

    // Foreign-location grant → empty grant (all tools removed), never full access.
    const foreign = await mintJwt({
      sub: 'jwt_co_g',
      extraClaims: {
        authorization_details: [
          {
            type: 'inite_mcp_resource',
            locations: ['https://other-brain.example'],
            actions: ['search_knowledge'],
          },
        ],
      },
    });
    expect((await jwks.verify(foreign))?.mcpGrantedActions).toEqual([]);

    // No MCP entries at all → gate inactive.
    const noGrant = await mintJwt({ sub: 'jwt_co_g' });
    expect((await jwks.verify(noGrant))?.mcpGrantedActions).toBeUndefined();
  });

  it('rejects a valid JWT signed before its subject was CAEP deny-listed (401)', async () => {
    const token = await mintJwt({
      sub: 'jwt_co_revoked',
      issuedAt: Math.floor(Date.now() / 1000) - 60,
    });
    await revocations.deny('jwt_co_revoked', 60_000);
    const { ctx } = makeMockContext({ authorization: `Bearer ${token}` });
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('admits a JWT signed after its subject was deny-listed', async () => {
    await revocations.deny('jwt_co_back', 60_000, { atMs: Date.now() - 120_000 });
    const token = await mintJwt({
      sub: 'jwt_co_back',
      issuedAt: Math.floor(Date.now() / 1000) - 60,
    });
    const { ctx } = makeMockContext({ authorization: `Bearer ${token}` });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
  });

  it('extracts entitlements (charset-filtered, capped)', async () => {
    const token = await mintJwt({
      sub: 'jwt_co_e',
      extraClaims: { entitlements: ['plan:pro', 'BAD ENTRY!', 'app:read'] },
    });
    const rec = await jwks.verify(token);
    expect(rec?.entitlements).toEqual(['plan:pro', 'app:read']);
  });

  it('extracts ABAC policy names from the policy claim (array + string forms, charset filter, cap 8)', async () => {
    const arr = await mintJwt({
      sub: 'jwt_co_p',
      policy: ['support-reader', 'BAD NAME!', 'no-pii'],
    });
    const rec1 = await jwks.verify(arr);
    expect(rec1?.policyNames).toEqual(['support-reader', 'no-pii']);

    const str = await mintJwt({ sub: 'jwt_co_p', policy: 'support-reader no-pii' });
    const rec2 = await jwks.verify(str);
    expect(rec2?.policyNames).toEqual(['support-reader', 'no-pii']);

    const many = await mintJwt({
      sub: 'jwt_co_p',
      policy: Array.from({ length: 12 }, (_, i) => `set-${i}`),
    });
    const rec3 = await jwks.verify(many);
    expect(rec3?.policyNames).toHaveLength(8);

    const none = await mintJwt({ sub: 'jwt_co_p' });
    const rec4 = await jwks.verify(none);
    expect(rec4?.policyNames).toBeUndefined();
  });

  it('rejects expired JWT (401)', async () => {
    const expired = await mintJwt({ sub: 'jwt_co_x', expiresIn: 0 });
    await new Promise((r) => setTimeout(r, 1100));
    const { ctx } = makeMockContext({ authorization: `Bearer ${expired}` });
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects JWT signed by an unknown key (401)', async () => {
    const { privateKey: bad } = await generateKeyPair('RS256', { extractable: true });
    const token = await mintJwt({ sub: 'jwt_evil', signWith: bad });
    const { ctx } = makeMockContext({ authorization: `Bearer ${token}` });
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects JWT with wrong audience (401)', async () => {
    const token = await mintJwt({ sub: 'jwt_co_x', audience: 'wrong' });
    const { ctx } = makeMockContext({ authorization: `Bearer ${token}` });
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  /**
   * RFC 8707: a client that names the resource it wants a token for gets
   * `aud = <that URL>`, not the vertical name. Every MCP client
   * discovering brain through OAuth does this, so the URL forms must
   * verify alongside the vertical name — and nothing else may.
   */
  it('accepts a resource-bound audience (the deployment URL and its MCP endpoint)', async () => {
    const config = new StubConfig({
      AUTH_SERVICE_JWKS_URL: jwksUrl,
      // The stub answers 404 there: an auth-service with no revocation feed.
      AUTH_SERVICE_URL: new URL(jwksUrl).origin,
      AUTH_SERVICE_ISSUER: ISSUER,
      AUTH_SERVICE_AUDIENCE: AUDIENCE,
      BRAIN_PUBLIC_URL: 'https://brain.test',
      NODE_ENV: 'test',
    });
    const resourceJwks = new JwksService(
      config as unknown as ConfigService,
      new RevocationCacheService(),
    );
    resourceJwks.onModuleInit();

    for (const audience of [AUDIENCE, 'https://brain.test', 'https://brain.test/mcp']) {
      const token = await mintJwt({ sub: 'jwt_co_x', audience });
      expect(await resourceJwks.verify(token)).not.toBeNull();
    }
    // A URL we do not answer to is still refused.
    const foreign = await mintJwt({ sub: 'jwt_co_x', audience: 'https://evil.test/mcp' });
    expect(await resourceJwks.verify(foreign)).toBeNull();
  });

  it('AUTH_SERVICE_AUDIENCES replaces the derived list outright', async () => {
    const config = new StubConfig({
      AUTH_SERVICE_JWKS_URL: jwksUrl,
      // The stub answers 404 there: an auth-service with no revocation feed.
      AUTH_SERVICE_URL: new URL(jwksUrl).origin,
      AUTH_SERVICE_ISSUER: ISSUER,
      AUTH_SERVICE_AUDIENCES: 'memory-api, https://memory.example',
      BRAIN_PUBLIC_URL: 'https://brain.test',
      NODE_ENV: 'test',
    });
    const custom = new JwksService(
      config as unknown as ConfigService,
      new RevocationCacheService(),
    );
    custom.onModuleInit();

    expect(
      await custom.verify(await mintJwt({ sub: 'jwt_co_x', audience: 'memory-api' })),
    ).not.toBeNull();
    expect(
      await custom.verify(await mintJwt({ sub: 'jwt_co_x', audience: 'https://memory.example' })),
    ).not.toBeNull();
    // The derived defaults are gone, including the vertical name.
    expect(await custom.verify(await mintJwt({ sub: 'jwt_co_x', audience: AUDIENCE }))).toBeNull();
  });

  it('rejects JWT with wrong issuer (401)', async () => {
    const token = await mintJwt({ sub: 'jwt_co_x', issuer: 'https://evil.test' });
    const { ctx } = makeMockContext({ authorization: `Bearer ${token}` });
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('falls back to static API key when token is not a JWT', async () => {
    const { ctx, req } = makeMockContext({ authorization: 'Bearer static-test-key' });
    expect(await guard.canActivate(ctx)).toBe(true);
    expect((req.brainAuth as { companyId: string }).companyId).toBe('co_static');
  });

  it('rejects missing Authorization header (401)', async () => {
    const { ctx } = makeMockContext({});
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
  });
});

describe('ApiKeyGuard — production with JWKS rejects static keys', () => {
  let jwksServer: http.Server;
  let jwks: JwksService;
  let guard: ApiKeyGuard;
  let apiKeys: ApiKeyService;

  beforeAll(async () => {
    const { publicKey } = await generateKeyPair('RS256', { extractable: true });
    const jwk = await exportJWK(publicKey);
    jwk.alg = 'RS256';
    jwk.use = 'sig';
    jwk.kid = 'prod-key';

    jwksServer = http.createServer((req, res) => {
      if (req.url === '/.well-known/jwks.json') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ keys: [jwk] }));
      } else {
        res.writeHead(404);
        res.end();
      }
    });
    await new Promise<void>((r) => jwksServer.listen(0, '127.0.0.1', () => r()));
    const port = (jwksServer.address() as { port: number }).port;

    const config = new StubConfig({
      AUTH_SERVICE_JWKS_URL: `http://127.0.0.1:${port}/.well-known/jwks.json`,
      AUTH_SERVICE_URL: `http://127.0.0.1:${port}`,
      // Required in production now that JwksService refuses to boot with an
      // unvalidated issuer (alg/issuer hardening).
      AUTH_SERVICE_ISSUER: 'https://auth.test/',
      BRAIN_API_KEYS: JSON.stringify([
        {
          keyHash: 'sha256:' + createHash('sha256').update('prod-static-key').digest('hex'),
          companyId: 'co_prod',
          scopes: ['brain:read'],
        },
      ]),
      NODE_ENV: 'production',
    });

    jwks = new JwksService(config as unknown as ConfigService, new RevocationCacheService());
    jwks.onModuleInit();
    apiKeys = new ApiKeyService(config as unknown as ConfigService);
    apiKeys.onModuleInit();
    const credentials = new CredentialResolverService(
      apiKeys,
      jwks,
      config as unknown as ConfigService,
    );
    guard = new ApiKeyGuard(credentials, new Reflector(), stubPolicyGate, stubMembership);
  });

  afterAll(async () => {
    if (jwksServer) await new Promise<void>((r) => jwksServer.close(() => r()));
  });

  it('static key is rejected in production with JWKS enabled', async () => {
    const { ctx } = makeMockContext({ authorization: 'Bearer prod-static-key' });
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
