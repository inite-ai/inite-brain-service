import { surrealAuthLevel } from './surreal-auth-level';
import './record-id-format';
import { deploymentRegion } from './residency';
import { ResidencyDirectory } from './residency-directory';
import {
  Injectable,
  Logger,
  OnApplicationShutdown,
  OnModuleInit,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { runWithTenant } from '../common/tenant-context';
import { Surreal } from 'surrealdb';
import { join } from 'node:path';
import { SchemaMigrator, type MigrationResult } from './migrator.service';
import { MigrationBackoff } from './migration-failures';
import { readMigrationLedgerIds } from './migration-ledger-read';
import {
  clearMigrationBlocked,
  MigrationApplyError,
  recordMigrationBlocked,
} from './migration-blocked';
import { migrationLeaseName, SurrealMigrationLock } from './migration-lock';
import { SESSION_REAUTH_MARGIN_MS, SurrealSessionKeeper } from './session-keeper';
import { envFlagNotDisabled } from '../common/env-validation';
import { getPolicyContext } from '../common/request-context';
import { compileDenyPushdown } from '../policy/db-fence';
import { connState, type ScopedBindings } from './pooled-conn-state';
import { withTenantLease, type OpenedConn } from './tenant-lease';

// Re-export the error-classification + retry helpers from their dedicated
// module so existing `from './surreal.service'` import sites keep working.
export { isUniqueViolation, isReadConflict, retryOnUniqueViolation } from './surreal-retry';

/**
 * How long the readiness probe waits for a scoped connection before it gives
 * the pool the benefit of the doubt. Short on purpose — see `pingScoped`.
 */
const SCOPED_PROBE_ACQUIRE_MS = 2000;
/** Bound on the per-acquire `RETURN 1` liveness probe (see ensureSession). */
const SESSION_PROBE_TIMEOUT_MS = 3000;
/**
 * The platform's own database — global, tenant-agnostic state (see
 * `withAdminDb`) and the home of the `leader_lease` table the migration
 * lock arbitrates on.
 */
const ADMIN_DATABASE = 'system';

type PoolRole = 'root' | 'scoped';

/** Test-only construction options; production wiring passes none. */
export interface SurrealServiceOptions {
  /** Re-auth margin for both pools' session keepers (default 5 min). */
  sessionReauthMarginMs?: number;
}

/**
 * SurrealService — pooled connections with per-tenant database routing.
 *
 * Why a pool: Surreal's `db.use({ namespace, database })` mutates connection
 * state. A single shared connection across concurrent requests would race —
 * a request for tenant A could see queries land on tenant B's database
 * because B's `use()` ran between A's `use()` and A's query.
 *
 * Each request acquires an idle connection, switches it to its tenant's
 * database, runs its query, and releases. A connection is shared mid-flight
 * only by scopes of the SAME request with the same tenant, role and caller
 * bindings (tenant-lease.ts), so the `use()` state is the same for every
 * sharer and stable for the duration of `fn`.
 *
 * Tenancy: NS=brain, DB=co_<companyId>. Cross-tenant queries are
 * physically impossible from outside `withCompany`.
 *
 * Two pools: root (admin paths — schema apply, GDPR forget, drop database,
 * compaction, ops scripts) and scoped (`brain_caller`, caller-facing reads).
 * The DB-level PERMISSIONS fence does NOT fire for `brain_caller` — a
 * namespace-level system user — so the application-layer row filter is the
 * effective PII/row barrier on both pools; the scoped pool is kept for the
 * Record Access track that will make PERMISSIONS apply (docs/abac.md).
 * Session lifetime, the re-auth discipline and the incident that shaped it:
 * docs/operations.md § Long-lived DB sessions and
 * docs/audits/runtime-auth-embedding-2026-09-08.md.
 */
@Injectable()
export class SurrealService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(SurrealService.name);
  private readonly all: Surreal[] = [];
  private readonly rootIdle: Surreal[] = [];
  private readonly scopedIdle: Surreal[] = [];
  /**
   * Access-token expiry per pooled connection, one keeper per pool.
   * surrealdb-js invalidates a `signin()`-established session at `exp − 60s`
   * (it renews only sessions it opened itself), so every long-lived
   * connection must re-sign before that — see db/session-keeper.ts. Both
   * pools follow the same discipline in `ensureSession`.
   */
  private readonly sessionReauthMarginMs: number;
  private readonly rootSessions: SurrealSessionKeeper;
  private readonly scopedSessions: SurrealSessionKeeper;
  /** Every scoped-pool connection, idle or in flight (see resignScopedConns). */
  private readonly scopedAll = new Set<Surreal>();
  private scopedCreds?: { username: string; password: string; namespace: string };
  private readonly rootWaiters: Array<(c: Surreal) => void> = [];
  private readonly scopedWaiters: Array<(c: Surreal) => void> = [];
  private namespace!: string;
  private poolSize!: number;
  private scopedPoolSize!: number;
  private acquireTimeoutMs!: number;
  private scopedEnabled = false;
  // Track whether we've already overwritten brain_caller's password
  // this process boot for an existing-tenant case. Migrations only
  // re-run on fresh DBs; on re-deploys we still need to sync the
  // declared password with whatever SURREALDB_SCOPED_PASS now holds.
  // One-shot per process — cheap NS-level DDL but no need to repeat.
  private scopedPasswordSynced = false;
  private readonly knownDatabases = new Set<string>();
  /** Per-database cooldown after a failed schema apply — see migration-failures.ts. */
  private readonly migrationBackoff = new MigrationBackoff();
  /**
   * Called once per tenant database, immediately after its schema is
   * created/migrated — the single moment a tenant comes into existence in
   * this deployment (there is no onboarding route: `DEFINE DATABASE` in
   * ensureSchema is the only code that creates one, and it fires on the
   * first request that enters the tenant's scope).
   *
   * A callback rather than a dependency because this is the bottom of the
   * stack: SurrealService is constructed before, and injected into, every
   * service that could care. The contract is deliberately narrow — the
   * listener is SYNCHRONOUS and must not throw or block, because it runs
   * inside the global schema-apply queue on the first request for that
   * tenant. Anything real belongs on the listener's own timer.
   */
  private readonly schemaReadyListeners = new Set<(companyId: string) => void>();
  // All schema applications (across all databases) are serialized through
  // this chain. SurrealDB raises transaction read-conflicts when multiple
  // tenants concurrently CREATE DATABASE + DEFINE on shared metadata.
  // Global schema apply queue. Migrations 0005 (DEFINE USER brain_caller
  // at NS level) and 0003/0006 (DEFINE FUNCTION fn::* at NS level)
  // operate on namespace-level metadata that races under concurrent
  // apply across fresh tenants — even with IF NOT EXISTS guards,
  // SurrealDB's metadata layer surfaces OCC conflicts faster than
  // retry can absorb them. Serializing the apply phase across all
  // tenants on the same brain instance trades cold-start latency
  // (linear in tenant count, only paid on first request per tenant)
  // for steady-state correctness.
  private schemaQueue: Promise<unknown> = Promise.resolve();
  readonly migrator: SchemaMigrator;
  // Dedicated long-lived root connection used ONLY by the migrator,
  // NOT in either pool. Without this, ensureSchema acquires a root
  // conn from the pool — and under N-way fan-out where N == poolSize
  // and every caller targets the same fresh tenant, all pool conns
  // are held by callers awaiting ensureSchema, the migrator's own
  // acquireRoot() finds the pool empty, and the system deadlocks.
  // A standalone migrator conn breaks the cycle without changing
  // any caller-facing semantics.
  private migratorConn!: Surreal;
  /**
   * Second standalone root connection, pinned to the admin database and
   * used ONLY to arbitrate the migration lease. Separate from
   * `migratorConn` because that one is `use()`d to the database being
   * migrated: sharing it would mean switching databases mid-migration
   * every time the lease is renewed.
   */
  private lockConn!: Surreal;
  private migrationLock!: SurrealMigrationLock;
  private leaseDbReady = false;
  /** Cached root credentials + URL so a connection can be fully rebuilt
   *  on failure: surrealdb-js (2.0.8) can hold a half-open socket that still
   *  reports connected (gh#618) or invalidate a signin()-established session
   *  on its own timer, and in both cases the only reliable repair is a fresh
   *  connection (`ensureSession`). History and measurements:
   *  docs/audits/runtime-auth-embedding-2026-09-08.md. */
  private rootCreds!: { namespace?: string; username: string; password: string };
  /** SURREALDB_AUTH_LEVEL=namespace (see surreal-auth-level.ts). */
  private namespaceAuth = false;
  private surrealUrl!: string;
  /** #916: which tenants this deployment's region serves (src/db/residency.ts). */
  readonly residency: ResidencyDirectory = new ResidencyDirectory(
    (fn) => this.withAdminDb(fn),
    deploymentRegion(),
  );

  constructor(
    private readonly configService: ConfigService,
    @Optional() opts?: SurrealServiceOptions,
  ) {
    this.migrator = new SchemaMigrator(join(__dirname, 'migrations'));
    this.sessionReauthMarginMs = opts?.sessionReauthMarginMs ?? SESSION_REAUTH_MARGIN_MS;
    this.rootSessions = new SurrealSessionKeeper(this.sessionReauthMarginMs);
    this.scopedSessions = new SurrealSessionKeeper(this.sessionReauthMarginMs);
  }

  /**
   * Guarantee `conn` is connected and authenticated for `role` before it is
   * handed out. One discipline for both pools:
   *
   *   1. socket connected, session holds a token, token outside the re-auth
   *      margin → a `RETURN 1` probe (≈0.3 ms), which fails on a half-open
   *      socket (surrealdb-js gh#618: status stays "connected") and on an
   *      anonymous session alike;
   *   2. otherwise re-sign (≈16 ms, the server-side password KDF) — this is
   *      also what heals a session the driver already invalidated;
   *   3. if either fails, build a replacement connection FIRST and close the
   *      old one only once the replacement signed in, swapping the pool slot.
   *      If the replacement cannot sign in either, throw with the original
   *      still open — root callers propagate, `acquireScoped` fails closed.
   *
   * The root pool used to re-sign unconditionally on every acquire (which is
   * why writes never showed the expiry bug, at the KDF's cost on every
   * query); the scoped pool skipped the liveness probe. Returns the
   * connection to use — callers MUST use the returned reference.
   *
   * #1001: step 1's probe is skipped when the connection's last observed
   * round trip succeeded under `PROBE_FRESH_MS` ago (pooled-conn-state.ts).
   * Only round trips this service made count (probe, signin, USE, LET) —
   * not a callback returning normally, which may have swallowed a DB error.
   * A signin or any failure forgets the connection's whole state. Readiness
   * passes `forceProbe`: its whole point is the authorization-gated call.
   */
  private async ensureSession(
    conn: Surreal,
    role: PoolRole,
    opts?: { forceProbe?: boolean },
  ): Promise<Surreal> {
    const keeper = role === 'root' ? this.rootSessions : this.scopedSessions;
    const state = connState(conn);
    try {
      if (conn.isConnected && conn.accessToken && !keeper.needsSignin(conn)) {
        if (opts?.forceProbe || !state.probeIsFresh()) {
          await withTimeout(conn.query('RETURN 1'), SESSION_PROBE_TIMEOUT_MS, `${role} probe`);
          state.markOk();
        }
      } else {
        state.invalidate();
        await this.signin(conn, role);
        state.markOk();
      }
      return conn;
    } catch (e) {
      state.invalidate();
      this.logger.warn(
        `${role} session check failed (${(e as Error).message?.slice(0, 120)}) — rebuilding conn`,
      );
    }
    const fresh = new Surreal();
    try {
      await withTimeout(fresh.connect(this.surrealUrl), 5000, 'connect');
      await this.signin(fresh, role);
      connState(fresh).markOk();
    } catch (rebuildErr) {
      await withTimeout(fresh.close(), 1000, 'close').catch(() => undefined);
      throw rebuildErr;
    }
    keeper.forget(conn);
    await withTimeout(conn.close(), 1000, 'close').catch(() => undefined);
    // Swap the slot in `all` so process shutdown closes the replacement.
    const oldIdx = this.all.indexOf(conn);
    if (oldIdx >= 0) this.all[oldIdx] = fresh;
    else this.all.push(fresh);
    if (role === 'scoped') {
      this.scopedAll.delete(conn);
      this.scopedAll.add(fresh);
    }
    return fresh;
  }

  /** Sign `conn` in for `role` and record the access token's expiry. */
  /** Root only: a namespace-level user cannot define one (it already exists). */
  private async defineNamespace(conn: Surreal): Promise<void> {
    if (this.namespaceAuth) return;
    await conn.query(`DEFINE NAMESPACE IF NOT EXISTS \`${this.namespace}\``);
  }

  private async signin(conn: Surreal, role: PoolRole): Promise<void> {
    const creds = role === 'root' ? this.rootCreds : this.scopedCreds;
    if (!creds) throw new Error(`${role} credentials not configured`);
    const tokens = await withTimeout(conn.signin(creds), 3000, `${role} signin`);
    (role === 'root' ? this.rootSessions : this.scopedSessions).record(conn, tokens?.access);
  }

  async onModuleInit() {
    const url = this.configService.getOrThrow<string>('SURREALDB_URL');
    const username = this.configService.getOrThrow<string>('SURREALDB_USERNAME');
    const password = this.configService.getOrThrow<string>('SURREALDB_PASSWORD');
    this.namespace = this.configService.get<string>('SURREALDB_NAMESPACE', 'brain');
    this.poolSize = parseInt(this.configService.get<string>('SURREALDB_POOL_SIZE', '8'), 10);
    this.scopedPoolSize = parseInt(
      this.configService.get<string>('SURREALDB_SCOPED_POOL_SIZE', '8'),
      10,
    );
    this.acquireTimeoutMs = parseInt(
      this.configService.get<string>('SURREALDB_ACQUIRE_TIMEOUT_MS', '10000'),
      10,
    );
    if (!Number.isFinite(this.poolSize) || this.poolSize < 1) {
      throw new Error('SURREALDB_POOL_SIZE must be a positive integer');
    }
    if (!Number.isFinite(this.scopedPoolSize) || this.scopedPoolSize < 1) {
      throw new Error('SURREALDB_SCOPED_POOL_SIZE must be a positive integer');
    }
    if (!Number.isFinite(this.acquireTimeoutMs) || this.acquireTimeoutMs < 100) {
      throw new Error('SURREALDB_ACQUIRE_TIMEOUT_MS must be >= 100ms');
    }

    // Cache for re-signin / rebuild on ws drops (see ensureSession).
    // SURREALDB_AUTH_LEVEL=namespace: the privileged connection is a
    // namespace OWNER (DEFINE USER … ON NAMESPACE), not a root user — the
    // shared server's other applications keep their own users, and a
    // leaked brain credential opens only brain's namespace. Such a user
    // cannot DEFINE NAMESPACE, so the namespace must already exist (the
    // operator creates it with the user); everything else brain does —
    // DEFINE DATABASE per tenant, the namespace-scoped brain_caller user
    // (0005), migrations — is within a namespace owner's rights.
    this.namespaceAuth = surrealAuthLevel(this.configService) === 'namespace';
    this.rootCreds = this.namespaceAuth
      ? { namespace: this.namespace, username, password }
      : { username, password };
    this.surrealUrl = url;

    // Dedicated migrator connection — root-signed, NOT in any pool.
    // ensureSchema runs against this conn so callers holding pool conns
    // in withCompany/withScopedCompany never block on migration acquiring
    // a fresh root conn from a saturated pool.
    this.migratorConn = new Surreal();
    await this.migratorConn.connect(url);
    await this.signin(this.migratorConn, 'root');
    this.all.push(this.migratorConn);

    // Lease connection + the lock that guards every migration run.
    this.lockConn = new Surreal();
    await this.lockConn.connect(url);
    await this.signin(this.lockConn, 'root');
    this.all.push(this.lockConn);
    this.migrationLock = new SurrealMigrationLock((fn) => this.withLeaseDb(fn));

    // Root pool — admin signin.
    for (let i = 0; i < this.poolSize; i++) {
      const conn = new Surreal();
      await conn.connect(url);
      await this.signin(conn, 'root');
      this.all.push(conn);
      this.rootIdle.push(conn);
    }

    // Scoped pool — sign in as `brain_caller` (defined in migration 0005).
    // Disabled cleanly when the user/password aren't set: reads then run on
    // the root pool (same effective app-layer barrier — see the class note).
    const scopedUser = this.configService.get<string>('SURREALDB_SCOPED_USER');
    const scopedPass = this.configService.get<string>('SURREALDB_SCOPED_PASS');
    if (scopedUser && scopedPass) {
      this.scopedEnabled = true;
      this.scopedCreds = {
        username: scopedUser,
        password: scopedPass,
        namespace: this.namespace,
      };
      for (let i = 0; i < this.scopedPoolSize; i++) {
        const conn = new Surreal();
        await conn.connect(url);
        try {
          await this.signin(conn, 'scoped');
        } catch (e) {
          // First boot: `brain_caller` does not exist until migration 0005
          // lands (the tenant-registry refresh runs it right after boot).
          // Leave the connection unauthenticated — the keeper holds no
          // record for it, so the next acquire re-signs, and fails closed
          // if that still does not work. It is never signed in as root.
          this.logger.warn(
            `Scoped signin failed (${(e as Error).message}) — ` +
              `the connection will re-sign on its first acquire`,
          );
        }
        this.all.push(conn);
        this.scopedAll.add(conn);
        this.scopedIdle.push(conn);
      }
    }

    this.logger.log(
      `Connected to SurrealDB at ${url}, root_pool=${this.poolSize}, ` +
        `scoped_pool=${this.scopedEnabled ? this.scopedPoolSize : 'off'}, ` +
        `namespace=${this.namespace}`,
    );
  }

  // Close the pool in onApplicationShutdown (the LAST lifecycle phase), not
  // onModuleDestroy (the FIRST). Consumers that release DB-backed state on
  // shutdown — the worker loop's lease release (beforeApplicationShutdown),
  // any onModuleDestroy DB touch — must find the pool still open. Closing here
  // guarantees the pool outlives every earlier-phase shutdown hook.
  async onApplicationShutdown() {
    await Promise.all(
      this.all.map((c) =>
        c.close().catch((e: unknown) => {
          this.logger.warn(`Error closing Surreal connection: ${(e as Error).message}`);
        }),
      ),
    );
  }

  async ping(): Promise<boolean> {
    if (this.all.length === 0) return false;
    try {
      await withTimeout(this.all[0]!.version(), 3000, 'version');
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Readiness probe for the CALLER-FACING read path: takes a scoped
   * connection and runs the same authorization-gated check a request runs
   * (`ensureSession`). `ping()` cannot see an anonymous session — `version()`
   * is answered for one too — which is how /ready stayed green through the
   * 2026-09-08 outage.
   *
   * A BUSY pool is deliberately NOT a readiness failure: saturation is
   * already visible as acquire-timeout 5xx, and answering "not ready" for
   * it would pull pods out of rotation when the rest are most loaded. The
   * question here is "can the read path authorize", not "is it idle".
   * Returns true when the scoped pool is disabled (`ping()` covers root).
   */
  /**
   * Whether the caller-facing read path runs on the scoped (`brain_caller`)
   * pool at all. False = SURREALDB_SCOPED_USER/PASS unset, reads route to
   * root and `pingScoped()` answers true vacuously — the health surfaces
   * show that as "disabled" rather than as a healthy fence.
   */
  scopedPoolEnabled(): boolean {
    return this.scopedEnabled;
  }

  async pingScoped(): Promise<boolean> {
    if (!this.scopedEnabled) return true;
    // Time only the queue, not authentication. An available slot whose
    // signin takes >2s is an auth probe in progress, not a saturated pool.
    const acquiring = this.acquireWithTimeout(this.scopedIdle, this.scopedWaiters, 'scoped');
    let conn: Surreal | undefined;
    let timer: NodeJS.Timeout | undefined;
    try {
      conn = await Promise.race([
        acquiring,
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), SCOPED_PROBE_ACQUIRE_MS);
        }),
      ]);
    } catch {
      // Pool acquisition itself failed.
      return false;
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (!conn) {
      // Still queued. Hand the connection straight back whenever it lands,
      // so an abandoned probe never leaks a pool slot.
      void acquiring.then((c) => this.releaseScoped(c)).catch(() => undefined);
      return true;
    }
    try {
      // ensureSession already ran the authorization-gated probe (or a fresh
      // signin) on this connection — that IS the readiness check.
      conn = await this.ensureSession(conn, 'scoped', { forceProbe: true });
      return true;
    } catch {
      return false;
    } finally {
      this.releaseScoped(conn);
    }
  }

  /**
   * Run a callback inside a per-tenant database scope on a pool-acquired
   * ROOT connection. Schema is applied lazily on first use of a database.
   * The connection is exclusive to this callback for its lifetime.
   *
   * Use this for admin paths: schema apply, GDPR forget, drop database,
   * compaction, ops scripts. Caller-facing paths use `withScopedCompany`
   * (the application-layer filter is the effective PII/row barrier — the
   * DB-level PERMISSIONS fence does NOT fire for the system `brain_caller`
   * user today; see withScopedCompany and docs/abac.md).
   */
  async withCompany<T>(companyId: string, fn: (db: Surreal) => Promise<T>): Promise<T> {
    if (!/^[a-zA-Z0-9_-]+$/.test(companyId)) {
      throw new Error(`Invalid companyId: ${companyId}`);
    }
    // #916: a tenant of another region is never created or opened here.
    await this.residency.assert(companyId);
    const database = `co_${companyId}`;
    // Schema FIRST, then the pool. Provisioning runs on the dedicated
    // migrator and lease connections and can wait — on this pod's schema
    // queue, and on another replica finishing the same database — so
    // holding a pool slot across it starves every other request here for
    // as long as the wait lasts, which is how one cold tenant used to
    // exhaust the pool for the whole process.
    await this.ensureSchema(database);
    // One connection per (tenant, role) for the whole request — nested and
    // concurrent scopes share it (tenant-lease.ts). The work inside runs for
    // this tenant (tenant-context.ts): a model call it makes is charged to it.
    return withTenantLease(
      { role: 'root', companyId },
      () => this.openRoot(database),
      (conn) => runWithTenant(companyId, () => fn(conn)),
    );
  }

  /**
   * Acquire a root connection ready for `database`. On failure the slot goes
   * straight back with its remembered state forgotten.
   */
  private async openRoot(database: string, bindings?: ScopedBindings): Promise<OpenedConn> {
    let conn = await this.acquireRoot();
    try {
      // ensureSession may hand back a rebuilt connection — always use the
      // returned reference.
      conn = await this.ensureSession(conn, 'root');
      await this.selectDatabase(conn, database);
      if (bindings) await this.bindCaller(conn, bindings);
    } catch (e) {
      connState(conn).invalidate();
      this.releaseRoot(conn);
      throw e;
    }
    const live = conn;
    return { conn: live, release: () => this.releaseRoot(live) };
  }

  /** Same as openRoot on the scoped pool; acquireScoped already fails closed. */
  private async openScoped(database: string, bindings: ScopedBindings): Promise<OpenedConn> {
    const conn = await this.acquireScoped();
    try {
      await this.selectDatabase(conn, database);
      await this.bindCaller(conn, bindings);
    } catch (e) {
      connState(conn).invalidate();
      this.releaseScoped(conn);
      throw e;
    }
    return { conn, release: () => this.releaseScoped(conn) };
  }

  /**
   * Run a callback inside the system database — the home for global,
   * tenant-agnostic state: `leader_lease` (cron leader election),
   * `job_run` rows for cross-tenant jobs, future operator-action
   * audit-of-audit etc.
   *
   * Same root pool + ensureSchema as withCompany, but with the fixed
   * database name `system` (no `co_` prefix) so it's clearly distinct
   * from tenant data. Migrations 0028+ that DEFINE these tables apply
   * to every database including this one — the tenant-side copies sit
   * unused, the system-side copy is the active one. Cheap, idempotent,
   * avoids a parallel migrator just for two tables.
   */
  async withAdminDb<T>(fn: (db: Surreal) => Promise<T>): Promise<T> {
    const database = ADMIN_DATABASE;
    await this.ensureSchema(database); // before the pool — see withCompany
    let conn = await this.acquireRoot();
    try {
      conn = await this.ensureSession(conn, 'root');
      await this.selectDatabase(conn, database);
      return await fn(conn);
    } catch (e) {
      connState(conn).invalidate();
      throw e;
    } finally {
      this.releaseRoot(conn);
    }
  }

  /**
   * Run a callback inside a per-tenant DB scope on a SCOPED connection
   * (`brain_caller`, EDITOR role, not root).
   *
   * R4 audit — do not claim a barrier that does not exist: SurrealDB skips
   * table/field PERMISSIONS for system users, and `LET` session variables
   * do not persist across query() calls, so the DB-level fence is INERT on
   * this connection. The effective PII/row barrier is the application-layer
   * filter (policy/row-filter.ts, entity-read.helpers). The scoped identity
   * and the `$caller_scopes` / `$caller_policy_deny` binding are kept so a
   * real fence can be switched on with Record Access; the 0057 canary
   * (test/abac-db-fence.e2e-spec.ts) fails loudly if PERMISSIONS ever start
   * firing. See docs/abac.md § DB-level fence status.
   *
   * With the scoped pool disabled this runs on the root pool — identical
   * effective enforcement.
   */
  async withScopedCompany<T>(
    companyId: string,
    scopes: readonly string[],
    fn: (db: Surreal) => Promise<T>,
  ): Promise<T> {
    // ABAC DB fence (migration 0057, flag default off): compile the
    // request's pushdown-safe deny rules off the AsyncLocalStorage policy
    // context and bind them for the knowledge_fact field PERMISSIONS. NOTE
    // (R4 audit): this fence is INERT today (PERMISSIONS are skipped for the
    // system brain_caller user — see the withScopedCompany docstring); the
    // app-layer row filter is the effective gate. The binding is kept armed
    // for the future Record Access track.
    const policyDeny = envFlagNotDisabled(process.env.ABAC_DB_FENCE_ENABLED)
      ? compileDenyPushdown(getPolicyContext())
      : [];
    if (!/^[a-zA-Z0-9_-]+$/.test(companyId)) {
      throw new Error(`Invalid companyId: ${companyId}`);
    }
    await this.residency.assert(companyId);
    const database = `co_${companyId}`;
    // Before the pool, for the reason spelled out in withCompany: schema
    // apply never runs on the caller's connection anyway, and a pool slot
    // held across it blocks every other read.
    await this.ensureSchema(database);
    const bindings: ScopedBindings = { scopes, policyDeny };
    // The bindings are part of the lease key: two credentials in one request
    // never share a connection, so neither runs under the other's binding.
    // With the scoped pool disabled this runs on the root pool, still bound
    // (identical effective enforcement: root bypasses PERMISSIONS, the
    // app-layer filter is the gate either way).
    return withTenantLease(
      { role: this.scopedEnabled ? 'scoped' : 'root', companyId, bindings },
      () =>
        this.scopedEnabled
          ? this.openScoped(database, bindings)
          : this.openRoot(database, bindings),
      (conn) => runWithTenant(companyId, () => fn(conn)),
    );
  }

  /**
   * Hard-delete a tenant's entire database. Used by tenant offboarding
   * and per-entity cascade-forget.
   */
  async dropCompanyDatabase(companyId: string): Promise<void> {
    if (!/^[a-zA-Z0-9_-]+$/.test(companyId)) {
      throw new Error(`Invalid companyId: ${companyId}`);
    }
    const database = `co_${companyId}`;
    let conn = await this.acquireRoot();
    try {
      conn = await this.ensureSession(conn, 'root');
      await this.selectDatabase(conn, database);
      await conn.query(`REMOVE DATABASE ${database};`);
      this.knownDatabases.delete(database);
      this.migrationBackoff.forget(database);
      this.logger.warn(`Dropped database ${this.namespace}/${database}`);
    } catch (e) {
      connState(conn).invalidate();
      throw e;
    } finally {
      // The selected database no longer exists.
      connState(conn).forgetSelection();
      this.releaseRoot(conn);
    }
  }

  /**
   * Point `conn` at `ns/database`, skipping the `USE` round trip when the
   * connection already has exactly that selected (#1001, pooled-conn-state.ts).
   * The selection is forgotten BEFORE the call, so a `use()` that fails
   * half-way can never leave a stale "already selected" behind.
   */
  private async selectDatabase(conn: Surreal, database: string): Promise<void> {
    const state = connState(conn);
    if (state.isSelected(conn, this.namespace, database)) return;
    state.forgetSelection();
    await conn.use({ namespace: this.namespace, database });
    state.recordSelected(this.namespace, database);
    state.markOk();
  }

  /**
   * Bind the caller's scopes + policy-deny on a scoped connection. Skipped
   * only when the connection holds these exact values (full structural
   * compare — never a hash or a reference, so two callers cannot alias).
   * Any other value re-binds BOTH variables ($caller_policy_deny is always
   * bound, [] when the fence is off or no rules push down), and any error on
   * the connection forgets the record, so the next caller re-binds too.
   */
  private async bindCaller(conn: Surreal, bindings: ScopedBindings): Promise<void> {
    const state = connState(conn);
    if (state.holdsBindings(bindings)) return;
    state.forgetBindings();
    await conn.query(`LET $caller_scopes = $scopes; LET $caller_policy_deny = $policyDeny`, {
      scopes: [...bindings.scopes],
      policyDeny: bindings.policyDeny,
    });
    state.recordBindings(bindings);
    state.markOk();
  }

  /** Test-only: stats for monitoring tests / debugging. */
  poolStats(): {
    size: number;
    idle: number;
    waiters: number;
    scopedIdle: number;
    scopedWaiters: number;
  } {
    return {
      size: this.poolSize,
      idle: this.rootIdle.length,
      waiters: this.rootWaiters.length,
      scopedIdle: this.scopedIdle.length,
      scopedWaiters: this.scopedWaiters.length,
    };
  }

  private acquireRoot(): Promise<Surreal> {
    return this.acquireWithTimeout(this.rootIdle, this.rootWaiters, 'root');
  }

  private releaseRoot(conn: Surreal): void {
    const next = this.rootWaiters.shift();
    if (next) {
      next(conn);
    } else {
      this.rootIdle.push(conn);
    }
  }

  private async acquireScoped(): Promise<Surreal> {
    const conn = await this.acquireWithTimeout(this.scopedIdle, this.scopedWaiters, 'scoped');
    try {
      return await this.ensureSession(conn, 'scoped');
    } catch (e) {
      // Fail CLOSED. A deployment that configured the scoped pool asked for
      // the narrower identity; serving the request root-authorized would
      // widen privilege exactly when the caller believes it narrowed. The
      // (still open) connection goes back for the next acquire's retry; a
      // 503 tells balancers and retrying clients this is availability, not
      // a bug.
      this.releaseScoped(conn);
      throw new ServiceUnavailableException(
        `scoped DB signin unavailable — failing closed rather than ` +
          `serving the request root-authorized: ${(e as Error).message}`,
      );
    }
  }

  private releaseScoped(conn: Surreal): void {
    const next = this.scopedWaiters.shift();
    if (next) {
      next(conn);
    } else {
      this.scopedIdle.push(conn);
    }
  }

  /**
   * Pool acquire with a hard timeout. Before this guard a waiter
   * could sit FOREVER if every connection leaked (any code path that
   * acquired but never released). Now the request fails fast with a
   * 503-equivalent — operator sees the symptom in /admin/now (slow
   * requests) and /admin/throttler (5xx rate) instead of a silent
   * hang.
   *
   * Default 10s — chosen to be longer than any legitimate query, but
   * short enough that a single stuck request doesn't drag the rest
   * of the tenant. Configurable via SURREALDB_ACQUIRE_TIMEOUT_MS.
   */
  private acquireWithTimeout(
    idle: Surreal[],
    waiters: Array<(c: Surreal) => void>,
    label: 'root' | 'scoped',
  ): Promise<Surreal> {
    const free = idle.shift();
    if (free) return Promise.resolve(free);
    return new Promise<Surreal>((resolve, reject) => {
      const ms = this.acquireTimeoutMs;
      const enqueued: (c: Surreal) => void = (c) => {
        clearTimeout(t);
        resolve(c);
      };
      const t = setTimeout(() => {
        const i = waiters.indexOf(enqueued);
        if (i >= 0) waiters.splice(i, 1);
        reject(
          new Error(
            `Surreal ${label} pool acquire timed out after ${ms}ms (pool=${this.poolSize}, waiters=${waiters.length}). Likely a connection leak — check long-running requests in /admin/now.`,
          ),
        );
      }, ms);
      waiters.push(enqueued);
    });
  }

  /**
   * Run `fn` on the lease connection, pointed at the admin database.
   *
   * Chicken-and-egg: the lease table lives in the admin database, which
   * is itself migrated, so this path may NOT call ensureSchema — it
   * provisions namespace + admin database idempotently and leaves the
   * table DDL to the lock (see SurrealMigrationLock.ensureTable).
   */
  private async withLeaseDb<T>(fn: (db: Surreal) => Promise<T>): Promise<T> {
    this.lockConn = await this.ensureSession(this.lockConn, 'root');
    if (!this.leaseDbReady) {
      await this.defineNamespace(this.lockConn);
      await this.lockConn.use({ namespace: this.namespace });
      await this.lockConn.query(`DEFINE DATABASE IF NOT EXISTS \`${ADMIN_DATABASE}\``);
      this.leaseDbReady = true;
    }
    await this.lockConn.use({ namespace: this.namespace, database: ADMIN_DATABASE });
    return fn(this.lockConn);
  }

  /**
   * Apply migrations to the target database. ALWAYS runs on the dedicated
   * migrator connection — migration 0005 (DEFINE USER brain_caller)
   * requires OWNER role and would otherwise fail when reached via the
   * scoped pool, and a pool connection held across a schema apply starves
   * every concurrent request. Callers therefore await this BEFORE they
   * acquire a connection of their own; it takes none from either pool.
   */
  private async ensureSchema(database: string): Promise<void> {
    if (this.knownDatabases.has(database)) return;
    // A database whose last apply failed answers 503 at once until its
    // cooldown ends, instead of re-running the failing file on every
    // request inside the global queue (migration-failures.ts).
    this.migrationBackoff.assertNotCoolingDown(database);
    const next = this.schemaQueue.then(async () => {
      if (this.knownDatabases.has(database)) return;
      // Requests queued behind the one that failed see its cooldown here.
      this.migrationBackoff.assertNotCoolingDown(database);
      const result = await this.applySchemaOrBackOff(database);
      this.knownDatabases.add(database);
      await this.afterSchemaApplied(database, result);
      this.notifySchemaReady(database);
    });
    this.schemaQueue = next.catch(() => undefined);
    await next;
  }

  /**
   * Provision + migrate one database. A failure opens (or extends) that
   * database's cooldown, counts toward `brain_migration_failures_total`,
   * and surfaces as a 503 without tenant data; the cause is logged by
   * migration id and database name only — never row content.
   */
  private async applySchemaOrBackOff(database: string): Promise<MigrationResult> {
    try {
      const result = await this.applySchema(database);
      this.migrationBackoff.recordSuccess(database);
      clearMigrationBlocked(database);
      return result;
    } catch (err) {
      // The blocked ledger (MigrationBlocked alert) names the file; the
      // backoff keeps the failing tenant from re-running it per request.
      if (err instanceof MigrationApplyError) recordMigrationBlocked(database, err.migrationId);
      const waitMs = this.migrationBackoff.recordFailure(database, err);
      this.logger.error(
        `Schema apply failed for ${this.namespace}/${database}; next attempt in ` +
          `${Math.round(waitMs / 1000)}s: ${(err as Error).message}`,
      );
      throw new ServiceUnavailableException(
        `Workspace schema migration is failing; retrying in ${Math.round(waitMs / 1000)}s`,
      );
    }
  }

  private async applySchema(database: string): Promise<MigrationResult> {
    // Use the dedicated migrator conn rather than acquiring from
    // the pool. Avoids the deadlock where every pool conn is
    // currently held in withCompany awaiting THIS migration to
    // finish. ensureSession may return a rebuilt conn — track
    // the swap so future migrations use the live reference.
    this.migratorConn = await this.ensureSession(this.migratorConn, 'root');
    // SurrealDB 3.x no longer auto-creates a namespace/database on first
    // DEFINE — `use()` + DDL against a non-existent NS/DB errors ("The
    // namespace 'brain' does not exist"). 2.x created them implicitly.
    // Provision both explicitly, idempotently, at root before selecting
    // the tenant DB. DEFINE NAMESPACE is a root op (no NS selected);
    // DEFINE DATABASE needs the NS selected. Identifiers can't be
    // parameterized, so we backtick-quote — companyId is already
    // validated `^[a-zA-Z0-9_-]+$` in withCompany, and `database` is
    // `co_<companyId>` / `system`.
    await this.defineNamespace(this.migratorConn);
    await this.migratorConn.use({ namespace: this.namespace });
    await this.migratorConn.query(`DEFINE DATABASE IF NOT EXISTS \`${database}\``);
    await this.migratorConn.use({ namespace: this.namespace, database });
    // The in-process queue above orders appliers inside THIS pod only.
    // Across replicas the arbiter is the lease, keyed per target
    // database so tenants still migrate in parallel; a replica that
    // loses the race waits for the holder rather than racing it, and
    // `knownDatabases` is only marked once the manifest really landed.
    return this.migrator.migrate(this.migratorConn, {
      lock: this.migrationLock,
      lockName: migrationLeaseName(this.namespace, database),
      target: `${this.namespace}/${database}`,
    });
  }

  private async afterSchemaApplied(database: string, result: MigrationResult): Promise<void> {
    if (result.applied.length > 0) {
      this.logger.log(
        `Migrated ${this.namespace}/${database}: applied [${result.applied.join(', ')}], ` +
          `already-applied [${result.alreadyApplied.join(', ') || '-'}]`,
      );
      if (this.scopedEnabled && result.applied.includes('0005')) {
        // Migration 0005 hardcodes a placeholder password
        // ('brain-caller-password-must-be-overridden-via-env'). Brain
        // owns the real password via SURREALDB_SCOPED_PASS — overwrite
        // the user immediately after the migration lands so the scoped
        // pool can sign in with the operator's secret. Idempotent
        // (DEFINE USER OVERWRITE replaces in place).
        await this.overwriteScopedUserPassword();
        await this.resignScopedConns();
      }
    } else if (
      this.scopedEnabled &&
      result.alreadyApplied.includes('0005') &&
      !this.scopedPasswordSynced
    ) {
      // Existing tenant DBs (0005 already applied) on a brain process
      // that just rotated its SURREALDB_SCOPED_PASS — the migration
      // won't re-run, but the secret may have changed since the user
      // was created. Re-overwrite once per process boot to keep
      // declared password in sync with what the scoped pool will
      // sign in as. Cheap idempotent NS-level DDL.
      await this.overwriteScopedUserPassword();
      await this.resignScopedConns();
      this.scopedPasswordSynced = true;
    } else {
      this.logger.log(
        `Schema up-to-date for ${this.namespace}/${database} ` +
          `(${result.alreadyApplied.length} migration(s) applied)`,
      );
    }
  }

  /**
   * Applied migration ids of a tenant, read straight from its
   * `schema_migrations` ledger WITHOUT migrating it first — the admin
   * migrations view must report what a tenant actually has, so "pending"
   * and a failing tenant are visible rather than papered over by the read
   * itself. Root pool, read-only; a database or ledger that does not exist
   * yet reads as nothing applied.
   */
  async readMigrationLedger(companyId: string): Promise<string[]> {
    if (!/^[a-zA-Z0-9_-]+$/.test(companyId)) {
      throw new Error(`Invalid companyId: ${companyId}`);
    }
    await this.residency.assert(companyId);
    let conn = await this.acquireRoot();
    try {
      conn = await this.ensureSession(conn, 'root');
      return await readMigrationLedgerIds(conn, this.namespace, `co_${companyId}`);
    } catch (e) {
      connState(conn).invalidate();
      throw e;
    } finally {
      // The ledger read switches NS/DB itself, outside selectDatabase.
      connState(conn).forgetSelection();
      this.releaseRoot(conn);
    }
  }

  /**
   * Register a tenant-schema-ready listener. Listeners are SYNCHRONOUS and
   * must not throw or block: they run inside the global schema-apply queue
   * on the first request for that tenant, so anything real belongs on the
   * listener's own timer. Several may register (a Set, not a slot) — the
   * contract is the same for one listener as for five.
   *
   * A LATE listener is replayed every tenant whose schema is already
   * ready. Registration happens in the listeners' `onModuleInit`, and Nest
   * runs those in module order — while a tenant's schema can be applied
   * earlier in that same bootstrap (a boot-time pass that touches the
   * roster's tenants). Without the replay that tenant's one notification
   * fired into an empty set and never came again in this process: measured
   * on a fresh `bge-m3` stand, `co_<tenant>` was migrated during bootstrap
   * with ZERO listeners, so the HNSW provisioner never saw it, no index was
   * defined, and every KNN query served unranked null-distance rows until a
   * human called the admin route or the 05:10 sweep ran. "Ready before you
   * subscribed" is still ready; every listener here is allocation-only and
   * de-duplicates by tenant, so the replay is the call it would have got.
   */
  onTenantSchemaReady(listener: (companyId: string) => void): void {
    this.schemaReadyListeners.add(listener);
    for (const database of this.knownDatabases) this.fireSchemaReady(listener, database);
  }

  /**
   * Fire every listener for a TENANT database only — `system` is the
   * platform's own DB and has no companyId.
   */
  private notifySchemaReady(database: string): void {
    for (const listener of this.schemaReadyListeners) this.fireSchemaReady(listener, database);
  }

  /**
   * One listener, one database. Never throws: a listener fault must not
   * fail the request that happened to be first through the door, and must
   * not poison the schema queue for every other tenant behind it.
   */
  private fireSchemaReady(listener: (companyId: string) => void, database: string): void {
    if (!database.startsWith('co_')) return;
    try {
      listener(database.slice('co_'.length));
    } catch (e) {
      this.logger.warn(`tenant schema-ready listener threw: ${(e as Error).message}`);
    }
  }

  /**
   * Replace the brain_caller user's password with the operator's
   * SURREALDB_SCOPED_PASS. Migration 0005 ships a hardcoded placeholder
   * (it has to — DDL does not bind to runtime variables); brain
   * overwrites here. NS-level user definition reuses the migrator
   * connection's namespace context.
   */
  private async overwriteScopedUserPassword(): Promise<void> {
    const scopedUser = this.configService.get<string>('SURREALDB_SCOPED_USER');
    const scopedPass = this.configService.get<string>('SURREALDB_SCOPED_PASS');
    if (!scopedUser || !scopedPass) return;
    // Validate user identifier — SurrealDB DDL doesn't bind identifiers,
    // and we splice this into the query directly. Defend against anything
    // that isn't a plain ASCII identifier.
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(scopedUser)) {
      this.logger.error(
        `Refusing to overwrite scoped user with non-identifier name: '${scopedUser}'`,
      );
      return;
    }
    // SurrealDB 3.x requires DEFINE USER … PASSWORD to be a string LITERAL
    // (a "strand"), not a bound parameter — `PASSWORD $pass` raises
    // "Unexpected token `a parameter`, expected a strand". Splice the secret
    // as an escaped single-quoted literal. scopedPass is an operator-supplied
    // env secret; escape backslashes then single quotes so it can't break out
    // of the literal or malform the DDL.
    const escapedPass = scopedPass.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    try {
      await this.migratorConn.query(
        `DEFINE USER OVERWRITE ${scopedUser} ON NAMESPACE PASSWORD '${escapedPass}' ` +
          `ROLES EDITOR${this.scopedTokenDurationClause()}`,
      );
      this.logger.log(`Reset password for scoped user '${scopedUser}'`);
    } catch (err) {
      // Non-fatal — scoped pool will degrade to root signin (still
      // app-layer policy), but DB-level fence won't enforce.
      this.logger.warn(
        `Failed to overwrite scoped user password: ${(err as Error).message}. ` +
          `Scoped pool will fall back to root.`,
      );
    }
  }

  /**
   * Optional `DURATION FOR TOKEN …` clause for the scoped user, from
   * SURREALDB_SCOPED_TOKEN_DURATION. Empty by default, which leaves
   * SurrealDB's own default (1h) in place.
   *
   * This exists because brain OVERWRITEs `brain_caller` on every boot, so
   * a duration an operator sets by hand is silently discarded on the next
   * deploy — the knob makes the token lifetime brain's declared property
   * rather than an invisible server default. It is NOT the fix for session
   * expiry (a longer token only moves the cliff; the pool re-signs before
   * either lapses — see ensureSession), but it makes the lifetime
   * explicit and lets the expiry path be tested in seconds instead of an
   * hour.
   *
   * Durations cannot be bound as parameters, so the value is spliced —
   * hence the strict shape check. Anything else is refused, loudly.
   */
  private scopedTokenDurationClause(): string {
    const decision = scopedTokenDurationDecision(
      this.configService.get<string>('SURREALDB_SCOPED_TOKEN_DURATION'),
      this.sessionReauthMarginMs,
    );
    if (decision.problem) this.logger.error(decision.problem);
    return decision.clause;
  }

  /**
   * Re-sign the idle scoped connections after migration 0005 lands or the
   * scoped password was rotated. In-flight connections re-sign on their
   * next acquire (the keeper record is dropped here so they must).
   */
  private async resignScopedConns(): Promise<void> {
    if (!this.scopedCreds) return;
    for (const conn of this.scopedAll) {
      if (!this.scopedIdle.includes(conn)) {
        this.scopedSessions.forget(conn);
        continue;
      }
      try {
        await this.signin(conn, 'scoped');
      } catch (e) {
        this.scopedSessions.forget(conn);
        this.logger.warn(`Re-signin to scoped failed for an idle conn: ${(e as Error).message}`);
      }
    }
  }
}

