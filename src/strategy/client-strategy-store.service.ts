import { supported, requiresRoots } from './independent-evidence';
import { experienceRecordId } from './experience-store.service';
import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { StringRecordId } from 'surrealdb';
import { SurrealService } from '../db/surreal.service';
import { EmbedderService } from '../ai/embedder.service';
import { spaceStamp } from '../ai/embedder/embedding-space';
import { cosineSimilaritySql } from '../common/vector-math';
import { isoString } from '../common/surreal-date';
import { clientStrategyOwnedBy, clientStrategyReadFence } from '../auth/experience-scope';
import type {
  RatedStrategy,
  RecallStrategiesRequest,
  RecallStrategiesResponse,
} from '../contracts/experience/experience.schema';
import { StrategyMemoryService } from './strategy-memory.service';
import {
  CLIENT_ACTIVATION_SUPPORT,
  CLIENT_RECALL_MAX_K,
  CLIENT_STRATEGY_ADVISORY,
  MERGE_NEIGHBOURS,
  activationStatus,
  clientShouldDeprecate,
  renderClientStrategyNote,
  storedText,
  type ClientPolarity,
  type ClientStrategyStatus,
  type DistilledClientItem,
  type MergeNeighbour,
} from './client-strategy';

const LINEAGE = 'sourceExperienceIds, textExperienceIds, nContradict';
interface StrategyRow {
  sourceExperienceIds?: unknown[];
  textExperienceIds?: unknown[];
  nContradict?: number;
  id: unknown;
  userId?: string | null;
  agentRole?: string;
  polarity?: string;
  title?: string;
  content?: string;
  status?: string;
  nSupport?: number;
  nHelpful?: number;
  nHarmful?: number;
  sim?: number;
  createdAt?: unknown;
  lastValidatedAt?: unknown;
}

/** A new strategy from one distill item. */
export interface NewClientStrategy {
  owner: string | undefined;
  agentRole: string;
  item: DistilledClientItem;
  /** The supporting experiences (sourceExperienceIds). */
  supportIds: string[];
  /** Every experience the model was shown when it wrote the text. */
  textIds: string[];
  /** The recall key: the centroid of the supporting tasks' embeddings. */
  embedding: number[] | undefined;
}

const FIELDS =
  'id, userId, agentRole, polarity, title, content, status, nSupport, nHelpful, nHarmful, ' +
  'createdAt, lastValidatedAt';

/**
 * client_strategy (0206): the client agents' distilled do/avoid lessons
 * (#1059 N+1). A table of its own, apart from Brain's inward
 * strategy_memory (maintainer decision 1). Every read goes through the
 * client fences in src/auth/experience-scope.ts: recall and rating see
 * the caller's own rows plus the tenant-shared ones, the distiller sees
 * exactly one owner's rows. Advice, never evidence: nothing here reaches
 * fact retrieval, search, citations or the answer cache.
 */
@Injectable()
export class ClientStrategyStoreService {
  private readonly logger = new Logger(ClientStrategyStoreService.name);

  constructor(
    private readonly surreal: SurrealService,
    private readonly embedder: EmbedderService,
    private readonly inward: StrategyMemoryService,
  ) {}

  /**
   * recall_strategies: at most two active strategies above the similarity
   * floor (STRATEGY_SIMILARITY_FLOOR, the inward lane's), under the user
   * fence, each rendered with the advisory framing and the sanitizer. The
   * cosine runs in SurrealDB against the strategy's task centroid.
   */
  async recall(companyId: string, req: RecallStrategiesRequest): Promise<RecallStrategiesResponse> {
    const fence = clientStrategyReadFence(req.userId, req.agentRole);
    const k = Math.min(req.k ?? CLIENT_RECALL_MAX_K, CLIENT_RECALL_MAX_K);
    const floor = this.inward.servingFloor();
    const q = await this.embedder.embed(storedText(req.task, 2000));
    const rows = await this.surreal.withCompany(companyId, async (db) => {
      const [out] = await db.query<[StrategyRow[]]>(
        `SELECT ${FIELDS}, ${LINEAGE}, ${cosineSimilaritySql('embedding', '$q')} AS sim
           FROM client_strategy
          WHERE ${fence.clause} AND status = 'active' AND embedding != NONE
          ORDER BY sim DESC
          LIMIT $k`,
        { q, k: req.agentRole && !requiresRoots(req.agentRole) ? k : k * 4, ...fence.params },
      );
      return supported(db, out ?? []);
    });
    const strategies = rows
      .filter((r) => typeof r.sim === 'number' && r.sim >= floor)
      .slice(0, k)
      .map((r) => {
        const polarity = polarityOf(r.polarity);
        const title = String(r.title ?? '');
        const content = String(r.content ?? '');
        return {
          strategyId: String(r.id),
          polarity,
          title,
          content,
          agentRole: String(r.agentRole ?? ''),
          shared: typeof r.userId !== 'string',
          similarity: r.sim as number,
          note: renderClientStrategyNote({ polarity, title, content }),
        };
      });
    return { advisory: CLIENT_STRATEGY_ADVISORY, strategies };
  }

