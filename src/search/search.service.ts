import { Injectable, Logger, Optional } from '@nestjs/common';
import { Surreal } from 'surrealdb';
import { SurrealService } from '../db/surreal.service';
import { PredicateRegistryService } from '../ai/predicate-registry.service';
import {
  detectLanguage,
  DETECTOR_VERSION,
  LANG_HIGH_CONFIDENCE,
} from '../ai/locale/language-detector';
import { MetricsService } from '../metrics/metrics.service';
import { SearchDto, SearchMode } from './dto/search.dto';
import { withSpan } from '../common/tracing';
import { clampLlmInputText } from '../common/input-limits';
import { traceArtifact } from '../common/debug-trace';
import { RETRIEVAL_CONVEYOR } from '../conveyor';

import type { SearchHit } from './search.types';
import type { EntityBucket, FactRow, FusedRow, NeighbourEdge } from './internals/types';
import { buildBaseWhere } from './internals/where-builder';
import { hydrateSurvivors, reattributeMerged } from './internals/identity-merge';
import { makeRowPolicyFilter } from '../policy/row-filter';
import type { PredicateDefinition } from '../ai/predicate-registry-internals/types';
import { applyMetaUnion } from '../policy/meta-union';
import { getPolicyContext } from '../common/request-context';
import { pinUserScope, userReadFence } from '../auth/user-scope';
import {
  expandEntityIdsViaEdges as expandEntityIdsViaEdgesDb,
  type Neighbour,
} from './internals/neighbours';
import { expandViaEdges, buildNeighbourMap } from './internals/edge-expansion';
import { buildEntityExpansionQuery } from './internals/query-expansion';
import { queryFacets } from './internals/query-structure';
import {
  facetPlanOf,
  facetWhere,
  periodPassMode,
  isFacetBest,
  markFacetBest,
  mergeFacetPass,
} from './internals/facet-coverage';
import { periodFacet } from './internals/relative-period';
import { facetsFromPlan, parseQueryPlan } from './internals/query-plan';
import { parseQueryTimeRange } from './internals/time-range';
import { applyPprPrior } from './internals/ppr';
import { shouldSkipRerankByMargin } from './internals/rerank-skip';
import { selectFactCentric } from './internals/fact-centric';
import { enrichWithUsage, recordFactUsage } from './internals/usage';
import { enrichWithOutcomeStats } from './internals/outcome-stats';
import { assembleHits, applyOutputShaping } from './internals/response-builder';
import { SERVER_MODELS_NOTICE, type ServerModelsNotice } from '../ai/provider-failure';
import { assembleGraphHits, type GraphRetrieveHit } from './internals/graph-retrieve';
import {
  fetchEntitiesByIds,
  fetchFactsForEntities,
  fetchOneHopNeighbourIds,
  resolveSeedEntities,
} from './internals/graph-retrieve-db';
import { SearchRetrievalService } from './search-retrieval.service';
import { SearchRerankService } from './search-rerank.service';
import { resolveVerbatimMode } from './verbatim-routing';
import { PipelineContext, type SearchDegradation } from './pipeline-context';
import { ReadPinService } from '../episodes/read-pin.service';
import { getActiveRetrievalProfile, resolveSearchTuning } from './retrieval-profile';
import { JobWorkerPool } from '../jobs/job-worker-pool.service';
import { MemoryOutcomeService } from '../outcomes/memory-outcome.service';
import { outcomeRetrievedEventsEnabled } from '../common/outcome-flags';
import { SourceSyncQueueService } from '../source-plane/source-sync-queue.service';
import { SourceLinkedService } from '../source-plane/source-linked.service';
import type { LinkedSourceResult } from '../contracts/search/search.schema';

export type { SearchHit } from './search.types';
export type { GraphRetrieveHit } from './internals/graph-retrieve';

/**
 * Search orchestrator. The retrieval pipeline lives in stage modules
 * under `./internals/` (pure functions) and the two stage services
 * SearchRetrievalService (retrieval legs / router / scoring) +
 * SearchRerankService (cross-encoder / LLM rerank). This file's only job
 * is to:
 *   1. Translate the public `SearchDto` into a per-request context.
 *   2. Open the scoped DB connection and sequence the stages (retrieval
 *      → fusion → identity merge → scoring → bucketing → edge expansion
 *      → PPR → rerank → fact-centric selection → assemble).
 *   3. Own the db-threading stages that need no AI service (identity
 *      merge, edge expansion, PPR, graph retrieval).
 *
 * Anything heavier than that belongs in a stage module or stage service.
 */

/**
 * Hand-off between the DB-scoped stages and the connectionless rank
 * tail (audit W4 #20): everything the rerank/assembly stages need,
 * prefetched so the scoped pool slot is released before the pipeline's
 * slowest awaits (cross-encoder pass, external LLM rerank).
 */
interface StagedPipeline {
  byEntity: Map<string, import('./internals/types').EntityBucket>;
  rowPolicy: ReturnType<typeof makeRowPolicyFilter>;
  neighboursByEntity: Map<string, Neighbour[]>;
}

/**
 * Query-language confidence floor for the multilingual Tier-1 soft boost
 * (MULTILINGUAL_SOFT_LANG_FILTER). At/above it the detected query language
 * is trusted enough to tilt ranking toward same-language facts; below it
 * the boost is withheld (no exclusion either — soft mode never filters).
 * An explicit dto.queryLang is treated as confidence 1, so it always
 * clears the floor. Not a tunable knob in Tier 1.
 * MULTILINGUAL_LANG_FILTER_CONFIDENCE_GATE reuses the SAME floor for the
 * hard exclusion (hardLangFilterFor below), and the write-side stamp gate
 * (MULTILINGUAL_LANG_STAMP_CONFIDENCE_GATE, fact-resolver) reuses it too,
 * so "confident detection" means one thing across every language
 * behaviour — hence the shared LANG_HIGH_CONFIDENCE constant, which lives
 * with the detector.
 */
