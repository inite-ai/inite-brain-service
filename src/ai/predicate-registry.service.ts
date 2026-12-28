import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SurrealService } from '../db/surreal.service';
import { EmbedderService } from './embedder.service';
import { spaceStamp } from './embedder/embedding-space';
import { PredicateSemanticsJudgeService } from './predicate-semantics-judge.service';
import { cosineSimilarity } from '../common/vector-math';
import { LRUCache } from '../common/lru-cache';
import { traceArtifact } from '../common/debug-trace';
import { isUniqueViolation } from '../db/surreal-retry';
import type { FactCardinality } from './extractor-internals/types';

import {
  type CanonicalizeDecision,
  CANONICALIZE_REPORT_FLOOR,
  DEFAULT_CANONICALIZE_AUTO_ALIAS_THRESHOLD,
  DEFAULT_FALLBACK,
  type PackExtractionProfile,
  type PiiClass,
  type PredicateDefinition,
  type PredicateSnapshot,
  type Semantics,
  SNAPSHOT_TTL_MS,
  withClassScope,
} from './predicate-registry-internals/types';
// Core + installed Domain Packs (namespaced predicates), assembled + collision-
// checked at load. The registry seeds / falls back on the MERGED set so a pack's
// predicates are bootstrapped into every tenant. See src/ai/domain-packs.
import { BUILTIN_PACKS, SEED_PREDICATES } from './domain-packs';
import {
  computeHash,
  deserializeFromRow,
  embeddingTextFor,
  serializeForInsert,
} from './predicate-registry-internals/db-mapping';
import { serverModelsRefused } from '../common/model-source';

/**
 * What a writer knows about a predicate it asks the registry about: the
 * text the coinage is embedded from (predicate, object, clause) and, from
 * a writer on the memory-context contract, the extractor's reading of the
 * attribute's cardinality — "one" registers a novel coinage as
 * single_active, "many" as append_only, and the judge is not asked.
 */
export interface CanonicalizeContext {
  text: string;
  cardinality?: FactCardinality | undefined;
}

export {
  type CanonicalizeDecision,
  type PiiClass,
  type PredicateDefinition,
  type PredicateSnapshot,
  type Semantics,
} from './predicate-registry-internals/types';
export { CORE_PREDICATES } from './predicate-registry-internals/core-seed';

/**
 * Per-tenant predicate ontology registry.
 *
 * Bootstrap seed (CORE_PREDICATES) and DB row mapping live in
 * `./predicate-registry-internals/`. This file owns the runtime
 * lifecycle: snapshot cache, bootstrap, CRUD writes, and the EDC
 * canonicalize loop.
 */

/**
 * Who files a coinage in harness mode, as it reads in the proposal's
 * description: "auto-proposed as append_only by the harness agent
 * (pending); awaiting review" — the mark the predicate_semantics work
 * lists (predicate-semantics-work.service.ts).
 */
export const HARNESS_SEMANTICS_PENDING = 'harness agent (pending)';

@Injectable()
export class PredicateRegistryService {
  private readonly logger = new Logger(PredicateRegistryService.name);
  /**
   * Per-tenant snapshot cache. Keyed by companyId. Bounded by an LRU to
   * cap memory in fleets that touch many tenants per process — each
   * snapshot carries up to ~25 predicate embeddings (~300 KB/tenant
   * at 1536 dims), so 1000+ tenants on an unbounded Map starves the
   * heap. Default capacity is conservative (200); operators can lift
   * via PREDICATE_REGISTRY_CACHE_CAP when running fewer, hotter
   * tenants.
   */
  private readonly cache: LRUCache<string, { snapshot: PredicateSnapshot; loadedAt: number }>;
  /** Novel predicates being registered now, by tenant and id (canonicalize). */
  private readonly canonicalizing = new Map<string, Promise<CanonicalizeDecision>>();
  /**
   * Per-tenant bootstrap flag — ensureBootstrap runs once per process
   * per tenant. Bounded so a fleet rotating through thousands of
   * tenants doesn't grow this set unboundedly either. Eviction is
   * harmless: ensureBootstrap is idempotent (SELECT + INSERT-IF-MISSING
   * pattern); an evicted tenant just re-checks the predicate table the
   * next time it touches the registry.
   */
  private readonly bootstrapped: LRUCache<string, true>;
  /**
   * Tenants already warned about a cold synchronous policyFor read.
   * Cleared when the snapshot lands, so each cold STREAK gets one line
   * rather than one per predicate per pass. Bounded for the same reason
   * as `bootstrapped`.
   */
  private readonly coldWarned = new Set<string>();
  // In-flight bootstrap per tenant — dedupes concurrent first-requests so
  // two cold reads don't both run the seed (which would CREATE duplicate
  // knowledge_predicate rows; no unique constraint protects against it).
  private readonly bootstrapInFlight = new Map<string, Promise<void>>();
  // In-flight snapshot load per tenant — on a cold/expired cache a burst of
  // concurrent requests would each run loadFresh (a full predicate SELECT +
  // batched embeds). Dedupe so the herd shares one load and the rest await it.
  private readonly snapshotInFlight = new Map<string, Promise<PredicateSnapshot>>();

  private readonly canonicalizeThreshold: number;

  // The cardinality judge is the LAST dep and @Optional() so the
  // positionally-constructed unit tests stay three-argument; absent ⇒
  // a proposed predicate keeps DEFAULT_FALLBACK.
  // eslint-disable-next-line max-params
  constructor(
    private readonly surreal: SurrealService,
    private readonly embedder: EmbedderService,
    private readonly config: ConfigService,
    @Optional() private readonly semanticsJudge?: PredicateSemanticsJudgeService,
  ) {
    const parsedThreshold = parseFloat(
      this.config.get<string>(
        'PREDICATE_CANONICALIZE_THRESHOLD',
        String(DEFAULT_CANONICALIZE_AUTO_ALIAS_THRESHOLD),
      ),
    );
    // Guard against a malformed env value: a bare parseFloat yields NaN,
    // and `similarity >= NaN` is always false, which silently disables
    // auto-aliasing entirely. Fall back to the default instead.
    this.canonicalizeThreshold = Number.isFinite(parsedThreshold)
      ? parsedThreshold
      : DEFAULT_CANONICALIZE_AUTO_ALIAS_THRESHOLD;
    const cap = parseInt(this.config.get<string>('PREDICATE_REGISTRY_CACHE_CAP', '200'), 10);
    this.cache = new LRUCache(cap);
    this.bootstrapped = new LRUCache(cap);
  }