/**
 * SDK-version-stable helpers for SurrealDB record CRUD. The 2.x JS SDK
 * replaced the simple `db.create('table', payload)` / `db.merge(id, patch)`
 * shape with a chained-promise builder; tying every call site to that
 * shape would couple business code to driver internals. These helpers
 * wrap the underlying primitives via `db.query()` so we keep one
 * uniform query form everywhere.
 */
export async function dbCreate<T extends Record<string, unknown>>(
  db: Surreal,
  table: string,
  data: Record<string, unknown>,
): Promise<T> {
  const [rows] = await db.query<[T[]]>(`CREATE type::table($t) CONTENT $d RETURN AFTER`, {
    t: table,
    d: data,
  });
  const arr = (rows as T[]) ?? [];
  // A CREATE that returns no row means the write didn't land. Returning
  // arr[0] would hand back `undefined` typed as T and corrupt every caller
  // downstream — fail loud instead.
  if (arr.length === 0) {
    throw new Error(`dbCreate(${table}) returned no row`);
  }
  return arr[0]!; // length > 0 guaranteed by the guard above
}

export async function dbMerge<T extends Record<string, unknown>>(
  db: Surreal,
  recordId: string,
  patch: Record<string, unknown>,
): Promise<T> {
  const [rows] = await db.query<[T[]]>(`UPDATE type::record($t, $i) MERGE $p RETURN AFTER`, {
    t: tableOf(recordId),
    i: idOf(recordId),
    p: patch,
  });
  const arr = (rows as T[]) ?? [];
  // An UPDATE...MERGE that matched no record returns []. Returning arr[0]
  // would hand back `undefined` typed as T — surface the missing record.
  if (arr.length === 0) {
    throw new Error(`dbMerge(${recordId}) matched no record`);
  }
  return arr[0]!; // length > 0 guaranteed by the guard above
}

