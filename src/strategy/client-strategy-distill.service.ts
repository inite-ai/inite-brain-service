import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { harnessServesTenant } from '../common/model-source';
import { HarnessModeRefusal } from '../common/extraction-source';
import { runWithTenant } from '../common/tenant-context';
import { workExpiry, workNonce, type HarnessWork } from '../common/harness-work';
import { mintWorkToken, type ExperienceTokenPayload } from '../common/harness-work-token';
import { ClientStrategyStoreService } from './client-strategy-store.service';
import { ClientStrategyModelService } from './client-strategy-model.service';
import { ExperienceStoreService } from './experience-store.service';
import {
  CLIENT_DISTILL_SCHEMA,
  CLIENT_DISTILL_SYSTEM,
  DISTILL_CLUSTERS_PER_PASS,
  centroid,
  clusterExperiences,
  parseDistillReply,
  renderDistillPrompt,
  type ExperienceCluster,
  type MergeNeighbour,
} from './client-strategy';

/** What one tenant's distill pass did. */
export interface ClientDistillStats {
  companyId: string;
  clusters: number;
  experiences: number;
  added: number;
  merged: number;
  /** Clusters a model call failed on; their experiences wait for the next pass. */
  failed: number;
  /** The tenant's reading belongs to its connected agent (harness / no plan). */
  harness: boolean;
}

/** What one submitted harness batch did. */
export interface ClientDistillSubmitOutcome {
  experiences: number;
  added: number;
  merged: number;
  /** The batch's experiences were distilled since it was taken: nothing applied. */
  stale: number;
}

/**
 * The client strategy distill pass (#1059 N+1), on the dreams cadence
 * (ClientStrategyCronService): undistilled, verified, durable experiences
 * are grouped per (owner, agent role) and task similarity, and each
 * cluster costs one model call that proposes at most two do/avoid
 * strategies. An item either merges into an existing strategy of the same
 * owner, role and polarity (its evidence grows, its text is never
 * rewritten) or becomes a new candidate, active at once when two
 * experiences back it. Every experience in a cluster is stamped
 * distilledAt, whatever the model made of it.
 *
 * Bounded: DISTILL_CLUSTERS_PER_PASS model calls per tenant per pass, each
 * through ClientStrategyModelService (its own spend-ledger site) inside the
 * tenant's context, so the per-tenant budget and plan gate apply.
 *
 * Harness mode (#819): a tenant whose reading belongs to its connected
 * agent is skipped here; the agent takes the same prompt and schema as
 * `experience_distill` work and its reply goes through the same apply.
 * Gated per tenant by what the tenant does, not by a flag: a tenant whose
 * agents record no verified experience has nothing to distill, and the
 * tenant's model source decides who reads.
 */
@Injectable()
export class ClientStrategyDistillService {
  private readonly logger = new Logger(ClientStrategyDistillService.name);

  constructor(
    private readonly experiences: ExperienceStoreService,
    private readonly strategies: ClientStrategyStoreService,
    private readonly model: ClientStrategyModelService,
  ) {}

  /** The tenant's lifecycle sweep (net harm, 90 days unvalidated), before its distill. */
  sweep(companyId: string): Promise<{ scanned: number; deprecated: number }> {
    return this.strategies.deprecateSweep(companyId);
  }

  /** One tenant's server-side pass. */
  async distillTenant(companyId: string): Promise<ClientDistillStats> {
    const stats: ClientDistillStats = {
      companyId,
      clusters: 0,
      experiences: 0,
      added: 0,
      merged: 0,
      failed: 0,
      harness: harnessServesTenant(companyId),
    };
    if (stats.harness) return stats;
    const pending = await this.experiences.distillable(companyId, { kind: 'server' });
    const clusters = clusterExperiences(pending).slice(0, DISTILL_CLUSTERS_PER_PASS);
    for (const cluster of clusters) {
      const neighbours = await this.neighboursOf(companyId, cluster);
      let reply: unknown;
      try {
        reply = await runWithTenant(companyId, () =>
          this.model.distill(renderDistillPrompt(cluster, neighbours)),
        );
      } catch (e) {
        if (e instanceof HarnessModeRefusal) {
          stats.harness = true;
          break;
        }
        stats.failed += 1;
        this.logger.warn(`client distill call failed (${companyId}): ${(e as Error).message}`);
        continue;
      }
      const applied = await this.apply(companyId, { cluster, neighbours, reply });
      stats.clusters += 1;
      stats.experiences += cluster.experiences.length;
      stats.added += applied.added;
      stats.merged += applied.merged;
    }
    if (stats.clusters > 0 || stats.failed > 0) {
      this.logger.log(
        `[client_strategy.distill] companyId=${companyId} clusters=${stats.clusters} ` +
          `experiences=${stats.experiences} added=${stats.added} merged=${stats.merged} failed=${stats.failed}`,
      );
    }
    return stats;
  }

