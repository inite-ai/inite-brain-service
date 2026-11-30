import type { Surreal } from 'surrealdb';
import { getRequestContext } from '../common/request-context';
import { connState, jsonValueEqual, type ScopedBindings } from './pooled-conn-state';

/**
 * A connection opened for a lease: ready for the tenant (session checked,
 * NS/DB selected, caller bound) plus the way back to its pool.
 */
export interface OpenedConn {
  readonly conn: Surreal;
  readonly release: () => void;
}

/** What a lease is for. Two scopes share a lease only when all of it matches. */
export interface LeaseKey {
  readonly role: 'root' | 'scoped';
  readonly companyId: string;
  /** The caller's bound scopes + policy-deny; absent for unbound root work. */
  readonly bindings?: ScopedBindings;
}

interface Lease {
  readonly bindings: ScopedBindings | undefined;
  readonly ready: Promise<OpenedConn>;
  refs: number;
  /** Set by any error: no new scope joins, and the connection's state is forgotten. */
  poisoned: boolean;
}

type LeaseTable = Map<string, Lease[]>;

/**
 * One lease table per request, keyed by the request-context object the
 * correlation middleware creates — collected with the request, and never
 * reachable from another request's context.
 */
const tables = new WeakMap<object, LeaseTable>();

/**
 * Per-request tenant lease (#1001 point 4). Inside one request, every
 * `withCompany` / `withScopedCompany` for the same (role, tenant, bindings)
 * runs on ONE pooled connection — nested scopes and `Promise.all` siblings
 * alike — instead of taking a slot each: a synthesize used to take 10+ slots
 * for one answer, so two concurrent answers filled an 8-slot pool.
 *
 * Why sharing is safe:
 *  - surrealdb-js multiplexes concurrent RPCs over one WebSocket by request
 *    id (the WS engine's pending-call map), and the server answers each id.
 *  - What is connection-global — the selected NS/DB and the session — is the
 *    same for every sharer by construction: the key carries the tenant, and
 *    the role picks the pool and so the identity.
 *  - The scoped bindings are part of the key, compared by full value: two
 *    credentials in one request with different scopes or policy-deny never
 *    share a connection, so neither can run under the other's bindings.
 *
 * Lifetime: the lease is opened by the first scope that needs it and handed
 * back to the pool when its last concurrent user ends (the outermost scope,
 * for nesting). Any error inside poisons it: scopes already inside finish
 * on it, no new scope joins, and the connection's remembered state is
 * forgotten before it returns to the pool. Outside a request (cron, jobs,
 * boot) there is no lease and every scope acquires its own connection.
 */
export async function withTenantLease<T>(
  key: LeaseKey,
  open: () => Promise<OpenedConn>,
  fn: (conn: Surreal) => Promise<T>,
): Promise<T> {
  const ctx = getRequestContext();
  if (!ctx) return runUnleased(open, fn);
  let table = tables.get(ctx);
  if (!table) {
    table = new Map();
    tables.set(ctx, table);
  }
  const slot = slotOf(key);
  const lease = joinOrOpen(table, key, open);
  lease.refs++;
  let opened: OpenedConn | undefined;
  try {
    opened = await lease.ready;
    return await fn(opened.conn);
  } catch (e) {
    lease.poisoned = true;
    if (opened) connState(opened.conn).invalidate();
    throw e;
  } finally {
    lease.refs--;
    if (lease.refs === 0) {
      remove(table, slot, lease);
      opened?.release();
    }
  }
}

function slotOf(key: LeaseKey): string {
  return `${key.role}\u0000${key.companyId}`;
}

function joinOrOpen(table: LeaseTable, key: LeaseKey, open: () => Promise<OpenedConn>): Lease {
  const slot = slotOf(key);
  const list = table.get(slot) ?? [];
  const live = list.find((l) => !l.poisoned && sameBindings(l.bindings, key.bindings));
  if (live) return live;
  const lease: Lease = {
    bindings: key.bindings && {
      scopes: structuredClone([...key.bindings.scopes]),
      policyDeny: structuredClone(key.bindings.policyDeny),
    },
    ready: open(),
    refs: 0,
    poisoned: false,
  };
  // A lease that could not open is never joined; its waiters see the error.
  lease.ready.catch(() => {
    lease.poisoned = true;
    remove(table, slot, lease);
  });
  list.push(lease);
  table.set(slot, list);
  return lease;
}

function remove(table: LeaseTable, slot: string, lease: Lease): void {
  const list = table.get(slot);
  if (!list) return;
  const i = list.indexOf(lease);
  if (i >= 0) list.splice(i, 1);
  if (list.length === 0) table.delete(slot);
}

function sameBindings(a: ScopedBindings | undefined, b: ScopedBindings | undefined): boolean {
  if (!a || !b) return a === b;
  return jsonValueEqual(a.scopes, b.scopes) && jsonValueEqual(a.policyDeny, b.policyDeny);
}

async function runUnleased<T>(
  open: () => Promise<OpenedConn>,
  fn: (conn: Surreal) => Promise<T>,
): Promise<T> {
  const opened = await open();
  try {
    return await fn(opened.conn);
  } catch (e) {
    connState(opened.conn).invalidate();
    throw e;
  } finally {
    opened.release();
  }
}