  /**
   * Idempotently INSERT every CORE_PREDICATE that isn't already in the
   * tenant's knowledge_predicate table. Pre-existing rows are NOT touched
   * (operator overrides + admin-added predicates survive bootstrap).
   * Called lazily on first full snapshot or registry maintenance, never by a row filter.
   */
  private async ensureBootstrap(companyId: string): Promise<void> {
    if (this.bootstrapped.has(companyId)) return;
    let p = this.bootstrapInFlight.get(companyId);
    if (!p) {
      p = this.doBootstrap(companyId).finally(() => this.bootstrapInFlight.delete(companyId));
      this.bootstrapInFlight.set(companyId, p);
    }
    return p;
  }

  private async doBootstrap(companyId: string): Promise<void> {
    await this.surreal.withCompany(companyId, async (db) => {
      // The two things bootstrap needs from this table are booleans —
      // "which seeds are missing" and "which rows lack an embedding" —
      // so let the DB answer them. Selecting the vectors shipped every
      // coined row's 1536 floats (≈1.2 MB at 196 predicates, 30 MB at
      // 5k) across the wire to compute `array.length === 0`: the same
      // waste `loadFresh` fixed with `OMIT embedding` in 0082, left
      // standing in the sibling call on the colder path.
      const [existingRows] = await db.query<
        [Array<{ predicateId: string; hasEmbedding: boolean }>]
      >(
        `SELECT predicateId,
                (embedding != NONE AND array::len(embedding) > 0) AS hasEmbedding
           FROM knowledge_predicate`,
      );
      const existing =
        (existingRows as Array<{
          predicateId: string;
          hasEmbedding: boolean;
        }>) ?? [];
      const existingIds = new Set(existing.map((r) => r.predicateId));
      const missing = SEED_PREDICATES.filter((p) => !existingIds.has(p.predicateId));
      if (missing.length > 0) {
        this.logger.log(
          `Seeding ${missing.length} core predicate(s) into ${companyId}: ` +
            missing.map((p) => p.predicateId).join(', '),
        );
        // Embed the predicate "cards" in ONE batched call (OpenAI
        // /embeddings accepts arrays). Pre-batch this was N sequential
        // round-trips before the first request landed; the audit
        // flagged it as fresh-tenant cold-start tax. embedMany also
        // hits the per-text LRU cache so a second bootstrap on the
        // same process pays no API calls.
        let embeddings: Array<number[] | null>;
        try {
          embeddings = await this.embedder.embedManyForWrite(
            missing.map((p) => embeddingTextFor(p)),
          );
        } catch (e) {
          this.logger.warn(
            `Batched predicate embed failed (${(e as Error).message}); ` +
              `falling back to per-row inserts without embedding`,
          );
          embeddings = missing.map(() => null);
        }
        for (const [i, def] of missing.entries()) {
          await db.query(`CREATE knowledge_predicate CONTENT $content`, {
            content: {
              ...serializeForInsert(def),
              ...(embeddings[i] ? { embedding: embeddings[i], ...spaceStamp(this.embedder) } : {}),
            },
          });
        }
      }

      // Backfill embeddings for any pre-existing row that's missing one
      // (rows seeded before migration 0012 landed).
      const needBackfill = existing.filter((r) => r.hasEmbedding !== true);
      if (needBackfill.length > 0) {
        this.logger.log(
          `Backfilling embeddings for ${needBackfill.length} predicate(s) in ${companyId}`,
        );
        const texts = needBackfill.map((row) => {
          const seed = SEED_PREDICATES.find((p) => p.predicateId === row.predicateId);
          return seed ? embeddingTextFor(seed) : row.predicateId.replace(/_/g, ' ');
        });
        let embs: Array<number[] | null>;
        try {
          embs = await this.embedder.embedManyForWrite(texts);
        } catch (e) {
          this.logger.warn(
            `Batched backfill embed failed (${(e as Error).message}); ` +
              `leaving the rows un-embedded for the next run`,
          );
          embs = needBackfill.map(() => null);
        }
        for (const [i, def] of needBackfill.entries()) {
          const emb = embs[i];
          if (!emb) continue;
          try {
            await db.query(
              `UPDATE knowledge_predicate
                 SET embedding = $emb, embeddingSpaceId = $embeddingSpaceId,
                     updatedAt = time::now()
               WHERE predicateId = $pid`,
              { emb, pid: def.predicateId, ...spaceStamp(this.embedder) },
            );
          } catch (e) {
            this.logger.warn(
              `Backfill UPDATE failed for ${def.predicateId}: ${(e as Error).message}`,
            );
          }
        }
      }
    });
    // A model-free reader may have loaded the pre-seed rows during this pass.
    this.invalidate(companyId);
    this.bootstrapped.set(companyId, true);
  }

  /**
   * Per-tenant active-predicate snapshot, TTL-cached. The versionHash is a
   * stable digest of the active rows — extractor / chat-router pin it in
   * the trace so a downstream audit can correlate an extraction with the
   * exact registry state it was made against.
   */
  async getSnapshot(companyId: string): Promise<PredicateSnapshot> {
    await this.ensureBootstrap(companyId);
    return this.readSnapshot(companyId);
  }

