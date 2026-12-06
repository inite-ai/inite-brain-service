import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { Subject } from 'rxjs';
import { SurrealService, queryRows, queryFirst } from '../db/surreal.service';
import { ApiKeyService } from '../auth/api-key.service';
import { LRUCache } from '../common/lru-cache';

export type JobType =
  | 'dreams'
  | 'compaction'
  | 'calibration_refit'
  | 'source_trust_refit'
  | 'reindex_embeddings'
  | 'changefeed_drain'
  | 'index_document'
  | 'commit_document'
  | 'extract_documents'
  | 'relearn_turn'
  | 'candidate_sweeper'
  | 'recompose'
  | 'reindex_documents'
  | 'pack_seed_ingest'
  | 'scenarios_batch'
  | 'registry_mirror'
  | 'evidence_document_bridge'
  | 'evidence_dispatch'
  | 'source_sync'
  | 'read_affect'
  | 'read_safety'
  | 'read_voice_affect'
  | 'data_migrations'
  | 'user_retention'
  | 'run_retention';

export type JobStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'cancelled';

export interface JobProgress {
  processed?: number;
  total?: number;
  currentTenant?: string;
  itemsEmitted?: number;
  partialStats?: Record<string, unknown>;
  [k: string]: unknown;
}

export interface JobRunRow {
  runId: string;
  jobType: JobType;
  status: JobStatus;
  triggeredBy: 'cron' | 'manual' | 'startup';
  triggeredByActor?: string | null;
  startedAt: string;
  finishedAt?: string | null;
  progress?: JobProgress | null;
  /** Immutable handler input — set once at enqueue, never modified. */
  payload?: Record<string, unknown> | null;
  result?: Record<string, unknown> | null;
  error?: { message: string; name?: string; stack?: string } | null;
  cancelRequested: boolean;
  /** Phase J/K claim fields — populated when status='running'. */
  attempts?: number | undefined;
  claimedBy?: string | null;
  claimedAt?: string | null;
  leaseUntil?: string | null;
  heartbeatAt?: string | null;
  /** Pending-row scheduled visibility (delayed + retry backoff). */
  visibleAfter?: string | null;
  /** Synthetic tenant scope on the row — every row lives in one tenant DB. */
  companyId: string;
}

/** The job_run columns the cross-tenant list projects. */
const JOB_RUN_LIST_COLUMNS = `runId, jobType, status, triggeredBy, triggeredByActor,
        startedAt, finishedAt, progress, payload, result, error,
        cancelRequested, attempts, claimedBy, claimedAt,
        leaseUntil, heartbeatAt, visibleAfter`;

/** Build the optional WHERE clause + bound params for the cross-tenant list.
 *  Pure — extracted from JobRunService.list so each stays under the complexity
 *  gate and the filter logic is unit-testable in isolation. */
function buildJobRunListWhere(filter: { jobType?: JobType; status?: JobStatus; since?: string }): {
  whereSql: string;
  params: Record<string, unknown>;
} {
  const clauses: Array<[string, string, unknown]> = [];
  if (filter.jobType) clauses.push(['jobType = $jobType', 'jobType', filter.jobType]);
  if (filter.status) clauses.push(['status = $status', 'status', filter.status]);
  if (filter.since) clauses.push(['startedAt >= type::datetime($since)', 'since', filter.since]);
  const params: Record<string, unknown> = {};
  for (const [, key, value] of clauses) params[key] = value;
  const whereSql = clauses.length ? `WHERE ${clauses.map(([sql]) => sql).join(' AND ')}` : '';
  return { whereSql, params };
}

/** SurrealDB returns datetimes as a Date on 3.x and an ISO string via JSON. */
type RawDateTime = string | number | Date;

/** Raw job_run row as SELECTed — trust boundary for mapJobRunRow / get().
 *  Datetime columns arrive as Date | string; the mapper normalizes to ISO. */
interface JobRunRawRow {
  runId: string;
  jobType: JobType;
  status: JobStatus;
  triggeredBy?: JobRunRow['triggeredBy'] | null;
  triggeredByActor?: string | null;
  startedAt: RawDateTime;
  finishedAt?: RawDateTime | null;
  progress?: JobProgress | null;
  payload?: Record<string, unknown> | null;
  result?: Record<string, unknown> | null;
  error?: JobRunRow['error'];
  cancelRequested?: boolean;
  attempts?: number | null;
  claimedBy?: string | null;
  claimedAt?: RawDateTime | null;
  leaseUntil?: RawDateTime | null;
  heartbeatAt?: RawDateTime | null;
  visibleAfter?: RawDateTime | null;
}

