/**
 * The run a request — or work done inside it — acts in (#1043, release
 * N+1): per-run memory for orchestrated subagents.
 *
 * run-scope.ts holds the pure fence; this module says WHICH run is in
 * force, the way circle-scope.ts does for circles:
 *
 *   - a connection: `?run=&agent=` or the `Brain-Run` / `Brain-Agent`
 *     headers, verified once by the run-context interceptor
 *     (src/runs/run-context.interceptor.ts) and left on the request
 *     context as `actingRun`;
 *   - one tool call: the `run` argument of a run-aware MCP tool, verified
 *     per call and entered with `runInRun` (Claude Code subagents share
 *     their parent's MCP connection, so the connection cannot name the
 *     slot);
 *   - a promotion: `runOutsideRun`, the one way a write leaves its run
 *     (a copy written beside the original, never a re-tag), the
 *     `runOutsideCircle` twin.
 *
 * A run is only ever put here after it was found open or unexpired and
 * owned by the caller (RunStoreService.actFor). Nothing here can widen a
 * read: acting in a run adds that run's rows to what the caller already
 * sees, and every fence keeps the user, tag and circle conditions.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { ConflictException } from '@nestjs/common';
import { getRequestContext } from '../common/request-context';
import { runCondition, runFence, type ActingRun } from './run-scope';

/** Where a write made while acting in a run lands. */
export type RunLayer = 'private' | 'run';

/** A verified run, as the fences and writers read it. */
export interface RunAct extends ActingRun {
  /**
   * Where writes go: `private` = the slot's own working memory (needs an
   * agent), `run` = shared by every agent of the run.
   */
  layer: RunLayer;
  /** The run's user: every row written in it keeps it (pinUserScope). */
  userId?: string | undefined;
  /** A closed run is read until it expires and takes no new writes. */
  closed?: boolean | undefined;
}

/** The run columns a writer stamps. `runAgent` absent = shared by the run. */
export interface RunWriteScope {
  runId: string;
  runAgent?: string | undefined;
}

/** `null` = explicitly outside any run (a promotion), even inside one. */
const store = new AsyncLocalStorage<{ run: RunAct | null }>();

/** Run `fn` acting in `run` (a verified per-call run). */
export function runInRun<T>(run: RunAct, fn: () => T): T {
  return store.run({ run }, fn);
}

/**
 * Run `fn` acting in NO run, even inside a request or call that acts in
 * one: what a promotion writes is durable memory, and what it reads to
 * settle the copy is the durable pool.
 */
export function runOutsideRun<T>(fn: () => T): T {
  return store.run({ run: null }, fn);
}

/**
 * The run the current work acts in: a per-call or promotion store wins
 * (including the empty one runOutsideRun sets), else the connection's.
 * Undefined = no run, today's behaviour.
 */
export function actingRun(): RunAct | undefined {
  const scoped = store.getStore();
  if (scoped !== undefined) return scoped.run ?? undefined;
  return getRequestContext()?.actingRun;
}

/**
 * The run fence for the run in force: `runFence(actingRun())`. A read
 * seam that should see the caller's run rows takes this; a background
 * pass keeps `runFence()`, durable only, whatever the context.
 */
export function actingRunFence(): { clause: string; params: Record<string, unknown> } {
  return runFence(actingRun());
}

/** `actingRunFence` bare (no leading `AND`), for seams that join their own conditions. */
export function actingRunCondition(): { clause: string; params: Record<string, unknown> } {
  return runCondition(actingRun());
}

/**
 * The run columns of a write made now, or undefined outside a run — the
 * `scopeForUser` of the run dimension, called by every writer that
 * stamps the run (facts, episodes, edges). A closed run refuses the
 * write rather than file it as durable memory.
 */
export function runScopeForWrite(): RunWriteScope | undefined {
  const run = actingRun();
  if (!run) return undefined;
  if (run.closed) throw new ConflictException('the run is closed and takes no new writes');
  return run.layer === 'private' && run.agent
    ? { runId: run.runId, runAgent: run.agent }
    : { runId: run.runId };
}