  /** Read persisted policy without triggering seed writes or model work. */
  private async readSnapshot(companyId: string): Promise<PredicateSnapshot> {
    const cached = this.cache.get(companyId);
    if (cached && Date.now() - cached.loadedAt < SNAPSHOT_TTL_MS) {
      return cached.snapshot;
    }
    // Dedupe a thundering herd on the cold path: the first caller starts the
    // load and registers the promise; concurrent callers await the same one.
    const inFlight = this.snapshotInFlight.get(companyId);
    if (inFlight) return inFlight;
    const load: Promise<PredicateSnapshot> = this.loadFresh(companyId)
      .then((snapshot) => {
        // An invalidated read may finish after a newer one. Never publish it.
        if (this.snapshotInFlight.get(companyId) !== load) return snapshot;
        this.cache.set(companyId, { snapshot, loadedAt: Date.now() });
        this.coldWarned.delete(companyId);
        return snapshot;
      })
      .finally(() => {
        if (this.snapshotInFlight.get(companyId) === load) this.snapshotInFlight.delete(companyId);
      });
    this.snapshotInFlight.set(companyId, load);
    return load;
  }

  /**
   * Read the cached snapshot synchronously when one exists. Used by code
   * paths that are already inside an async chain where a previous
   * getSnapshot call has populated the cache for this tenant — avoids
   * threading async through every consumer (e.g. policyFor in tight
   * loops). Falls back to a sensible DEFAULT when the cache is cold.
   *
   * A COLD CACHE IS A CALLER BUG, and it used to be an invisible one.
   * Every write mutation — create, update, alias, deprecate, promote —
   * ends in `invalidate(companyId)`, so a pass that edits the registry
   * and then reads it back synchronously is reading SEED_PREDICATES:
   * the code-side core ∪ builtin packs. That answers correctly for
   * seeded predicates and returns the `append_only` DEFAULT_FALLBACK for
   * every `proposed` one — which is every predicate the extractor ever
   * coined. The result is not an error, it is a plausible wrong policy,
   * and it cost a full consolidation pass: 18 contested `single_active`
   * slots read back as append_only and were declined, leaving the
   * counters looking like a policy decision. So the cold read is warned
   * ONCE per tenant per cold streak — enough to name the caller,
   * silent again as soon as a getSnapshot lands.
   */
  policyFor(companyId: string, predicate: string): PredicateDefinition {
    const cached = this.cache.get(companyId);
    if (!cached && !this.coldWarned.has(companyId)) {
      this.coldWarned.add(companyId);
      this.logger.warn(
        `policyFor('${companyId}', '${predicate}') read a COLD registry cache and is ` +
          `answering from the code seed: every 'proposed' predicate will read back as ` +
          `append_only. Call getSnapshot(companyId) first — note that create/update/alias ` +
          `all invalidate.`,
      );
    }
    if (cached) {
      // policyById (active ∪ proposed) rather than byId (active only).
      // Reading byId here is what made the whole open-vocabulary half of
      // a tenant's registry inert: canonicalize inserts a novel
      // predicate as 'proposed', byId excludes it, so its row's policy —
      // semantics above all — was written and never read, and every such
      // fact resolved on DEFAULT_FALLBACK's append_only. Measured on a
      // live tenant: 143 of 143 `llm_auto` rows were 'proposed'.
      // Falls back to byId for legacy snapshot literals without the map.
      const hit = (cached.snapshot.policyById ?? cached.snapshot.byId).get(predicate);
      if (hit) return hit;
    }
    // Fallback: CORE seed table by predicate id. Covers the case where the
    // tenant snapshot wasn't preloaded yet (early-boot search path) — the
    // policy reflects the code-side defaults until the cache populates.
    return this.seedPolicy(predicate);
  }

  private seedPolicy(predicate: string): PredicateDefinition {
    const seed = SEED_PREDICATES.find((p) => p.predicateId === predicate);
    return seed ? withClassScope(seed) : DEFAULT_FALLBACK;
  }

  /**
   * Registry-backed predicate-policy lookup for makeRowPolicyFilter.
   * Warms the tenant snapshot first (TTL-cached, herd-deduped — cheap on
   * the hot path) and returns a sync resolver that merges the tenant's
   * registry over the CORE seed. This is what makes an operator-set
   * requiresScope on a tenant-authored predicate actually fence reads:
   * the static seed lookup the row filter falls back to only knows
   * CORE_PREDICATES. Fail-open to the seed on snapshot errors — a
   * registry outage must not take down every read surface.
   */
  async rowPolicyLookup(companyId: string): Promise<(predicate: string) => PredicateDefinition> {
    try {
      // A connections read must not start embedding backfill. Keep a reference
      // for this request even if a concurrent bootstrap evicts the cache.
      const snapshot = await this.readSnapshot(companyId);
      const policies = snapshot.policyById ?? snapshot.byId;
      return (predicate) => policies.get(predicate) ?? this.seedPolicy(predicate);
    } catch (e) {
      this.logger.warn(
        `rowPolicyLookup: snapshot load failed for ${companyId} (${(e as Error).message}); using seed policies`,
      );
    }
    return (predicate) => this.policyFor(companyId, predicate);
  }

  /** Invalidate cache for a tenant (called after admin edits). */
  invalidate(companyId: string): void {
    this.snapshotInFlight.delete(companyId);
    this.cache.delete(companyId);
  }