/**
 * Run a single-statement SELECT/UPDATE/DELETE and return its row array,
 * typed as `T[]`. `db.query<[T[]]>()` types the one result slot; the
 * `?? []` guards the (impossible-in-practice, but typed-as-optional) empty
 * response so callers always get an array to map/filter over.
 *
 * This is the typed replacement for the `(await db.query(sql)) as any` /
 * `(rows as any[]) ?? []` idiom that used to litter the store services.
 * Pass a row interface reflecting the columns the SELECT actually returns:
 *
 *   interface CountRow { c: number }
 *   const [{ c }] = await queryRows<CountRow>(db, 'SELECT count() AS c ...');
 *
 * For multi-statement batches (LET/RETURN, several SELECTs), call
 * `db.query<[A[], B[]]>()` directly and index the tuple — this helper is
 * for the common single-statement case.
 */
export async function queryRows<T>(
  db: Surreal,
  sql: string,
  vars?: Record<string, unknown>,
): Promise<T[]> {
  const [rows] = await db.query<[T[]]>(sql, vars);
  return (rows as T[]) ?? [];
}

/**
 * Run a single-statement query and return only its first row (or
 * `undefined` when the query matched nothing). Typed convenience over
 * `queryRows` for the `LIMIT 1` / by-id lookup shape.
 */