const LANG_QUERY_HIGH_CONFIDENCE = LANG_HIGH_CONFIDENCE;

/**
 * The hard same-language WHERE exclusion's language, confidence-gated
 * (MULTILINGUAL_LANG_FILTER_CONFIDENCE_GATE, default on). Pure and
 * exported for tests.
 *
 * The measured miss (code-memory battery k07): the identifier-soup query
 * "acme-api webhooks rate limit" carries ZERO stopword evidence, so the
 * detector's Phase-4 fallback labels it `en` with confidence 0 — and the
 * hard `lang = 'en' OR lang IS NONE` exclusion then hid a fact whose
 * object "120 requests per minute" had been stamped `it` at write time
 * (the lone Italian stopword "per", confidence 0.33). The fact ranked
 * #1 by cosine and was EXCLUDED by language — on a query that expressed
 * no language at all.
 *
 * Gate ON: the hard exclusion (and its cross-lingual backoff pass) fires
 * only when the query language cleared LANG_QUERY_HIGH_CONFIDENCE — the
 * same floor the Tier-1 soft boost already trusts. Below it the pass is
 * single and unfiltered: with no real evidence of the query's language,
 * excluding facts by language is a recall bug, not a locale feature. An
 * explicit dto.queryLang carries confidence 1 and always filters.
 * Off (default) → any non-`und` detection filters, byte-identical.
 */
export function hardLangFilterFor(
  langSignal: { lang: string; confidence: number } | undefined,
  gateEnabled: boolean,
): string | undefined {
  if (!langSignal) return undefined;
  if (gateEnabled && langSignal.confidence < LANG_QUERY_HIGH_CONFIDENCE) return undefined;
  return langSignal.lang;
}

@Injectable()
export class SearchService {
  private readonly logger = new Logger(SearchService.name);

  // Fourth dep is the tenant predicate registry — the row fence must see
  // operator-authored requiresScope predicates, not only the code seed.
  // Fifth is the shared job worker pool: tokenBudget shaping batches its
  // tiktoken counting there (short acquire timeout, sync fallback), so
  // both stay optional for positionally-constructed unit tests.
  // eslint-disable-next-line max-params
  constructor(
    private readonly surreal: SurrealService,
    private readonly retrieval: SearchRetrievalService,
    private readonly rerank: SearchRerankService,
    @Optional() private readonly predicateRegistry?: PredicateRegistryService,
    @Optional() private readonly workerPool?: JobWorkerPool,
    // Sixth: the per-tenant derived-world pin (audit W2). Optional so
    // positionally-constructed unit tests fall back to the env default.
    @Optional() private readonly readPin?: ReadPinService,
    // Seventh: metrics sink for multilingual Tier-1 query-surface
    // attribution telemetry (behaviour-neutral; emitted only when
    // MULTILINGUAL_LANG_ATTRIBUTION is on). Optional so positional unit
    // constructions omit it.
    @Optional() private readonly metrics?: MetricsService,
    // Eighth: outcome telemetry (0107) `retrieved` writer — optional so
    // positional unit constructions omit it; double-gated at the call
    // site (OUTCOME_RETRIEVED_EVENTS) and inside the service (master).
    @Optional() private readonly outcomes?: MemoryOutcomeService,
    // Ninth: progressive indexing (W6). A query that matched a
    // manifest-only catalogue row schedules that row's deepening —
    // fire-and-forget, off the answer's path, gated twice. Optional so
    // positional unit constructions omit it.
    @Optional() private readonly deepening?: SourceSyncQueueService,
    // Tenth: the linked lane (W7) — sources asked at query time rather
    // than walked. Optional so positional unit constructions omit it.
    @Optional() private readonly linked?: SourceLinkedService,
  ) {}

  /**
   * Registry-backed predicate-policy lookup, resolved ONCE per request
   * and reused by TWO consumers: the row fence (requiresScope/piiClass)
   * and — under profile.tenantDecayPolicy — read-time decay resolution
   * in scoring (decayHalfLifeDays), hence the full PredicateDefinition
   * return. The snapshot warm happens inside rowPolicyLookup, so the
   * second consumer costs zero extra IO. Undefined when the registry
   * isn't wired (unit tests construct SearchService positionally) —
   * callers fall back to the static seed / legacy policyFor.
   */
  private async policyLookupFor(
    companyId: string,
  ): Promise<((predicate: string) => PredicateDefinition) | undefined> {
    return this.predicateRegistry ? this.predicateRegistry.rowPolicyLookup(companyId) : undefined;
  }

  /** Pure helper — kept exposed for unit testing. Delegates to the
   *  rerank-skip module so the orchestrator owns no math. */
  static shouldSkipRerankByMargin(
    candidates: Array<{ rankScore: number }>,
    marginThreshold: number,
  ): boolean {
    return shouldSkipRerankByMargin(candidates, marginThreshold);
  }

