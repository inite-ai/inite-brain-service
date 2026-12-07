import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { StringRecordId } from 'surrealdb';
import { SurrealService } from '../db/surreal.service';
import { EmbedderService } from '../ai/embedder.service';
import { spaceStamp } from '../ai/embedder/embedding-space';
import { actingRun, runScopeForWrite } from '../auth/acting-run';
import { pinUserScope } from '../auth/user-scope';
import {
  distillableExperienceCondition,
  distillTakerCondition,
  experienceReadFence,
} from '../auth/experience-scope';
import type {
  RecordExperienceRequest,
  RecordedExperience,
} from '../contracts/experience/experience.schema';
import { DISTILL_READ_LIMIT, storedText, type DistillExperience } from './client-strategy';

interface ExperienceRow {
  id: unknown;
  userId?: string | null;
  agentRole?: string;
  task?: string;
  taskEmbedding?: number[] | null;
  outcome?: string;
  verifiedBy?: string;
  steps?: Array<{ tool?: string; ok?: boolean; note?: string | null }> | null;
  lesson?: string | null;
  share?: string;
}

/** Who reads the distillable experiences: the server pass (every owner) or one harness taker. */
export type DistillReader = { kind: 'server' } | { kind: 'taker'; userId: string | undefined };

/**
 * agent_experience (0205): the raw record of a client agent's task and its
 * verified outcome (#1059). Never a fact — no fact lane, search leg,
 * citation or answer cache reads this table; the distill pass and the
 * user forget are its only readers besides the rating check.
 *
 * Writes are the caller's: the user is the token's (pinUserScope) and,
 * acting in a run (#1043), the row carries the run and slot and stays in
 * the run (experienceReadFence), and is never distilled.
 */
@Injectable()
export class ExperienceStoreService {
  private readonly logger = new Logger(ExperienceStoreService.name);

  constructor(
    private readonly surreal: SurrealService,
    private readonly embedder: EmbedderService,
  ) {}

  async record(companyId: string, input: RecordExperienceRequest): Promise<RecordedExperience> {
    const userId = pinUserScope(input.userId);
    const run = runScopeForWrite();
    const share = input.share ?? 'private';
    const task = storedText(input.task, 2000);
    const taskEmbedding = await this.embedder.embedForWrite(task);
    const steps = input.steps?.map((s) => ({
      tool: storedText(s.tool, 80),
      ok: s.ok,
      ...(s.note ? { note: storedText(s.note, 200) } : {}),
    }));
    const row: Record<string, unknown> = {
      agentRole: input.agentRole,
      task,
      taskEmbedding,
      ...spaceStamp(this.embedder),
      outcome: input.outcome,
      verifiedBy: input.verified.by,
      share,
      ...(userId !== undefined ? { userId } : {}),
      ...(run ? { runId: run.runId } : {}),
      ...(run?.runAgent !== undefined ? { runAgent: run.runAgent } : {}),
      ...(input.verified.ref ? { verifiedRef: storedText(input.verified.ref, 500) } : {}),
      ...(steps && steps.length > 0 ? { steps } : {}),
      ...(input.lesson ? { lesson: storedText(input.lesson, 500) } : {}),
    };
    const created = await this.surreal.withCompany(companyId, async (db) => {
      const [rows] = await db.query<[ExperienceRow[]]>(
        `CREATE agent_experience CONTENT $row RETURN id`,
        { row },
      );
      return rows?.[0];
    });
    if (!created) throw new Error('agent_experience CREATE returned nothing');
    const distillable =
      input.verified.by !== 'none' && !run && (share === 'tenant' || userId !== undefined);
    this.logger.log(
      `[experience.recorded] companyId=${companyId} id=${String(created.id)} ` +
        `outcome=${input.outcome} verified=${input.verified.by} run=${run ? 'yes' : 'no'}`,
    );
    return { experienceId: String(created.id), distillable };
  }

  /**
   * Whether the caller may see this experience (rate_strategy's optional
   * experienceId): the user fence and, acting in a run, the run fence.
   */
  async assertVisible(
    companyId: string,
    args: { experienceId: string; userId?: string | undefined },
  ): Promise<void> {
    const fence = experienceReadFence(args.userId, actingRun());
    const found = await this.surreal.withCompany(companyId, async (db) => {
      const [ids] = await db.query<[unknown[]]>(`SELECT VALUE id FROM $id WHERE ${fence.clause}`, {
        id: new StringRecordId(experienceRecordId(args.experienceId)),
        ...fence.params,
      });
      return (ids ?? []).length > 0;
    });
    if (!found) throw new NotFoundException(`Experience ${args.experienceId} not found`);
  }

