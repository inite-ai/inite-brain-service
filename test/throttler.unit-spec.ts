/**
 * Unit-test for TenantThrottlerGuard's getTracker(): authenticated
 * Bearer-keyed bucketing + IP fallback for unauthenticated requests.
 */
import { TenantThrottlerGuard } from '../src/common/tenant-throttler.guard';

class TestableGuard extends TenantThrottlerGuard {
  publicGetTracker(req: Record<string, unknown>) {
    return this.getTracker(req);
  }
}

describe('TenantThrottlerGuard.getTracker', () => {
  // ThrottlerGuard's constructor is invoked via DI in production. For unit
  // tests we only exercise getTracker, which doesn't read any of the
  // injected fields, so dummy args are safe.

  const guard = new TestableGuard({} as any, {} as any, {} as any);

  it('hashes Bearer token to produce a stable per-key tracker', async () => {
    const t1 = await guard.publicGetTracker({
      headers: { authorization: 'Bearer abc-123' },
    });
    const t2 = await guard.publicGetTracker({
      headers: { authorization: 'Bearer abc-123' },
    });
    expect(t1).toBe(t2);
    expect(t1).toMatch(/^k:[a-f0-9]{32}$/);
  });

  it('produces different trackers for different tokens', async () => {
    const t1 = await guard.publicGetTracker({
      headers: { authorization: 'Bearer key-A' },
    });
    const t2 = await guard.publicGetTracker({
      headers: { authorization: 'Bearer key-B' },
    });
    expect(t1).not.toBe(t2);
  });

  it('falls back to IP-prefixed tracker for unauthenticated requests', async () => {
    const t = await guard.publicGetTracker({
      headers: {},
      ip: '203.0.113.42',
    });
    expect(t).toBe('ip:203.0.113.42');
  });

  it('falls back to ip:unknown when neither auth nor IP is present', async () => {
    const t = await guard.publicGetTracker({ headers: {} });
    expect(t).toBe('ip:unknown');
  });

  it('does not leak the token in the tracker (no plaintext substring)', async () => {
    const token = 'super-secret-key-12345';
    const t = await guard.publicGetTracker({
      headers: { authorization: `Bearer ${token}` },
    });
    expect(t).not.toContain(token);
  });

  it('treats malformed Authorization header as unauthenticated', async () => {
    const t = await guard.publicGetTracker({
      headers: { authorization: 'Basic abc' },
      ip: '1.2.3.4',
    });
    expect(t).toBe('ip:1.2.3.4');
  });
});

describe('TenantThrottlerGuard.getTracker — a person', () => {
  type Cred = { companyId: string; userId?: string; scopes: string[]; keyHash: string };

  function guardFor(byToken: Record<string, Cred | null>) {
    const guard = new TestableGuard({} as any, {} as any, {} as any);
    (guard as unknown as { credentials: unknown }).credentials = {
      resolve: async (token: string) => byToken[token] ?? null,
    };
    return guard;
  }

  const person = (companyId: string, userId: string): Cred => ({
    companyId,
    userId,
    scopes: ['brain:read'],
    keyHash: 'h',
  });
  const bearer = (token: string) => ({
    headers: { authorization: `Bearer ${token}` },
    ip: '9.9.9.9',
  });

  it('gives one bucket to every token and issued key of the same person', async () => {
    const guard = guardFor({
      'jwt-1': person('co_a', 'did:key:ana'),
      'jwt-2': person('co_a', 'did:key:ana'),
      brain_key: person('co_a', 'did:key:ana'),
    });
    const trackers = await Promise.all(
      ['jwt-1', 'jwt-2', 'brain_key'].map((t) => guard.publicGetTracker(bearer(t))),
    );
    expect(new Set(trackers).size).toBe(1);
    expect(trackers[0]).toMatch(/^u:[a-f0-9]{32}$/);
    expect(trackers[0]).not.toContain('ana');
  });

  it('keeps two people, and the same subject in two tenants, apart', async () => {
    const guard = guardFor({
      a: person('co_a', 'did:key:ana'),
      b: person('co_a', 'did:key:bo'),
      c: person('co_b', 'did:key:ana'),
    });
    const [a, b, c] = await Promise.all(
      ['a', 'b', 'c'].map((t) => guard.publicGetTracker(bearer(t))),
    );
    expect(new Set([a, b, c]).size).toBe(3);
  });

  it('still buckets a credential with no end-user by its token', async () => {
    const guard = guardFor({
      m1: { companyId: 'co_a', scopes: ['brain:read'], keyHash: 'h1' },
      m2: { companyId: 'co_a', scopes: ['brain:read'], keyHash: 'h2' },
    });
    const m1 = await guard.publicGetTracker(bearer('m1'));
    const m2 = await guard.publicGetTracker(bearer('m2'));
    expect(m1).toMatch(/^k:[a-f0-9]{32}$/);
    expect(m1).not.toBe(m2);
  });

  it('buckets a token that does not verify by IP', async () => {
    const guard = guardFor({});
    expect(await guard.publicGetTracker(bearer('junk'))).toBe('ip:9.9.9.9');
  });
});