  /**
   * Resolve the query-language signal — the code AND the detector's
   * confidence — that drives the locale WHERE filter and the multilingual
   * Tier-1 soft boost. Honour an explicit dto.queryLang first (treated as
   * fully confident); otherwise run the pure detector on the query text.
   * Returns undefined when detection is `und` or the caller opted out via
   * dto.disableLangFilter, so callers fall back to the single-pass, no-lang
   * behaviour. The confidence is what MULTILINGUAL_SOFT_LANG_FILTER gates
   * on: the same-language boost only fires for a high-confidence query
   * language (a bare `en` fallback carries confidence 0 and never boosts).
   */
  private resolveLangSignal(dto: SearchDto): { lang: string; confidence: number } | undefined {
    if (dto.disableLangFilter) return undefined;
    if (dto.queryLang) return { lang: dto.queryLang, confidence: 1 };
    const detected = detectLanguage(dto.query);
    return detected.language === 'und'
      ? undefined
      : { lang: detected.language, confidence: detected.confidence };
  }

  /**
   * Multilingual Tier 1 read-mode for one request. Resolves the query
   * language, decides whether MULTILINGUAL_SOFT_LANG_FILTER's boost applies
   * (soft flag on AND high-confidence query language), and emits the
   * behaviour-neutral query-surface attribution telemetry (only when
   * MULTILINGUAL_LANG_ATTRIBUTION is on). Both flags off ⇒ `softBoost`
   * false, no telemetry ⇒ byte-identical. Extracted from runDbStages to
   * hold that method under the complexity gate.
   */
  private resolveLangMode(ctx: PipelineContext): {
    langFilter: string | undefined;
    softBoost: boolean;
  } {
    const langSignal = this.resolveLangSignal(ctx.dto);
    // The boost turns the hard same-language exclusion into a ranking
    // signal (the where-builder drops the exclusion; scoreRows demotes
    // cross-lingual rows) — but only for a confidently-detected query
    // language; below the floor there is neither an exclusion nor a boost.
    const softBoost =
      ctx.tuning.softLangFilter &&
      langSignal !== undefined &&
      langSignal.confidence >= LANG_QUERY_HIGH_CONFIDENCE;
    if (ctx.tuning.langAttribution && langSignal) {
      this.metrics?.recordLangAttribution({
        lang: langSignal.lang,
        source: 'query',
        confidence: langSignal.confidence,
        detectorVersion: DETECTOR_VERSION,
      });
    }
    // Hard-exclusion gate (MULTILINGUAL_LANG_FILTER_CONFIDENCE_GATE): a
    // below-floor query-language signal never hard-filters — see
    // hardLangFilterFor. softBoost is unaffected (it already requires the
    // same floor).
    return {
      langFilter: hardLangFilterFor(langSignal, ctx.tuning.langFilterConfidenceGate),
      softBoost,
    };
  }

  /**
   * Graph-first retrieval. Resolves named entities by canonical name,
   * walks their 1-hop neighbourhood over knowledge_edge, and returns
   * facts across (seeds ∪ neighbours) optionally filtered by predicate
   * hints.
   *
   * Soft-fail across the board: a query error logs and returns the
   * partial result so the caller can fall through to vector.
   */
  async graphRetrieve({
    companyId,
    queryText,
    entityRefs,
    predicateHints,
    asOf,
    callerScopes,
    userId,
  }: GraphRetrieveOptions): Promise<{ results: GraphRetrieveHit[] }> {
    const fence = userReadFence(userId);
    return this.surreal.withScopedCompany(companyId, callerScopes, async (db) => {
      try {
        const seeds = await resolveSeedEntities(db, { queryText, entityRefs, fence });
        if (seeds.length === 0) return { results: [] };
        const seedIds = seeds.map((s) => s.entityId);

        const neighbourIds = await fetchOneHopNeighbourIds(db, seedIds, {
          asOf,
          userId: fence.userId,
        });
        // Neighbour hydration and the facts fetch are independent once
        // the neighbour ids are known — run them in one round-trip
        // window instead of serially.
        const allIds = [...new Set([...seedIds, ...neighbourIds])];
        const [neighbours, factsByEntity] = await Promise.all([
          neighbourIds.length > 0
            ? fetchEntitiesByIds(db, neighbourIds, fence)
            : Promise.resolve([] as Awaited<ReturnType<typeof fetchEntitiesByIds>>),
          fetchFactsForEntities({
            db,
            entityIds: allIds,
            predicateHints,
            asOf,
            fence,
          }),
        ]);

        const entitiesById = new Map<string, (typeof seeds)[number]>();
        for (const e of seeds) entitiesById.set(e.entityId, e);
        for (const e of neighbours) entitiesById.set(e.entityId, e);

        // Scope + ABAC row filter. Also closes the pre-ABAC gap where
        // graph_retrieve skipped the requiresScope predicate gate that
        // search applied — PII-scoped facts no longer surface here
        // without brain:read_pii.
        const rowPolicy = makeRowPolicyFilter({
          callerScopes,
          surface: 'graph_retrieve',
          policyLookup: await this.policyLookupFor(companyId),
        });
        for (const [entityId, facts] of factsByEntity) {
          factsByEntity.set(
            entityId,
            facts.filter((f) => rowPolicy.filter(f)),
          );
        }
        rowPolicy.finish();
        const policyCtx = getPolicyContext();
        if (policyCtx) {
          // ONE applyMetaUnion over all facts instead of one per
          // entity — the per-entity loop paid a cold-cache origin-meta
          // fetch (its own withCompany round-trip) per entity, up to
          // ×N for seeds ∪ neighbours. applyMetaUnion filters without
          // cloning, so identity-based regrouping is safe.
          const flatRows = [...factsByEntity.values()].flat();
          const kept = new Set(
            await applyMetaUnion({
              surreal: this.surreal,
              companyId,
              ctx: policyCtx,
              rows: flatRows,
            }),
          );
          for (const [entityId, facts] of factsByEntity) {
            factsByEntity.set(
              entityId,
              facts.filter((f) => kept.has(f)),
            );
          }
        }

        traceArtifact('graph_retrieve', {
          seeds: seedIds,
          neighbours: neighbourIds,
          factsByEntity: Object.fromEntries(
            [...factsByEntity.entries()].map(([k, v]) => [k, v.length]),
          ),
          predicateHints,
        });

        const results = assembleGraphHits({
          seedIds,
          entitiesById,
          factsByEntity,
          predicateHints,
        });
        return { results };
      } catch (err) {
        this.logger.warn(`graphRetrieve failed for ${companyId}: ${(err as Error).message}`);
        return { results: [] };
      }
    });
  }

