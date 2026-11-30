import { ConfigService } from '@nestjs/config';
import { runWithRequestContext } from '../src/common/request-context';
import { SurrealService } from '../src/db/surreal.service';

/**
 * #1001 point 4: inside one request, scopes for the same (role, tenant,
 * bindings) share one pooled connection — nested and Promise.all siblings —
 * and two credentials never share bindings. Driven through the real
 * SurrealService over fake connections that record every call.
 */

function token(): string {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return `h.${Buffer.from(JSON.stringify({ exp })).toString('base64url')}.s`;
}

interface FakeConn {
  id: number;
  isConnected: boolean;
  accessToken: string | undefined;
  namespace: string | undefined;
  database: string | undefined;
  calls: string[];
  /** The `$scopes` of the last LET this connection received. */
  boundScopes: string[] | undefined;
  inFlight: number;
  signin: jest.Mock;
  use: jest.Mock;
  query: jest.Mock;
  close: jest.Mock;
}

function fakeConn(id: number): FakeConn {
  const conn: FakeConn = {
    id,
    isConnected: true,
    accessToken: undefined,
    namespace: undefined,
    database: undefined,
    calls: [],
    boundScopes: undefined,
    inFlight: 0,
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
    query: jest.fn(async (sql: string, vars?: { scopes?: string[] }) => {
      if (sql.startsWith('LET')) {
        conn.calls.push('let');
        conn.boundScopes = vars?.scopes;
      } else if (sql === 'RETURN 1') conn.calls.push('probe');
      else if (sql === 'BOOM') throw new Error('boom');
      else conn.calls.push('q');
      conn.inFlight++;
      await new Promise((r) => setImmediate(r));
      conn.inFlight--;
      return [1];
    }),
    close: jest.fn(async () => undefined),
  };
  return conn;
}

function setup(poolSize = 8) {
  const svc = new SurrealService(new ConfigService());
  const state = svc as any;
  state.namespace = 'brain';
  state.acquireTimeoutMs = 10_000;
  state.poolSize = poolSize;
  state.rootCreds = { username: 'root', password: 'root' };
  state.scopedEnabled = true;
  state.scopedCreds = { username: 'reader', password: 'p', namespace: 'brain' };
  state.residency = { assert: async () => undefined };
  for (const db of ['co_a', 'co_b']) state.knownDatabases.add(db);
  const root: FakeConn[] = [];
  const scoped: FakeConn[] = [];
  for (let i = 0; i < poolSize; i++) {
    const r = fakeConn(i);
    const s = fakeConn(100 + i);
    root.push(r);
    scoped.push(s);
    state.rootIdle.push(r);
    state.scopedIdle.push(s);
    state.scopedAll.add(s);
    state.all.push(r, s);
  }
  const acquire = jest.spyOn(state, 'acquireWithTimeout');
  const roundTrips = () =>
    [...root, ...scoped].reduce((n, c) => n + c.calls.filter((x) => x !== 'q').length, 0);
  return { svc, state, root, scoped, acquire, roundTrips };
}

const inRequest = <T>(fn: () => Promise<T>): Promise<T> =>
  runWithRequestContext({ correlationId: 'req-1' }, fn);

const readRows = async (db: any) => {
  await db.query('SELECT');
  return db as FakeConn;
};

