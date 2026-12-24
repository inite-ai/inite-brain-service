import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import {
  entitlementsChanged,
  noteTenantModelState,
  type TenantModelSetting,
} from '../common/model-source';
import { SurrealService, queryRows, retryOnUniqueViolation } from '../db/surreal.service';
import { retryOnReadConflict } from '../db/surreal-retry';

/** Metadata attached when a tenant is (re)registered / provisioned. */
export interface TenantRegistryMeta {
  status?: 'active' | 'suspended' | 'provisioning';
  schemaVersion?: string;
  embeddingSpace?: string;
  indexState?: string;
}

interface TenantRow {
  companyId: string;
}

/** What the provisioning path observed about one tenant's vector indexes. */
export interface TenantIndexState {
  /** Fold over every HNSW index: ready | building | partial | absent | mismatch | unknown. */
  state: string;
  /** `name=state` per index, so 'partial' names which half is missing. */
  detail?: string;
  /** The embedding space the indexes were built for (`provider:model:dim:norm`). */
  embeddingSpace?: string;
}

/** One roster row as the operator reads it — no DDL, no per-tenant probe. */
export interface TenantIndexStateRow extends TenantIndexState {
  companyId: string;
  status: string;
  /** When `state` was observed. Absent = never observed. */
  observedAt?: string;
}

/** companyId identifier shape, matching SurrealService.withCompany's guard. */
const COMPANY_ID = /^[a-zA-Z0-9_-]+$/;

/**
 * How often the in-memory roster cache is refreshed from the system-DB
 * `tenant_registry` table. 60s is far below any fan-out cron cadence, so
 * a tenant that authenticates is visible to the next sweep well within
 * one interval — and register()/touch() reconcile the cache as they learn
 * a tenant's status anyway, so the timer is only a backstop for rows
 * written by OTHER pods (a suspension issued elsewhere lands here within
 * one interval).
 */
const REFRESH_MS = 60_000;

/**
 * Per-tenant throttle on the lastSeen DB write from touch(). touch() runs
 * on the hot auth path (every authenticated request); the roster cache is
 * reconciled synchronously from the status this pod already knows, but the
 * DB round-trip is coalesced to at most once per tenant per window so a
 * busy tenant does not hammer the system DB just to bump a timestamp.
 */
const TOUCH_THROTTLE_MS = 5 * 60_000;

export type TenantStatus = NonNullable<TenantRegistryMeta['status']>;

/** A roster row as the registry reads it back — companyId plus lifecycle status. */
interface RosterRow extends TenantRow {
  status?: string;
  modelEntitlements?: string[] | null;
  modelSource?: string | null;
}

/**
 * TenantRegistryService — the production tenant roster (R4 finding #1).
 *
 * Tenant enumeration historically read companyIds off the in-memory
 * BRAIN_API_KEYS table. In production with a remote verifier (JWKS /
 * introspection) that static table is disabled and typically empty, so the
 * roster was [] and every fan-out silently did nothing. This service backs
 * the roster with a real DB table (`tenant_registry`, migration 0104)
 * living in the SYSTEM database — the one place every tenant can be
 * enumerated from regardless of credential source — and keeps a
 * synchronously-readable in-memory cache so the ApiKeyService accessors
 * stay synchronous. Two of them read it: fanOutRoster() (background loops;
 * registry-active ONLY, static keys just as the empty-registry fallback)
 * and knownCompanyIds() (operator `?tenant=` validation; the union).
 *
 * Fallback: the cache reflects only what the registry contains. When the
 * registry is empty or unavailable, both accessors return the static
 * BRAIN_API_KEYS set — the pre-0104 dev / single-tenant / bootstrap
 * behaviour. In prod the registry fills at runtime as tenants authenticate
 * (touch() from CredentialResolverService) or are provisioned (register()).
 *
 * Optional SurrealService: unit-test fixtures construct this with no
 * connection; every method degrades to a pure in-memory no-op then.
 */