  /** Public re-export for the multi-hop executor. Opens a scoped
   *  connection, then delegates to the neighbour-fetch module. */
  async expandEntityIdsViaEdges(opts: {
    companyId: string;
    entityIds: string[];
    callerScopes: string[];
    userId?: string;
    /** Valid-time cut on the edges walked (edge-fence.ts). */
    asOf?: string | undefined;
  }): Promise<string[]> {
    const { companyId, entityIds, callerScopes, userId, asOf } = opts;
    if (entityIds.length === 0) return entityIds;
    return this.surreal.withScopedCompany(companyId, callerScopes, (db) =>
      expandEntityIdsViaEdgesDb({ db, logger: this.logger, entityIds, userId, asOf }),
    );
  }

  async search(
    companyId: string,
    dto: SearchDto,
    callerScopes: string[],
  ): Promise<{
    results: SearchHit[];
    degraded?: SearchDegradation[];
    notice?: ServerModelsNotice;
    linked?: LinkedSourceResult[];
  }> {
    // Defence-in-depth clamp. SearchDto.@MaxLength catches caller-direct
    // requests, but multi-hop / synthesize / admin-demo / mcp call this
    // method with raw shapes that may bypass class-validator. Clamping
    // here keeps the embedding + LLM-rerank + synthesize prompt sizes
    // bounded regardless of caller.
    const clamped = clampLlmInputText(dto.query ?? '', 'query');
    if (clamped.truncated) {
      this.logger.warn(
        `search: query truncated to ${clamped.value.length} chars (companyId=${companyId})`,
      );
    }
    // A user-bound token operates on global + own memory only — the
    // caller-asserted userId is pinned to the token's end-user (403 on
    // mismatch). M2M credentials pass through unchanged.
    dto = { ...dto, query: clamped.value, userId: pinUserScope(dto.userId) };
    // Empty/whitespace query → empty result, before any DB or embedding
    // work. Without this the full pipeline ran on '' — a zero-vector
    // cosine scan plus BM25 over an empty string, all guaranteed noise.
    if (dto.query.trim().length === 0) {
      return { results: [] };
    }
    const limit = dto.limit ?? 10;
    // Defense-in-depth: an Invalid Date param is rejected by the
    // Surreal SDK at serialization time (SurrealSqonError → 500), so
    // an unparseable asOf from ANY caller degrades to no time filter.
    const asOfMs = dto.asOf ? Date.parse(dto.asOf) : NaN;
    const asOf = Number.isNaN(asOfMs) ? null : new Date(asOfMs);
    const includeRetracted = dto.includeRetracted ?? false;
    const includeContested = dto.includeContested ?? true;
    const mode: SearchMode = dto.searchMode ?? 'hybrid';
    // 5× headroom over `limit` keeps the rerank/fusion windows from
    // starving the top-K. Capped at 200 — beyond that we shovel
    // embeddings across the wire for nothing.
    const candidateK = Math.min(limit * 5, 200);

    // Warm the query-embedding cache BEFORE acquiring a scoped pool
    // connection. The scoped pool is small (SURREALDB_SCOPED_POOL_SIZE,
    // default 8) and the embed call is an external API round-trip —
    // holding a connection through it stretched every search's hold
    // time by the embedding latency. The vector leg's embed(query)
    // inside the pipeline becomes an LRU hit on the same text.
    if (mode !== 'lexical') {
      await this.retrieval.prewarmQueryEmbedding(dto.query);
    }

    // Which derived world(s) this tenant reads — registry first, env
    // bootstrap as the fallback (audit W2 #9), unioned with the
    // multiworld read set when configured (§10). Resolved BEFORE the
    // scoped connection so the registry lookup never holds a pool slot.
    const derivedVersion =
      (await this.readPin?.resolveRead(companyId)) ?? ReadPinService.bootstrapRead();

    const profile = getActiveRetrievalProfile();
    const tuning = resolveSearchTuning();
    const ctx: PipelineContext = {
      dto,
      callerScopes,
      companyId,
      limit,
      asOf,
      includeRetracted,
      includeContested,
      mode,
      candidateK,
      derivedVersion,
      profile,
      tuning,
      // V13 time filter: parse the query's absolute period ONCE per
      // request; no parseable period (or flag off) → null → every
      // scoring factor is exactly 1.0.
      queryRange: profile.timeFilter ? parseQueryTimeRange(dto.query) : null,
      degraded: new Set(),
      providerFailures: new Set(),
    };
    const facets = profile.facetCoverage ? facetPlanOf(planFacetsOf(dto, asOf)) : undefined;
    if (facets) ctx.facets = facets;
    // Audit W4 #20: only the DB-touching stages run inside the scoped
    // connection; the cross-encoder pass and the external LLM rerank —
    // the pipeline's slowest awaits — run AFTER the 8-slot pool
    // connection is released (their one DB need, the 1-hop rerank
    // neighbourhoods, is prefetched inside the scope).
    const staged = await this.surreal.withScopedCompany(companyId, callerScopes, (db) =>
      this.runDbStages(db, ctx),
    );
    const out = await this.rankAndAssemble(staged, ctx);
    // Usage reinforcement, write side (opt-in): stamp the facts this
    // search actually surfaced. Fire-and-forget on the root pool — the
    // response never waits on it, and multi-hop / synthesize get it for
    // free since they route through this method.
    if (tuning.usageRecording) {
      recordFactUsage({
        surreal: this.surreal,
        logger: this.logger,
        companyId,
        // fact_usage.factId is record<knowledge_fact>: a segment or edge
        // row in the same INSERT failed the whole batch.
        factIds: surfacedFactIds(out.results),
      });
    }
    // Outcome telemetry (0107, default off): the raw `retrieved` stream
    // for the same surfaced-fact list. DOUBLE-gated — the dedicated
    // OUTCOME_RETRIEVED_EVENTS gate here (this is the highest-volume
    // writer of the family) on top of the master flag inside the
    // service. The fact_usage stamp above is UNTOUCHED (compat):
    // readCount keeps feeding decay/G8 ranking regardless.
    if (this.outcomes && outcomeRetrievedEventsEnabled()) {
      this.outcomes.recordOutcomes({
        companyId,
        events: surfacedFactIds(out.results).map((subjectId) => ({
          subjectKind: 'fact' as const,
          subjectId,
          event: 'retrieved' as const,
        })),
      });
    }
    // The linked lane (W7): sources that keep their own index are ASKED,
    // never walked — and their answers ride BESIDE the ranking, never
    // inside it. Another system's opinion is not this brain's memory,
    // and mixing the two would make a citation mean two different
    // things. Awaited, because a caller cannot use what arrives after
    // the response; bounded and failure-swallowing, because a lane that
    // can fail a search is a lane an operator turns off.
    if (this.linked?.enabled()) {
      const lane = await this.linked.search(companyId, {
        query: dto.query,
        k: limit,
        userId: dto.userId,
      });
      if (lane.results.length > 0) return { ...out, linked: lane.results };
    }
    return out;
  }

