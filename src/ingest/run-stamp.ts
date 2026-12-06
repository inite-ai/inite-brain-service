/**
 * The run stamp (#1043): a row written while acting in a run carries the
 * run (and the slot, for private working memory) in `runId` / `runAgent`
 * (migration 0203).
 *
 * The fact CREATE lives in `fn::settle_fact`, which takes the run only to
 * pick its prior pool (0204); the columns are mirrored onto the rows it
 * returned in a follow-up `UPDATE $ids`, the stampFactScope idiom. Unlike
 * the personal scope stamp, this one fails CLOSED: a run row's run is the
 * only fence that keeps scratch out of durable memory, so a failed stamp
 * deletes the rows it could not stamp and fails the write.
 */
import { Logger } from '@nestjs/common';
import { StringRecordId } from 'surrealdb';
import type { RunWriteScope } from '../auth/acting-run';
import { idTailOf } from './ingest-utils';

interface StampDb {
  query: <T>(sql: string, params?: Record<string, unknown>) => Promise<T>;
}

const logger = new Logger('RunStamp');

/** The `SET` clause and params for a run write scope. */
export function runStampSet(run: RunWriteScope): { set: string; params: Record<string, unknown> } {
  return run.runAgent !== undefined
    ? {
        set: 'runId = $stampRunId, runAgent = $stampRunAgent',
        params: { stampRunId: run.runId, stampRunAgent: run.runAgent },
      }
    : { set: 'runId = $stampRunId', params: { stampRunId: run.runId } };
}

/** Stamp the run on the fact rows a settlement returned; no-op outside a run. */
export async function stampFactRun(
  db: StampDb,
  run: RunWriteScope | undefined,
  factIds: ReadonlyArray<unknown>,
): Promise<void> {
  if (!run) return;
  const ids = [...new Set(factIds.filter((id) => id !== undefined && id !== null).map(String))].map(
    (id) => new StringRecordId(`knowledge_fact:${idTailOf(id)}`),
  );
  if (ids.length === 0) return;
  const { set, params } = runStampSet(run);
  try {
    await db.query(`UPDATE $ids SET ${set}`, { ids, ...params });
  } catch (e) {
    logger.warn(
      `run stamp failed on ${ids.length} fact(s); removing them: ${(e as Error).message}`,
    );
    await db.query(`DELETE $ids`, { ids });
    throw e;
  }
}