/** Project a raw job_run DB row onto the API shape (datetimes → ISO strings,
 *  null-coalesced optionals). Pure — extracted from JobRunService.list. */
function mapJobRunRow(r: JobRunRawRow, companyId: string): JobRunRow {
  const iso = (v: RawDateTime | null | undefined): string | null =>
    v ? new Date(v).toISOString() : null;
  return {
    runId: r.runId,
    jobType: r.jobType,
    status: r.status,
    triggeredBy: r.triggeredBy ?? 'cron',
    triggeredByActor: r.triggeredByActor ?? null,
    startedAt: new Date(r.startedAt).toISOString(),
    finishedAt: iso(r.finishedAt),
    progress: r.progress ?? null,
    payload: r.payload ?? null,
    result: r.result ?? null,
    error: r.error ?? null,
    cancelRequested: r.cancelRequested === true,
    attempts: typeof r.attempts === 'number' ? r.attempts : undefined,
    claimedBy: r.claimedBy ?? null,
    claimedAt: iso(r.claimedAt),
    leaseUntil: iso(r.leaseUntil),
    heartbeatAt: iso(r.heartbeatAt),
    visibleAfter: iso(r.visibleAfter),
    companyId,
  };
}

/**
 * JobRunService — generic projection of long-running operator jobs.
 *
 * Every long-running pipeline (dreams, compaction, calibration refit,
 * reindex, changefeed drain) declares its run here on start, updates
 * progress between batches, and commits a terminal status (succeeded/
 * failed/cancelled) on exit. The row lives in the same tenant DB as
 * the work it's doing — cross-tenant rollups happen in the admin
 * service.
 *
 * Cancel protocol: the JobRunService exposes `requestCancel(runId)`
 * which flips `cancelRequested=true`. Long-running jobs check
 * `await isCancelRequested(runId, companyId)` between batches and
 * exit gracefully (status='cancelled') when they observe the flag.
 *
 * SSE: the service exposes an RxJS Subject of progress + status
 * transitions so the admin UI can stream live updates without
 * polling.
 */
@Injectable()
export class JobRunService {
  private readonly logger = new Logger(JobRunService.name);
  private readonly stream = new Subject<JobRunRow>();
  /**
   * In-process cancel hints — Set of runIds whose cancel was requested
   * on THIS pod. Lets handlers running on the same pod that received
   * the cancel HTTP call see the request without a DB round-trip on
   * every isCancelRequested check.
   *
   * Cross-pod cancel does NOT live here. The persisted truth is
   * `job_run.cancelRequested=true`, written by requestCancel; the
   * worker loop polls it on every renew tick (ttl/3 cadence) and
   * propagates into the handler's AbortSignal. Pre-Phase-J this Set
   * was misnamed `cancelRequestsAcrossPods` — it never replicated.
   */
  // Bounded, not a plain Set: in queue mode a job completes via
  // JobClaimService.complete() (not JobRunService.finish()), so a hint set
  // by requestCancel() on a running row is never cleared by finish() and
  // would leak the runId for the process lifetime. The LRU caps that; the
  // durable cancel signal is the persisted job_run.cancelRequested column,
  // which isCancelRequested() also consults, so an evicted hint never loses
  // a cancel in persist mode.
  private readonly inProcessCancelHints = new LRUCache<string, true>(10_000);
  /** Whether rows are written at all (JOB_RUN_PERSIST) — readers of history ask before querying. */
  readonly persistEnabled: boolean;

  constructor(
    @Optional() private readonly surreal?: SurrealService,
    @Optional() private readonly apiKeys?: ApiKeyService,
    @Optional() config?: ConfigService,
  ) {
    this.persistEnabled =
      (config?.get<string>('JOB_RUN_PERSIST', '1') ?? '1') !== '0' && !!this.surreal;
  }

