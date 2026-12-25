/**
 * SSF receiver — CAEP SET handling against a locally-minted key pair.
 * Covers: a signed session-revoked SET deny-lists its subject and is
 * acked; a non-revoking event type is acked without denying; a SET with
 * a bad signature is acked (never redelivered) but not trusted.
 */
import * as http from 'node:http';
import { ConfigService } from '@nestjs/config';
import { SignJWT, exportJWK, generateKeyPair, type JWK } from 'jose';
import { RevocationCacheService } from '../src/auth/revocation-cache.service';
import { SsfReceiverService } from '../src/auth/ssf-receiver.service';

const ISSUER = 'https://auth.test';
const SESSION_REVOKED = 'https://schemas.openid.net/secevent/caep/event-type/session-revoked';
const ACCOUNT_DISABLED = 'https://schemas.openid.net/secevent/risc/event-type/account-disabled';
const ACCOUNT_PURGED = 'https://schemas.openid.net/secevent/risc/event-type/account-purged';
const VERIFICATION = 'https://schemas.openid.net/secevent/ssf/event-type/verification';

class StubConfig {
  constructor(private readonly map: Record<string, string>) {}
  get<T = string>(key: string, fallback?: T): T {
    return (this.map[key] as unknown as T) ?? (fallback as T);
  }
}

describe('SsfReceiverService.applySet', () => {
  let server: http.Server;
  let privateKey: CryptoKey;
  let receiver: SsfReceiverService;
  let revocations: RevocationCacheService;
  const keysRevokedFor: string[] = [];
  let failKeyRevocation = false;
  const issuedKeys = {
    revokeForSubject: async (subject: string) => {
      if (failKeyRevocation) throw new Error('system db unreachable');
      keysRevokedFor.push(subject);
      return 2;
    },
  };

  function mintSet(events: Record<string, unknown>, sub: string, key?: CryptoKey) {
    return new SignJWT({ events, sub_id: { format: 'iss_sub', iss: ISSUER, sub } })
      .setProtectedHeader({ alg: 'RS256', kid: 'set-key' })
      .setIssuer(ISSUER)
      .setAudience('brain')
      .setIssuedAt()
      .setJti(`jti-${Math.floor(Math.random() * 1e9)}`)
      .setExpirationTime('5m')
      .sign(key ?? privateKey);
  }

  beforeAll(async () => {
    const pair = await generateKeyPair('RS256', { extractable: true });
    privateKey = pair.privateKey;
    const jwk: JWK = await exportJWK(pair.publicKey);
    jwk.alg = 'RS256';
    jwk.use = 'sig';
    jwk.kid = 'set-key';

    server = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ keys: [jwk] }));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const port = (server.address() as { port: number }).port;

    revocations = new RevocationCacheService();
    receiver = new SsfReceiverService(
      new StubConfig({
        AUTH_SSF_POLL_URL: `http://127.0.0.1:${port}/poll`,
        AUTH_SERVICE_JWKS_URL: `http://127.0.0.1:${port}/.well-known/jwks.json`,
        AUTH_SERVICE_ISSUER: ISSUER,
        AUTH_SERVICE_URL: `http://127.0.0.1:${port}`,
        AUTH_SSF_CLIENT_ID: 'brain-service',
        AUTH_SSF_CLIENT_SECRET: 's3cret',
      }) as unknown as ConfigService,
      revocations,
      issuedKeys as never,
    );
    receiver.onModuleInit();
  });

  afterAll(async () => {
    receiver.onModuleDestroy();
    await new Promise<void>((r) => server.close(() => r()));
  });

  const pendingAcks = () => (receiver as unknown as { pendingAcks: string[] }).pendingAcks;

  it('deny-lists the subject of a session-revoked SET', async () => {
    const set = await mintSet({ [SESSION_REVOKED]: {} }, 'did:key:z6MkRevoked');
    await receiver.applySet('jti-1', set);
    expect(await revocations.isDenied('did:key:z6MkRevoked')).toBe(true);
    expect(pendingAcks()).toContain('jti-1');
  });

  it('leaves issued keys alone when only a session ended', async () => {
    const set = await mintSet({ [SESSION_REVOKED]: {} }, 'did:key:z6MkSignedOut');
    await receiver.applySet('jti-1b', set);
    expect(keysRevokedFor).not.toContain('did:key:z6MkSignedOut');
  });

  it('revokes the issued keys of a disabled or purged account', async () => {
    for (const [jti, event, sub] of [
      ['jti-5', ACCOUNT_DISABLED, 'did:key:z6MkDisabled'],
      ['jti-6', ACCOUNT_PURGED, 'did:key:z6MkPurged'],
    ] as const) {
      await receiver.applySet(jti, await mintSet({ [event]: {} }, sub));
      expect(await revocations.isDenied(sub)).toBe(true);
      expect(keysRevokedFor).toContain(sub);
      expect(pendingAcks()).toContain(jti);
    }
  });

  it('leaves a SET unacked when the key revocation fails', async () => {
    failKeyRevocation = true;
    try {
      const set = await mintSet({ [ACCOUNT_DISABLED]: {} }, 'did:key:z6MkKeysKept');
      await receiver.applySet('jti-7', set);
      expect(pendingAcks()).not.toContain('jti-7');
    } finally {
      failKeyRevocation = false;
    }
  });

  it('ignores (but acks) non-revoking event types', async () => {
    const set = await mintSet({ [VERIFICATION]: {} }, 'did:key:z6MkFine');
    await receiver.applySet('jti-2', set);
    expect(await revocations.isDenied('did:key:z6MkFine')).toBe(false);
    expect(pendingAcks()).toContain('jti-2');
  });

  it('never trusts a SET with a foreign signature', async () => {
    const { privateKey: foreign } = await generateKeyPair('RS256', {
      extractable: true,
    });
    const set = await mintSet({ [SESSION_REVOKED]: {} }, 'did:key:z6MkForged', foreign);
    await receiver.applySet('jti-3', set);
    expect(await revocations.isDenied('did:key:z6MkForged')).toBe(false);
  });

  it('leaves a SET unacked when the shared deny-list write fails', async () => {
    const failing = jest
      .spyOn(revocations, 'deny')
      .mockRejectedValueOnce(new Error('system db unreachable'));
    try {
      const set = await mintSet({ [SESSION_REVOKED]: {} }, 'did:key:z6MkUnpersisted');
      await receiver.applySet('jti-4', set);
      expect(pendingAcks()).not.toContain('jti-4');
    } finally {
      failing.mockRestore();
    }
  });
});