export async function queryFirst<T>(
  db: Surreal,
  sql: string,
  vars?: Record<string, unknown>,
): Promise<T | undefined> {
  const rows = await queryRows<T>(db, sql, vars);
  return rows[0];
}

function tableOf(rid: string): string {
  const idx = rid.indexOf(':');
  return idx === -1 ? rid : rid.slice(0, idx);
}
function idOf(rid: string): string {
  const idx = rid.indexOf(':');
  return idx === -1 ? rid : rid.slice(idx + 1);
}

// runTransaction and its builder live in run-transaction.ts so the
// migration lock, which this service constructs, can use them without an
// import cycle; they stay importable from here.
export { runTransaction } from './run-transaction';
export type { TxBuilder } from './run-transaction';

/**
 * The decision behind SURREALDB_SCOPED_TOKEN_DURATION, as a pure function so
 * it can be pinned: an unparseable literal is IGNORED (the server default,
 * 1h, stays) and reported; a literal at or under the session re-auth margin
 * is HONOURED — a token that lives shorter than the margin is always "about
 * to expire", so every scoped acquire pays the ~16 ms signin KDF, which only
 * the expiry e2e wants — and reported. `problem` is the operator-facing line.
 */
export function scopedTokenDurationDecision(
  raw: string | undefined,
  reauthMarginMs: number,
): { clause: string; problem?: string } {
  const value = raw?.trim();
  if (!value) return { clause: '' };
  const ms = surrealDurationToMs(value);
  if (ms === undefined) {
    return {
      clause: '',
      problem: `Ignoring SURREALDB_SCOPED_TOKEN_DURATION='${value}' — not a SurrealDB duration literal`,
    };
  }
  const clause = ` DURATION FOR TOKEN ${value}`;
  if (ms <= reauthMarginMs) {
    return {
      clause,
      problem:
        `SURREALDB_SCOPED_TOKEN_DURATION='${value}' is within the ${reauthMarginMs}ms ` +
        `session re-auth margin: every scoped acquire will re-sign. Intended for tests only.`,
    };
  }
  return { clause };
}

/**
 * A SurrealDB duration literal (`5s`, `1h`, `30m`…) in milliseconds, or
 * undefined when the string is not one. Sub-millisecond units round down.
 */
export function surrealDurationToMs(raw: string): number | undefined {
  const m = /^(\d+)(ns|us|ms|s|m|h|d|w|y)$/.exec(raw);
  if (!m) return undefined;
  const n = Number(m[1]);
  const unit: Record<string, number> = {
    ns: 1e-6,
    us: 1e-3,
    ms: 1,
    s: 1_000,
    m: 60_000,
    h: 3_600_000,
    d: 86_400_000,
    w: 604_800_000,
    y: 31_536_000_000,
  };
  return Math.floor(n * unit[m[2]!]!);
}

/**
 * Race a promise against a timer; reject if the timer wins. Used to guard
 * surrealdb-js calls against zombie-websocket hangs (gh#618) where the
 * underlying socket is half-open and queries / signin never get a
 * response. Without this, ensureSession could wedge a request for
 * minutes before the OS reaps the TCP connection.
 */
export async function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`SurrealDB ${label} timed out after ${ms}ms`)),
          ms,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