  /**
   * Allocate a new job_run row. Returns the runId so the caller can
   * thread it through subsequent updates. The row starts in 'running'
   * status — the convention is "we don't write the row until we've
   * started actually working" to avoid 'pending' rows leaking when
   * the process crashes between allocation and execution.
   */
  async start(input: {
    jobType: JobType;
    companyId: string;
    triggeredBy: 'cron' | 'manual' | 'startup';
    triggeredByActor?: string | undefined;
    initialProgress?: JobProgress;
  }): Promise<JobRunRow> {
    const runId = randomUUID();
    const row: JobRunRow = {
      runId,
      jobType: input.jobType,
      status: 'running',
      triggeredBy: input.triggeredBy,
      triggeredByActor: input.triggeredByActor ?? null,
      startedAt: new Date().toISOString(),
      progress: input.initialProgress ?? null,
      cancelRequested: false,
      companyId: input.companyId,
    };
    if (this.persistEnabled && this.surreal) {
      try {
        await this.surreal.withCompany(input.companyId, async (db) => {
          // SurrealDB 3.x coerces nothing: `startedAt` is a datetime (a
          // Date on the wire, never the ISO string the row carries) and
          // `progress` / `triggeredByActor` are option<> fields that take
          // NONE, never a JS null — so an empty one is an absent key.
          // Before this the CREATE failed on every call and inline runs
          // never reached the row.
          await db.query(`CREATE job_run CONTENT $content`, {
            content: {
              runId,
              jobType: row.jobType,
              status: row.status,
              triggeredBy: row.triggeredBy,
              startedAt: new Date(row.startedAt),
              cancelRequested: false,
              ...(row.triggeredByActor ? { triggeredByActor: row.triggeredByActor } : {}),
              ...(row.progress ? { progress: row.progress } : {}),
            },
          });
        });
      } catch (e) {
        this.logger.warn(
          `job_run persist start failed (${row.jobType} ${runId}): ${(e as Error).message}`,
        );
      }
    }
    this.stream.next(row);
    return row;
  }

  async updateProgress(row: JobRunRow, progress: JobProgress): Promise<void> {
    row.progress = { ...(row.progress ?? {}), ...progress };
    if (this.persistEnabled && this.surreal) {
      try {
        await this.surreal.withCompany(row.companyId, async (db) => {
          await db.query(`UPDATE job_run SET progress = $progress WHERE runId = $runId`, {
            progress: row.progress,
            runId: row.runId,
          });
        });
      } catch (e) {
        this.logger.warn(`job_run progress write failed (${row.runId}): ${(e as Error).message}`);
      }
    }
    this.stream.next(row);
  }

  async finish(
    row: JobRunRow,
    outcome: {
      status: 'succeeded' | 'failed' | 'cancelled';
      result?: Record<string, unknown>;
      error?: { message: string; name?: string };
    },
  ): Promise<void> {
    row.status = outcome.status;
    row.finishedAt = new Date().toISOString();
    if (outcome.result !== undefined) row.result = outcome.result;
    if (outcome.error !== undefined) row.error = outcome.error;
    if (this.persistEnabled && this.surreal) {
      try {
        await this.surreal.withCompany(row.companyId, async (db) => {
          await db.query(
            // Ownership guard: inline runs are created with no claimedBy and
            // stay 'running' until this call. If the row was meanwhile claimed
            // by a queue worker (claimedBy set) or already finished, this
            // write must be a no-op instead of clobbering the other owner's
            // terminal state.
            // Same 3.x discipline as start(): a Date for the datetime, NONE
            // (not a JS null) for the option<> fields left empty.
            `UPDATE job_run SET status = $status, finishedAt = $finishedAt,
                                result = ${row.result ? '$result' : 'NONE'},
                                error = ${row.error ? '$error' : 'NONE'}
              WHERE runId = $runId AND status = 'running' AND claimedBy IS NONE`,
            {
              status: row.status,
              finishedAt: new Date(row.finishedAt ?? Date.now()),
              result: row.result ?? undefined,
              error: row.error ?? undefined,
              runId: row.runId,
            },
          );
        });
      } catch (e) {
        this.logger.warn(`job_run finish write failed (${row.runId}): ${(e as Error).message}`);
      }
    }
    this.inProcessCancelHints.delete(row.runId);
    this.stream.next(row);
  }

