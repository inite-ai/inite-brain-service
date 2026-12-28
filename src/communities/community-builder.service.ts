import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Surreal, StringRecordId } from 'surrealdb';
import { EmbedderService } from '../ai/embedder.service';
import { spaceStamp } from '../ai/embedder/embedding-space';
import { JobWorkerPool } from '../jobs/job-worker-pool.service';
import { withSpan } from '../common/tracing';
import { SUMMARY_GENERATOR } from '../compaction/compaction.service';
import type { FactToSummarize, SummaryGenerator } from '../compaction/summary-generator';
import { labelPropagationFromEdges } from './label-propagation';
import { policyFor } from '../ai/predicate-policy';
import { envFlagNotDisabled } from '../common/env-validation';
import { derivedVersionFence } from '../episodes/read-pin.service';
import { runFence } from '../auth/run-scope';

/**
 * CommunityBuilderService — clusters the tenant's entity graph into
 * topic communities (label propagation over `knowledge_edge`),
 * summarises each, and persists `community_node` + `community_member`.
 *
 * Borrowed from graphiti's community layer. The off-hours dreams loop
 * runs `run(db)` per tenant (gated by DREAMS_COMMUNITIES_ENABLED).
 *
 * WATERMARK (graphiti `summarize_saga`): each community records
 * `lastBuiltMaxEdgeAt` — the newest `knowledge_edge.createdAt` that fed
 * the cluster. On the next build, a community whose member set is
 * unchanged AND whose freshest internal edge is no newer than the stored
 * watermark is REUSED verbatim — no re-summarisation, no embedding spend.
 * Only genuinely changed clusters re-pay the cost.
 *
 * Stateless: the caller (DreamsService) owns connection + tenant scoping.
 */
@Injectable()
export class CommunityBuilderService {
  private readonly logger = new Logger(CommunityBuilderService.name);
  private readonly enabled: boolean;
  private readonly minSize: number;
  private readonly maxIterations: number;
  private readonly summaryMaxMembers: number;
  private readonly offloadMinEdges: number;

