import type { Logger } from '@nestjs/common';
import { StringRecordId, type Surreal } from 'surrealdb';
import { inferredStamp } from '../common/assertion';
import { SurrealService, runTransaction } from '../db/surreal.service';
import { FactEmbeddingService } from '../ingest/fact-embedding.service';
import { spaceStamp } from '../ai/embedder/embedding-space';
import { scopeForUser, withSourceScope } from '../auth/scope-tags';
import { privacyComposerUserScopeEnabled } from '../common/privacy-flags';
import { emptyBatchOutcome, foldBatchOutcome, type BatchOutcome } from '../common/batch-outcome';
import { policyFor } from '../ai/predicate-policy';
import { runFence } from '../auth/run-scope';

/**
 * The shared skeleton of the write-time insight composers (aggregates,
 * arcs). Extracted in the V9 quality pass — the arc composer began as
 * an ~80% structural copy of the aggregate composer, and a third
 * composer would have made it three copies of the same swap
 * discipline. The kernel owns everything that MUST stay identical
 * across composers because it encodes invariants:
 *
 *   - entity selection: top-N fact-densest entities of the version's
 *     namespace, derived state excluded from the count;
 *   - per-entity error accounting (one entity's failure never fails
 *     the run — it lands in `skipped` with its reason);
 *   - paid-work-before-swap: the LLM proposal and the embeddings are
 *     computed BEFORE any delete, so a failure leaves the previous
 *     derived set intact;
 *   - the atomic swap: delete-by-recorder + insert share ONE
 *     transaction, so a retrieval landing mid-rerun sees the previous
 *     set or the new one, never an entity stripped of its rows.
 *
 * What stays in each composer is exactly its identity: the LLM
 * proposal call, per-proposal validity, and the row it writes.
 */

export interface FactRowLite {
  id: unknown;
  predicate: string;
  object: string;
  /** Scope tags — the trust circles a composed row must inherit. */
  scope?: string[];
  validFrom?: string | Date;
  /**
   * `source.episodeIds AS episodeIds` — the member's grounding stamp
   * (FLEXIBLE source, shape never guaranteed). Consumed by the
   * composers' buildRow under PROVENANCE_SUMMARY_EPISODE_STAMP.
   */
  episodeIds?: unknown;
  /**
   * 0055 user scope of the member fact (option column) — selected
   * unconditionally so the PRIVACY_COMPOSER_USER_SCOPE fold can decide
   * whether a proposal is global, single-user, or cross-user.
   */
  userId?: string;
}

/**
 * Day stamp of a fact's validFrom for prompts and validity gates. The
 * SDK decodes datetime columns to JS Dates (CBOR), whose String() form
 * ("Sat Aug 09 2026 …") would lose the year to a 10-char slice and
 * break distinct-day comparisons — normalize to ISO first.
 */
export function factDay(value?: string | Date): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value ?? '').slice(0, 10);
}

export interface InsightComposerSpec<P> {
  /** Row owner — the delete-by-recorder swap key. */
  recorder: string;
  /**
   * WHERE fragment excluding derived state from the SOURCE pool
   * (appended verbatim to both the entity-selection and the per-entity
   * facts query), with its bound params. Must at minimum exclude the
   * composer's own recorder.
   */
  sourceExclusionSql: string;
  sourceExclusionParams: Record<string, unknown>;
  /** Entities with fewer source facts are skipped without an LLM call. */
  minFacts: number;
  /** The paid proposal call — one per composed entity. */
  propose(name: string, factLines: string[]): Promise<P[]>;
  /** Per-proposal validity gate (member indexes, date spread, …). */
  valid(proposal: P, facts: FactRowLite[]): boolean;
  /** Text embedded for the row (already capped by the composer). */
  embeddingTextOf(proposal: P): string;
  /** The knowledge_fact row for one valid proposal. */
  buildRow(
    proposal: P,
    ctx: {
      entityId: StringRecordId;
      facts: FactRowLite[];
      vector: number[];
      version?: string | undefined;
    },
  ): Record<string, unknown>;
}

export interface ComposerRunResult {
  entities: number;
  written: number;
  skipped: Array<{ entityId: string; reason: string }>;
  /**
   * Proposals dropped by the PRIVACY_COMPOSER_USER_SCOPE cross-user
   * rule (≥2 distinct member-fact userIds — the deriver drop idiom).
   * Always 0 with the flag off.
   */
  droppedCrossUser: number;
  /** Units are entities (`failed[].key` is an entity id, retryable via `entityIds`). */
  outcome: BatchOutcome;
}

interface KernelDeps {
  surreal: SurrealService;
  embedding: FactEmbeddingService;
  logger: Logger;
}

type QueryDb = {
  query: <T>(sql: string, params?: Record<string, unknown>) => Promise<T>;
};

/**
 * Run one composer over the top-`entities` fact-densest entities of
 * the given derived namespace. With `version` set, sources come from
 * that namespace and rows are stamped with the same `derivedVersion` —
 * REQUIRED for a RETRIEVAL_DERIVED_VERSION-pinned world to see them.
 */