  /**
   * 0082: canonicalize's auto-inserts (aliased / proposed) update the
   * cached snapshot IN PLACE instead of invalidating it. Invalidation
   * made the NEXT canonicalize reload the whole registry — one full
   * SELECT (embeddings included) per novel coinage, O(n²) under an open
   * vocabulary; the eval stand's SurrealDB OOM'd exactly there. The
   * active row-set is untouched, so versionHash stays valid; other pods
   * converge via the snapshot TTL.
   */
  private noteAutoInsert(
    companyId: string,
    novelId: string,
    landed: { canonicalId: string; def?: PredicateDefinition | undefined },
  ): void {
    const { canonicalId, def } = landed;
    const cached = this.cache.get(companyId);
    if (!cached) return;
    const s = cached.snapshot;
    s.aliasMap.set(novelId, canonicalId);
    if (!s.knownIds) s.knownIds = new Set();
    s.knownIds.add(novelId);
    // ...and into the POLICY map, or the row we just wrote stays
    // unreadable until the snapshot TTL expires. That window was a race
    // with a visible cost: whether a coined predicate's semantics was in
    // effect for the NEXT write of the same slot depended on whether a
    // reload happened in between. `queue_backend`, first seen on a
    // direct write, kept both values active across three battery runs
    // while `retry_policy` — coined earlier, during turn ingest, so a
    // reload intervened — superseded correctly. Same corpus, same code,
    // different worlds: that is what made the battery disagree with
    // itself run to run.
    if (def) s.policyById = new Map(s.policyById ?? s.byId).set(novelId, def);
  }

  // ── Admin CRUD ────────────────────────────────────────────────────────

  /**
   * List ALL predicates for a tenant — active + proposed + aliased +
   * deprecated. Operators reviewing the queue need the full picture.
   * Phase 2 of the registry; see Phase 2 in the file header.
   */
  async listAll(companyId: string): Promise<PredicateDefinition[]> {
    await this.ensureBootstrap(companyId);
    return this.surreal.withCompany(companyId, async (db) => {
      const [rows] = await db.query<[Array<Record<string, unknown>>]>(
        `SELECT * FROM knowledge_predicate ORDER BY status, predicateId`,
      );
      return ((rows as Array<Record<string, unknown>>) ?? []).map((r) => deserializeFromRow(r));
    });
  }

  async create(
    companyId: string,
    input: Partial<PredicateDefinition> & {
      predicateId: string;
      semantics: Semantics;
      piiClass: PiiClass;
    },
  ): Promise<PredicateDefinition> {
    await this.ensureBootstrap(companyId);
    const def: PredicateDefinition = {
      predicateId: input.predicateId,
      displayLabel: input.displayLabel ?? input.predicateId.replace(/_/g, ' '),
      description: input.description ?? '',
      datatype: input.datatype ?? 'string',
      semantics: input.semantics,
      decayHalfLifeDays: input.decayHalfLifeDays ?? null,
      piiClass: input.piiClass,
      ...(input.requiresScope ? { requiresScope: input.requiresScope } : {}),
      ...(input.parentPredicateId ? { parentPredicateId: input.parentPredicateId } : {}),
      ...(input.subjectClasses ? { subjectClasses: input.subjectClasses } : {}),
      ...(input.allowedValues ? { allowedValues: input.allowedValues } : {}),
      status: input.status ?? 'active',
      ...(input.aliasedTo ? { aliasedTo: input.aliasedTo } : {}),
      createdBy: input.createdBy ?? 'admin',
    };
    let embedding: number[] | null = null;
    try {
      embedding = await this.embedder.embedForWrite(embeddingTextFor(def));
    } catch (e) {
      this.logger.warn(`Failed to embed new predicate ${def.predicateId}: ${(e as Error).message}`);
    }
    await this.surreal.withCompany(companyId, async (db) => {
      await db.query(`CREATE knowledge_predicate CONTENT $content`, {
        content: {
          ...serializeForInsert(def),
          ...(embedding ? { embedding, ...spaceStamp(this.embedder) } : {}),
        },
      });
    });
    this.invalidate(companyId);
    return def;
  }

  async update(
    companyId: string,
    predicateId: string,
    patch: Partial<Omit<PredicateDefinition, 'predicateId' | 'createdBy'>>,
  ): Promise<PredicateDefinition | null> {
    await this.ensureBootstrap(companyId);
    return this.surreal.withCompany(companyId, async (db) => {
      const [existingRows] = await db.query<[Array<Record<string, unknown>>]>(
        `SELECT * FROM knowledge_predicate WHERE predicateId = $pid LIMIT 1`,
        { pid: predicateId },
      );
      const existing = (existingRows as Array<Record<string, unknown>>) ?? [];
      if (existing.length === 0) return null;
      const current = deserializeFromRow(existing[0]!); // non-empty (checked)
      const next: PredicateDefinition = { ...current, ...patch };
      // Re-embed when text fields changed — keeps similarity search aligned
      // with operator-authored descriptions.
      let embedding: number[] | null = null;
      const textChanged = patch.description !== undefined || patch.displayLabel !== undefined;
      if (textChanged) {
        try {
          embedding = await this.embedder.embedForWrite(embeddingTextFor(next));
        } catch (e) {
          this.logger.warn(`Failed to re-embed ${predicateId}: ${(e as Error).message}`);
        }
      }
      const setFields: string[] = [];
      const params: Record<string, unknown> = { pid: predicateId };
      const addSet = (col: string, val: unknown, paramKey: string) => {
        setFields.push(`${col} = $${paramKey}`);
        params[paramKey] = val;
      };
      // For `option<...>` fields, JS null is rejected by SCHEMAFULL with
      // "Found NULL, expected option<...>" — the wire representation of
      // an unset option<> is NONE. Emit the literal NONE in the SET
      // clause instead of binding via parameter when the value is null.
      const addNullableSet = (col: string, val: unknown, paramKey: string) => {
        if (val === null || val === undefined) {
          setFields.push(`${col} = NONE`);
        } else {
          setFields.push(`${col} = $${paramKey}`);
          params[paramKey] = val;
        }
      };
      if (patch.displayLabel !== undefined)
        addSet('displayLabel', next.displayLabel, 'displayLabel');
      if (patch.description !== undefined) addSet('description', next.description, 'description');
      if (patch.datatype !== undefined) addSet('datatype', next.datatype, 'datatype');
      if (patch.semantics !== undefined) addSet('semantics', next.semantics, 'semantics');
      if (patch.decayHalfLifeDays !== undefined)
        addNullableSet('decayHalfLifeDays', next.decayHalfLifeDays, 'decayHalfLifeDays');
      if (patch.piiClass !== undefined) addSet('piiClass', next.piiClass, 'piiClass');
      if (patch.requiresScope !== undefined)
        addNullableSet('requiresScope', next.requiresScope, 'requiresScope');
      if (patch.status !== undefined) addSet('status', next.status, 'status');
      if (patch.aliasedTo !== undefined) addNullableSet('aliasedTo', next.aliasedTo, 'aliasedTo');
      if (embedding) {
        addSet('embedding', embedding, 'embedding');
        addSet('embeddingSpaceId', spaceStamp(this.embedder).embeddingSpaceId, 'embeddingSpaceId');
      }
      if (setFields.length === 0) return current;
      setFields.push(`updatedAt = time::now()`);
      setFields.push(`version = version + 1`);
      await db.query(
        `UPDATE knowledge_predicate SET ${setFields.join(', ')} WHERE predicateId = $pid`,
        params,
      );
      this.invalidate(companyId);
      return next;
    });
  }

