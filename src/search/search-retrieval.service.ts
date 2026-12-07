import { Injectable, Logger, Optional, ServiceUnavailableException } from '@nestjs/common';
import { Surreal } from 'surrealdb';
import { EmbedderService } from '../ai/embedder.service';
import { CalibrationService } from '../ai/calibration/calibration.service';
import { MetricsService } from '../metrics/metrics.service';
import { withSpan } from '../common/tracing';
import { traceArtifact } from '../common/debug-trace';
import type { EntityBucket, FactRow } from './internals/types';
import { runVectorLeg, runLexicalLeg } from './internals/legs';
import { buildEdgeFence } from './internals/edge-fence';
import { stemLangOf } from './internals/stem-lang';
import { fuse } from './internals/fusion';
import { scoreRows, bucketByEntity } from './internals/scoring';
import type { QueryTimeRange } from './internals/scoring';
import { runSegmentLegs } from './internals/segment-leg';
import { runRelationLeg } from './internals/relation-leg';
import { PipelineContext } from './pipeline-context';
import { resolveSearchTuning, type SearchTuning } from './retrieval-profile';
import { classifyProviderFailure } from '../ai/provider-failure';

/** Minimum gap between two "vector leg degraded" warnings. */
const DEGRADE_WARN_THROTTLE_MS = 10_000;

/**
 * SearchRetrievalService — the retrieval-side stages of the search
 * pipeline: parallel vector + lexical legs with fusion, and
 * confidence-calibrated scoring + per-entity bucketing. Owns the
 * embedder (vector leg) and calibration deps. SearchService threads the
 * scoped `db` handle through these methods and sequences them with the
 * rerank stage; splitting them out keeps every search class ≤3 injected
 * deps.
 */
@Injectable()
export class SearchRetrievalService {
  private readonly logger = new Logger(SearchRetrievalService.name);
  private lastDegradeWarnAt = 0;

  constructor(
    private readonly embedder: EmbedderService,
    private readonly calibration: CalibrationService,
    @Optional() private readonly metrics?: MetricsService,
  ) {}

  /**
   * Warm the embedder's LRU for a query text WITHOUT holding a scoped
   * pool connection. Called by SearchService before withScopedCompany so
   * the vector leg's embed(query) inside the pipeline is a cache hit —
   * the external embedding round-trip must not extend connection hold
   * time on the 8-slot scoped pool. Failures are swallowed: the leg's
   * own embed call is the one whose error handling counts.
   */
  async prewarmQueryEmbedding(query: string): Promise<void> {
    try {
      await this.embedder.embed(query);
    } catch {
      /* the vector leg retries and reports */
    }
  }

  /**
   * Retrieval legs (parallel) + fusion.
   *
   * The vector leg DEGRADES rather than fails in hybrid mode: when the
   * query cannot be embedded (primary embedder not warm under the
   * strict-space guard, a dead worker) or the similarity query itself
   * errors (a corpus whose rows are not in the query's space), the lexical
   * leg still answers and the request is marked `degraded: ['vector_leg']`.
   * Before this, one embedder hiccup 503'd every hybrid search for as long
   * as it lasted. A `vector`-only request has nothing to degrade to and
   * still fails.
   */
  async runRetrievalStage(
    db: Surreal,
    ctx: PipelineContext,
    baseWhere: { sql: string; params: Record<string, unknown> },
  ) {
    const [vectorRows, lexicalRows] = await Promise.all([
      ctx.mode === 'lexical'
        ? Promise.resolve([] as FactRow[])
        : withSpan(
            'search.vector_leg',
            async (span) => {
              let rows: FactRow[];
              try {
                rows = await runVectorLeg({
                  db,
                  embedder: this.embedder,
                  query: ctx.dto.query,
                  k: ctx.candidateK,
                  baseWhere,
                  logger: this.logger,
                  tuning: ctx.tuning,
                  edgeFence: buildEdgeFence(ctx.dto.userId, ctx.dto.asOf),
                });
              } catch (e) {
                if (ctx.mode === 'vector') throw e;
                this.noteVectorLegDegraded(ctx, e as Error);
                span.setAttribute('degraded', true);
                return [];
              }
              span.setAttribute('candidates', rows.length);
              // Ids, predicate and score only. These hits are traced BEFORE
              // the row policy (requiresScope / ABAC) runs, and the trace
              // reaches the caller as __trace and the tenant's trace buffer:
              // a value here would be a way past brain:read_pii.
              traceArtifact(
                'search.vector_hits',
                rows.slice(0, 20).map((r) => ({
                  factId: String(r.id),
                  entityId: String(r.entityId),
                  predicate: r.predicate,
                  simScore: r.simScore,
                })),
              );
              return rows;
            },
            { 'search.k': ctx.candidateK },
          ),
      ctx.mode === 'vector'
        ? Promise.resolve([] as FactRow[])
        : withSpan(
            'search.lexical_leg',
            async (span) => {
              const rows = await runLexicalLeg({
                db,
                logger: this.logger,
                query: ctx.dto.query,
                k: ctx.candidateK,
                baseWhere,
                tuning: ctx.tuning,
                stemLang: stemLangOf(ctx.dto.query, ctx.dto.queryLang),
              });
              span.setAttribute('candidates', rows.length);
              // Ids, predicate and score only (pre-row-policy, as above).
              traceArtifact(
                'search.lexical_hits',
                rows.slice(0, 20).map((r) => ({
                  factId: String(r.id),
                  entityId: String(r.entityId),
                  predicate: r.predicate,
                  bm25Score: r.bm25Score,
                })),
              );
              return rows;
            },
            { 'search.k': ctx.candidateK },
          ),
    ]);
    return fuse(vectorRows, lexicalRows, ctx.mode);
  }