  /**
   * Operator-requested cancellation.
   *
   *   pending rows → terminal-cancel directly (the work hasn't started
   *                  yet, so there's nothing to observe the flag).
   *   running rows → set cancelRequested=true; WorkerLoopService.renew
   *                  reads it on next tick and aborts the handler.
   *                  Pre-queue inline handlers still poll via
   *                  isCancelRequested between batches.
   *
   * Returns whether the row was found AND now in a cancel-respecting
   * state (cancelled or running-with-flag-set). Already-terminal rows
   * (succeeded/failed/cancelled) return false — caller's HTTP gets a
   * "no longer cancellable" hint.
   */
  async requestCancel(runId: string, companyId: string): Promise<boolean> {
    this.inProcessCancelHints.set(runId, true);
    if (!this.persistEnabled || !this.surreal) return true;
    try {
      const updated = await this.surreal.withCompany(companyId, async (db) => {
        // Atomic: take pending rows straight to cancelled, flag running
        // rows. RETURN status so we can tell the caller which path fired.
        const rows = await queryRows<{ status?: string }>(
          db,
          `UPDATE job_run SET
              cancelRequested = true,
              status = IF status = 'pending' THEN 'cancelled' ELSE status END,
              finishedAt = IF status = 'pending' THEN time::now() ELSE finishedAt END,
              claimedBy = IF status = 'pending' THEN NONE ELSE claimedBy END,
              leaseUntil = IF status = 'pending' THEN NONE ELSE leaseUntil END
            WHERE runId = $runId
              AND status IN ['pending', 'running']
            RETURN status`,
          { runId },
        );
        // A pending row taken straight to 'cancelled' is terminal — finish()
        // will never run for it, so drop the in-process hint here. Running
        // rows keep it until finish() (inline) or LRU eviction (queue).
        if (rows[0]?.status === 'cancelled') {
          this.inProcessCancelHints.delete(runId);
        }
        return rows.length > 0;
      });
      return updated;
    } catch (e) {
      this.logger.warn(`job_run cancel write failed (${runId}): ${(e as Error).message}`);
      return false;
    }
  }

  async isCancelRequested(runId: string, companyId: string): Promise<boolean> {
    if (this.inProcessCancelHints.has(runId)) return true;
    if (!this.persistEnabled || !this.surreal) return false;
    try {
      return await this.surreal.withCompany(companyId, async (db) => {
        const row = await queryFirst<{ cancelRequested?: boolean }>(
          db,
          `SELECT cancelRequested FROM job_run
            WHERE runId = $runId AND companyId = $companyId LIMIT 1`,
          { runId, companyId },
        );
        return row?.cancelRequested === true;
      });
    } catch {
      return false;
    }
  }

  /**
   * Cross-tenant list — admin overview. Filters by jobType / status /
   * since are optional. Always sorts newest first; caps at `limit`
   * per tenant before merging so a single noisy tenant can't crowd
   * out the rest.
   */
  async list(filter: {
    jobType?: JobType;
    status?: JobStatus;
    since?: string;
    limit?: number;
    companyId?: string;
  }): Promise<JobRunRow[]> {
    if (!this.persistEnabled || !this.surreal || !this.apiKeys) return [];
    const limit = Math.min(Math.max(filter.limit ?? 50, 1), 500);
    const tenants = filter.companyId ? [filter.companyId] : this.apiKeys.fanOutRoster();
    const where = buildJobRunListWhere(filter);
    const out: JobRunRow[] = [];
    for (const companyId of tenants) {
      const rows = await this.listTenantRows(companyId, where, limit);
      for (const r of rows) out.push(mapJobRunRow(r, companyId));
    }
    out.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    return out.slice(0, limit);
  }

  /** Query one tenant's job_run rows for the cross-tenant list. A per-tenant
   *  failure is logged and yields [] so one noisy tenant can't sink the rollup. */
  private async listTenantRows(
    companyId: string,
    where: { whereSql: string; params: Record<string, unknown> },
    limit: number,
  ): Promise<JobRunRawRow[]> {
    try {
      return await this.surreal!.withCompany(companyId, (db) =>
        queryRows<JobRunRawRow>(
          db,
          `SELECT ${JOB_RUN_LIST_COLUMNS}
               FROM job_run ${where.whereSql}
              ORDER BY startedAt DESC LIMIT ${limit}`,
          where.params,
        ),
      );
    } catch (e) {
      this.logger.warn(`job_run list failed for ${companyId}: ${(e as Error).message}`);
      return [];
    }
  }

  async get(runId: string, companyId: string): Promise<JobRunRow | null> {
    if (!this.persistEnabled || !this.surreal) return null;
    try {
      return await this.surreal.withCompany(companyId, async (db) => {
        const r = await queryFirst<JobRunRawRow>(
          db,
          `SELECT runId, jobType, status, triggeredBy, triggeredByActor,
                  startedAt, finishedAt, progress, payload, result, error,
                  cancelRequested, attempts, claimedBy, claimedAt,
                  leaseUntil, heartbeatAt, visibleAfter
             FROM job_run WHERE runId = $runId LIMIT 1`,
          { runId },
        );
        if (!r) return null;
        // Same projection as the cross-tenant list — reuse the mapper
        // instead of duplicating the datetime/null-coalesce shaping.
        return mapJobRunRow(r, companyId);
      });
    } catch (e) {
      this.logger.warn(`job_run get failed (${runId}): ${(e as Error).message}`);
      return null;
    }
  }

  observe() {
    return this.stream.asObservable();
  }
}