  /** Soft-delete — sets status='deprecated'. Existing facts retain the
   *  predicate id; new ingests no longer admit it (active set drops it). */
  async deprecate(companyId: string, predicateId: string): Promise<boolean> {
    const result = await this.update(companyId, predicateId, {
      status: 'deprecated',
    });
    return result !== null;
  }

  async promote(companyId: string, predicateId: string): Promise<PredicateDefinition | null> {
    return this.update(companyId, predicateId, { status: 'active' });
  }

  /**
   * Point one predicate at another — the row AND the facts already
   * written under it.
   *
   * The fact half is not optional politeness: slot identity runs on
   * `(predicateAlias ?? predicate)` in the 0083 resolver's
   * supersede/compete key and in the search dedupe and diversity keys,
   * so an alias that stops at the registry row leaves every stored fact
   * in a slot the canon cannot reach. Measured that way: a tenant whose
   * vocabulary correctly merged `deploy_target` and `deploys_to` into
   * `deployed_to` still served two active `Fly.io` facts.
   *
   * Returns the number of facts re-pointed alongside the row.
   */
  async alias(
    companyId: string,
    predicateId: string,
    canonicalId: string,
  ): Promise<{ def: PredicateDefinition | null; factsRepointed: number }> {
    const def = await this.update(companyId, predicateId, {
      status: 'aliased',
      aliasedTo: canonicalId,
    });
    const factsRepointed = await this.backfillPredicateAlias(companyId, predicateId, canonicalId);
    return { def, factsRepointed };
  }

  private async loadFresh(companyId: string): Promise<PredicateSnapshot> {
    return this.surreal.withCompany(companyId, async (db) => {
      // We need ALL rows (not just active) so we can chain through
      // 'aliased' rows to their canonical id when a fact's predicate
      // points at an alias. Embeddings ride ONLY for active rows —
      // similarity search never consults the rest, and under an open
      // vocabulary the proposed set dominates the table (0082: pulling
      // their vectors made every snapshot reload O(registry) MB and
      // OOM'd the eval stand's SurrealDB).
      const [activeRows, restRows] = (await db.query<
        [Array<Record<string, unknown>>, Array<Record<string, unknown>>]
      >(
        `SELECT * FROM knowledge_predicate WHERE status = 'active';
         SELECT * OMIT embedding FROM knowledge_predicate WHERE status != 'active'`,
      )) as [Array<Record<string, unknown>>, Array<Record<string, unknown>>];
      const rows = [...(activeRows ?? []), ...(restRows ?? [])];
      const all = (rows ?? []).map((r) => ({
        row: r,
        def: deserializeFromRow(r),
      }));
      const active = all.filter(({ def }) => def.status === 'active').map(({ def }) => def);
      const byId = new Map(active.map((p) => [p.predicateId, p]));
      // Write-path policy lookup: proposed rows FIRST so an active row
      // of the same id always wins the overwrite. See PredicateSnapshot
      // .policyById — without it a proposed predicate's own policy was
      // unreachable and every open-vocabulary fact resolved on
      // DEFAULT_FALLBACK.
      const policyById = new Map(
        all
          .filter(({ def }) => def.status === 'proposed')
          .map(({ def }) => [def.predicateId, def] as const),
      );
      for (const [id, def] of byId) policyById.set(id, def);

      // Build aliasMap: for each row, follow aliasedTo chains until we
      // land on an active predicate (or give up). Length-capped to defend
      // against accidental loops in the registry data. 0082: a chain may
      // also end on a 'proposed' row — a proposed predicate is its own
      // canon (self-map), so a repeat coinage short-circuits in
      // canonicalize() instead of re-embedding and re-inserting.
      const aliasMap = new Map<string, string>();
      const allById = new Map(all.map(({ def }) => [def.predicateId, def]));
      const MAX_CHAIN = 8;
      for (const { def } of all) {
        let cursor: PredicateDefinition | undefined = def;
        let hops = 0;
        while (cursor && cursor.status === 'aliased' && cursor.aliasedTo && hops < MAX_CHAIN) {
          cursor = allById.get(cursor.aliasedTo);
          hops++;
        }
        if (cursor && (cursor.status === 'active' || cursor.status === 'proposed')) {
          aliasMap.set(def.predicateId, cursor.predicateId);
        }
      }
      const knownIds = new Set(
        all.filter(({ def }) => def.status !== 'deprecated').map(({ def }) => def.predicateId),
      );

      // Embedding lookup for ACTIVE rows only — and it STAYS that way.
      // The `OMIT embedding` above is a memory fix, not an oversight
      // (0082: pulling the coined set's vectors made every reload
      // O(registry) MB and OOM'd the eval stand's SurrealDB), so the
      // identity judge reaches those vectors where they LIVE instead:
      // one bounded top-k query in the DB (proposedCandidates), on the
      // rare novel-predicate path. `embeddings` also feeds the
      // unadjudicated auto-alias branch, where a cosine over the
      // threshold is taken as proof of identity — defensible against
      // the small curated seed set, and never against the coined one
      // (measured: `retry_policy` sits at cosine 0.90 to the proposed
      // sentence-predicate `decided`). Proposed rows are therefore
      // candidates for the identity judge, never for auto-alias.
      const embeddings = new Map<string, number[]>();
      for (const { row, def } of all) {
        if (def.status !== 'active') continue;
        const emb = row.embedding;
        if (Array.isArray(emb) && emb.length > 0) {
          embeddings.set(def.predicateId, emb as number[]);
        }
      }

      // Extraction profiles active for this tenant: builtin packs that ship one
      // (always active — seeded globally) + runtime-installed packs whose
      // domain_pack row is 'active'. Consumed by the extractor prompt. A read
      // failure degrades to builtins-only — extraction must not break because a
      // pack-table read hiccuped.
      const extractionProfiles: PackExtractionProfile[] = BUILTIN_PACKS.filter(
        (p) => p.extractionProfile,
      ).map((p) => ({ packId: p.id, profile: p.extractionProfile! }));
      try {
        const [packRows] = await db.query<[Array<Record<string, unknown>>]>(
          `SELECT packId, manifest FROM domain_pack WHERE status = 'active'`,
        );
        for (const r of (packRows as Array<Record<string, unknown>>) ?? []) {
          const manifest = r.manifest as
            { extractionProfile?: PackExtractionProfile['profile'] } | undefined;
          if (manifest?.extractionProfile) {
            extractionProfiles.push({
              packId: String(r.packId),
              profile: manifest.extractionProfile,
            });
          }
        }
      } catch (e) {
        this.logger.warn(
          `loadFresh: reading domain_pack extraction profiles failed (${(e as Error).message}); using builtin profiles only`,
        );
      }

      // Fold extraction profiles into the hash: a profile-only pack upgrade
      // must bust the extractor cache even though no predicate row changed.
      const versionHash = computeHash(active, extractionProfiles);
      return {
        versionHash,
        active,
        byId,
        policyById,
        aliasMap,
        embeddings,
        extractionProfiles,
        knownIds,
      };
    });
  }

