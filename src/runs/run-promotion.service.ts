import { Injectable, Logger } from '@nestjs/common';
import type { Surreal } from 'surrealdb';
import { runOutsideRun } from '../auth/acting-run';
import { queryFirst } from '../db/surreal.service';
import { FactResolverService } from '../ingest/fact-resolver.service';
import { mcpAgentRecorder } from '../ingest/rest-recorder';
import type { PromoteRequest, Promotion, PromoteResponse } from '../contracts/runs/runs.schema';
import { assertTenantTarget, type RunCaller, RunStoreService } from './run-store.service';

/** A run fact as promotion reads it. */
interface RunFactRow {
  id: unknown;
  entityId: unknown;
  predicate: string;
  predicateAlias?: string | null;
  object: string;
  objectMeta?: Record<string, unknown> | null;
  confidence?: number | null;
  validFrom?: string | Date | null;
  validUntil?: string | Date | null;
  expectedUntil?: string | Date | null;
  source?: Record<string, unknown> | null;
  userId?: string | null;
  embedding?: number[] | null;
  status?: string | null;
  retractedAt?: unknown;
  runId?: string | null;
  promotedAt?: unknown;
}

/** Source fields that point into the run's own turns: they die with the run. */
const RUN_LOCAL_SOURCE_KEYS = ['episodeIds', 'conversationId', 'messageId', 'eventId'];

/**
 * The durable copy's source: the promoting agent as its recorder (which
 * grounds it, src/common/grounding-status.ts), the pointers that outlive
 * the run (evidence entries: URLs, documents, commits, external ids) and
 * where it came from. Pointers into the run's own turns are dropped: the
 * turns are deleted with the run (maintainer decision 4), and
 * `promotedFrom` may dangle after that by design.
 */
export function promotedSource(p: {
  source: Record<string, unknown> | null | undefined;
  factId: string;
  runId: string;
  actorId: string | undefined;
  note: string | undefined;
}): Record<string, unknown> {
  const source = { ...(p.source ?? {}) };
  for (const key of RUN_LOCAL_SOURCE_KEYS) delete source[key];
  const meta = (source.meta as Record<string, unknown> | undefined) ?? {};
  return {
    ...source,
    vertical: typeof source.vertical === 'string' ? source.vertical : 'run',
    recorder: mcpAgentRecorder(p.actorId),
    meta: {
      ...meta,
      promotedFrom: p.factId,
      promotedFromRun: p.runId,
      promotedBy: mcpAgentRecorder(p.actorId),
      ...(p.note ? { promotionNote: p.note } : {}),
    },
  };
}

const date = (v: string | Date | null | undefined): Date | undefined =>
  v === null || v === undefined ? undefined : new Date(v);

/**
 * Promotion (#1043, layer 3): a run finding becomes durable memory as a
 * COPY, never a re-tag (trust circles §3.8; the shareOutOfCircle template,
 * src/documents/commit-writer.service.ts). The copy goes through the normal
 * resolver outside the run, so it may supersede, compete with or
 * corroborate durable facts like any other write; the run fact stays in the
 * run, marked `promotedAt`, and survives retention as the copy's origin.
 *
 * Only the run's owner promotes (maintainer decision 3). The copy keeps the
 * run fact's user and the credential's circle, so promotion never widens a
 * fact by accident; `target: 'tenant'` widens a personal finding to
 * tenant-global memory, and only for a credential that could have written
 * tenant-global memory directly. The stored embedding is reused: no model
 * call.
 */
@Injectable()
export class RunPromotionService {
  private readonly logger = new Logger(RunPromotionService.name);

  constructor(
    private readonly runs: RunStoreService,
    private readonly resolver: FactResolverService,
  ) {}

  async promote(
    companyId: string,
    caller: RunCaller,
    req: { runId: string; body: PromoteRequest },
  ): Promise<PromoteResponse> {
    const { runId, body } = req;
    await this.runs.ownedRun(companyId, caller, runId);
    if (body.target === 'tenant') assertTenantTarget(caller);
    const promotions = await this.runs.withCompany(companyId, async (db) => {
      const out: Promotion[] = [];
      for (const factId of [...new Set(body.factIds)]) {
        out.push(await this.promoteOne(db, { companyId, caller, runId, factId, body }));
      }
      return out;
    });
    const n = promotions.filter((p) => p.outcome === 'promoted').length;
    this.logger.log(`[run.promote] ${companyId} ${runId} promoted=${n}/${promotions.length}`);
    return { runId, promotions };
  }

  private async promoteOne(
    db: Surreal,
    p: {
      companyId: string;
      caller: RunCaller;
      runId: string;
      factId: string;
      body: PromoteRequest;
    },
  ): Promise<Promotion> {
    const tail = p.factId.startsWith('knowledge_fact:')
      ? p.factId.slice('knowledge_fact:'.length)
      : p.factId;
    const row = await queryFirst<RunFactRow>(
      db,
      `SELECT id, entityId, predicate, predicateAlias, object, objectMeta, confidence,
              validFrom, validUntil, expectedUntil, source, userId, embedding, status,
              retractedAt, runId, promotedAt
         FROM type::record('knowledge_fact', $tail)`,
      { tail },
    );
    // Not this run's (or no such fact): the same answer, so an id outside
    // the run says nothing about what it is.
    if (!row || row.runId !== p.runId) return { factId: p.factId, outcome: 'not_found' };
    const factId = String(row.id);
    if (row.promotedAt) return { factId, outcome: 'already_promoted' };
    if (row.retractedAt || (row.status !== 'active' && row.status !== 'competing')) {
      return { factId, outcome: 'not_active' };
    }
    const userId = p.body.target === 'tenant' ? undefined : (row.userId ?? undefined);
    const { result } = await runOutsideRun(() =>
      this.resolver.resolve(db, {
        companyId: p.companyId,
        entityId: String(row.entityId),
        predicate: row.predicate,
        ...(row.predicateAlias ? { predicateAlias: row.predicateAlias } : {}),
        object: row.object,
        ...(row.objectMeta ? { objectMeta: row.objectMeta } : {}),
        confidence: row.confidence ?? 0.8,
        validFrom: date(row.validFrom) ?? new Date(),
        validUntil: date(row.validUntil),
        expectedUntil: date(row.expectedUntil),
        source: promotedSource({
          source: row.source,
          factId,
          runId: p.runId,
          actorId: p.caller.actorId,
          note: p.body.note,
        }),
        ...(row.embedding && row.embedding.length > 0
          ? { precomputedEmbedding: row.embedding }
          : {}),
        userId,
      }),
    );
    if (!result.factId) return { factId, outcome: 'forgotten', resolution: result.outcome };
    await db.query(`UPDATE $id SET promotedAt = time::now()`, { id: row.id });
    return {
      factId,
      outcome: 'promoted',
      promotedFactId: String(result.factId),
      resolution: String(result.outcome),
    };
  }
}
