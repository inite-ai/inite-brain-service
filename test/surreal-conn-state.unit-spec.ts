import { ConfigService } from '@nestjs/config';

/** Connections `new Surreal()` hands out when ensureSession rebuilds a slot. */
const mockNextConns: unknown[] = [];
jest.mock('surrealdb', () => ({
  ...jest.requireActual('surrealdb'),
  Surreal: jest.fn(() => mockNextConns.shift()),
}));

import { SurrealService } from '../src/db/surreal.service';
import { connState, jsonValueEqual, PROBE_FRESH_MS } from '../src/db/pooled-conn-state';

/**
 * #1001: a tenant scope skips the round trips it has already paid on that
 * connection — the liveness probe while the last success is fresh, `USE`
 * while the same NS/DB is selected, the scoped `LET`s while the very same
 * bindings are bound — and forgets all of it on any error. Driven through the
 * real SurrealService against a fake connection that records every call.
 */

const HOUR_S = 3600;

function token(): string {
  const exp = Math.floor(Date.now() / 1000) + HOUR_S;
  return `h.${Buffer.from(JSON.stringify({ exp })).toString('base64url')}.s`;
}

type Call = string;

interface FakeConn {
  isConnected: boolean;
  accessToken: string | undefined;
  namespace: string | undefined;
  database: string | undefined;
  calls: Call[];
  failNextQuery: boolean;
  signin: jest.Mock;
  use: jest.Mock;
  query: jest.Mock;
  close: jest.Mock;
}

function fakeConn(): FakeConn {
  const conn: FakeConn = {
    isConnected: true,
    accessToken: undefined,
    namespace: undefined,
    database: undefined,
    calls: [],
    failNextQuery: false,
    signin: jest.fn(async () => {
      conn.calls.push('signin');
      conn.accessToken = token();
      return { access: conn.accessToken };
    }),
    use: jest.fn(async ({ namespace, database }: { namespace: string; database: string }) => {
      conn.calls.push(`use ${database}`);
      conn.namespace = namespace;
      conn.database = database;
      return { namespace, database };
    }),
    query: jest.fn(async (sql: string, vars?: Record<string, unknown>) => {
      if (conn.failNextQuery) {
        conn.failNextQuery = false;
        throw new Error('socket hiccup');
      }
      if (sql === 'RETURN 1') conn.calls.push('probe');
      else if (sql.startsWith('LET')) conn.calls.push(`let ${JSON.stringify(vars)}`);
      else conn.calls.push(`q ${sql}`);
      return [1];
    }),
    close: jest.fn(async () => undefined),
  };
  return conn;
}

function setup(opts: { scoped: boolean }) {
  const svc = new SurrealService(new ConfigService());
  const state = svc as any;
  state.namespace = 'brain';
  state.acquireTimeoutMs = 10_000;
  state.rootCreds = { username: 'root', password: 'root' };
  state.residency = { assert: async () => undefined };
  for (const db of ['co_a', 'co_b', 'system']) state.knownDatabases.add(db);
  const conn = fakeConn();
  if (opts.scoped) {
    state.scopedEnabled = true;
    state.scopedCreds = { username: 'reader', password: 'p', namespace: 'brain' };
    state.scopedIdle.push(conn);
    state.scopedAll.add(conn);
  } else {
    state.rootIdle.push(conn);
  }
  state.all.push(conn);
  return { svc, state, conn };
}

const read = (db: any) => db.query('SELECT 1');