  /**
   * Stage 2b/2c serving-signal enrichment over the primary filtered
   * pool. Two batched lookups, each feeding two decoupled consumers
   * via the per-flag attach split (the UsageAttach idiom):
   *   * fact_usage (0053, LEGACY self-reinforcing — grows on every
   *     surfacing): lastReadAt (SEARCH_USAGE_DECAY_ENABLED) restarts
   *     the decay clock at the last retrieval, readCount
   *     (SEARCH_USAGE_RANKING_ENABLED, G8) feeds the usage factor;
   *   * memory_outcome_stat (0107, the verified-use successor):
   *     lastVerifiedUseAt (profile.verifiedUseDecay) lets the clock
   *     restart at the last VERIFIED use instead, verifiedUseScore
   *     (profile.verifiedUseRanking) feeds the saturating verified-use
   *     factor.
   * Both soft-fail inside; rows injected later (edge expansion /
   * backfill) stay unenriched — supplementary context, not primary
   * relevance.
   */
  private async enrichServingSignals(
    db: Surreal,
    ctx: PipelineContext,
    rows: FactRow[],
  ): Promise<void> {
    if (ctx.tuning.usageDecay || ctx.tuning.usageRanking) {
      await enrichWithUsage({
        db,
        logger: this.logger,
        rows,
        attach: {
          lastReadAt: ctx.tuning.usageDecay,
          readCount: ctx.tuning.usageRanking,
        },
      });
    }
    if (ctx.profile.verifiedUseDecay || ctx.profile.verifiedUseRanking) {
      await enrichWithOutcomeStats({
        db,
        logger: this.logger,
        rows,
        attach: {
          lastVerifiedUseAt: ctx.profile.verifiedUseDecay,
          verifiedUseScore: ctx.profile.verifiedUseRanking,
        },
      });
    }
  }