export async function runInsightComposer<P>(
  deps: KernelDeps,
  spec: InsightComposerSpec<P>,
  opts: {
    companyId: string;
    entities?: number | undefined;
    version?: string | undefined;
    /** Retry selector: compose exactly these entity ids, not the top-N. */
    entityIds?: string[] | undefined;
  },
): Promise<ComposerRunResult> {
  const { companyId } = opts;
  const entityCap = opts.entityIds
    ? opts.entityIds.length
    : Math.min(Math.max(opts.entities ?? 12, 1), 50);
  const version = opts.version?.trim() || undefined;
  const versionClause = version ? 'AND derivedVersion = $version' : 'AND derivedVersion IS NONE';
  const entityClause = opts.entityIds ? 'AND entityId INSIDE $entityIds' : '';
  const result: ComposerRunResult = {
    entities: 0,
    written: 0,
    skipped: [],
    droppedCrossUser: 0,
    outcome: emptyBatchOutcome(),
  };
  await deps.surreal.withCompany(companyId, async (db) => {
    const [tops] = await db.query<[Array<{ entityId: unknown; n: number }>]>(
      `SELECT entityId, count() AS n FROM knowledge_fact
        WHERE status = 'active'
          ${runFence().clause}
          ${spec.sourceExclusionSql}
          ${versionClause}
          ${entityClause}
        GROUP BY entityId ORDER BY n DESC LIMIT $k`,
      {
        k: entityCap,
        version,
        entityIds: opts.entityIds?.map((id) => new StringRecordId(id)),
        ...spec.sourceExclusionParams,
      },
    );
    for (const top of tops ?? []) {
      const entityId = String(top.entityId);
      try {
        const { written, droppedCrossUser } = await composeEntity(deps, db, {
          spec,
          entityId,
          version,
          versionClause,
        });
        result.entities += 1;
        result.written += written;
        result.droppedCrossUser += droppedCrossUser;
      } catch (e) {
        result.skipped.push({ entityId, reason: (e as Error).message });
        deps.logger.warn(
          `${spec.recorder} compose failed for ${entityId}: ${(e as Error).message}`,
        );
      }
    }
  });
  result.outcome = foldBatchOutcome({
    total: result.entities + result.skipped.length,
    succeeded: result.entities,
    failed: result.skipped.map((s) => ({ key: s.entityId, error: s.reason })),
  });
  return result;
}