describe('per-request tenant lease (#1001)', () => {
  it('Promise.all siblings share one scoped connection, selected and bound once', async () => {
    const { svc, state, acquire } = setup();
    const used = await inRequest(() =>
      Promise.all(
        Array.from({ length: 13 }, () => svc.withScopedCompany('a', ['brain:read'], readRows)),
      ),
    );
    expect(new Set(used.map((c) => c.id)).size).toBe(1);
    const conn = used[0]!;
    expect(conn.calls.filter((c) => c !== 'q')).toEqual(['signin', 'use co_a', 'let']);
    expect(acquire).toHaveBeenCalledTimes(1);
    // The lease is handed back when its last user ends.
    expect(state.scopedIdle).toHaveLength(8);
  });

  it('a nested scope joins the outer one, and the lease ends with the outermost', async () => {
    const { svc, state, acquire } = setup();
    await inRequest(() =>
      svc.withCompany('a', async (outer) => {
        const inner = await svc.withCompany('a', async (db) => db);
        expect(inner).toBe(outer);
        // Still held while the outer scope runs.
        expect(state.rootIdle).toHaveLength(7);
      }),
    );
    expect(acquire).toHaveBeenCalledTimes(1);
    expect(state.rootIdle).toHaveLength(8);
  });

  it('two credentials in one async context never share a connection or a binding', async () => {
    const { svc } = setup();
    const seen: Array<{ want: string[]; conn: FakeConn; bound: string[] | undefined }> = [];
    const asCaller = (scopes: string[]) =>
      svc.withScopedCompany('a', scopes, async (db: any) => {
        await db.query('SELECT');
        const conn = db as FakeConn;
        seen.push({ want: scopes, conn, bound: conn.boundScopes });
      });
    await inRequest(() =>
      Promise.all([
        asCaller(['brain:read']),
        asCaller(['brain:read', 'brain:read_pii']),
        asCaller(['brain:read']),
        asCaller(['brain:read', 'brain:read_pii']),
      ]),
    );
    for (const s of seen) expect(s.bound).toEqual(s.want);
    const narrow = seen.filter((s) => s.want.length === 1).map((s) => s.conn.id);
    const wide = seen.filter((s) => s.want.length === 2).map((s) => s.conn.id);
    expect(new Set(narrow).size).toBe(1);
    expect(new Set(wide).size).toBe(1);
    expect(narrow[0]).not.toBe(wide[0]);
    // Each connection was bound exactly once, to its own caller.
    for (const s of seen) expect(s.conn.calls.filter((c) => c === 'let')).toHaveLength(1);
  });

  it('a credential differing only in policy deny gets its own connection', async () => {
    const { svc } = setup();
    const policy = (value: string) => ({
      forceReportOnly: false,
      sets: [
        {
          mode: 'enforce',
          sourceDeny: [{ conditions: [{ attr: 'predicate', op: 'eq', expected: value }] }],
        },
      ],
    });
    const ids = await runWithRequestContext({ correlationId: 'r' }, async () => {
      const ctx = (await import('../src/common/request-context')).getRequestContext()!;
      const first = svc.withScopedCompany('a', ['brain:read'], async (db: any) => {
        await db.query('SELECT');
        return (db as FakeConn).id;
      });
      ctx.policy = policy('salary') as any;
      const second = svc.withScopedCompany('a', ['brain:read'], async (db: any) => {
        await db.query('SELECT');
        return (db as FakeConn).id;
      });
      return Promise.all([first, second]);
    });
    expect(ids[0]).not.toBe(ids[1]);
  });

  it('different tenants and different roles never share', async () => {
    const { svc } = setup();
    const ids = await inRequest(() =>
      Promise.all([
        svc.withCompany('a', async (db: any) => (db as FakeConn).id),
        svc.withCompany('b', async (db: any) => (db as FakeConn).id),
        svc.withScopedCompany('a', ['brain:read'], async (db: any) => (db as FakeConn).id),
      ]),
    );
    expect(new Set(ids).size).toBe(3);
  });

  it('an error poisons the lease: no new joiner, state forgotten, slot returned', async () => {
    const { svc, state } = setup();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let firstConn: FakeConn | undefined;
    let lateConn: FakeConn | undefined;
    await inRequest(async () => {
      const holder = svc.withCompany('a', async (db: any) => {
        firstConn = db;
        await gate;
      });
      await expect(svc.withCompany('a', (db: any) => db.query('BOOM'))).rejects.toThrow('boom');
      // Joined after the failure: a fresh lease, not the poisoned one.
      lateConn = await svc.withCompany('a', async (db: any) => db as FakeConn);
      release();
      await holder;
    });
    expect(lateConn).not.toBe(firstConn);
    expect(state.rootIdle).toHaveLength(8);
    // The poisoned connection probes, re-selects on its next use.
    firstConn!.calls.length = 0;
    state.rootIdle.splice(state.rootIdle.indexOf(firstConn), 1);
    state.rootIdle.unshift(firstConn);
    await svc.withCompany('a', async () => undefined);
    expect(firstConn!.calls).toEqual(['probe', 'use co_a']);
  });

  it('a lease that cannot open fails every waiter and leaks no slot', async () => {
    const { svc, state } = setup(1);
    state.scopedIdle[0].isConnected = false;
    state.scopedIdle[0].signin.mockRejectedValue(new Error('auth down'));
    const results = await inRequest(() =>
      Promise.allSettled([
        svc.withScopedCompany('a', ['brain:read'], async () => 1),
        svc.withScopedCompany('a', ['brain:read'], async () => 2),
      ]),
    );
    expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected']);
    expect(state.scopedIdle).toHaveLength(1);
  });

  it('outside a request every scope still takes its own connection', async () => {
    const { svc, acquire } = setup();
    const used = await Promise.all(
      Array.from({ length: 4 }, () => svc.withCompany('a', async (db: any) => db as FakeConn)),
    );
    expect(new Set(used.map((c) => c.id)).size).toBe(4);
    expect(acquire).toHaveBeenCalledTimes(4);
  });

  it('a simulated multi-lane read: acquires and round trips before/after', async () => {
    const lanes = 13;
    const run = (svc: SurrealService) =>
      Promise.all(
        Array.from({ length: lanes }, () => svc.withScopedCompany('a', ['brain:read'], readRows)),
      );
    // Before: no request scope → one acquire per lane (pool of 13 so none wait).
    const before = setup(lanes);
    await run(before.svc);
    // After: the same lanes inside one request.
    const after = setup(lanes);
    await inRequest(() => run(after.svc));
    expect(before.acquire).toHaveBeenCalledTimes(lanes);
    expect(before.roundTrips()).toBe(lanes * 3); // signin, use, let per lane
    expect(after.acquire).toHaveBeenCalledTimes(1);
    expect(after.roundTrips()).toBe(3);
  });
});