  private async runDbStages(db: Surreal, ctx: PipelineContext): Promise<StagedPipeline> {
    // Phase 4.B locale-aware retrieval. Detect the query language
    // (or honour the explicit dto.queryLang) and apply a two-pass
    // filter → cross-lingual backoff strategy. `und` or disabled →
    // single-pass exactly as before.
    const { langFilter, softBoost } = this.resolveLangMode(ctx);
    const baseWhere = buildBaseWhere({
      dto: ctx.dto,
      asOf: ctx.asOf,
      includeRetracted: ctx.includeRetracted,
      includeContested: ctx.includeContested,
      derivedVersion: ctx.derivedVersion,
      temporalMode: ctx.profile.temporalMode,
      excludeInsightRows: ctx.profile.insightEvidence !== 'off',
      opts: { langFilter, langBoost: softBoost },
    });
    traceArtifact('search.query', {
      query: ctx.dto.query,
      mode: ctx.mode,
      candidateK: ctx.candidateK,
      asOf: ctx.dto.asOf,
      langFilter,
      // The assembly this query is about to pass through, from the
      // declaration in src/conveyor: each stage and what can
      // switch it off. A trace that names its own stages is readable
      // without the source open, and consuming the declaration is what
      // keeps it honest — a conveyor nothing reads is a diagram.
      conveyor: RETRIEVAL_CONVEYOR.stages.map((st) => ({
        step: st.step,
        gate: st.gate === 'always' ? 'always' : Object.values(st.gate)[0],
      })),
    });

    // 1. Retrieval legs (parallel) + fusion, with cross-lingual backoff.
    // The backoff only exists to recover recall lost to the HARD lang
    // exclusion; under softBoost there is no exclusion (other-language
    // rows are already retrieved and merely down-ranked), so skip it.
    const fused = await this.retrieval.runRetrievalStage(db, ctx, baseWhere);
    if (langFilter && !softBoost && fused.length < ctx.candidateK / 2) {
      // Capture the first-pass size BEFORE the merge loop mutates `fused`.
      const firstPassCount = fused.length;
      const fallbackWhere = buildBaseWhere({
        dto: ctx.dto,
        asOf: ctx.asOf,
        includeRetracted: ctx.includeRetracted,
        includeContested: ctx.includeContested,
        derivedVersion: ctx.derivedVersion,
        temporalMode: ctx.profile.temporalMode,
        excludeInsightRows: ctx.profile.insightEvidence !== 'off',
      });
      const fallback = await this.retrieval.runRetrievalStage(db, ctx, fallbackWhere);
      const seen = new Set(fused.map((r) => String(r.id)));
      for (const r of fallback) {
        if (!seen.has(String(r.id))) {
          fused.push(r);
          seen.add(String(r.id));
        }
      }
      traceArtifact('search.langfilter_backoff', {
        firstPass: firstPassCount,
        fallback: fallback.length,
        merged: fused.length - firstPassCount,
        langFilter,
      });
    }

    // 1c. Entity-expansion second retrieval (audit W4 #19, profile
    // entityExpansion): the first pass DISCOVERED entities the query
    // never named; a second legs+fusion pass anchored on the top
    // discovered names pulls the facts a single-shot query misses.
    // Runs BEFORE scoring so expansion rows go through identity-merge,
    // ABAC, scoring, and rerank exactly like first-pass rows.
    if (ctx.profile.entityExpansion && fused.length > 0) {
      const expansionQuery = buildEntityExpansionQuery(ctx.dto.query, fused);
      if (expansionQuery) {
        const extra = await this.retrieval.runRetrievalStage(
          db,
          { ...ctx, dto: { ...ctx.dto, query: expansionQuery } },
          baseWhere,
        );
        const seen = new Set(fused.map((r) => String(r.id)));
        let added = 0;
        for (const r of extra) {
          if (!seen.has(String(r.id))) {
            fused.push(r);
            seen.add(String(r.id));
            added += 1;
          }
        }
        // Counts only: the expansion terms are entity names drawn from rows
        // the row policy has not seen yet.
        traceArtifact('search.entity_expansion', { added });
      }
    }

    // 1d. Facet coverage (profile.facetCoverage): a question naming
    // several things ("X and Y", "X compared to Y") is retrieved once
    // more per facet — the whole-question pass ranks by the facet the
    // wording leans on and can miss the other's fact entirely. Each
    // pass's ranking is kept: its top fact becomes the facet's pinned
    // best fact before the rerank stage (internals/facet-coverage.ts).
    await this.runFacetCoverageStage({ db, ctx, baseWhere, fused });

    // Progressive indexing (W6) — deliberately NOT a numbered conveyor
    // stage: a stage has to leave something behind for this query, and
    // this leaves nothing. It matches the CATALOGUE of a manifest-only
    // connection against the question and queues the best rows for a
    // real fetch, so the NEXT question has content where this one found
    // only a filename. Blocking a search on a network fetch of an
    // unknown file is not a trade anyone asked for.
    void this.deepening?.probeAndQueue(ctx.companyId, ctx.dto.query).catch(() => undefined);

    // 2. Identity-merge re-attribution + scope/ABAC row filter. One
    // filter instance covers the whole pipeline (fusion + edge
    // expansion) so the decision summary aggregates once.
    // Resolved once, reused twice: row fence here, tenant-aware decay
    // resolution in scoring below (zero extra IO — see policyLookupFor).
    const policyLookup = await this.policyLookupFor(ctx.companyId);
    const rowPolicy = makeRowPolicyFilter({
      callerScopes: ctx.callerScopes,
      surface: 'search',
      policyLookup,
    });
    const rowFilterFn = (row: FactRow) => rowPolicy.filter(row);
    const survivorRecords = await hydrateSurvivors(db, fused);
    const reattributed = reattributeMerged(fused, survivorRecords);
    let filtered = reattributed.filter(rowFilterFn);

    // 2a. Effective-meta union (POLICY_META_UNION_ENABLED, default on):
    // a corroborated fact inherits its confirming documents' metadata
    // for deny evaluation — union = most restrictive.
    const policyCtx = getPolicyContext();
    if (policyCtx) {
      filtered = await applyMetaUnion({
        surreal: this.surreal,
        companyId: ctx.companyId,
        ctx: policyCtx,
        rows: filtered,
      });
    }

    // 2b/2c. Usage + verified-use enrichment (opt-in) — both batched
    // lookups over the primary `filtered` pool only; rows injected
    // later (edge expansion / backfill) stay unenriched. Extracted so
    // runDbStages stays under the cognitive-complexity gate.
    await this.enrichServingSignals(db, ctx, filtered);

    // 4. Scoring + per-entity bucketing with diversity-aware degree boost.
    // Under temporalMode='overlap_boost' the asOf anchor feeds the
    // interval-overlap decay; in 'filter' mode every surviving row
    // already contains the anchor, so passing it is a no-op there.
    const byEntity = this.retrieval.scoreAndBucket(filtered, {
      temporalAnchor: ctx.profile.temporalMode === 'overlap_boost' ? ctx.asOf : null,
      at: ctx.asOf,
      tuning: ctx.tuning,
      salienceScoring: ctx.profile.salienceScoring,
      queryRange: ctx.queryRange ?? null,
      // Multilingual Tier 1: same-language ranking boost, only in softBoost
      // mode (soft flag on + high-confidence query language). Null → 1.0.
      langBoost: softBoost && langFilter ? { lang: langFilter } : null,
      // Tenant-aware decay (profile.tenantDecayPolicy): reuse the
      // registry lookup already resolved for the row fence — zero extra
      // IO, one snapshot read per query. Registry absent (positional
      // unit constructions) → null → legacy code-seed policyFor.
      policyResolver: ctx.profile.tenantDecayPolicy && policyLookup ? policyLookup : null,
    });

    // 5. Edge expansion (default ON) — graph-walk from top seeds. When the
    // combined vector+graph leg ran, the vector-matched facts already carry
    // their entity's neighbourhood (fetched in the same KNN query), so hand it
    // over to skip re-querying those seeds.
    const prefetchedNeighbours = buildNeighbourMap(filtered);
    await this.runEdgeExpansionStage({
      db,
      byEntity,
      baseWhere,
      ctx,
      rowFilterFn,
      prefetchedNeighbours,
    });

    // 6. PPR (opt-in) — HippoRAG-style cluster lift.
    await this.runPprStage(db, byEntity, ctx);

    // 6b. Verbatim fusion leg (audit W4 #18): under the 'fused' profile,
    // segments arrive as their own scored buckets and compete with fact
    // buckets in the rerank + fact-centric stages — citable next to
    // facts instead of an unscored prompt appendix. 'routed' resolves
    // per query: only verbatim-shaped asks run the leg — the V6
    // three-block pairs measured fused at SSA +7.1pp vs SSU −10.0pp /
    // TR −8.3pp (pooled −5.0pp at n=239).
    if (resolveVerbatimMode(ctx.profile.verbatimEvidence, ctx.dto.query) === 'fused') {
      const segBuckets = await this.retrieval.runSegmentLegStage(db, ctx);
      for (const [k, v] of segBuckets) {
        if (!byEntity.has(k)) byEntity.set(k, v);
      }
    }

    // 6c. Relation leg: an entity the query names that the fact legs
    // did not bring — it had no fact to show at the asked time — comes
    // in on its edges that held then. An entity the facts did bring
    // keeps its relations as the attachment they are (step 7's
    // neighbours, asOf-fenced): as rows beside its facts they crowded
    // the fact-centric cut (measured: a stale `owns` edge outranked
    // "sold the motorcycle").
    addAbsentBuckets(byEntity, await this.retrieval.runRelationLegStage(db, ctx));

    // Last DB touch: prefetch the 1-hop neighbourhoods the LLM rerank
    // body wants, so the rerank stage needs no connection at all.
    const neighboursByEntity = await this.rerank.prefetchNeighbours(db, byEntity, ctx);
    return { byEntity, rowPolicy, neighboursByEntity };
  }