  /**
   * rate_strategy: one served outcome. The counters move with an atomic
   * `+= 1` on a strategy the caller can see (a 404 otherwise); a helpful
   * rating validates it (the 90-day clock restarts), and harmful − helpful
   * ≥ 2 deprecates it.
   */
  async rate(
    companyId: string,
    args: {
      strategyId: string;
      helpful: boolean;
      experienceId?: string | undefined;
      userId?: string | undefined;
    },
  ): Promise<RatedStrategy> {
    const fence = clientStrategyReadFence(args.userId);
    const id = new StringRecordId(strategyRecordId(args.strategyId));
    const set = args.helpful
      ? 'nHelpful += 1, lastValidatedAt = time::now(), updatedAt = time::now()'
      : 'nHarmful += 1, updatedAt = time::now()';
    const row = await this.surreal.withCompany(companyId, async (db) => {
      const [targets] = await db.query<[StrategyRow[]]>(
        `SELECT userId, agentRole, status, ${LINEAGE} FROM $id WHERE ${fence.clause}`,
        { id, ...fence.params },
      );
      const target = targets?.[0];
      if (!target) return undefined;
      const vote = args.experienceId
        ? new StringRecordId(experienceRecordId(args.experienceId))
        : undefined;
      if (
        (requiresRoots(target.agentRole) && (!vote || target.status !== 'active')) ||
        !(await supported(db, [target], vote)).length
      )
        return undefined;
      const [rows] = await db.query<[StrategyRow[]]>(
        `UPDATE $id SET ${set} WHERE ${fence.clause}
          ${vote ? 'AND $vote NOT IN sourceExperienceIds AND $vote NOT IN textExperienceIds' : ''} RETURN AFTER`,
        { id, ...fence.params, ...(vote ? { vote } : {}) },
      );
      const updated = rows?.[0];
      if (!updated) return undefined;
      // Same-record, primary-key addressed: idempotent, and it reads the
      // counters as they are after this rating and any concurrent one.
      const [after] = await db.query<[StrategyRow[]]>(
        `UPDATE $id SET status = 'deprecated', updatedAt = time::now()
          WHERE status != 'deprecated' AND nHarmful - nHelpful >= 2
          RETURN AFTER`,
        { id },
      );
      return after?.[0] ?? updated;
    });
    if (!row) throw new NotFoundException(`Strategy ${args.strategyId} not found`);
    return {
      strategyId: String(row.id),
      status: statusOf(row.status),
      nHelpful: Number(row.nHelpful ?? 0),
      nHarmful: Number(row.nHarmful ?? 0),
    };
  }

  /**
   * The distiller's merge targets: one owner's live strategies for one role
   * (a user's own, or the tenant-shared ones), nearest the cluster first.
   */
  async neighbours(
    companyId: string,
    args: { owner: string | undefined; agentRole: string; vector: number[] | undefined },
  ): Promise<MergeNeighbour[]> {
    const owned = clientStrategyOwnedBy(args.owner);
    const rows = await this.surreal.withCompany(companyId, async (db) => {
      const [out] = await db.query<[StrategyRow[]]>(
        `SELECT ${FIELDS}, ${cosineSimilaritySql('embedding', '$q')} AS sim
           FROM client_strategy
          WHERE ${owned.clause} AND agentRole = $role AND status != 'deprecated'
          ORDER BY sim DESC
          LIMIT $k`,
        { q: args.vector ?? [], role: args.agentRole, k: MERGE_NEIGHBOURS, ...owned.params },
      );
      return out ?? [];
    });
    return rows.map(toNeighbour);
  }

  /**
   * The merge targets a harness batch showed, by id and in its order, as
   * they are now: a target deprecated or deleted since is undefined, so an
   * item that names it becomes a new strategy instead.
   */
  async neighboursByIds(
    companyId: string,
    args: { owner: string | undefined; ids: string[] },
  ): Promise<Array<MergeNeighbour | undefined>> {
    if (args.ids.length === 0) return [];
    const owned = clientStrategyOwnedBy(args.owner);
    const rows = await this.surreal.withCompany(companyId, async (db) => {
      const [out] = await db.query<[StrategyRow[]]>(
        `SELECT ${FIELDS} FROM $ids WHERE ${owned.clause} AND status != 'deprecated'`,
        { ids: args.ids.map((id) => new StringRecordId(strategyRecordId(id))), ...owned.params },
      );
      return out ?? [];
    });
    const byId = new Map(rows.map((r) => [String(r.id), toNeighbour(r)]));
    return args.ids.map((id) => byId.get(strategyRecordId(id)));
  }