  /**
   * EDC canonicalization. Given a predicate the extractor emitted, return
   * the canonical predicateId the fact should be stored under, plus the
   * decision shape for the trace.
   *
   *   - 'matched'  — predicate is already active (or chains through an
   *                  alias to an active predicate). No write.
   *   - 'aliased'  — predicate is novel but similar enough to an existing
   *                  active predicate (cosine ≥ 0.85). Auto-INSERT a new
   *                  row with status='aliased', aliasedTo=canonical, so a
   *                  future occurrence skips the LLM and resolves
   *                  in-cache. Fact lands under the canonical id.
   *   - 'proposed' — predicate is novel and dissimilar from anything
   *                  active. INSERT as status='proposed' inheriting the
   *                  DEFAULT policy. Fact lands under the novel id. An
   *                  operator review queue can later promote / alias /
   *                  deprecate.
   *
   * The contextText is what we embed for similarity scoring — predicate
   * id + the clause / valueSpan that warranted this fact. That carries
   * far more signal than the predicate id alone ("hobby" alone is
   * ambiguous; "hobby: photography" is clearly preference-shaped).
   */
  async canonicalize(
    companyId: string,
    predicate: string,
    context: CanonicalizeContext,
  ): Promise<CanonicalizeDecision> {
    // One registration per novel predicate at a time, in this process: the
    // samples, chunks and groups of a read coin the same predicate at once,
    // and every one of them used to embed it, classify it (an LLM call)
    // and race to insert it — the losers hit the unique index and never
    // put its classification into effect. A concurrent caller waits for
    // the one registration and gets the predicate it registered.
    const key = `${companyId}\u0000${predicate}`;
    const running = this.canonicalizing.get(key);
    if (running) {
      const first = await running;
      return { kind: 'matched', canonicalId: first.canonicalId };
    }
    const mine = this.canonicalizeOnce(companyId, predicate, context);
    this.canonicalizing.set(key, mine);
    try {
      return await mine;
    } finally {
      this.canonicalizing.delete(key);
    }
  }