  // eslint-disable-next-line max-params -- Nest DI constructor; each param is an injection token and cannot be folded into an options object without breaking DI
  constructor(
    private readonly config: ConfigService,
    private readonly embedder: EmbedderService,
    @Inject(SUMMARY_GENERATOR)
    private readonly summaryGenerator: SummaryGenerator,
    // @Optional so the positional unit tests (no DI) can omit it. In
    // production the @Global JobsModule provides it; when absent or
    // disabled the propagation simply runs in-thread as before.
    @Optional() private readonly workerPool?: JobWorkerPool,
  ) {
    this.enabled = envFlagNotDisabled(this.config.get<string>('DREAMS_COMMUNITIES_ENABLED'));
    this.minSize = parseInt(this.config.get<string>('COMMUNITIES_MIN_SIZE', '3'), 10);
    this.maxIterations = parseInt(this.config.get<string>('COMMUNITIES_MAX_ITERATIONS', '10'), 10);
    this.summaryMaxMembers = parseInt(
      this.config.get<string>('COMMUNITIES_SUMMARY_MAX_MEMBERS', '10'),
      10,
    );
    this.offloadMinEdges = parseInt(
      this.config.get<string>('COMMUNITIES_LP_OFFLOAD_MIN_EDGES', '2000'),
      10,
    );
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  /**
   * Build (or incrementally refresh) communities for ONE tenant over the
   * passed `db` handle. Idempotent: a second run with no graph change
   * reuses every community via the watermark and creates/deletes nothing.
   */
  async run(db: Surreal, derivedVersion: string | null = null): Promise<CommunityBuildResult> {
    const result: CommunityBuildResult = {
      communitiesBuilt: 0,
      communitiesReused: 0,
      communitiesRemoved: 0,
      entitiesClustered: 0,
    };
    if (!this.enabled) return { ...result, graphState: 'disabled' };

    // Tenant-level short-circuit (0061): probe the live-edge signature
    // (count + newest createdAt) with one aggregate query; when nothing
    // changed since the last full pass, skip the edge load + clustering
    // entirely. The per-cluster watermark below only saves the
    // summarize/embed step — the O(E) materialisation and O(V+E)
    // propagation were paid every night regardless.
    const signature = await this.probeGraphSignature(db);
    if (signature && (await this.signatureUnchanged(db, signature))) {
      this.logger.log(
        `[communities] graph unchanged (edges=${signature.liveEdgeCount}, maxEdgeAt=${signature.maxEdgeAt ?? 'none'}) — skipping rebuild`,
      );
      return { ...result, graphState: 'unchanged', liveEdges: signature.liveEdgeCount };
    }

    const edges = await this.loadEdges(db);
    result.liveEdges = edges.length;
    result.graphState = edges.length ? 'evaluated' : 'empty';
    if (edges.length === 0) {
      // No edges → no communities. Still drop any stale ones left over
      // from a prior denser graph so the scope doesn't serve ghosts.
      result.communitiesRemoved = await this.removeAllCommunities(db);
      return result;
    }

    const clusters = (await this.computeClusters(edges)).filter((c) => c.length >= this.minSize);

    // Per-cluster newest internal edge (event-time watermark). An edge is
    // "internal" when both endpoints sit in the same cluster.
    const clusterOf = new Map<string, number>();
    clusters.forEach((members, i) => members.forEach((m) => clusterOf.set(m, i)));
    const maxEdgeAt: Array<string | null> = clusters.map(() => null);
    for (const e of edges) {
      const ci = clusterOf.get(e.from);
      if (ci === undefined || clusterOf.get(e.to) !== ci) continue;
      if (e.createdAt && (maxEdgeAt[ci] === null || e.createdAt > maxEdgeAt[ci]!)) {
        maxEdgeAt[ci] = e.createdAt;
      }
    }

    const existing = await this.loadExistingCommunities(db);
    const matchedExistingIds = new Set<string>();

    for (const [i, members] of clusters.entries()) {
      result.entitiesClustered += members.length;
      const signature = members.join('|');
      const prior = existing.get(signature);

      // WATERMARK skip: identical member set and no newer internal edge.
      if (
        prior &&
        prior.lastBuiltMaxEdgeAt &&
        maxEdgeAt[i] &&
        prior.lastBuiltMaxEdgeAt >= maxEdgeAt[i]!
      ) {
        matchedExistingIds.add(prior.id);
        result.communitiesReused++;
        continue;
      }

      // (Re)build this cluster. If a community with the identical member
      // set existed (but is now stale), delete it first so we don't leave
      // a duplicate.
      if (prior) {
        await this.deleteCommunity(db, prior.id);
        matchedExistingIds.add(prior.id);
      }
      const built = await withSpan(
        'communities.build_one',
        () => this.buildCommunity(db, members, maxEdgeAt[i] ?? null, derivedVersion),
        { 'community.size': members.length },
      );
      if (built) result.communitiesBuilt++;
    }

    // Remove communities whose member set no longer corresponds to any
    // current cluster (the graph drifted).
    for (const [, prior] of existing) {
      if (matchedExistingIds.has(prior.id)) continue;
      await this.deleteCommunity(db, prior.id);
      result.communitiesRemoved++;
    }

    // Persist the signature captured BEFORE the pass — edges landing
    // mid-pass make next night's probe differ and re-trigger a build.
    if (signature) await this.saveGraphSignature(db, signature);

    this.logger.log(
      `[communities] built=${result.communitiesBuilt} reused=${result.communitiesReused} ` +
        `removed=${result.communitiesRemoved} entitiesClustered=${result.entitiesClustered}`,
    );
    return result;
  }

  /**
   * Cluster the edge list — off the main thread when the worker pool is
   * available AND the graph is big enough to be worth the postMessage
   * round-trip (COMMUNITIES_LP_OFFLOAD_MIN_EDGES; 0 = never offload).
   * labelPropagation is pure and deterministic, so both paths produce
   * identical clusters; a pool failure falls back in-thread and is
   * invisible to the output (warn-logged only).
   */
  private async computeClusters(edges: EdgeRow[]): Promise<string[][]> {
    const lpEdges = edges.map((e) => ({
      from: e.from,
      to: e.to,
      weight: e.weight,
    }));
    if (
      this.offloadMinEdges > 0 &&
      lpEdges.length >= this.offloadMinEdges &&
      this.workerPool?.enabled()
    ) {
      try {
        const out = await this.workerPool.run<{ clusters: string[][] }>(resolveWorkerJobPath(), {
          edges: lpEdges,
          maxIterations: this.maxIterations,
        });
        if (Array.isArray(out?.clusters)) return out.clusters;
        this.logger.warn(
          '[communities] worker-pool label propagation returned a malformed result; falling back in-thread',
        );
      } catch (e) {
        this.logger.warn(
          `[communities] worker-pool label propagation failed (${(e as Error).message}); falling back in-thread`,
        );
      }
    }
    return labelPropagationFromEdges(lpEdges, this.maxIterations);
  }

  /**
   * Live-edge signature in one aggregate round-trip. Returns null on
   * any error — the caller then runs the full pass (fail-open: the
   * short-circuit is a cost gate, never a correctness gate).
   */
  private async probeGraphSignature(db: Surreal): Promise<GraphSignature | null> {
    try {
      const [rows] = await db.query<[Array<{ c: number; maxAt: unknown }>]>(
        `SELECT count() AS c, time::max(createdAt) AS maxAt
           FROM knowledge_edge
          WHERE invalidatedAt IS NONE AND userId IS NONE AND (scope ?? []) = []
            ${runFence().clause}
          GROUP ALL`,
      );
      const row = ((rows as Array<{ c: number; maxAt: unknown }>) ?? [])[0];
      return {
        liveEdgeCount: row ? Number(row.c) : 0,
        maxEdgeAt: row?.maxAt ? String(row.maxAt) : null,
        minSize: this.minSize,
      };
    } catch (e) {
      this.logger.warn(
        `[communities] signature probe failed (${(e as Error).message}); running full pass`,
      );
      return null;
    }
  }

  private async signatureUnchanged(db: Surreal, sig: GraphSignature): Promise<boolean> {
    try {
      const [rows] = await db.query<
        [Array<{ liveEdgeCount: number; maxEdgeAt: unknown; minSize: number }>]
      >(`SELECT liveEdgeCount, maxEdgeAt, minSize FROM community_build_state`);
      const prior = ((rows as Array<{
        liveEdgeCount: number;
        maxEdgeAt: unknown;
        minSize: number;
      }>) ?? [])[0];
      if (!prior) return false;
      return (
        Number(prior.liveEdgeCount) === sig.liveEdgeCount &&
        (prior.maxEdgeAt ? String(prior.maxEdgeAt) : null) === sig.maxEdgeAt &&
        Number(prior.minSize) === sig.minSize
      );
    } catch {
      return false;
    }
  }

  private async saveGraphSignature(db: Surreal, sig: GraphSignature): Promise<void> {
    try {
      await db.query(
        `UPSERT community_build_state:singleton SET
           liveEdgeCount = $c, maxEdgeAt = $maxAt,
           minSize = $minSize, updatedAt = time::now()`,
        {
          c: sig.liveEdgeCount,
          maxAt: sig.maxEdgeAt ? new Date(sig.maxEdgeAt) : undefined,
          minSize: sig.minSize,
        },
      );
    } catch (e) {
      this.logger.warn(`[communities] signature save failed: ${(e as Error).message}`);
    }
  }

  /**
   * Load every live tenant-global entity-entity edge — no user, and no
   * circle or team tag: a community summary is read tenant-wide, so a
   * group's rows must not fold into it (G6). Mirrors ppr.ts
   * edge-load. Communities are a tenant-wide structure, so a user's
   * personal edges (0153) do not shape them — the fail-closed half of
   * the 0055 fence.
   */
  private async loadEdges(db: Surreal): Promise<EdgeRow[]> {
    type Raw = { in: unknown; out: unknown; weight?: number; createdAt?: unknown };
    const [rows] = await db.query<[Raw[]]>(
      `SELECT in, out, weight, createdAt FROM knowledge_edge
         WHERE invalidatedAt IS NONE AND userId IS NONE AND (scope ?? []) = []
           ${runFence().clause}`,
    );
    return ((rows as Raw[]) ?? []).map((r) => ({
      from: String(r.in),
      to: String(r.out),
      weight: typeof r.weight === 'number' ? r.weight : 1.0,
      createdAt: toIso(r.createdAt),
    }));
  }

  private async loadExistingCommunities(db: Surreal): Promise<Map<string, ExistingCommunity>> {
    type Raw = { id: unknown; lastBuiltMaxEdgeAt?: unknown };
    const [rows] = await db.query<[Raw[]]>(`SELECT id, lastBuiltMaxEdgeAt FROM community_node`);
    const comms = (rows as Raw[]) ?? [];
    const out = new Map<string, ExistingCommunity>();
    if (comms.length === 0) return out;

    // One batched member fetch instead of one query per community (N+1).
    const cids = comms.map((r) => new StringRecordId(String(r.id)));
    const [memberRows] = await db.query<[Array<{ in: unknown; out: unknown }>]>(
      `SELECT in, out FROM community_member WHERE in INSIDE $cids`,
      { cids },
    );
    const membersByComm = new Map<string, string[]>();
    for (const m of (memberRows as Array<{ in: unknown; out: unknown }>) ?? []) {
      const cid = String(m.in);
      const arr = membersByComm.get(cid);
      if (arr) arr.push(String(m.out));
      else membersByComm.set(cid, [String(m.out)]);
    }
    for (const r of comms) {
      const cid = String(r.id);
      const members = (membersByComm.get(cid) ?? []).sort();
      out.set(members.join('|'), {
        id: cid,
        lastBuiltMaxEdgeAt: toIso(r.lastBuiltMaxEdgeAt) || null,
      });
    }
    return out;
  }

  /** Summarise + embed + persist one community and its member edges. */
  // eslint-disable-next-line max-params
  private async buildCommunity(
    db: Surreal,
    members: string[],
    maxEdgeAt: string | null,
    derivedVersion: string | null,
  ): Promise<boolean> {
    const { label, summaryInput } = await this.gatherMemberContext(db, members, derivedVersion);
    const summary = await this.summaryGenerator.generate(summaryInput);
    // A cluster whose members hold no fact this pass can read has nothing
    // to summarise, and a community with no summary is nothing a reader
    // can find. It used to be written anyway, with a NULL embedding that
    // option<array<float>> rejects — and that one row failed the whole
    // nightly dreams job, every night, on a tenant whose memory is
    // personal (the pass reads tenant-global facts).
    if (!summary) return false;
    // Write-guarded: persisted as community_node.summaryEmbedding.
    const summaryEmbedding = await this.embedder.embedForWrite(summary);

    // lastBuiltMaxEdgeAt is option<datetime>: OMIT it (leave NONE) when the
    // cluster has no dated internal edge, rather than passing NULL — a JS
    // null does not satisfy option<datetime> on a SCHEMAFULL field. The
    // field is last in CONTENT so the conditional comma stays simple. A JS
    // Date serialises as a native datetime (a `d$param` cast won't parse
    // inside a CONTENT value).
    const params: Record<string, unknown> = {
      label,
      summary,
      count: members.length,
    };
    // Same rule as lastBuiltMaxEdgeAt below: an absent vector is omitted
    // (NONE), never bound as NULL.
    let embeddingClause = '';
    if (Array.isArray(summaryEmbedding)) {
      embeddingClause =
        '\n         summaryEmbedding: $embedding,\n         embeddingSpaceId: $embeddingSpaceId,';
      params.embedding = summaryEmbedding;
      Object.assign(params, spaceStamp(this.embedder));
    }
    let edgeClause = '';
    if (maxEdgeAt) {
      edgeClause = ',\n         lastBuiltMaxEdgeAt: $maxEdgeAt';
      params.maxEdgeAt = new Date(maxEdgeAt);
    }
    const [created] = await db.query<[Array<{ id: unknown }>]>(
      `CREATE community_node CONTENT {
         label: $label,
         summary: $summary,${embeddingClause}
         memberCount: $count,
         algorithm: 'label_propagation',
         builtAt: time::now(),
         lastBuiltAt: time::now()${edgeClause}
       }`,
      params,
    );
    const cid = String(((created as Array<{ id: unknown }>) ?? [])[0]?.id ?? '');
    if (!cid) throw new Error('community_node CREATE returned no id');

    // Batch all member edges into one round-trip: a multi-statement query
    // with indexed params (avoids a per-member round-trip; a SurrealQL FOR
    // loop has a known scoping gotcha we sidestep here).
    if (members.length > 0) {
      const relateParams: Record<string, unknown> = {
        cid: new StringRecordId(cid),
      };
      const stmts = members
        .map((eid, i) => {
          relateParams[`e${i}`] = new StringRecordId(eid);
          return `RELATE $cid->community_member->$e${i} SET addedAt = time::now();`;
        })
        .join('\n');
      await db.query(stmts, relateParams);
    }
    return true;
  }

  /**
   * Build the summary input for a community: the highest-degree member's
   * canonical name becomes the label; a bounded sample of members'
   * top-confidence facts feeds the SummaryGenerator. Reusing the
   * (entity-shaped) FactToSummarize contract keeps us on the existing
   * SUMMARY_GENERATOR — concat by default, LLM behind the flag.
   */
  private async gatherMemberContext(
    db: Surreal,
    members: string[],
    derivedVersion: string | null,
  ): Promise<{ label: string; summaryInput: FactToSummarize[] }> {
    const fence = derivedVersionFence(derivedVersion);
    const sample = members.slice(0, this.summaryMaxMembers);
    const ridSample = sample.map((m) => new StringRecordId(m));

    // Member display names — label off the first, summary lists the rest.
    const [nameRows] = await db.query<[Array<{ id: unknown; canonicalName: string }>]>(
      `SELECT id, canonicalName FROM knowledge_entity
         WHERE id INSIDE $ids AND userId IS NONE AND (scope ?? []) = []
           ${runFence().clause}`,
      { ids: ridSample },
    );
    const names = (nameRows as Array<{ id: unknown; canonicalName: string }>) ?? [];
    const label = names[0]?.canonicalName ?? `community of ${members.length} entities`;

    const [factRows] = await db.query<[Array<RawFact>]>(
      // Deterministic tiebreakers after confidence: a cluster's facts often
      // share one confidence (e.g. a batch of name facts all at 0.95), so
      // ORDER BY confidence alone left the row order DB-dependent. That made
      // the concat summary — and thus its embedding — vary run-to-run, so the
      // cosine of an unrelated query against it flipped sign across
      // environments and intermittently fell below minSimilarity:0 (a CI-only
      // flake in the communities search e2e). A fully-ordered projection makes
      // the summary, and every downstream similarity, reproducible.
      `SELECT entityId, predicate, object, confidence, validFrom, validUntil
         FROM knowledge_fact
         WHERE entityId INSIDE $ids
           AND status = 'active'
           AND retractedAt IS NONE
           AND userId IS NONE AND (scope ?? []) = []
           ${runFence().clause}
           ${fence.clause}
         ORDER BY confidence DESC, validFrom ASC, predicate ASC, object ASC
         LIMIT 60`,
      { ids: ridSample, ...fence.params },
    );
    // The community summary is persisted and read tenant-wide with only
    // brain:read — it can carry no per-caller redaction. So a PII-classed
    // fact's `object` (address/dob) baked into the summary would leak to
    // every reader without brain:read_pii. Drop requiresScope predicates
    // at build time (over-fetch to 60 so the visible 40 stay full), and
    // pin to the tenant-global scope (personal facts never fold in).
    //
    // Per-caller ABAC row-rules can't apply here either: the summary is one
    // pre-built blob shared across callers, not a set of rows evaluated at
    // read time. The build-time PII/scope filter above is the enforceable
    // approximation; a per-caller source-deny can't retro-scrub a baked
    // summary. Documented limitation while DREAMS_COMMUNITIES matures.
    const summaryInput: FactToSummarize[] = ((factRows as RawFact[]) ?? [])
      .filter((f) => !policyFor(f.predicate).requiresScope)
      .slice(0, 40)
      .map((f) => ({
        factId: String(f.entityId),
        predicate: f.predicate,
        object: f.object,
        validFrom: toIso(f.validFrom),
        ...(f.validUntil ? { validUntil: toIso(f.validUntil) } : {}),
        confidence: typeof f.confidence === 'number' ? f.confidence : 0.5,
      }));
    return { label, summaryInput };
  }

  private async deleteCommunity(db: Surreal, cid: string): Promise<void> {
    const rid = new StringRecordId(cid);
    await db.query(`DELETE community_member WHERE in = $cid`, { cid: rid });
    await db.query(`DELETE $cid`, { cid: rid });
  }

  private async removeAllCommunities(db: Surreal): Promise<number> {
    const [rows] = await db.query<[Array<{ id: unknown }>]>(`SELECT id FROM community_node`);
    const ids = ((rows as Array<{ id: unknown }>) ?? []).map((r) => String(r.id));
    for (const cid of ids) await this.deleteCommunity(db, cid);
    return ids.length;
  }
}

export interface CommunityBuildResult {
  graphState?: 'disabled' | 'unchanged' | 'empty' | 'evaluated';
  liveEdges?: number;
  communitiesBuilt: number;
  communitiesReused: number;
  communitiesRemoved: number;
  entitiesClustered: number;
}

interface EdgeRow {
  from: string;
  to: string;
  weight: number;
  createdAt: string;
}

/** Live-edge signature for the tenant-level rebuild short-circuit (0061). */
interface GraphSignature {
  liveEdgeCount: number;
  maxEdgeAt: string | null;
  minSize: number;
}

interface ExistingCommunity {
  id: string;
  lastBuiltMaxEdgeAt: string | null;
}

interface RawFact {
  entityId: unknown;
  predicate: string;
  object: string;
  confidence: number;
  validFrom: unknown;
  validUntil?: unknown;
}

/**
 * Locate the label-propagation worker-job module for the pool — the
 * same .js-exists-else-.ts resolution JobWorkerPool uses for its
 * runner: after nest build the handler compiles to .js alongside this
 * file; in dev / ts-jest only the .ts source exists and Node's native
 * type stripping loads it directly inside the pool worker.
 */
function resolveWorkerJobPath(): string {
  const distCandidate = join(__dirname, 'label-propagation.worker-job.js');
  if (existsSync(distCandidate)) return distCandidate;
  return join(__dirname, 'label-propagation.worker-job.ts');
}

/**
 * Normalise SurrealDB datetime / record values to a comparable ISO
 * string. ISO-8601 sorts lexicographically, so we compare watermarks as
 * plain strings. Empty string for nullish input.
 */
function toIso(v: unknown): string {
  if (v == null) return '';
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return new Date(v).toISOString();
  if (typeof (v as { toDate?: () => Date }).toDate === 'function') {
    return (v as { toDate: () => Date }).toDate().toISOString();
  }
  return String(v);
}
