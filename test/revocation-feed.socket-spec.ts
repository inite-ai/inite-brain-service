/**
 * The auth-service's revocation feed, as brain's JWT verifier reads it.
 *
 * A stub auth-service serves the JWKS and `/v1/oauth/revocations`. A
 * token signed before the moment listed for its subject, its client or
 * the client acting in `act` is refused; one signed after it is admitted.
 * With the feed unreachable an ordinary token is admitted on the list as
 * last read, and a token with an admin or erasure scope is refused (503)
 * once the feed's own grace has passed. An auth-service with no feed
 * (404) refuses nothing.
 *
 * The reader is a copy of the auth-service's reference reader; the shared
 * vectors hold it to the same answers as every other port.
 */
import * as http from 'node:http';
import { ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose';
import { JwksService } from '../src/auth/jwks.service';
import { RevocationCacheService } from '../src/auth/revocation-cache.service';
import {
  createRevocationReader,
  revocationHash,
  type RevocationEntry,
  type RevocationKind,
} from '../src/auth/revocation-reader';
import vectors from './fixtures/revocation.vectors.json';

const ISSUER = 'https://auth-api.feed.test';
const KID = 'feed-key-1';
const USER = 'did:key:z6MkFeedUser';
const COMPANY = 'co_feed';

class StubConfig {
  constructor(private readonly map: Record<string, string>) {}
  get<T = string>(key: string, fallback?: T): T {
    return (this.map[key] as unknown as T) ?? (fallback as T);
  }
}

function entry(k: RevocationKind, id: string, nbf: number): Promise<RevocationEntry> {
  return revocationHash(k, id).then((h) => ({ k, h, nbf }));
}

describe('revocation vectors (the copied reader)', () => {
  it.each(vectors.hashes)('hashes $kind:$identifier', async ({ kind, identifier, hash }) => {
    expect(await revocationHash(kind as RevocationKind, identifier)).toBe(hash);
  });

  it.each(vectors.cases)('$name', async ({ claims, refused }) => {
    const entries = await Promise.all(
      vectors.entries.map((e) => entry(e.kind as RevocationKind, e.identifier, e.nbf)),
    );
    const reader = createRevocationReader({
      issuer: ISSUER,
      fetch: (async () =>
        Response.json({ cursor: 'e.1', reset: true, entries })) as unknown as typeof fetch,
    });
    expect((await reader.check(claims)).refused).toBe(refused);
  });
});

describe('JwksService and the revocation feed', () => {
  let server: http.Server;
  let origin: string;
  let privateKey: CryptoKey;
  /** What the stub's feed route does: 200 with `entries`, or this status. */
  let feedStatus = 200;
  let entries: RevocationEntry[] = [];
  let feedCalls = 0;
  let feedAuthorization: string | undefined;
  let clockOffsetMs = 0;
  const realNow = Date.now.bind(Date);
  const nowS = () => Math.floor(realNow() / 1000);

  function mint(claims: Record<string, unknown>, iat: number, iss = ISSUER): Promise<string> {
    return new SignJWT(claims)
      .setProtectedHeader({ alg: 'RS256', kid: KID, typ: 'JWT' })
      .setIssuedAt(iat)
      .setIssuer(iss)
      .setAudience('brain')
      .setExpirationTime('1h')
      .sign(privateKey);
  }

  const person = (scope = 'brain:read brain:write', extra: Record<string, unknown> = {}) => ({
    sub: USER,
    org: COMPANY,
    client_id: 'feed-web',
    scope,
    ...extra,
  });

  function verifier(env: Record<string, string> = {}): JwksService {
    const config = new StubConfig({
      AUTH_SERVICE_JWKS_URL: `${origin}/.well-known/jwks.json`,
      AUTH_SERVICE_URL: origin,
      AUTH_SERVICE_ISSUER: ISSUER,
      AUTH_SERVICE_AUDIENCE: 'brain',
      ...env,
    }) as unknown as ConfigService;
    const svc = new JwksService(config, new RevocationCacheService());
    svc.onModuleInit();
    return svc;
  }

  beforeAll(async () => {
    const pair = await generateKeyPair('RS256', { extractable: true });
    privateKey = pair.privateKey;
    const jwk: JWK = { ...(await exportJWK(pair.publicKey)), alg: 'RS256', use: 'sig', kid: KID };
    server = http.createServer((req, res) => {
      const path = (req.url ?? '').split('?')[0];
      if (path === '/.well-known/jwks.json') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ keys: [jwk] }));
        return;
      }
      if (path === '/v1/oauth/revocations') {
        feedCalls += 1;
        feedAuthorization = req.headers.authorization;
        if (feedStatus !== 200) {
          res.writeHead(feedStatus);
          res.end('{}');
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            epoch: 'e1',
            cursor: `e1.${entries.length}`,
            reset: true,
            more: false,
            poll_seconds: 5,
            fail_closed_after_seconds: 60,
            entries,
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const { port } = server.address() as { port: number };
    origin = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
  });

  beforeEach(() => {
    feedStatus = 200;
    entries = [];
    feedCalls = 0;
    feedAuthorization = undefined;
    clockOffsetMs = 0;
    // The reader's clock only: jose reads `new Date()`, so tokens stay valid.
    jest.spyOn(Date, 'now').mockImplementation(() => realNow() + clockOffsetMs);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('admits a token of nobody listed and carries its iat on the record', async () => {
    const iat = nowS() - 30;
    const rec = await verifier().verify(await mint(person(), iat));
    expect(rec).toMatchObject({ companyId: COMPANY, userId: USER, issuedAt: iat });
    expect(feedCalls).toBe(1);
  });

  it('refuses a token signed before the mark of its sub, admits one signed after', async () => {
    const mark = nowS() - 100;
    entries = [await entry('sub', USER, mark)];
    const svc = verifier();
    expect(await svc.verify(await mint(person(), mark - 1))).toBeNull();
    expect(await svc.verify(await mint(person(), mark))).not.toBeNull();
    expect(await svc.verify(await mint(person(), mark + 1))).not.toBeNull();
  });

  it('refuses a token signed before the mark of its client_id, admits one signed after', async () => {
    const mark = nowS() - 100;
    entries = [await entry('client', 'feed-web', mark)];
    const svc = verifier();
    expect(await svc.verify(await mint(person(), mark - 1))).toBeNull();
    expect(await svc.verify(await mint(person(), mark + 1))).not.toBeNull();
    // Another client's token for the same person is untouched.
    expect(
      await svc.verify(await mint(person(undefined, { client_id: 'other-web' }), mark - 1)),
    ).not.toBeNull();
  });

  it('refuses a token signed before the mark of the client acting in act', async () => {
    const mark = nowS() - 100;
    entries = [await entry('client', 'agent-runner', mark)];
    const svc = verifier();
    const acted = (iat: number) =>
      mint(person(undefined, { act: { sub: 'agent-runner', client_id: 'agent-runner' } }), iat);
    expect(await svc.verify(await acted(mark - 1))).toBeNull();
    expect(await svc.verify(await acted(mark + 1))).not.toBeNull();
  });

  it('refuses a machine token of a suspended client', async () => {
    const mark = nowS() - 100;
    entries = [await entry('client', 'acme-backend', mark)];
    const svc = verifier();
    const m2m = (iat: number) =>
      mint({ sub: COMPANY, client_id: 'acme-backend', scopes: ['brain:read'] }, iat);
    expect(await svc.verify(await m2m(mark - 1))).toBeNull();
    expect(await svc.verify(await m2m(mark + 1))).not.toBeNull();
  });

  it('learns of a mark within two poll intervals', async () => {
    const svc = verifier();
    const token = await mint(person(), nowS() - 200);
    expect(await svc.verify(token)).not.toBeNull();
    entries = [await entry('sub', USER, nowS() - 100)];
    clockOffsetMs += 11_000;
    expect(await svc.verify(token)).toBeNull();
  });

  it('feed down: an ordinary token stays admitted, an admin token is refused after the grace', async () => {
    const svc = verifier();
    const ordinary = await mint(person(), nowS() - 30);
    const admin = await mint(person('brain:read brain:admin'), nowS() - 30);
    expect(await svc.verify(admin)).not.toBeNull();

    feedStatus = 500;
    clockOffsetMs += 30_000;
    // Inside the grace both are admitted on the list as last read.
    expect(await svc.verify(ordinary)).not.toBeNull();
    expect(await svc.verify(admin)).not.toBeNull();

    clockOffsetMs += 40_000;
    expect(await svc.verify(ordinary)).not.toBeNull();
    await expect(svc.verify(admin)).rejects.toBeInstanceOf(ServiceUnavailableException);

    // The feed answers again: the admin token is admitted again.
    feedStatus = 200;
    clockOffsetMs += 6_000;
    expect(await svc.verify(admin)).not.toBeNull();
  });

  it('feed down: a mark already read keeps refusing', async () => {
    const mark = nowS() - 100;
    entries = [await entry('sub', USER, mark)];
    const svc = verifier();
    const token = await mint(person(), mark - 1);
    expect(await svc.verify(token)).toBeNull();
    feedStatus = 503;
    clockOffsetMs += 120_000;
    expect(await svc.verify(token)).toBeNull();
  });

  it('feed down from the start: the grace counts from the first attempt', async () => {
    feedStatus = 500;
    const svc = verifier();
    const erase = await mint(person('brain:read brain:erase'), nowS() - 30);
    expect(await svc.verify(erase)).not.toBeNull();
    clockOffsetMs += 61_000;
    await expect(svc.verify(erase)).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('an auth-service with no feed (404) refuses nothing, whatever the scope', async () => {
    feedStatus = 404;
    const svc = verifier();
    const admin = await mint(person('brain:read brain:admin'), nowS() - 30);
    expect(await svc.verify(admin)).not.toBeNull();
    clockOffsetMs += 600_000;
    expect(await svc.verify(admin)).not.toBeNull();
  });

  it('asks the first accepted issuer when AUTH_SERVICE_URL is unset', async () => {
    const config = new StubConfig({
      AUTH_SERVICE_JWKS_URL: `${origin}/.well-known/jwks.json`,
      AUTH_SERVICE_ISSUER: `${origin}/`,
      AUTH_SERVICE_AUDIENCE: 'brain',
    }) as unknown as ConfigService;
    const svc = new JwksService(config, new RevocationCacheService());
    svc.onModuleInit();
    expect(await svc.verify(await mint(person(), nowS() - 30, origin))).not.toBeNull();
    expect(feedCalls).toBe(1);
  });

  it('sends the introspection client credentials when they are configured', async () => {
    const svc = verifier({
      AUTH_SERVICE_INTROSPECTION_CLIENT_ID: 'brain-service',
      AUTH_SERVICE_INTROSPECTION_CLIENT_SECRET: 'stub-value',
    });
    await svc.verify(await mint(person(), nowS() - 30));
    expect(feedAuthorization).toBe(`Basic ${btoa('brain-service:stub-value')}`);
  });
});