  /**
   * Post-connection stages (audit W4 #20): cross-encoder + LLM rerank,
   * tail refill, fact-centric selection, assembly, output shaping. No
   * DB handle in scope — everything here runs on prefetched state.
   */
  private async rankAndAssemble(
    staged: StagedPipeline,
    ctx: PipelineContext,
  ): Promise<{
    results: SearchHit[];
    degraded?: SearchDegradation[];
    notice?: ServerModelsNotice;
  }> {
    const { byEntity, rowPolicy, neighboursByEntity } = staged;
    // 7. Cross-encoder + LLM rerank, with the fact-level cross-encoder
    // rescoring (July A3, profile-gated) riding beside the LLM call: the
    // stage remaps the top of the flat fact pool IN PLACE before it
    // returns, so step 8's global cut selects by joint-encoder relevance.
    // Each facet's best fact is named first: the fact cross-encoder
    // leaves it out of its window and the fact-centric cut pins it
    // (internals/facet-coverage.ts).
    if (ctx.facets) markFacetBest(byEntity.values(), ctx.facets);
    let topEntities = await this.rerank.runRerankStage({
      byEntity,
      ctx,
      neighboursByEntity,
    });
    // The rerank stage only ranks a bounded window (≤20 buckets). When the
    // caller asked for more (limit up to the DTO's @Max(100)), the reranked
    // head is correct but the tail beyond the window was dropped — a silent
    // cap at 20. Refill from the remaining buckets in rankScore order so the
    // response honors `limit`; the reranker legitimately only reorders its
    // own window, so rankScore is the right ordering past it.
    if (topEntities.length < ctx.limit && byEntity.size > topEntities.length) {
      const present = new Set(topEntities.map((b) => b.entityId));
      const tail = [...byEntity.values()]
        .filter((b) => !present.has(b.entityId))
        .sort((a, b) => b.rankScore - a.rankScore);
      topEntities = topEntities.concat(tail);
    }
    topEntities = topEntities.slice(0, ctx.limit);

    // 8. Fact-centric selection (Phase A of the typed-memory roadmap):
    // facts compete globally for the window instead of entities — the
    // top-`limit` entity gate made a gold fact unreachable whenever its
    // entity missed the entity ranking. Draws from ALL buckets
    // (pre-slice); the global score cut replaces per-entity backfill.
    const factCentricBudget = ctx.profile.factBudget;
    // Each facet's best fact (named before the rerank stage) is pinned
    // through the cut below — ranked against the whole question it loses.
    topEntities = selectFactCentric([...byEntity.values()], factCentricBudget, {
      pinned: isFacetBest,
      // Keep the reranked order for the buckets the reranker judged
      // (audit W4 #15 — its output used to be computed and thrown
      // away), and honour the caller's limit.
      priority: topEntities.map((b) => b.entityId),
      limit: ctx.limit,
    });
    traceArtifact('search.fact_centric', {
      entities: topEntities.length,
      facts: topEntities.reduce((a, b) => a + b.facts.length, 0),
      limit: ctx.limit,
    });

    const hits = assembleHits({
      topEntities,
      entityTypes: ctx.dto.entityTypes,
      requireProvenance: ctx.dto.requireProvenance === true,
      factsPerEntity: factCentricBudget,
      neighboursByEntity,
    });
    rowPolicy.finish();
    const results = await applyOutputShaping(hits, ctx.dto, this.workerPool, ctx.tuning);
    if (!ctx.degraded?.size) return { results };
    // #945: a stage the provider refused for an account reason says so.
    const notice = ctx.providerFailures?.size ? { notice: SERVER_MODELS_NOTICE } : {};
    return { results, degraded: [...ctx.degraded], ...notice };
  }