describe('pooled connection state (#1001)', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-11-30T12:00:00Z'));
  });
  afterEach(() => jest.useRealTimers());

  describe('liveness probe', () => {
    it('skips the probe while the last success is fresh, and probes once it is stale', async () => {
      const { svc, conn } = setup({ scoped: false });
      await svc.withCompany('a', read); // first acquire: signs in, selects
      expect(conn.calls).toEqual(['signin', 'use co_a', 'q SELECT 1']);

      conn.calls.length = 0;
      jest.setSystemTime(Date.now() + PROBE_FRESH_MS - 1);
      await svc.withCompany('a', read);
      expect(conn.calls).toEqual(['q SELECT 1']);

      conn.calls.length = 0;
      jest.setSystemTime(Date.now() + PROBE_FRESH_MS);
      await svc.withCompany('a', read);
      expect(conn.calls).toEqual(['probe', 'q SELECT 1']);
    });

    it('a callback returning normally does not refresh the probe clock', async () => {
      const { svc, conn } = setup({ scoped: false });
      await svc.withCompany('a', read);
      // Only this service's own round trips count; the callbacks below may
      // have swallowed a DB error for all the pool knows.
      jest.setSystemTime(Date.now() + PROBE_FRESH_MS - 10);
      await svc.withCompany('a', read);
      conn.calls.length = 0;
      jest.setSystemTime(Date.now() + 20);
      await svc.withCompany('a', read);
      expect(conn.calls).toEqual(['probe', 'q SELECT 1']);
    });

    it('a clock that stepped backwards probes', async () => {
      const { svc, conn } = setup({ scoped: false });
      await svc.withCompany('a', read);
      conn.calls.length = 0;
      jest.setSystemTime(Date.now() - 5_000);
      await svc.withCompany('a', read);
      expect(conn.calls).toEqual(['probe', 'q SELECT 1']);
    });

    it('a session the driver dropped re-signs even inside the fresh window', async () => {
      const { svc, conn } = setup({ scoped: false });
      await svc.withCompany('a', read);
      conn.accessToken = undefined; // what db.invalidate() / driver expiry does
      conn.calls.length = 0;
      await svc.withCompany('a', read);
      expect(conn.calls).toEqual(['signin', 'use co_a', 'q SELECT 1']);
    });

    it('readiness always runs the authorization-gated probe', async () => {
      const { svc, conn } = setup({ scoped: true });
      await svc.withScopedCompany('a', ['brain:read'], read);
      conn.calls.length = 0;
      await expect(svc.pingScoped()).resolves.toBe(true);
      expect(conn.calls).toEqual(['probe']);
    });
  });

  describe('USE', () => {
    it('is skipped only for the same NS/DB', async () => {
      const { svc, conn } = setup({ scoped: false });
      await svc.withCompany('a', read);
      conn.calls.length = 0;
      await svc.withCompany('a', read);
      await svc.withCompany('b', read);
      await svc.withCompany('b', read);
      await svc.withAdminDb(read);
      await svc.withCompany('a', read);
      expect(conn.calls).toEqual([
        'q SELECT 1',
        'use co_b',
        'q SELECT 1',
        'q SELECT 1',
        'use system',
        'q SELECT 1',
        'use co_a',
        'q SELECT 1',
      ]);
    });

    it('is re-sent when the driver reports another selection than the record', async () => {
      const { svc, conn } = setup({ scoped: false });
      await svc.withCompany('a', read);
      conn.database = 'co_b'; // a use() that did not go through selectDatabase
      conn.calls.length = 0;
      await svc.withCompany('a', read);
      expect(conn.calls).toEqual(['use co_a', 'q SELECT 1']);
    });

    it('is re-sent after the migration-ledger read switched the connection', async () => {
      const { svc, conn } = setup({ scoped: false });
      await svc.withCompany('a', read);
      await svc.readMigrationLedger('b').catch(() => undefined);
      conn.calls.length = 0;
      await svc.withCompany('a', read);
      expect(conn.calls[0]).toBe('use co_a');
    });

    it('is re-sent after the selected database was dropped', async () => {
      const { svc, conn } = setup({ scoped: false });
      await svc.withCompany('a', read);
      await svc.dropCompanyDatabase('a');
      (svc as any).knownDatabases.add('co_a'); // re-provisioned, as ensureSchema would
      conn.calls.length = 0;
      await svc.withCompany('a', read);
      expect(conn.calls).toEqual(['use co_a', 'q SELECT 1']);
    });
  });

  describe('scoped bindings', () => {
    it('are skipped only for identical values, compared in full', async () => {
      const { svc, conn } = setup({ scoped: true });
      const scopes = ['brain:read'];
      await svc.withScopedCompany('a', scopes, read);
      conn.calls.length = 0;
      // Same values, a different array object: no re-bind.
      await svc.withScopedCompany('a', ['brain:read'], read);
      expect(conn.calls).toEqual(['q SELECT 1']);

      // Mutating the caller's array after the fact must not move the cache.
      scopes.push('brain:read_pii');
      conn.calls.length = 0;
      await svc.withScopedCompany('a', scopes, read);
      expect(conn.calls).toEqual([
        'let {"scopes":["brain:read","brain:read_pii"],"policyDeny":[]}',
        'q SELECT 1',
      ]);
    });

    it('are re-sent for any differing scope set, order included', async () => {
      const { svc, conn } = setup({ scoped: true });
      const sequence = [
        ['brain:read'],
        ['brain:read', 'brain:write'],
        ['brain:write', 'brain:read'],
        ['brain:read'],
        [],
      ];
      for (const scopes of sequence) await svc.withScopedCompany('a', scopes, read);
      const lets = conn.calls.filter((c) => c.startsWith('let'));
      expect(lets).toHaveLength(sequence.length);
    });

    it('are re-sent when only the policy deny differs', async () => {
      const { svc, conn } = setup({ scoped: true });
      const policy = jest.requireActual('../src/common/request-context');
      await svc.withScopedCompany('a', ['brain:read'], read);
      conn.calls.length = 0;
      const ctx = {
        correlationId: 'c',
        policy: {
          forceReportOnly: false,
          sets: [
            {
              mode: 'enforce',
              sourceDeny: [{ conditions: [{ attr: 'predicate', op: 'eq', expected: 'salary' }] }],
            },
          ],
        },
      };
      await policy.runWithRequestContext(ctx, () =>
        svc.withScopedCompany('a', ['brain:read'], read),
      );
      expect(conn.calls.filter((c) => c.startsWith('let'))).toHaveLength(1);
      expect(conn.calls[0]).toContain('salary');
    });

    it('are re-sent after a database switch', async () => {
      const { svc, conn } = setup({ scoped: true });
      await svc.withScopedCompany('a', ['brain:read'], read);
      conn.calls.length = 0;
      await svc.withScopedCompany('b', ['brain:read'], read);
      expect(conn.calls).toEqual([
        'use co_b',
        'let {"scopes":["brain:read"],"policyDeny":[]}',
        'q SELECT 1',
      ]);
    });
  });

  describe('after an error', () => {
    it('forgets everything: the next acquire probes, re-selects and re-binds', async () => {
      const { svc, conn } = setup({ scoped: true });
      await svc.withScopedCompany('a', ['brain:read'], read);
      conn.failNextQuery = true;
      await expect(svc.withScopedCompany('a', ['brain:read'], read)).rejects.toThrow('hiccup');
      conn.calls.length = 0;
      await svc.withScopedCompany('a', ['brain:read'], read);
      expect(conn.calls).toEqual([
        'probe',
        'use co_a',
        'let {"scopes":["brain:read"],"policyDeny":[]}',
        'q SELECT 1',
      ]);
    });

    it('an error thrown by the callback itself also invalidates', async () => {
      const { svc, conn } = setup({ scoped: false });
      await svc.withCompany('a', read);
      await expect(
        svc.withCompany('a', async () => {
          throw new Error('not found');
        }),
      ).rejects.toThrow('not found');
      conn.calls.length = 0;
      await svc.withCompany('a', read);
      expect(conn.calls).toEqual(['probe', 'use co_a', 'q SELECT 1']);
    });

    it('a failed LET leaves no binding behind', async () => {
      const { svc, conn } = setup({ scoped: true });
      await svc.withScopedCompany('a', ['brain:read'], read);
      conn.failNextQuery = true; // the LET for the new bindings fails
      await expect(svc.withScopedCompany('a', ['brain:admin'], read)).rejects.toThrow();
      conn.calls.length = 0;
      await svc.withScopedCompany('a', ['brain:read'], read);
      expect(conn.calls).toContain('let {"scopes":["brain:read"],"policyDeny":[]}');
    });

    it('a rebuilt connection starts with no state of its own', async () => {
      const { svc, state, conn } = setup({ scoped: false });
      await svc.withCompany('a', read);
      expect(connState(conn as any).probeIsFresh()).toBe(true);
      // Probe due and failing → ensureSession rebuilds the slot.
      jest.setSystemTime(Date.now() + PROBE_FRESH_MS);
      conn.failNextQuery = true;
      const replacement = Object.assign(fakeConn(), { connect: async () => undefined });
      mockNextConns.push(replacement);
      await svc.withCompany('a', read);
      expect(replacement.calls).toEqual(['signin', 'use co_a', 'q SELECT 1']);
      expect(state.rootIdle).toEqual([replacement]);
    });
  });
});

describe('jsonValueEqual', () => {
  it('compares full structure, never identity alone', () => {
    expect(jsonValueEqual(['a', 'b'], ['a', 'b'])).toBe(true);
    expect(jsonValueEqual(['a', 'b'], ['b', 'a'])).toBe(false);
    expect(jsonValueEqual([{ predicate: ['x'] }], [{ predicate: ['x'] }])).toBe(true);
    expect(jsonValueEqual([{ predicate: ['x'] }], [{ predicate: ['y'] }])).toBe(false);
    expect(jsonValueEqual({ a: undefined }, {})).toBe(false);
    expect(jsonValueEqual({}, { a: undefined })).toBe(false);
    expect(jsonValueEqual([1], { 0: 1 })).toBe(false);
    expect(jsonValueEqual(new Date(0), new Date(0))).toBe(false);
    expect(jsonValueEqual(null, undefined)).toBe(false);
  });
});