  private noteVectorLegDegraded(ctx: PipelineContext, err: Error): void {
    ctx.degraded?.add('vector_leg');
    // An embedder the provider refused for an account reason (billing,
    // key, quota) is announced, not just retried (#945): retrying will not
    // bring the vector leg back until someone acts.
    const cls = classifyProviderFailure(err);
    if (cls === 'billing' || cls === 'key' || cls === 'quota') ctx.providerFailures?.add(cls);
    const reason =
      err instanceof ServiceUnavailableException || /not ready|worker/i.test(err.message)
        ? 'embedder_unavailable'
        : 'vector_query_failed';
    this.metrics?.searchVectorLegDegraded.inc({ reason });
    const now = Date.now();
    if (now - this.lastDegradeWarnAt < DEGRADE_WARN_THROTTLE_MS) return;
    this.lastDegradeWarnAt = now;
    this.logger.warn(
      `vector leg degraded to lexical-only (${reason}, companyId=${ctx.companyId}): ${err.message}`,
    );
  }

  /**
   * Verbatim fusion leg (audit W4 #18, profile verbatimEvidence =
   * 'fused'): episode segments retrieved as first-class candidates —
   * dense + BM25 through the SAME convex fuse() as the fact legs, then
   * the same scoring — returned as their own entity buckets for the
   * rerank / fact-centric stages to arbitrate against facts. Failures
   * degrade to an empty map: verbatim is additive evidence, never a
   * reason to fail the search.
   */
  /**
   * Relation leg (relation-leg.ts): the edges of the entities the query
   * names, at the asked time, scored and bucketed like fact rows so an
   * entity whose only knowledge at T is a relation still reaches the
   * answer plane. Fail-soft: a failure costs the leg, never the search.
   */
  async runRelationLegStage(db: Surreal, ctx: PipelineContext): Promise<Map<string, EntityBucket>> {
    try {
      return await withSpan('search.relation_leg', async (span) => {
        const rows = await runRelationLeg({
          db,
          queryText: ctx.dto.query,
          userId: ctx.dto.userId,
          asOf: ctx.dto.asOf,
          fetchK: ctx.candidateK,
        });
        span.setAttribute('candidates', rows.length);
        // Ids and predicate only: names and the related value are memory
        // content, traced before the row policy runs.
        traceArtifact(
          'search.relation_hits',
          rows.slice(0, 10).map((r) => ({
            edgeId: String(r.id),
            entityId: String(r.entityId),
            predicate: r.predicate,
            validFrom: r.validFrom,
            validUntil: r.validUntil,
          })),
        );
        if (rows.length === 0) return new Map();
        return this.scoreAndBucket(fuse([], rows, 'lexical'), {
          temporalAnchor: ctx.profile.temporalMode === 'overlap_boost' ? ctx.asOf : null,
          at: ctx.asOf,
          tuning: ctx.tuning,
          salienceScoring: ctx.profile.salienceScoring,
          queryRange: ctx.queryRange ?? null,
        });
      });
    } catch (e) {
      this.logger.warn(`relation leg failed (companyId=${ctx.companyId}): ${(e as Error).message}`);
      return new Map();
    }
  }