  /** Step 1d (see runDbStages): one retrieval pass per facet, unioned into `fused`. */
  private async runFacetCoverageStage({
    db,
    ctx,
    baseWhere,
    fused,
  }: {
    db: Surreal;
    ctx: PipelineContext;
    baseWhere: { sql: string; params: Record<string, unknown> };
    fused: FusedRow[];
  }): Promise<void> {
    const plan = ctx.facets;
    if (!plan) return;
    // Sequential on purpose: each pass embeds its query and holds the
    // scoped connection; a question has at most MAX_FACETS of them.
    let added = 0;
    for (const [facet, query] of plan.queries.entries()) {
      const window = plan.windows[facet];
      const pass = await this.retrieval.runRetrievalStage(
        db,
        { ...ctx, mode: periodPassMode(ctx.mode, window), dto: { ...ctx.dto, query } },
        facetWhere(baseWhere, window),
      );
      added += mergeFacetPass(fused, plan, { facet, rows: pass });
    }
    // Counts only: the facet queries are the caller's own words.
    traceArtifact('search.facet_coverage', { facets: plan.queries.length, added });
  }

  private async runEdgeExpansionStage({
    db,
    byEntity,
    baseWhere,
    ctx,
    rowFilterFn,
    prefetchedNeighbours,
  }: {
    db: Surreal;
    byEntity: Map<string, EntityBucket>;
    baseWhere: { sql: string; params: Record<string, unknown> };
    ctx: PipelineContext;
    rowFilterFn: (row: FactRow) => boolean;
    prefetchedNeighbours?:
      | Map<string, { outNeighbours: NeighbourEdge[] | null; inNeighbours: NeighbourEdge[] | null }>
      | undefined;
  }): Promise<void> {
    if (byEntity.size < 1) return;
    await withSpan(
      'search.edge_expansion',
      async (span) => {
        const injected = await expandViaEdges({
          db,
          logger: this.logger,
          byEntity,
          baseWhere,
          config: ctx.tuning.edgeExpansion,
          dto: ctx.dto,
          callerScopes: ctx.callerScopes,
          passesPolicy: (row) => rowFilterFn(row),
          prefetchedNeighbours,
        });
        span.setAttribute('edge_expansion.injected', injected);
        if (injected > 0) {
          traceArtifact('search.edge_expansion', {
            seedCount: Math.min(byEntity.size, 3),
            injected,
          });
        }
      },
      { 'edge_expansion.seeds': Math.min(byEntity.size, 3) },
    );
  }

  private async runPprStage(
    db: Surreal,
    byEntity: Map<string, EntityBucket>,
    ctx: PipelineContext,
  ): Promise<void> {
    // PPR runs on any candidate set at or above SEARCH_PPR_AUTO_THRESHOLD
    // (25 in prod); 0 = never. The force-on flag was removed (#788).
    const pprAutoThreshold = ctx.tuning.pprAutoThreshold;
    const pprAuto = pprAutoThreshold > 0 && byEntity.size >= pprAutoThreshold;
    if (!pprAuto || byEntity.size <= 1) return;
    await withSpan(
      'search.ppr',
      () => applyPprPrior(db, byEntity, { userId: ctx.dto.userId, asOf: ctx.dto.asOf }),
      {
        'ppr.entities': byEntity.size,
      },
    );
  }
}

export interface GraphRetrieveOptions {
  companyId: string;
  queryText: string;
  entityRefs: string[];
  predicateHints: string[];
  asOf: string | undefined;
  callerScopes: string[];
  /** Per-user scope: the asking user's personal rows beside the tenant-global ones. */
  userId?: string | undefined;
}

/** The knowledge_fact rows a search surfaced — not the segment or edge
 *  rows the verbatim and relation legs bring as fact-shaped hits. */
function surfacedFactIds(results: SearchHit[]): string[] {
  return results.flatMap((h) =>
    (h.facts ?? []).flatMap((f) => (f.factId.startsWith('knowledge_fact:') ? [f.factId] : [])),
  );
}

/** Open a bucket for each entity `byEntity` does not already hold. */
function addAbsentBuckets(
  byEntity: Map<string, EntityBucket>,
  extra: Map<string, EntityBucket>,
): void {
  for (const [id, bucket] of extra) if (!byEntity.has(id)) byEntity.set(id, bucket);
}

/**
 * The question's facet inputs: from the caller's plan when it sent one
 * (#1098 — any language, any phrasing), else from the English parsers.
 */
function planFacetsOf(dto: SearchDto, asOf: Date | null): Parameters<typeof facetPlanOf>[0] {
  const plan = parseQueryPlan(dto.queryPlan);
  if (plan) return facetsFromPlan(plan, dto.query);
  return { conjuncts: queryFacets(dto.query), period: periodFacet(dto.query, asOf) };
}