  /**
   * Harness: the next cluster this taker may read — a user-bound taker its
   * own private experiences, a tenant-wide one the experiences shared with
   * the tenant — as the exact prompt and schema the server model gets.
   */
  async take(
    companyId: string,
    opts: { userId?: string | undefined; max?: number | undefined } = {},
  ): Promise<HarnessWork | null> {
    const pending = await this.experiences.distillable(companyId, {
      kind: 'taker',
      userId: opts.userId,
    });
    const cluster = clusterExperiences(pending)[0];
    if (!cluster) return null;
    const neighbours = await this.neighboursOf(companyId, cluster);
    const exp = workExpiry();
    const payload: ExperienceTokenPayload = {
      v: 2,
      t: 'experience_distill',
      c: companyId,
      ...(opts.userId !== undefined ? { u: opts.userId } : {}),
      g: [cluster.owner ?? '', cluster.agentRole],
      x: cluster.experiences.map((e) => e.id),
      s: neighbours.map((n) => n.id),
      n: workNonce(),
      exp,
    };
    this.logger.log(
      `harness work taken ${companyId}: experience_distill experiences=${cluster.experiences.length}`,
    );
    return {
      kind: 'experience_distill',
      token: mintWorkToken(payload),
      systemPrompt: CLIENT_DISTILL_SYSTEM,
      userContent: renderDistillPrompt(cluster, neighbours),
      schema: CLIENT_DISTILL_SCHEMA,
      items: cluster.experiences.length,
      expiresAt: new Date(exp * 1000).toISOString(),
    };
  }

  /** Harness: apply an agent's reply to a batch it took, exactly as the server's own. */
  async submit(
    companyId: string,
    payload: ExperienceTokenPayload,
    result: unknown,
  ): Promise<ClientDistillSubmitOutcome> {
    if (!Array.isArray((result as { items?: unknown } | null)?.items)) {
      throw new BadRequestException('result.items must be an array of strategy items');
    }
    const [ownerRaw, agentRole] = payload.g;
    const owner = ownerRaw === '' ? undefined : ownerRaw;
    const out: ClientDistillSubmitOutcome = {
      experiences: payload.x.length,
      added: 0,
      merged: 0,
      stale: 0,
    };
    const experiences = await this.experiences.undistilledByIds(companyId, payload.x);
    if (experiences.length === 0) {
      out.stale = payload.x.length;
      return out;
    }
    const neighbours = await this.strategies.neighboursByIds(companyId, {
      owner,
      ids: payload.s,
    });
    const applied = await this.apply(companyId, {
      cluster: { owner, agentRole, experiences },
      neighbours,
      reply: result,
    });
    out.added = applied.added;
    out.merged = applied.merged;
    this.logger.log(
      `harness work submitted ${companyId}: experience_distill experiences=${out.experiences} ` +
        `added=${out.added} merged=${out.merged}`,
    );
    return out;
  }

  private async neighboursOf(
    companyId: string,
    cluster: ExperienceCluster,
  ): Promise<MergeNeighbour[]> {
    return this.strategies.neighbours(companyId, {
      owner: cluster.owner,
      agentRole: cluster.agentRole,
      vector: centroid(cluster.experiences.map((e) => e.taskEmbedding)),
    });
  }

  /**
   * One cluster's reply, applied: merges and new strategies, then every
   * experience of the cluster stamped distilled. The text of a new
   * strategy was written from every experience the model was shown, so
   * all of them are its textExperienceIds (the forget recompute retires it
   * when any of their users is forgotten).
   */
  private async apply(
    companyId: string,
    args: {
      cluster: ExperienceCluster;
      neighbours: Array<MergeNeighbour | undefined>;
      reply: unknown;
    },
  ): Promise<{ added: number; merged: number }> {
    const { cluster, neighbours } = args;
    const ids = cluster.experiences.map((e) => e.id);
    const items = parseDistillReply(args.reply, {
      experiences: ids.length,
      neighbours,
    });
    let added = 0;
    let merged = 0;
    for (const item of items) {
      const supportIds = item.support.map((i) => ids[i]!);
      const target = item.mergeInto !== undefined ? neighbours[item.mergeInto] : undefined;
      if (target) {
        await this.strategies.merge(companyId, {
          strategyId: target.id,
          supportIds,
          contradictions: item.contradict.length,
        });
        merged += 1;
        continue;
      }
      await this.strategies.create(companyId, {
        owner: cluster.owner,
        agentRole: cluster.agentRole,
        item,
        supportIds,
        textIds: ids,
        embedding: centroid(item.support.map((i) => cluster.experiences[i]!.taskEmbedding)),
      });
      added += 1;
    }
    await this.experiences.markDistilled(companyId, ids);
    return { added, merged };
  }
}