async function composeEntity<P>(
  deps: KernelDeps,
  db: QueryDb,
  ctx: {
    spec: InsightComposerSpec<P>;
    entityId: string;
    version?: string | undefined;
    versionClause: string;
  },
): Promise<{ written: number; droppedCrossUser: number }> {
  const { spec, entityId, version, versionClause } = ctx;
  const [[entity]] = await db.query<[Array<{ canonicalName?: string }>]>(
    `SELECT canonicalName FROM $eid`,
    { eid: new StringRecordId(entityId) },
  );
  const name = entity?.canonicalName ?? entityId;
  const [facts] = await db.query<[FactRowLite[]]>(
    `SELECT id, predicate, object, validFrom, userId, scope, source.episodeIds AS episodeIds
       FROM knowledge_fact
      WHERE entityId = $eid AND status = 'active'
        ${runFence().clause}
        ${spec.sourceExclusionSql}
        ${versionClause}
      ORDER BY validFrom ASC LIMIT 400`,
    {
      eid: new StringRecordId(entityId),
      version,
      ...spec.sourceExclusionParams,
    },
  );
  // A composed row is persisted and read with only brain:read — it
  // carries no per-caller redaction — so a predicate that needs a scope
  // (brain:read_pii: address, dob, …) never reaches the prompt, or its
  // value would surface in a summary every reader sees. The community
  // builder's rule (community-builder.service.ts).
  const pool = (facts ?? []).filter((f) => !policyFor(f.predicate).requiresScope);
  if (pool.length < spec.minFacts) return { written: 0, droppedCrossUser: 0 };

  const scopeOn = privacyComposerUserScopeEnabled();
  const kept: Array<{ proposal: P; scopeUser: string | undefined; facts: FactRowLite[] }> = [];
  let droppedCrossUser = 0;
  for (const part of scopeOn ? userPartitions(pool) : [{ user: undefined, facts: pool }]) {
    if (part.facts.length === 0 || part.facts.length < spec.minFacts) continue;
    const lines = part.facts.map(
      (f, i) => `${i}. ${f.predicate}: ${f.object} (${factDay(f.validFrom)})`,
    );
    const proposals = await spec.propose(name, lines);
    for (const p of proposals.filter((x) => spec.valid(x, part.facts))) {
      // Cross-user scope rule (PRIVACY_COMPOSER_USER_SCOPE — the deriver
      // drop idiom, derive-row-builder.ts). With the flag on, each prompt
      // holds ONE scope's facts: the tenant-global pass only global
      // facts, a user's pass global + that user's. A model writes free
      // text from everything in its prompt, not only the members it
      // names, so the member fold alone could not keep a personal fact
      // out of a "global" summary written beside it; the partition does.
      // A user pass keeps only proposals naming at least one of that
      // user's facts (the rest restate the global pass) and stamps the
      // user; ≥2 member users cannot occur, and is still dropped.
      const users = scopeOn ? proposalScopeUsers(p, part.facts) : [];
      if (users.length >= 2) {
        droppedCrossUser += 1;
        deps.logger.warn(
          `${spec.recorder}: dropped cross-user proposal for ${entityId} ` +
            `(${users.length} distinct member users)`,
        );
        continue;
      }
      if (part.user !== undefined && users[0] !== part.user) continue;
      kept.push({ proposal: p, scopeUser: part.user, facts: part.facts });
    }
  }
  // Every paid step (the proposal above, embeddings here) runs BEFORE
  // the delete — a failure leaves the previous derived set intact.
  const vectors =
    kept.length > 0
      ? await deps.embedding.embedMany(kept.map((x) => spec.embeddingTextOf(x.proposal)))
      : [];
  const rows = kept.map((x, i) => {
    const built = spec.buildRow(x.proposal, {
      entityId: new StringRecordId(entityId),
      facts: x.facts,
      vector: vectors[i]!, // vectors is 1:1 with kept (embedMany) ⇒ in-bounds
      version,
    });
    // #909: a composed row is the model's conclusion over facts, not
    // anything a source said — stamped where every composer passes.
    const row = {
      ...built,
      // Space of `vector` — kernel-central like the stamp below, so every
      // composer's row declares it without touching its spec.
      ...spaceStamp(deps.embedding),
      source: {
        ...((built.source as Record<string, unknown> | undefined) ?? {}),
        ...inferredStamp({ recorder: spec.recorder, version }),
      },
    };
    // Kernel-central stamp AFTER buildRow — both composers inherit it,
    // the specs stay untouched (D2).
    // Trust circles §3.5: a summary of facts said in a circle stays in it.
    const members = proposalMemberFacts(x.proposal, x.facts);
    if (x.scopeUser !== undefined) {
      return {
        ...row,
        userId: x.scopeUser,
        scope: withSourceScope(scopeForUser(x.scopeUser), members),
      };
    }
    const circles = withSourceScope([], members);
    return circles.length > 0 ? { ...row, scope: circles } : row;
  });
  // Wholesale replace: composed rows are derived state, a re-run owns
  // them. Atomic swap (audit W2 #10/#11): the delete and the insert
  // share one transaction.
  await runTransaction(db as unknown as Surreal, (tx) => {
    tx.add(
      `DELETE knowledge_fact
        WHERE entityId = $eid AND source.recorder = $recorder
          ${versionClause}`,
    );
    if (rows.length > 0) tx.add(`INSERT INTO knowledge_fact $rows`);
    tx.bind('eid', new StringRecordId(entityId))
      .bind('recorder', spec.recorder)
      .bind('version', version)
      .bind('rows', rows);
  });
  return { written: kept.length, droppedCrossUser };
}

/**
 * The sorted distinct userIds of one proposal's member facts
 * (PRIVACY_COMPOSER_USER_SCOPE fold). Proposals are generic in the
 * kernel, but both composer specs (aggregates, arcs) shape them with
 * `members: number[]` validated in-bounds by `spec.valid` — this
 * structural read is the kernel-central seam that keeps the specs
 * untouched. A proposal without a members array folds to [] (global),
 * as do members whose facts carry no userId (tenant-global sources).
 */
/** The facts a proposal's `members` indices name (out-of-range ignored). */
function proposalMemberFacts(proposal: unknown, facts: FactRowLite[]): FactRowLite[] {
  const members = (proposal as { members?: unknown }).members;
  if (!Array.isArray(members)) return [];
  return members
    .filter(
      (m): m is number =>
        typeof m === 'number' && Number.isInteger(m) && m >= 0 && m < facts.length,
    )
    .map((m) => facts[m] as FactRowLite);
}

function proposalScopeUsers(proposal: unknown, facts: FactRowLite[]): string[] {
  const members = (proposal as { members?: unknown }).members;
  if (!Array.isArray(members)) return [];
  const users = new Set<string>();
  for (const m of members) {
    if (typeof m === 'number' && Number.isInteger(m) && m >= 0 && m < facts.length) {
      const u = facts[m]?.userId;
      if (u) users.add(u);
    }
  }
  return [...users].sort();
}

/**
 * The prompt partitions of one entity's fact pool: the tenant-global
 * facts alone, then — per user with personal facts — global + that
 * user's, so no prompt ever holds two users' facts or a personal fact
 * beside a summary that will be stored tenant-global.
 */
function userPartitions(
  pool: FactRowLite[],
): Array<{ user: string | undefined; facts: FactRowLite[] }> {
  const global = pool.filter((f) => !f.userId);
  const users = [...new Set(pool.map((f) => f.userId).filter((u): u is string => !!u))].sort();
  return [
    { user: undefined, facts: global },
    ...users.map((u) => ({ user: u, facts: pool.filter((f) => !f.userId || f.userId === u) })),
  ];
}