  private async canonicalizeOnce(
    companyId: string,
    predicate: string,
    context: CanonicalizeContext,
  ): Promise<CanonicalizeDecision> {
    const contextText = context.text;
    const snapshot = await this.getSnapshot(companyId);

    // Direct hit on an active predicate, a known alias chain, or (0082)
    // a proposed predicate that is its own canon — repeat coinages must
    // resolve here, not fall through to embed + re-insert.
    const aliasResolved = snapshot.aliasMap.get(predicate);
    if (
      aliasResolved &&
      (snapshot.byId.has(aliasResolved) || snapshot.knownIds?.has(aliasResolved))
    ) {
      return { kind: 'matched', canonicalId: aliasResolved };
    }
    if (snapshot.byId.has(predicate) || snapshot.knownIds?.has(predicate)) {
      return { kind: 'matched', canonicalId: predicate };
    }

    // EDC similarity search over active predicates' embeddings.
    let queryEmb: number[] | null = null;
    try {
      queryEmb = await this.embedder.embed(contextText, 'write');
    } catch (e) {
      this.logger.warn(
        `canonicalize: failed to embed novel predicate '${predicate}': ${(e as Error).message}`,
      );
    }

    let best: { predicateId: string; similarity: number } | undefined;
    if (queryEmb) {
      for (const [pid, emb] of snapshot.embeddings) {
        const sim = cosineSimilarity(queryEmb, emb);
        if (!best || sim > best.similarity) {
          best = { predicateId: pid, similarity: sim };
        }
      }
    }

    // Cosine against the CURATED seed set is the whole write-path
    // decision — cheap, deterministic, no model call. Deciding whether
    // a coinage renames another COINAGE is not attempted here: that
    // question needs the whole vocabulary and the freedom to revisit an
    // earlier answer, neither of which a per-coinage decision has. It
    // belongs to PredicateConsolidationService, which runs as a pass.
    const adjudicated: { predicateId: string; similarity: number; adjudicated?: true } | undefined =
      best && best.similarity >= this.canonicalizeThreshold ? best : undefined;

    if (adjudicated) {
      // Insert as aliased — next time the same novel predicate appears,
      // the snapshot's aliasMap returns the canonical without an LLM
      // round-trip. Defensive: a concurrent canonicalize on the same
      // novel predicate races on UNIQUE(predicateId); the loser logs +
      // returns matched (next read will see the canonical anyway).
      try {
        // policyById, not byId: an adjudicated canon is usually a
        // PROPOSED row, which byId (active-only) does not hold — the
        // old non-null assertion would have thrown on it.
        const canonical = (snapshot.policyById ?? snapshot.byId).get(adjudicated.predicateId)!;
        await this.surreal.withCompany(companyId, async (db) => {
          await db.query(`CREATE knowledge_predicate CONTENT $content`, {
            content: {
              predicateId: predicate,
              displayLabel: predicate.replace(/_/g, ' '),
              description: adjudicated.adjudicated
                ? `(judge-aliased to ${adjudicated.predicateId}; same attribute, cosine ${adjudicated.similarity.toFixed(3)})`
                : `(auto-aliased to ${adjudicated.predicateId} at cosine ${adjudicated.similarity.toFixed(3)})`,
              datatype: 'string',
              semantics: canonical.semantics,
              // option<int> — omit when null so SurrealDB stores NONE
              ...(canonical.decayHalfLifeDays !== null
                ? { decayHalfLifeDays: canonical.decayHalfLifeDays }
                : {}),
              piiClass: canonical.piiClass,
              ...(queryEmb ? { embedding: queryEmb, ...spaceStamp(this.embedder) } : {}),
              status: 'aliased',
              aliasedTo: adjudicated.predicateId,
              createdBy: 'llm_auto',
            },
          });
        });
        // Aliased: the novel id answers with the CANON's policy, which
        // is what `predicateAlias ?? predicate` resolves to downstream.
        this.noteAutoInsert(companyId, predicate, {
          canonicalId: adjudicated.predicateId,
          def: canonical,
        });
        await this.backfillPredicateAlias(companyId, predicate, adjudicated.predicateId);
      } catch (e) {
        this.logger.warn(
          `canonicalize: auto-alias insert failed for '${predicate}' → '${adjudicated.predicateId}': ${(e as Error).message}`,
        );
      }
      return {
        kind: 'aliased',
        canonicalId: adjudicated.predicateId,
        similarity: adjudicated.similarity,
        novelPredicateId: predicate,
      };
    }

    return this.proposePredicate({ companyId, predicate, context, best, queryEmb, snapshot });
  }

  /**
   * Below the alias threshold — propose. The policy used to be
   * DEFAULT_FALLBACK unconditionally, "until an operator (or a future
   * LLM-classify pass) sets the proper one". Leaving it unbuilt meant
   * every coined predicate was append_only, i.e. one for which no
   * conflict is possible at ingest: on a live tenant 186 of 223
   * predicates were auto-coined and all 186 append_only, so
   * `deploy_target`, `queue_backend` and friends kept every superseded
   * value active forever and "what is it NOW" had nothing to answer with.
   *
   * The cardinality is a reading of the sentence, and the extractor that
   * coined the predicate has just read it — with the turn, the memory and
   * the vocabulary in front of it — so its verdict decides (the
   * memory-context contract). Measured on the stand: the judge was
   * 1–3.6 s of every turn that coined something, in series after the
   * extraction, on a tenant young enough that every turn did. The judge
   * remains for writers without the contract (a direct fact, a harvest
   * lane). Ambiguity resolves to append_only either way, and so does
   * every failure — so a proposal only ever ADDS supersession where the
   * reader is confident.
   */
  private async proposePredicate(args: {
    companyId: string;
    predicate: string;
    context: CanonicalizeContext;
    best: { predicateId: string; similarity: number } | undefined;
    queryEmb: number[] | null;
    snapshot: PredicateSnapshot;
  }): Promise<CanonicalizeDecision> {
    const { companyId, predicate, context, best, queryEmb, snapshot } = args;
    // Harness mode buys no judge call: a coinage no reader classified is
    // filed append_only (the conservative default) and marked for the
    // connected agent (kind predicate_semantics).
    const decidedBy = context.cardinality
      ? 'extractor'
      : serverModelsRefused()
        ? HARNESS_SEMANTICS_PENDING
        : 'judge';
    const semantics: Semantics =
      context.cardinality === 'one'
        ? 'single_active'
        : context.cardinality === 'many'
          ? 'append_only'
          : await this.classifyProposedSemantics({
              predicate,
              contextText: context.text,
              best,
              snapshot,
            });
    traceArtifact('registry.predicate_proposed', { predicate, semantics, decidedBy });
    try {
      await this.surreal.withCompany(companyId, async (db) => {
        await db.query(`CREATE knowledge_predicate CONTENT $content`, {
          content: {
            predicateId: predicate,
            displayLabel: predicate.replace(/_/g, ' '),
            description: `(auto-proposed as ${semantics} by the ${decidedBy}; awaiting review. Closest existing: ${
              best ? `${best.predicateId} @ cosine ${best.similarity.toFixed(3)}` : 'none'
            })`,
            datatype: 'string',
            semantics,
            // option<int> — omit when null so SurrealDB stores NONE
            ...(DEFAULT_FALLBACK.decayHalfLifeDays !== null
              ? { decayHalfLifeDays: DEFAULT_FALLBACK.decayHalfLifeDays }
              : {}),
            piiClass: DEFAULT_FALLBACK.piiClass,
            ...(queryEmb ? { embedding: queryEmb, ...spaceStamp(this.embedder) } : {}),
            status: 'proposed',
            createdBy: 'llm_auto',
          },
        });
      });
      // The definition the row just took, so the classification is in
      // effect for the very next write of this slot rather than after
      // the next snapshot reload.
      this.noteAutoInsert(companyId, predicate, {
        canonicalId: predicate,
        def: {
          ...DEFAULT_FALLBACK,
          predicateId: predicate,
          displayLabel: predicate.replace(/_/g, ' '),
          semantics,
          status: 'proposed',
        },
      });
    } catch (e) {
      if (isUniqueViolation(e)) {
        // Another replica registered it first: its row is the definition —
        // reload so it is in effect here too.
        this.invalidate(companyId);
      } else {
        this.logger.warn(
          `canonicalize: proposed insert failed for '${predicate}': ${(e as Error).message}`,
        );
      }
    }
    return {
      kind: 'proposed',
      canonicalId: predicate,
      novelPredicateId: predicate,
      ...(best && best.similarity >= CANONICALIZE_REPORT_FLOOR ? { bestMatch: best } : {}),
    };
  }

