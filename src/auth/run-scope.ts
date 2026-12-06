/**
 * The run scope (#1043): per-run memory for orchestrated subagents.
 *
 * A row written while acting in run R carries `runId = R` and, when it is
 * one agent's private working memory, `runAgent = A` (migration 0203).
 * `runId IS NONE` is durable memory, which is every row before #1043. The
 * fence is fail-closed and always on, for tenant-wide principals too: an
 * M2M dashboard that names no run never sees a run's scratch. That is the
 * deliberate difference from trust circles, whose rows a tenant-wide
 * principal outside the circle still reads.
 *
 * Composed into `scopeFenceSql` (src/auth/scope-visibility.ts), the one
 * place the narrowing fences ride next to the userId fence, so every read
 * that goes through `userReadFence`, `buildBaseWhere` or `scopeFenceSql`
 * carries it. Forget paths never call it: a forget must see every run.
 *
 * Release N ships the fence only; nothing acts in a run yet, so every
 * caller passes no acting run and every read is `runId IS NONE`.
 *
 * Pure module — no DB, no request context.
 */

/** The run (and slot within it) a principal is acting in. */
export interface ActingRun {
  runId: string;
  /** The agent slot; undefined = acting in the run as a whole (shared rows only). */
  agent?: string | undefined;
}

/** The run columns of a row, as read back from the database or a live payload. */
export interface RunScopedRow {
  runId?: string | null;
  runAgent?: string | null;
}

/**
 * The SQL run condition, bare (no leading `AND`), for seams that join
 * their conditions themselves:
 *
 *  - not acting: `runId IS NONE` (durable memory only);
 *  - acting as (R, A): durable memory, plus R's shared rows, plus A's own
 *    private rows; never another slot's.
 *
 * The bound parameter names are prefixed so they never collide with a
 * caller's own `$runId` (job_run uses that name).
 */
export function runCondition(acting?: ActingRun): {
  clause: string;
  params: Record<string, unknown>;
} {
  if (!acting) return { clause: 'runId IS NONE', params: {} };
  return {
    clause:
      '(runId IS NONE OR (runId = $actingRunId AND (runAgent IS NONE OR runAgent = $actingRunAgent)))',
    params: { actingRunId: acting.runId, actingRunAgent: acting.agent ?? null },
  };
}

/** `runCondition` as an AND-condition to append next to the userId fence. */
export function runFence(acting?: ActingRun): {
  clause: string;
  params: Record<string, unknown>;
} {
  const cond = runCondition(acting);
  return { clause: `AND ${cond.clause}`, params: cond.params };
}

/**
 * The in-memory twin of `runFence`, for reads whose fence is applied to
 * rows already in hand (the live stream). Same verdict as the SQL.
 */
export function visibleUnderRun(row: RunScopedRow, acting?: ActingRun): boolean {
  const runId = row.runId ?? null;
  if (runId === null) return true;
  if (!acting || runId !== acting.runId) return false;
  const runAgent = row.runAgent ?? null;
  return runAgent === null || runAgent === (acting.agent ?? null);
}

/**
 * The runs a user owns, for user forget (rule 4): every agent_run row
 * started under that user. Lives here, beside the run fence, so the
 * forget cascade carries no hand-written userId literal (fence-literal
 * gate).
 */
export function runsOwnedBy(userId: string): { clause: string; params: Record<string, unknown> } {
  return { clause: 'userId = $runOwner', params: { runOwner: userId } };
}