  /**
   * The experiences the distill pass may read, oldest first, bounded per
   * tenant: verified, undistilled, durable, with an owner — and, for a
   * harness taker, only the ones that taker may read.
   */
  async distillable(companyId: string, reader: DistillReader): Promise<DistillExperience[]> {
    const taker = reader.kind === 'taker' ? distillTakerCondition(reader.userId) : undefined;
    return this.surreal.withCompany(companyId, async (db) => {
      const [rows] = await db.query<[ExperienceRow[]]>(
        `SELECT id, userId, agentRole, task, taskEmbedding, outcome, verifiedBy, steps, lesson, share
           FROM agent_experience
          WHERE ${distillableExperienceCondition()}${taker ? ` AND ${taker.clause}` : ''}
          ORDER BY createdAt ASC
          LIMIT $limit`,
        { limit: DISTILL_READ_LIMIT, ...(taker?.params ?? {}) },
      );
      return (rows ?? []).map(mapExperience);
    });
  }

  /**
   * The undistilled experiences behind a harness batch, in the order the
   * batch showed them; empty when any of them was distilled meanwhile (the
   * batch is then stale and applies nothing).
   */
  async undistilledByIds(companyId: string, ids: string[]): Promise<DistillExperience[]> {
    if (ids.length === 0) return [];
    const rows = await this.surreal.withCompany(companyId, async (db) => {
      const [out] = await db.query<[ExperienceRow[]]>(
        `SELECT id, userId, agentRole, task, taskEmbedding, outcome, verifiedBy, steps, lesson, share
           FROM $ids WHERE distilledAt IS NONE`,
        { ids: ids.map((id) => new StringRecordId(experienceRecordId(id))) },
      );
      return out ?? [];
    });
    const byId = new Map(rows.map((r) => [String(r.id), mapExperience(r)]));
    const ordered = ids.map((id) => byId.get(experienceRecordId(id)));
    return ordered.every((e) => e !== undefined) ? (ordered as DistillExperience[]) : [];
  }

  /** Stamp distilledAt: the pass read these, whatever it made of them. */
  async markDistilled(companyId: string, ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.surreal.withCompany(companyId, async (db) => {
      // Primary-key addressed (UPDATE $ids), never UPDATE … WHERE through
      // an index: the 3.2.4 trap 0182 and 0164 shipped.
      await db.query(`UPDATE $ids SET distilledAt = time::now()`, {
        ids: ids.map((id) => new StringRecordId(experienceRecordId(id))),
      });
    });
  }
}

const ID_TAIL_RE = /^[A-Za-z0-9_]{1,64}$/;

/**
 * `agent_experience:<tail>` from a full id or a bare tail; a 404 for
 * anything else, so a malformed id never reaches the query as a record of
 * some other table.
 */
export function experienceRecordId(raw: string): string {
  const tail = raw.startsWith('agent_experience:') ? raw.slice('agent_experience:'.length) : raw;
  if (!ID_TAIL_RE.test(tail)) throw new NotFoundException(`Experience ${raw} not found`);
  return `agent_experience:${tail}`;
}

function mapExperience(r: ExperienceRow): DistillExperience {
  const outcome =
    r.outcome === 'failure' || r.outcome === 'partial' ? r.outcome : ('success' as const);
  return {
    id: String(r.id),
    ...(typeof r.userId === 'string' ? { userId: r.userId } : {}),
    agentRole: String(r.agentRole ?? ''),
    task: String(r.task ?? ''),
    ...(Array.isArray(r.taskEmbedding) ? { taskEmbedding: r.taskEmbedding } : {}),
    outcome,
    verifiedBy: String(r.verifiedBy ?? 'none'),
    steps: (r.steps ?? []).map((s) => ({
      tool: String(s.tool ?? ''),
      ok: s.ok === true,
      ...(typeof s.note === 'string' ? { note: s.note } : {}),
    })),
    ...(typeof r.lesson === 'string' ? { lesson: r.lesson } : {}),
    share: r.share === 'tenant' ? 'tenant' : 'private',
  };
}