  /**
   * Carry a fresh alias back to the facts that were written BEFORE it.
   *
   * Without this the whole alias mechanism is forward-only and therefore
   * inert on the case it exists for. Measured on a battery tenant: the
   * judge correctly merged `deploy_target` and `deploys_to` into
   * `deployed_to`, and the corpus still held TWO active `Fly.io` facts —
   * one under `deploy_target`, one under `deployed_to` — because a fact
   * keeps the predicate string it was written with. Slot identity runs
   * on `(predicateAlias ?? predicate)` everywhere that matters — the
   * 0083 resolver's supersede/compete key, the search dedupe and
   * diversity keys, scoring — so those rows were in a slot the canon
   * could never reach, and the vocabulary merge bought nothing.
   *
   * NOT a rewrite: `predicate` keeps the original coinage as provenance
   * and only the option<string> alias column is filled, and only where
   * it is empty — a fact that already carries an alias (its own coinage
   * was canonicalized at write time) is never re-pointed.
   *
   * 3.2.4 PLANNER DISCIPLINE (the 0093/0120 idiom): `predicate` is
   * indexed, and an `UPDATE … WHERE` over an indexed field is the silent
   * no-op class — it reports success having changed nothing. Select the
   * ids first, then update by id. Verified against a live 3.2.4 with the
   * index present: the unaliased rows take the canon, an already-aliased
   * row and a different predicate are untouched.
   *
   * Best-effort by design: a failure leaves the alias in place for
   * future writes (today's behaviour) and never fails the coinage.
   */
  private async backfillPredicateAlias(
    companyId: string,
    novelPredicate: string,
    canonicalId: string,
  ): Promise<number> {
    try {
      const updated = await this.surreal.withCompany(companyId, async (db) => {
        // BOTH planes. A belief carries the same slot identity a fact
        // does — `(predicateAlias ?? predicateId)`, 0147 — precisely so
        // one vocabulary serves both and the damping join is id to id.
        // An alias that stopped at knowledge_fact would re-open the gap
        // it was introduced to close: the fact moves to the canon, the
        // belief stays behind under the coinage, and the join misses
        // again.
        let total = 0;
        for (const [table, column] of [
          ['knowledge_fact', 'predicate'],
          ['semantic_belief', 'predicateId'],
        ] as const) {
          const [ids] = await db.query<[unknown[]]>(
            `SELECT VALUE id FROM ${table}
              WHERE ${column} = $novel AND predicateAlias IS NONE`,
            { novel: novelPredicate },
          );
          const rows = (ids as unknown[]) ?? [];
          if (rows.length === 0) continue;
          // No `updatedAt` on knowledge_fact: it is SCHEMAFULL and has no
          // such field, so writing one makes the whole statement throw.
          // It did, 66 times in one pass, swallowed by the catch below —
          // which is why this method reports a COUNT, not void.
          await db.query(`UPDATE $ids SET predicateAlias = $canon`, {
            ids: rows,
            canon: canonicalId,
          });
          total += rows.length;
        }
        return total;
      });
      if (updated > 0) {
        this.logger.log(
          `canonicalize: carried alias '${novelPredicate}' → '${canonicalId}' back onto ` +
            `${updated} already-written row(s) in ${companyId}`,
        );
      }
      return updated;
    } catch (e) {
      this.logger.warn(
        `canonicalize: alias backfill failed for '${novelPredicate}' → '${canonicalId}': ${(e as Error).message}`,
      );
      return 0;
    }
  }

  /**
   * Cardinality classification for a newly proposed predicate. The
   * judge is @Optional(), so an unwired graph (and every positional
   * unit construction) keeps the historical DEFAULT_FALLBACK — which is
   * also what the judge itself returns on any failure.
   *
   * `best` is passed through as a hint only: it scored BELOW the alias
   * threshold, so it is related enough to inform the judgment and too
   * far to inherit from.
   */
  private async classifyProposedSemantics(args: {
    predicate: string;
    contextText: string;
    best: { predicateId: string; similarity: number } | undefined;
    snapshot: PredicateSnapshot;
  }): Promise<Semantics> {
    if (!this.semanticsJudge) return DEFAULT_FALLBACK.semantics;
    const { predicate, contextText, best, snapshot } = args;
    const canon = best ? snapshot.byId.get(best.predicateId) : undefined;
    return this.semanticsJudge.classify(
      predicate,
      contextText,
      best && canon
        ? { predicateId: best.predicateId, semantics: canon.semantics, similarity: best.similarity }
        : undefined,
    );
  }
}