  /** A new strategy: active once CLIENT_ACTIVATION_SUPPORT experiences back it (verified-one: at once). */
  async create(companyId: string, s: NewClientStrategy): Promise<string> {
    const nSupport = s.supportIds.length;
    const row: Record<string, unknown> = {
      agentRole: s.agentRole,
      polarity: s.item.polarity,
      title: storedText(s.item.title, 200),
      content: storedText(s.item.content, 1000),
      status: requiresRoots(s.agentRole) && nSupport < 2 ? 'candidate' : activationStatus(nSupport),
      nSupport,
      nContradict: s.item.contradict.length,
      sourceExperienceIds: s.supportIds.map((id) => new StringRecordId(id)),
      textExperienceIds: s.textIds.map((id) => new StringRecordId(id)),
      lastValidatedAt: new Date(),
      ...(s.owner !== undefined ? { userId: s.owner } : {}),
      ...(s.embedding ? { embedding: s.embedding, ...spaceStamp(this.embedder) } : {}),
    };
    const id = await this.surreal.withCompany(companyId, async (db) => {
      const [rows] = await db.query<[Array<{ id: unknown }>]>(
        `CREATE client_strategy CONTENT $row RETURN id`,
        { row },
      );
      return rows?.[0]?.id;
    });
    if (!id) throw new Error('client_strategy CREATE returned nothing');
    return String(id);
  }

  /**
   * The merge arm: the item teaches what this strategy already says. Its
   * text stays; its evidence grows by the new supporting experiences (a
   * union, so an experience never counts twice), and a candidate that now
   * reaches the activation support becomes active. Primary-key addressed.
   */
  async merge(
    companyId: string,
    args: { strategyId: string; supportIds: string[]; contradictions: number },
  ): Promise<void> {
    await this.surreal.withCompany(companyId, async (db) => {
      await db.query(
        `UPDATE $id SET
            sourceExperienceIds = array::union(sourceExperienceIds, $support),
            nSupport = array::len(array::union(sourceExperienceIds, $support)),
            nContradict += $contra,
            lastValidatedAt = time::now(),
            updatedAt = time::now();
         UPDATE $id SET status = 'active' WHERE status = 'candidate' AND nSupport >= $activate;`,
        {
          id: new StringRecordId(strategyRecordId(args.strategyId)),
          support: args.supportIds.map((id) => new StringRecordId(id)),
          contra: args.contradictions,
          activate: CLIENT_ACTIVATION_SUPPORT,
        },
      );
    });
  }

  /**
   * The lifecycle sweep on the dreams cadence: an active strategy with net
   * harm ≥ 2 or 90 days unvalidated is deprecated. A tenant's strategies
   * are a curated distillate (O(10²) rows), read whole.
   */
  async deprecateSweep(
    companyId: string,
    now: Date = new Date(),
  ): Promise<{ scanned: number; deprecated: number }> {
    return this.surreal.withCompany(companyId, async (db) => {
      const [rows] = await db.query<[StrategyRow[]]>(
        `SELECT ${FIELDS} FROM client_strategy WHERE status = 'active'`,
      );
      const stale = (rows ?? []).filter((r) =>
        clientShouldDeprecate(
          {
            nHelpful: Number(r.nHelpful ?? 0),
            nHarmful: Number(r.nHarmful ?? 0),
            createdAt: isoString(r.createdAt),
            ...(r.lastValidatedAt ? { lastValidatedAt: isoString(r.lastValidatedAt) } : {}),
          },
          now,
        ),
      );
      if (stale.length > 0) {
        await db.query(`UPDATE $ids SET status = 'deprecated', updatedAt = time::now()`, {
          ids: stale.map((r) => new StringRecordId(String(r.id))),
        });
        this.logger.log(
          `[client_strategy.sweep] companyId=${companyId} deprecated=${stale.length}/${rows?.length ?? 0}`,
        );
      }
      return { scanned: rows?.length ?? 0, deprecated: stale.length };
    });
  }
}

const STRATEGY_TAIL_RE = /^[A-Za-z0-9_]{1,64}$/;

/** `client_strategy:<tail>` from a full id or a bare tail; a 404 for anything else. */
export function strategyRecordId(raw: string): string {
  const tail = raw.startsWith('client_strategy:') ? raw.slice('client_strategy:'.length) : raw;
  if (!STRATEGY_TAIL_RE.test(tail)) throw new NotFoundException(`Strategy ${raw} not found`);
  return `client_strategy:${tail}`;
}

function toNeighbour(r: StrategyRow): MergeNeighbour {
  return {
    id: String(r.id),
    polarity: polarityOf(r.polarity),
    title: String(r.title ?? ''),
    content: String(r.content ?? ''),
    status: statusOf(r.status),
    nSupport: Number(r.nSupport ?? 0),
  };
}

function polarityOf(raw: unknown): ClientPolarity {
  return raw === 'avoid' ? 'avoid' : 'do';
}

function statusOf(raw: unknown): ClientStrategyStatus {
  return raw === 'active' || raw === 'deprecated' ? raw : 'candidate';
}
