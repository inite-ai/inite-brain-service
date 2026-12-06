import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { ApiKeyService } from '../auth/api-key.service';
import { SurrealService } from '../db/surreal.service';
import { RunJobs } from './run-jobs';

/** Rows deleted per statement, and per job run in all. */
export const RUN_RETENTION_BATCH = 500;
export const RUN_RETENTION_ROWS_PER_RUN = 20_000;
const RESUME_DELAY_MS = 60_000;

/** Minimal query surface: a tenant connection. */
export interface RunRetentionDb {
  query<T>(sql: string, params?: Record<string, unknown>): Promise<T>;
}

/**
 * What one expired run leaves behind, by table: everything written in it
 * except the facts it promoted (kept as their copies' origin; fenced, so
 * nobody reads them). Entities are never run rows (identity is
 * tenant-wide) and edges are not written in a run (edge-writer.ts).
 */
const RUN_ROW_SELECTS: ReadonlyArray<{ table: string; sql: string }> = [
  {
    table: 'knowledge_fact',
    sql: `SELECT VALUE id FROM knowledge_fact WHERE runId = $runId AND promotedAt IS NONE LIMIT $k`,
  },
  { table: 'episode', sql: `SELECT VALUE id FROM episode WHERE runId = $runId LIMIT $k` },
  {
    table: 'episode_segment',
    sql: `SELECT VALUE id FROM episode_segment WHERE runId = $runId LIMIT $k`,
  },
  {
    table: 'knowledge_edge',
    sql: `SELECT VALUE id FROM knowledge_edge WHERE runId = $runId LIMIT $k`,
  },
  {
    table: 'knowledge_entity',
    sql: `SELECT VALUE id FROM knowledge_entity WHERE runId = $runId LIMIT $k`,
  }, // Experiences a client agent recorded while acting in the run (0205,
  // #1059): scratch of the run like its notes; never distilled.
  {
    table: 'agent_experience',
    sql: `SELECT VALUE id FROM agent_experience WHERE runId = $runId LIMIT $k`,
  },
];

export interface RunSweep {
  /** Expired runs looked at. */
  runs: number;
  /** Rows hard-deleted. */
  deleted: number;
  /** Expired runs whose rows are all gone, removed from agent_run. */
  finished: number;
  /** True when the per-job row budget ran out first. */
  more: boolean;
}

/**
 * Sweep expired runs: hard-delete every unpromoted row, then the run.
 *
 * Two-step on purpose (`SELECT VALUE id … LIMIT` → `DELETE $ids`): on
 * SurrealDB 3.2.4 a DELETE whose WHERE is planned through an index can
 * silently match nothing (user-forget.service.ts), and the run columns are
 * indexed (0203). Deleting by explicit ids sidesteps the planner.
 *
 * Scratch keeps no tombstone (maintainer decision 5); the fact side tables
 * (fact_usage, feedback, outcomes) are not written for run facts by the
 * write path, and a forget still cascades by userId over whatever is left.
 */
export async function sweepExpiredRuns(
  db: RunRetentionDb,
  budget = RUN_RETENTION_ROWS_PER_RUN,
): Promise<RunSweep> {
  const [expired] = await db.query<[string[]]>(
    `SELECT VALUE runId FROM agent_run WHERE expiresAt <= time::now() LIMIT 100`,
  );
  const sweep: RunSweep = { runs: 0, deleted: 0, finished: 0, more: false };
  for (const runId of expired ?? []) {
    sweep.runs += 1;
    for (const { sql } of RUN_ROW_SELECTS) {
      for (;;) {
        if (sweep.deleted >= budget) {
          sweep.more = true;
          return sweep;
        }
        const [ids] = await db.query<[unknown[]]>(sql, { runId, k: RUN_RETENTION_BATCH });
        const batch = ids ?? [];
        if (batch.length === 0) break;
        await db.query(`DELETE $ids`, { ids: batch });
        sweep.deleted += batch.length;
        if (batch.length < RUN_RETENTION_BATCH) break;
      }
    }
    // Every row of the run is gone (the budget returns above otherwise).
    await db.query(`DELETE type::record('agent_run', $runId)`, { runId });
    sweep.finished += 1;
  }
  return sweep;
}

/**
 * The `run_retention` job (#1043): an hourly cron enqueues one job per
 * tenant (deduplicated per hour); the handler sweeps that tenant's expired
 * runs (sweepExpiredRuns) and enqueues its own continuation when the row
 * budget runs out. Runs on the worker, never a request path. Logs counts
 * only.
 */
@Injectable()
export class RunRetentionService implements OnModuleInit {
  private readonly logger = new Logger(RunRetentionService.name);

  constructor(
    private readonly surreal: SurrealService,
    private readonly apiKeys: ApiKeyService,
    @Optional() private readonly jobs?: RunJobs,
  ) {}

  onModuleInit(): void {
    this.jobs?.workerLoop?.register(
      'run_retention',
      async (ctx) => ({ ...(await this.runTenant(ctx.companyId)) }),
      { ttlSeconds: 600, maxAttempts: 3 },
    );
  }

  @Cron('17 * * * *', { timeZone: 'UTC' })
  async enqueueAll(): Promise<{ enqueued: number }> {
    const claim = this.jobs?.claim;
    if (!claim) return { enqueued: 0 };
    const hour = new Date().toISOString().slice(0, 13);
    let enqueued = 0;
    for (const companyId of this.apiKeys.fanOutRoster()) {
      try {
        const { created } = await claim.enqueue({
          jobType: 'run_retention',
          companyId,
          triggeredBy: 'cron',
          dedupKey: `run_retention_${hour}`,
        });
        if (created) enqueued++;
      } catch (e) {
        this.logger.warn(`enqueue run_retention for ${companyId} failed: ${(e as Error).message}`);
      }
    }
    return { enqueued };
  }

  async runTenant(companyId: string): Promise<RunSweep> {
    const sweep = await this.surreal.withCompany(companyId, (db) => sweepExpiredRuns(db));
    if (sweep.runs > 0) {
      this.logger.log(
        `run retention ${companyId}: runs=${sweep.runs} deleted=${sweep.deleted} finished=${sweep.finished} more=${sweep.more}`,
      );
    }
    if (sweep.more) await this.resume(companyId);
    return sweep;
  }

  private async resume(companyId: string): Promise<void> {
    const claim = this.jobs?.claim;
    if (!claim) return;
    const at = Math.ceil((Date.now() + RESUME_DELAY_MS) / RESUME_DELAY_MS) * RESUME_DELAY_MS;
    await claim.enqueue({
      jobType: 'run_retention',
      companyId,
      triggeredBy: 'manual',
      dedupKey: `run_retention_resume_${at}`,
      visibleAfter: new Date(at),
    });
  }
}