@Injectable()
export class TenantRegistryService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TenantRegistryService.name);
  /** Active companyIds as last read from / written to the registry. */
  private readonly activeCache = new Set<string>();
  /**
   * companyId -> lifecycle status as this pod last learned it (a refresh
   * read, a register() write, or the status a touch() write echoed back).
   * Membership in `activeCache` is derived from THIS, never from activity:
   * a suspended tenant that keeps authenticating with a still-valid
   * credential must not re-enter the fan-out roster, not even for the
   * window until the next refresh (audit 2026-09-06, F9).
   */
  private readonly knownStatus = new Map<string, TenantStatus>();
  /**
   * Monotone counter bumped by every status write, plus the count each
   * tenant's status was last written at. refresh() captures the counter
   * before its read and keeps any status noted after that point: the row
   * set it read is a snapshot from before such a write, so replaying it
   * would lift a suspension that landed mid-read until the next refresh.
   */
  private statusWrites = 0;
  private readonly statusWrittenAt = new Map<string, number>();
  /** companyId -> last epoch-ms we wrote lastSeen (touch throttle). */
  private readonly lastWriteAt = new Map<string, number>();
  private refreshTimer?: ReturnType<typeof setInterval>;

  constructor(@Optional() private readonly surreal?: SurrealService) {}

  onModuleInit(): void {
    if (!this.surreal) return; // dev / unit tests — nothing to refresh
    // Best-effort initial load. Not awaited: module init must not block on
    // the DB (and SurrealService may still be connecting). Failures keep
    // the cache empty, which is exactly the BRAIN_API_KEYS-fallback state.
    void this.refreshAll();
    this.refreshTimer = setInterval(() => void this.refreshAll(), REFRESH_MS);
    // Do not keep the event loop (or a jest worker) alive for the timer.
    this.refreshTimer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.refreshTimer) clearInterval(this.refreshTimer);
  }

  /**
   * The active tenant roster as currently cached — synchronous, for
   * knownCompanyIds(). Empty until the registry has been read or a
   * register()/touch() has landed a tenant.
   */
  activeCompanyIds(): string[] {
    return [...this.activeCache];
  }

  /**
   * The lifecycle this pod has recorded for a tenant — from a refresh read,
   * a register() write or a touch() echo — or undefined when the registry
   * has never learned about it. Lets ApiKeyService tell "unknown: fall back
   * to the static key" from "known non-active: keep it out of every roster".
   */
  statusOf(companyId: string): TenantStatus | undefined {
    return this.knownStatus.get(companyId);
  }

  /**
   * Learn one tenant's status from its registry row when this pod has not
   * recorded it yet. The initial roster load is not awaited at boot, and
   * touch() learns a status only once its write echoes back, so without
   * this the first requests of a suspended tenant after a restart would
   * be served. Awaited by the credential resolver before it decides.
   *
   * A tenant with no row stays unknown (touch() then creates it active).
   * A read error leaves it unknown too and is logged: the registry being
   * unreadable must not turn every unseen tenant away.
   */
  async ensureStatusKnown(companyId: string): Promise<void> {
    if (!this.surreal || this.knownStatus.has(companyId) || !COMPANY_ID.test(companyId)) return;
    try {
      const status = await this.surreal.withAdminDb(async (db) => {
        const [rows] = await db.query<[Array<{ status?: string }>]>(
          `SELECT status FROM tenant_registry WHERE companyId = $companyId LIMIT 1`,
          { companyId },
        );
        return rows?.[0]?.status;
      });
      // A status written while the read was in flight is the newer one.
      if (status !== undefined && !this.knownStatus.has(companyId)) {
        this.noteStatus(companyId, status);
      }
    } catch (e) {
      this.logger.warn(`status read for ${companyId} failed: ${(e as Error).message}`);
    }
  }

  /**
   * Read the active roster straight from the registry (system DB). Returns
   * [] when no connection is wired or on a read error — callers treat an
   * empty read as "fall back to the static set", never as an authoritative
   * "no tenants". Use activeCompanyIds() for the hot synchronous path.
   */
  async listActive(): Promise<string[]> {
    try {
      return await this.readActive();
    } catch (e) {
      this.logger.warn(`listActive read failed: ${(e as Error).message}`);
      return [];
    }
  }

  /**
   * Provisioning / offboarding upsert: write the tenant's full registry row
   * (status + optional schema/embedding metadata) and reconcile the cache.
   * Awaitable — provisioning callers want the write to land.
   */
  async register(companyId: string, meta: TenantRegistryMeta = {}): Promise<void> {
    if (!COMPANY_ID.test(companyId)) {
      throw new Error(`Invalid companyId: ${companyId}`);
    }
    const status = meta.status ?? 'active';
    // Reconcile the cache first so the tenant is visible immediately even
    // if the DB write is briefly delayed; a non-active status drops it —
    // and is remembered, so a later touch() cannot lift it.
    this.noteStatus(companyId, status);
    if (!this.surreal) return;
    // Only SET the optional metadata that was actually supplied: the fields
    // are option<string>, and SurrealDB rejects a bound NULL on an option
    // type ("Expected `none | string` but found `NULL`"). Omitting an absent
    // field also PRESERVES a prior value on a status-only re-register instead
    // of wiping it. Field names are code-controlled literals, never input.
    const sets = [
      'companyId = $companyId',
      'status = $status',
      'lastSeen = time::now()',
      'updatedAt = time::now()',
    ];
    const vars: Record<string, unknown> = { companyId, status };
    if (meta.schemaVersion !== undefined) {
      sets.push('schemaVersion = $schemaVersion');
      vars.schemaVersion = meta.schemaVersion;
    }
    if (meta.embeddingSpace !== undefined) {
      sets.push('embeddingSpace = $embeddingSpace');
      vars.embeddingSpace = meta.embeddingSpace;
    }
    if (meta.indexState !== undefined) {
      sets.push('indexState = $indexState');
      vars.indexState = meta.indexState;
    }
    await retryOnUniqueViolation(() =>
      this.surreal!.withAdminDb(async (db) => {
        await db.query(
          `UPSERT type::record('tenant_registry', $companyId) SET ${sets.join(', ')}`,
          vars,
        );
      }),
    );
    this.lastWriteAt.set(companyId, Date.now());
  }

  /**
   * Remove a tenant's registry row after its database was dropped (a child
   * tenant erased by its parent, child-tenant.ts): out of the fan-out
   * roster here at once, on other pods at their next refresh. A later
   * request for the same id registers it afresh, as any new tenant.
   */
  async forget(companyId: string): Promise<void> {
    if (!COMPANY_ID.test(companyId)) {
      throw new Error(`Invalid companyId: ${companyId}`);
    }
    this.activeCache.delete(companyId);
    this.knownStatus.delete(companyId);
    this.statusWrittenAt.delete(companyId);
    this.lastWriteAt.delete(companyId);
    if (!this.surreal) return;
    await this.surreal.withAdminDb((db) =>
      db.query(`DELETE type::record('tenant_registry', $companyId)`, { companyId }),
    );
  }

  /**
   * Hot-path "this tenant just authenticated" hook: records that the tenant
   * was seen (a throttled, non-blocking lastSeen upsert) and reconciles the
   * roster cache from the tenant's lifecycle STATUS — never from the
   * activity itself. Never throws — a registry write must not fail an
   * authenticated request.
   *
   * Activity and membership are separate on purpose. A suspended tenant's
   * credentials may still be valid (suspension is a registry state, not a
   * key revocation), so it keeps arriving here; it used to be re-added to
   * the fan-out roster on every request, until the next refresh() dropped
   * it again — a suspended tenant in and out of background sweeps by the
   * minute. Now:
   *   - a tenant this pod knows to be active is visible synchronously, as
   *     before (the very first request in a prod-JWKS deployment makes it
   *     visible to fan-out at once);
   *   - a tenant this pod knows to be suspended/provisioning stays out;
   *   - an UNKNOWN tenant is added only after the write echoes the row's
   *     status back — a brand-new row is created with the field DEFAULT
   *     'active', an existing row keeps whatever status it has. The few
   *     milliseconds of the round-trip are the price of never lifting a
   *     suspension, even transiently.
   */
  touch(companyId: string): void {
    if (!COMPANY_ID.test(companyId)) return;
    const known = this.knownStatus.get(companyId);
    if (!this.surreal) {
      // In-memory mode (dev / unit fixtures): register() is the only thing
      // that can suspend, and it is remembered; anything else is active.
      if (known === undefined) this.noteStatus(companyId, 'active');
      return;
    }
    if (known === 'active') this.activeCache.add(companyId);
    const now = Date.now();
    const last = this.lastWriteAt.get(companyId);
    if (last !== undefined && now - last < TOUCH_THROTTLE_MS) return;
    this.lastWriteAt.set(companyId, now);
    // Fire-and-forget: the request path does not wait on the registry.
    void this.surreal
      .withAdminDb(async (db) => {
        const [rows] = await db.query<[Array<{ status?: string }>]>(
          `UPSERT type::record('tenant_registry', $companyId) SET
             companyId = $companyId,
             lastSeen = time::now(),
             updatedAt = time::now()
           RETURN status`,
          { companyId },
        );
        const status = (rows as Array<{ status?: string }> | undefined)?.[0]?.status;
        // No echoed status (an older server shape, a stub) → the tenant is
        // not admitted on this pod until a refresh reads its row: fail
        // closed on membership, the write still recorded the activity.
        if (status !== undefined) this.noteStatus(companyId, status);
      })
      .catch((e) => this.logger.warn(`touch(${companyId}) write failed: ${(e as Error).message}`));
  }

  /**
   * The one place membership is decided: remember the status, and derive
   * the active roster from it. Anything that is not 'active' (suspended,
   * provisioning, or an unexpected value) is out.
   */
  /**
   * What this workspace calls itself, or undefined when nobody has named
   * it — in which case the companyId is the display value.
   *
   * Read straight from the registry rather than the roster cache: a name
   * is read on demand (a status call, a rename), not on the hot auth
   * path, and a 60s-stale name right after a rename would read as the
   * rename having failed.
   */
  async displayName(companyId: string): Promise<string | undefined> {
    if (!this.surreal || !COMPANY_ID.test(companyId)) return undefined;
    try {
      return await this.surreal.withAdminDb(async (db) => {
        const rows = await queryRows<{ displayName?: string }>(
          db,
          `SELECT displayName FROM type::record('tenant_registry', $companyId)`,
          { companyId },
        );
        const name = rows[0]?.displayName;
        return typeof name === 'string' && name.length > 0 ? name : undefined;
      });
    } catch (e) {
      this.logger.warn(`displayName(${companyId}) failed: ${(e as Error).message}`);
      return undefined;
    }
  }

  /**
   * Name the workspace. UPSERT rather than UPDATE so a tenant that has
   * not been registered yet (fresh install, first request still in
   * flight) can still be named — the row it creates is the same one
   * touch()/register() would.
   */
  async setDisplayName(companyId: string, displayName: string): Promise<void> {
    if (!this.surreal) throw new Error('tenant registry unavailable: no database connection');
    if (!COMPANY_ID.test(companyId)) throw new Error(`invalid companyId: ${companyId}`);
    const trimmed = displayName.trim();
    if (trimmed.length === 0 || trimmed.length > 80) {
      throw new Error('displayName must be 1-80 characters');
    }
    // The registry row is written by every request's touch() and the status
    // refresh; a rename that loses that OCC race aborted whole (one
    // statement), so running it again is safe — and the user's rename must
    // not fail on a busy row.
    await this.surreal.withAdminDb((db) =>
      retryOnReadConflict(() =>
        db.query(
          `UPSERT type::record('tenant_registry', $companyId) SET
             companyId = $companyId,
             displayName = $displayName,
             updatedAt = time::now()`,
          { companyId, displayName: trimmed },
        ),
      ),
    );
  }

  /**
   * Remember a verified user credential's entitlements for this tenant
   * (#945 phase 2): background passes resolve the model source from them.
   * In memory at once; the row only when they changed, fire-and-forget —
   * the request path never waits on it and a failed write is retried by
   * the next request that sees the change.
   */
  noteEntitlements(companyId: string, entitlements: readonly string[]): void {
    if (!COMPANY_ID.test(companyId) || !entitlementsChanged(companyId, entitlements)) return;
    const list = [...entitlements];
    noteTenantModelState(companyId, { entitlements: list });
    if (!this.surreal) return;
    void this.surreal
      .withAdminDb((db) =>
        retryOnReadConflict(() =>
          db.query(
            `UPSERT type::record('tenant_registry', $companyId) SET
               companyId = $companyId,
               modelEntitlements = $list,
               modelEntitlementsAt = time::now(),
               updatedAt = time::now()`,
            { companyId, list },
          ),
        ),
      )
      .catch((e: unknown) => {
        this.logger.warn(`noteEntitlements(${companyId}) failed: ${(e as Error).message}`);
      });
  }

  /** The tenant's model-source setting (`auto` | `harness` | `platform`), written through. */
  async setModelSource(companyId: string, setting: TenantModelSetting): Promise<void> {
    if (!COMPANY_ID.test(companyId)) throw new Error(`invalid companyId: ${companyId}`);
    if (this.surreal) {
      await this.surreal.withAdminDb((db) =>
        retryOnReadConflict(() =>
          db.query(
            `UPSERT type::record('tenant_registry', $companyId) SET
               companyId = $companyId,
               modelSource = $setting,
               updatedAt = time::now()`,
            { companyId, setting },
          ),
        ),
      );
    }
    noteTenantModelState(companyId, { setting });
  }

  /** Carry a registry row's model fields into the process-wide resolver. */
  private noteModelRow(row: RosterRow): void {
    if (!row.companyId) return;
    const setting: TenantModelSetting =
      row.modelSource === 'harness' || row.modelSource === 'platform' ? row.modelSource : 'auto';
    noteTenantModelState(row.companyId, {
      setting,
      ...(Array.isArray(row.modelEntitlements) ? { entitlements: row.modelEntitlements } : {}),
    });
  }

  private noteStatus(companyId: string, status: string): void {
    const known: TenantStatus =
      status === 'active' || status === 'suspended' || status === 'provisioning'
        ? status
        : 'suspended';
    this.knownStatus.set(companyId, known);
    this.statusWrittenAt.set(companyId, ++this.statusWrites);
    if (known === 'active') this.activeCache.add(companyId);
    else this.activeCache.delete(companyId);
  }

  /**
   * Record what the provisioning path observed about a tenant's vector
   * indexes (0104's reserved `indexState`/`embeddingSpace`, plus 0133's
   * `indexStateAt`/`indexDetail`). This is the only write that makes
   * "which tenants have a ready HNSW index" answerable from ONE row set
   * instead of a DDL-adjacent probe against every tenant database.
   *
   * Deliberately NOT register(): that method writes `status`, defaulting
   * it to 'active', so recording an observation through it would silently
   * reactivate a suspended tenant and re-add it to the fan-out roster.
   * This one touches the index columns and nothing else — and, unlike
   * touch(), does not bump `lastSeen`, because a maintenance sweep looking
   * at a tenant is not that tenant being seen.
   *
   * Never throws: the caller is a background sweep, and a registry write
   * failing must cost it that tenant's bookkeeping, not the run.
   */
  async recordIndexState(companyId: string, observed: TenantIndexState): Promise<void> {
    if (!COMPANY_ID.test(companyId) || !this.surreal) return;
    // Only SET what was supplied — the columns are option<> and SurrealDB
    // rejects a bound NULL on an option type. Names are code literals.
    const sets = ['companyId = $companyId', 'indexState = $indexState'];
    const vars: Record<string, unknown> = {
      companyId,
      indexState: observed.state,
      at: new Date().toISOString(),
    };
    if (observed.detail !== undefined) {
      sets.push('indexDetail = $indexDetail');
      vars.indexDetail = observed.detail;
    }
    if (observed.embeddingSpace !== undefined) {
      sets.push('embeddingSpace = $embeddingSpace');
      vars.embeddingSpace = observed.embeddingSpace;
    }
    try {
      await retryOnUniqueViolation(() =>
        this.surreal!.withAdminDb(async (db) => {
          await db.query(
            // Point UPSERT by record id — never UPDATE … WHERE over an
            // indexed field (3.2.4's planner silently matches zero rows).
            // `indexStateAt` is bound as an ISO string and cast, the
            // leader_lease idiom: the 2-arg datetime forms differ across
            // SurrealDB majors.
            `UPSERT type::record('tenant_registry', $companyId) SET ${sets.join(', ')},
               indexStateAt = type::datetime($at), updatedAt = time::now()`,
            vars,
          );
        }),
      );
    } catch (e) {
      this.logger.warn(`recordIndexState(${companyId}) failed: ${(e as Error).message}`);
    }
  }

  /**
   * The whole roster with its recorded index state — the read that answers
   * "which tenants have a ready index" without opening a single tenant
   * database. Suspended tenants are included on purpose: an operator
   * chasing a gap needs to see that a tenant is out of the roster, not have
   * it vanish. Returns [] when no connection is wired or the read fails.
   */
  async listIndexState(): Promise<TenantIndexStateRow[]> {
    if (!this.surreal) return [];
    try {
      return await this.surreal.withAdminDb(async (db) => {
        const rows = await queryRows<{
          companyId?: string;
          status?: string;
          indexState?: string;
          indexDetail?: string;
          indexStateAt?: string | Date;
          embeddingSpace?: string;
        }>(
          db,
          `SELECT companyId, status, indexState, indexDetail, indexStateAt, embeddingSpace
             FROM tenant_registry ORDER BY companyId`,
        );
        return rows
          .filter((r): r is typeof r & { companyId: string } => Boolean(r.companyId))
          .map((r) => ({
            companyId: r.companyId,
            status: r.status ?? 'active',
            // 'unknown' rather than a guess: no observation has been
            // recorded, which is exactly the state this change exists to
            // make visible instead of assumed.
            state: r.indexState ?? 'unknown',
            ...(r.indexDetail !== undefined ? { detail: r.indexDetail } : {}),
            ...(r.embeddingSpace !== undefined ? { embeddingSpace: r.embeddingSpace } : {}),
            ...(r.indexStateAt !== undefined
              ? { observedAt: new Date(r.indexStateAt).toISOString() }
              : {}),
          }));
      });
    } catch (e) {
      this.logger.warn(`listIndexState read failed: ${(e as Error).message}`);
      return [];
    }
  }

  /**
   * Replace the cache with the current roster; keep old on failure. Reads
   * EVERY row, not only the active ones: a suspension written by another
   * pod has to be learned here, or a touch() on this pod would keep the
   * tenant's status unknown and its lastSeen writes would decide.
   *
   * The read is a snapshot taken before it returned, so a status this pod
   * wrote while it was in flight is newer than the row it carries: those
   * tenants keep their local status instead of being replayed from the
   * snapshot, which is what stops a mid-read register(suspended) from
   * being lifted until the next refresh.
   */
  private async refresh(): Promise<void> {
    const readAt = this.statusWrites;
    try {
      const roster = await this.readRoster();
      const concurrent = [...this.knownStatus].filter(
        ([companyId]) => (this.statusWrittenAt.get(companyId) ?? 0) > readAt,
      );
      const written = new Set(concurrent.map(([companyId]) => companyId));
      this.activeCache.clear();
      this.knownStatus.clear();
      this.statusWrittenAt.clear();
      for (const row of roster) {
        if (!written.has(row.companyId)) this.noteStatus(row.companyId, row.status);
      }
      for (const [companyId, status] of concurrent) this.noteStatus(companyId, status);
    } catch (e) {
      // Transient DB error — keep the last-known-good cache rather than
      // wiping the roster (which would starve fan-out).
      this.logger.warn(`registry refresh failed, keeping cached roster: ${(e as Error).message}`);
    }
  }

  /**
   * Load every tenant's remembered plan and model-source setting into the
   * resolver (#945 phase 2), for background passes that have no request.
   * Its own read so a failure keeps the last-known state and never touches
   * the roster.
   */
  private async refreshModelState(): Promise<void> {
    if (!this.surreal) return;
    try {
      const rows = await this.surreal.withAdminDb((db) =>
        queryRows<RosterRow>(
          db,
          `SELECT companyId, modelEntitlements, modelSource FROM tenant_registry`,
        ),
      );
      for (const r of rows) this.noteModelRow(r);
    } catch (e) {
      this.logger.warn(
        `model-source refresh failed, keeping cached state: ${(e as Error).message}`,
      );
    }
  }

  private async refreshAll(): Promise<void> {
    await this.refresh();
    await this.refreshModelState();
  }

  private async readActive(): Promise<string[]> {
    return (await this.readRoster()).filter((r) => r.status === 'active').map((r) => r.companyId);
  }

  /** Every registry row with its status, deduped by companyId. */
  private async readRoster(): Promise<Array<{ companyId: string; status: string }>> {
    if (!this.surreal) return [];
    return this.surreal.withAdminDb(async (db) => {
      const rows = await queryRows<RosterRow>(db, `SELECT companyId, status FROM tenant_registry`);
      const byId = new Map<string, string>();
      for (const r of rows) {
        if (!r.companyId) continue;
        // The column is SCHEMAFULL with DEFAULT 'active'; a missing value
        // can only come from a stub, and reads as the default it would have.
        byId.set(r.companyId, r.status ?? 'active');
      }
      return [...byId].map(([companyId, status]) => ({ companyId, status }));
    });
  }
}