describe('RevocationCacheService', () => {
  it('expires entries after their TTL', async () => {
    const cache = new RevocationCacheService();
    await cache.deny('sub-1', -1);
    expect(await cache.isDenied('sub-1')).toBe(false);
    await cache.deny('sub-2', 60_000);
    expect(await cache.isDenied('sub-2')).toBe(true);
  });

  it('keeps an entry longer than an hour-long access token', () => {
    expect(RevocationCacheService.DEFAULT_TTL_MS).toBeGreaterThan(60 * 60_000);
  });

  it('refuses what was signed before the denial and admits what was signed after', async () => {
    const cache = new RevocationCacheService();
    const at = Date.now() - 50 * 60_000;
    await cache.deny('sub-3', RevocationCacheService.DEFAULT_TTL_MS, { atMs: at });
    const mark = Math.floor(at / 1000);
    // Fifty minutes on, an hour-long token signed before the denial is still refused.
    expect(await cache.isDenied('sub-3', mark - 1)).toBe(true);
    expect(await cache.isDenied('sub-3', mark)).toBe(false);
    expect(await cache.isDenied('sub-3', mark + 1)).toBe(false);
  });

  it('refuses a credential with no issue time for the undated window only', async () => {
    const cache = new RevocationCacheService();
    await cache.deny('sub-4', RevocationCacheService.DEFAULT_TTL_MS, {
      atMs: Date.now() - RevocationCacheService.UNDATED_WINDOW_MS + 5_000,
    });
    await cache.deny('sub-5', RevocationCacheService.DEFAULT_TTL_MS, {
      atMs: Date.now() - RevocationCacheService.UNDATED_WINDOW_MS - 5_000,
    });
    expect(await cache.isDenied('sub-4')).toBe(true);
    expect(await cache.isDenied('sub-5')).toBe(false);
  });

  it('a later denial of the same subject moves the moment forward', async () => {
    const cache = new RevocationCacheService();
    const now = Date.now();
    await cache.deny('sub-6', 60_000, { atMs: now - 600_000 });
    await cache.deny('sub-6', 60_000, { atMs: now - 60_000 });
    expect(await cache.isDenied('sub-6', Math.floor(now / 1000) - 300)).toBe(true);
  });
});
