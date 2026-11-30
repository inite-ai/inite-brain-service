import type { Surreal } from 'surrealdb';

/**
 * How long after a successful round trip a pooled connection may be handed
 * out again without the `RETURN 1` liveness probe (#1001). A synthesize opens
 * a dozen tenant scopes within one answer, and each one used to pay the probe
 * before its first query. Two seconds is short against the failure modes the
 * probe exists for — a half-open socket (surrealdb-js gh#618) or a session the
 * driver invalidated — and a request that does hit one inside the window
 * fails once, invalidates this state, and the next acquire probes (and
 * rebuilds) as before. A named constant, not a knob: nothing measured asks
 * an operator to tune it.
 */
export const PROBE_FRESH_MS = 2_000;

/** What the scoped pool binds per caller (`$caller_scopes`, `$caller_policy_deny`). */
export interface ScopedBindings {
  readonly scopes: readonly string[];
  readonly policyDeny: unknown;
}

/**
 * The per-connection memory that lets a tenant scope skip round trips it has
 * already paid: when the connection last answered, which NS/DB it has
 * selected, and which caller bindings it last bound.
 *
 * It lives ON the pooled connection object (a symbol-keyed slot), not in a
 * service-wide map: a connection rebuilt by `ensureSession` is a new object
 * and starts with no memory at all, and nothing can look a connection's state
 * up by anything but the connection itself.
 *
 * Every rule here fails towards the round trip: an unknown value is a miss,
 * any error anywhere on the connection forgets everything (`invalidate`), and
 * a cache hit on the bindings compares full values — never a hash or a
 * reference — so two callers can never alias one binding.
 */
export class PooledConnState {
  private lastOkAt: number | undefined;
  private selected: { namespace: string; database: string } | undefined;
  private bindings: ScopedBindings | undefined;

  /** A round trip on this connection just succeeded. */
  markOk(now: number = Date.now()): void {
    this.lastOkAt = now;
  }

  /** Whether the last observed success is recent enough to skip the probe. */
  probeIsFresh(now: number = Date.now()): boolean {
    if (this.lastOkAt === undefined) return false;
    const age = now - this.lastOkAt;
    // A clock that stepped backwards is not "fresh": probe.
    return age >= 0 && age < PROBE_FRESH_MS;
  }

  /**
   * Whether `USE ns/db` can be skipped. Both this record AND the driver's own
   * view of the session must already name the target — the driver updates
   * its view only through `use()`, so a `use()` this service did not route
   * through here (the migration-ledger read, a callback) shows up as a
   * mismatch instead of a silent cross-tenant query.
   */
  isSelected(conn: Surreal, namespace: string, database: string): boolean {
    const sel = this.selected;
    if (!sel || sel.namespace !== namespace || sel.database !== database) return false;
    try {
      return conn.namespace === namespace && conn.database === database;
    } catch {
      return false;
    }
  }

  recordSelected(namespace: string, database: string): void {
    this.selected = { namespace, database };
  }

  /** Whether exactly these bindings (by full value) are what the connection holds. */
  holdsBindings(next: ScopedBindings): boolean {
    const cur = this.bindings;
    if (!cur) return false;
    return (
      jsonValueEqual(cur.scopes, next.scopes) && jsonValueEqual(cur.policyDeny, next.policyDeny)
    );
  }

  /** Record a deep copy, so a caller mutating its array later cannot move the cache. */
  recordBindings(next: ScopedBindings): void {
    this.bindings = {
      scopes: structuredClone([...next.scopes]),
      policyDeny: structuredClone(next.policyDeny),
    };
  }

  /** Forget the bindings only (a re-bind is about to be sent). */
  forgetBindings(): void {
    this.bindings = undefined;
  }

  /** Forget the selection, and the bindings with it (something else switched or dropped the database). */
  forgetSelection(): void {
    this.selected = undefined;
    this.bindings = undefined;
  }

  /** Forget everything: the next acquire probes, re-selects and re-binds. */
  invalidate(): void {
    this.lastOkAt = undefined;
    this.selected = undefined;
    this.bindings = undefined;
  }
}

const STATE = Symbol('brain.pooledConnState');
type WithState = Surreal & { [STATE]?: PooledConnState };

/** The state slot of `conn`, created on first touch. */
export function connState(conn: Surreal): PooledConnState {
  const slot = conn as WithState;
  let state = slot[STATE];
  if (!state) {
    state = new PooledConnState();
    slot[STATE] = state;
  }
  return state;
}

/**
 * Structural equality over JSON-like values (what the bindings are). Plain
 * objects must have exactly the same own keys — `{a: undefined}` is NOT
 * `{}`, which a JSON.stringify comparison would conflate. Anything that is
 * not a primitive, array or plain object compares unequal, which only ever
 * costs a re-bind.
 */
export function jsonValueEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((v, i) => jsonValueEqual(v, b[i]));
  }
  if (!isPlainObject(a) || !isPlainObject(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && jsonValueEqual(a[k], b[k]));
}

function isPlainObject(v: object): v is Record<string, unknown> {
  const proto = Object.getPrototypeOf(v) as unknown;
  return proto === Object.prototype || proto === null;
}