  async runSegmentLegStage(db: Surreal, ctx: PipelineContext): Promise<Map<string, EntityBucket>> {
    try {
      return await withSpan('search.segment_leg', async (span) => {
        const queryVector =
          ctx.mode !== 'lexical' ? await this.embedder.embed(ctx.dto.query) : null;
        const { vectorRows, lexicalRows } = await runSegmentLegs({
          db,
          queryText: ctx.dto.query,
          queryVector,
          fetchK: Math.max(ctx.profile.segmentTopK * 3, 12),
          callerScopes: ctx.callerScopes,
          userId: ctx.dto.userId,
          mode: ctx.mode,
          tuning: ctx.tuning,
        });
        const fused = fuse(vectorRows, lexicalRows, ctx.mode);
        for (const r of fused) {
          if (!r.stages?.includes('segment')) {
            r.stages = [...(r.stages ?? []), 'segment'];
          }
        }
        span.setAttribute('candidates', fused.length);
        // Ids and score only: a segment's text is raw conversation.
        traceArtifact(
          'search.segment_hits',
          fused.slice(0, 10).map((r) => ({
            segmentId: String(r.id),
            fusedScore: r.fusedScore,
          })),
        );
        // Verified-use / tenant-decay opts deliberately absent here:
        // segment rows carry synthetic predicates outside the predicate
        // registry (nothing for a tenant policy to resolve — the legacy
        // seed fallback is the correct policy either way) and no
        // memory_outcome_stat enrichment ran on them (outcome subjects
        // are facts/episodes/beliefs/evidence, not segments), so both
        // signals are structurally inert on this leg.
        const buckets = this.scoreAndBucket(fused, {
          temporalAnchor: ctx.profile.temporalMode === 'overlap_boost' ? ctx.asOf : null,
          at: ctx.asOf,
          tuning: ctx.tuning,
          salienceScoring: ctx.profile.salienceScoring,
          queryRange: ctx.queryRange ?? null,
        });
        // profile.segmentTopK means "segments per prompt" — the appendix
        // lane honoured it, the first fused cut did not (every fetchK
        // candidate became a bucket; measured 2.3× prompt bloat on LME
        // SSA). Keep only the top-K segment buckets by score; the fetch
        // overshoot still feeds the fusion/scoring stages their pool.
        if (buckets.size > ctx.profile.segmentTopK) {
          const keep = [...buckets.values()]
            .sort((a, b) => b.bestScore - a.bestScore)
            .slice(0, ctx.profile.segmentTopK);
          buckets.clear();
          for (const b of keep) buckets.set(b.entityId, b);
        }
        return buckets;
      });
    } catch (e) {
      this.logger.warn(
        `segment fusion leg failed (companyId=${ctx.companyId}): ${(e as Error).message}`,
      );
      return new Map();
    }
  }

  /**
   * Score + per-entity bucket with diversity-aware degree boost. The
   * calibrator rewrites raw confidence via the Phase 3 isotonic map
   * before it folds into the final score.
   */
  scoreAndBucket(
    rows: Parameters<typeof scoreRows>[0]['rows'],
    opts?: {
      /**
       * asOf anchor for the interval-overlap decay (profile
       * temporalMode = 'overlap_boost'). Null/omitted → factor 1.0.
       */
      temporalAnchor?: Date | null;
      /**
       * The time the query is asked at (its asOf; null/omitted → now).
       * Activation decay measures a fact's age from here: a question
       * asked as of a past date ranks memory as it stood then, and the
       * same question ranks the same way however late it is replayed.
       * Measured from the wall clock, the ranking of an asOf query moved
       * with the hour it ran — on the LongMemEval-S stand the same
       * question's evidence differed in 18 of 18 questions an hour
       * apart, with no write in between (2026-12-07).
       */
      at?: Date | null;
      /**
       * Deployment tuning (trust/corroboration/authority/chatter
       * knobs). Omitted → resolved fresh from the bootstrap, so a live
       * env flip lands on the next call (no constructor capture —
       * audit W6 #28).
       */
      tuning?: SearchTuning;
      /**
       * V8 §4: profile salienceScoring — folds the deriver-stamped
       * source.salience into ranking. Omitted/false → byte-identical.
       */
      salienceScoring?: boolean;
      /**
       * V13: query-named period for the time filter (profile
       * timeFilter). Null/omitted → factor 1.0, byte-identical.
       */
      queryRange?: QueryTimeRange | null;
      /**
       * Multilingual Tier 1 same-language boost (MULTILINGUAL_SOFT_LANG_FILTER
       * + high query-lang confidence). Null/omitted → factor 1.0,
       * byte-identical ranking.
       */
      langBoost?: { lang: string } | null;
      /**
       * Tenant-aware decay resolution (profile tenantDecayPolicy): the
       * registry-backed predicate lookup the orchestrator already
       * resolved for the row fence — zero extra IO. Null/omitted →
       * legacy code-seed policyFor, byte-identical decay.
       */
      policyResolver?: ((predicate: string) => { decayHalfLifeDays: number | null }) | null;
    },
  ): Map<string, EntityBucket> {
    const tuning = opts?.tuning ?? resolveSearchTuning();
    const scored = scoreRows({
      rows,
      now: opts?.at?.getTime() ?? Date.now(),
      calibrator: {
        calibrate: (raw: number) => this.calibration.calibrate(raw),
      },
      trustBeta: tuning.trustBeta,
      corroborationGamma: tuning.corroborationGamma,
      authorityDelta: tuning.authorityDelta,
      chatterPenalty: tuning.chatterPenalty,
      temporalAnchor: opts?.temporalAnchor ?? null,
      queryRange: opts?.queryRange ?? null,
      salienceScoring: opts?.salienceScoring ?? false,
      // G8 usage factor: the flag gates the feature (also whether
      // readCount was attached at all), β its strength. Ranking off →
      // β 0 → factor 1.0 → byte-identical, belt-and-suspenders with the
      // unattached readCount.
      usageBeta: tuning.usageRanking ? tuning.usageBeta : 0,
      usageSaturation: tuning.usageSaturation,
      policyResolver: opts?.policyResolver ?? null,
      langBoost: opts?.langBoost ?? null,
    });
    return bucketByEntity(scored);
  }
}
