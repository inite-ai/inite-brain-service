import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiKeyGuard, RequireScopes } from '../auth/api-key.guard';
import { RequirePlatformOperator } from '../auth/platform-operator';
import type { AuthenticatedRequest } from '../auth/api-key.types';
import { platformTenantCapable } from '../auth/tenant-scope';
import { AdminService } from './admin.service';
import { DreamsService } from '../dreams/dreams.service';
import { RunDreamsDto } from '../dreams/dto/run-dreams.dto';
import { redactDreamRunStats } from '../dreams/dream-emit-fence';
import { ChatRouterCacheService } from './chat-router-cache.service';
import { CollapsePatternService } from './collapse-pattern.service';
import { IntentClassifierService } from '../ai/intent-classifier.service';
import { EmbedderService } from '../ai/embedder.service';
import { ReindexEmbeddingsService } from '../ai/embedder/reindex-embeddings.service';
import { CalibrationService } from '../ai/calibration/calibration.service';
import { CalibrationRefitService } from '../ai/calibration/calibration-refit.service';
import { BOOTSTRAP_GOLD_SET } from '../ai/calibration/gold-set';
import { applyMap } from '../ai/calibration/isotonic';
import { DEMO_LIVE_COMPANY } from './admin-demo.controller';
import type { OverviewResponse } from '../contracts/admin/overview.schema';
import type { AuditPageResponse } from '../contracts/admin/audit-page.schema';
import type { CostResponse } from '../contracts/admin/cost.schema';
import type { CalibrationResponse } from '../contracts/admin/calibration.schema';
import type { RouterStatsResponse } from '../contracts/admin/router-stats.schema';
import type {
  DropTenantResponse,
  DreamsRunResponse,
  ReindexRunResponse,
} from '../contracts/admin/write-responses.schema';

/**
 * Operator-facing core admin endpoints — overview, hybrid-router
 * observability, dreams trigger, eval-tenant cleanup.
 *
 * The fan-out controller this used to be has been split along
 * operator-workflow boundaries:
 *   - /v1/admin/predicates/*    → AdminPredicatesController
 *   - /v1/admin/scenarios/*     → AdminEvalController
 *   - /v1/admin/baselines/*     → AdminEvalController
 *   - /v1/admin/traces/*        → AdminEvalController
 *   - /v1/admin/demo/*          → AdminDemoController
 * Anything that survives here is "global operator console" — small
 * deps, no demo-pipeline coupling.
 */
@Controller('v1/admin')
@UseGuards(ApiKeyGuard)
export class AdminController {
  // TODO: pre-existing god-controller. Split the surface into
  // AdminFactsController / AdminEntitiesController / AdminRouterController
  // and the DI list shrinks naturally; until then the constructor still
  // injects 9 collaborators, over the max-params gate.
  // eslint-disable-next-line max-params
  constructor(
    private readonly admin: AdminService,
    private readonly dreams: DreamsService,
    private readonly routeCache: ChatRouterCacheService,
    private readonly collapsePatterns: CollapsePatternService,
    private readonly intentClassifier: IntentClassifierService,
    private readonly embedder: EmbedderService,
    private readonly reindex: ReindexEmbeddingsService,
    private readonly calibration: CalibrationService,
    private readonly calibrationRefit: CalibrationRefitService,
  ) {}

  @Get('overview')
  @RequireScopes('brain:admin')
  async overview(@Req() req: AuthenticatedRequest): Promise<OverviewResponse> {
    return (await this.admin.buildOverview(req)) satisfies OverviewResponse;
  }

  /**
   * Read-side of the `audit_event` table (migration 0023). Operator
   * view of the CHANGEFEED tail — who created / updated / deleted /
   * defined what, when, with before/after payloads.
   *
   * Filters: companyId, source, op, since (ISO), before (ISO), limit
   * (capped at 500). Returns aggregate totals and hourly buckets so
   * the UI can render charts without a second round-trip.
   */
  // eslint-disable-next-line max-params -- decorated HTTP route handler; each param is a @Query binding, cannot be folded into an options object without breaking Nest param resolution
  @Get('audit')
  @RequireScopes('brain:admin')
  async audit(
    @Req() req: AuthenticatedRequest,
    @Query('companyId') companyId?: string,
    @Query('source') source?: string,
    @Query('op') op?: string,
    @Query('since') since?: string,
    @Query('before') before?: string,
    @Query('limit') limit?: string,
  ): Promise<AuditPageResponse> {
    const parsedLimit = limit ? parseInt(limit, 10) : undefined;
    const page = await this.admin.listAuditEvents(
      {
        companyId: companyId?.trim() || undefined,
        source: source?.trim() || undefined,
        op: op?.trim() || undefined,
        since: since?.trim() || undefined,
        before: before?.trim() || undefined,
        limit: parsedLimit !== undefined && Number.isFinite(parsedLimit) ? parsedLimit : undefined,
      },
      req,
    );
    return page satisfies AuditPageResponse;
  }

  /**
   * Hybrid chat-router observability — surfaces the local-pre-pass
   * cache and gate state so an operator can chart the LLM-skip rate
   * and warmup status without scraping trace artifacts.
   *
   *   GET /v1/admin/router/stats?companyId=<tenant>
   *
   * companyId defaults to the live-demo tenant. Per-tenant figure
   * for the collapse-pattern pool size (the only stat that's
   * tenant-scoped); everything else is process-wide.
   */
  @Get('router/stats')
  @RequireScopes('brain:admin')
  @RequirePlatformOperator()
  async routerStats(@Query('companyId') companyId?: string): Promise<RouterStatsResponse> {
    const tenant = companyId?.trim() || DEMO_LIVE_COMPANY;
    return {
      tenant,
      routeCache: this.routeCache.stats(),
      embedderCache: this.embedder.cacheStats(),
      intentClassifier: this.intentClassifier.stats(),
      collapsePatternPoolSize: await this.collapsePatterns.poolSize(tenant),
    } satisfies RouterStatsResponse;
  }

  @Post('dreams/run')
  @RequireScopes('brain:admin')
  async runDreams(
    @Req() req: AuthenticatedRequest,
    @Body() body: RunDreamsDto,
  ): Promise<DreamsRunResponse> {
    // Counts and ids only: the facts' values a run touched are memory
    // content of any user and predicate (dream-emit-fence.ts).
    return redactDreamRunStats(
      await this.dreams.runForTenant(
        req.brainAuth.companyId,
        body.operations ?? ['dedup', 'resolve'],
      ),
    ) satisfies DreamsRunResponse;
  }

  /**
   * Only ephemeral eval tenants can be dropped via the admin API.
   * This is the safe-by-default rule — operator can never accidentally
   * drop a real `co_<companyId>` database through this surface.
   */
  /**
   * Re-embed existing knowledge_fact rows with the active
   * EmbedderService provider. Operator-triggered after flipping
   * `EMBEDDER_PROVIDER=bge-m3` so historical facts (still carrying
   * the OpenAI vector) move into the new vector space.
   *
   *   POST /v1/admin/reindex/embeddings?dryRun=true
   *
   * Query params:
   *   tenant    — limit to a single companyId (default: every known)
   *   dryRun    — when "true" count rows but write nothing
   *   maxFacts  — hard cap on facts processed across all tenants
   *   allTables — when "true" ALSO sweep entity / predicate / episode /
   *               segment / strategy_memory (Tier 2). Default (absent) =
   *               the historical knowledge_fact-only reindex.
   */
  @Post('reindex/embeddings')
  @RequireScopes('brain:admin')
  @RequirePlatformOperator()
  async reindexEmbeddings(
    @Query() q: { tenant?: string; dryRun?: string; maxFacts?: string; allTables?: string } = {},
  ): Promise<ReindexRunResponse> {
    const parsedMaxFacts = q.maxFacts ? parseInt(q.maxFacts, 10) : undefined;
    const reindexTenant = q.tenant?.trim() || undefined;
    const reindexMaxFacts =
      parsedMaxFacts !== undefined && Number.isFinite(parsedMaxFacts) ? parsedMaxFacts : undefined;
    return (await this.reindex.run({
      ...(reindexTenant !== undefined ? { tenant: reindexTenant } : {}),
      dryRun: q.dryRun === 'true',
      ...(reindexMaxFacts !== undefined ? { maxFacts: reindexMaxFacts } : {}),
      ...(q.allTables === 'true' ? { allTables: true } : {}),
    })) satisfies ReindexRunResponse;
  }

  /**
   * Operator-facing cost rollup. Pulls token counters out of the in-
   * process Prometheus registry, applies env-overridable pricing,
   * returns per-model + per-operation breakdown + grand total.
   *
   *   GET /v1/admin/cost
   */
  @Get('cost')
  @RequireScopes('brain:admin')
  @RequirePlatformOperator()
  async cost(): Promise<CostResponse> {
    return (await this.admin.buildCostBreakdown()) satisfies CostResponse;
  }

  /**
   * Calibration cockpit data: the active isotonic map + reliability
   * diagram bins + ECE/Brier scores computed against the bootstrap
   * gold set. Operator-visible read of the in-process CalibrationService.
   *
   * Returns:
   *   - map.thresholds[] / values[] / sampleCount: the active piecewise
   *     monotone map.
   *   - source: 'synthetic' (in-process gold set) or 'persisted'
   *     (loaded from calibration_table on boot).
   *   - reliability[]: per-bin (rawMid, predicted, empirical, count)
   *     from the gold set. Drives the dashboard curve.
   *   - ece: Expected Calibration Error (weighted abs gap).
   *   - brier: Brier score over the gold set.
   *   - curve[]: 21 (raw, calibrated) points sampling applyMap on
   *     a 0..1 grid. Lets the UI render the calibration function.
   */
  @Get('calibration')
  @RequireScopes('brain:admin')
  @RequirePlatformOperator()
  async calibrationStats(): Promise<CalibrationResponse> {
    const map = this.calibration.getMap();
    const source = this.calibration.getBootstrapSource();
    if (!map) {
      return {
        disabled: true,
        source,
        map: null,
        reliability: [],
        ece: 0,
        brier: 0,
        curve: [],
      } satisfies CalibrationResponse;
    }
    // Reliability bins from the gold set — fixed 10 buckets on [0,1].
    const binCount = 10;
    const bins = Array.from({ length: binCount }, (_, i) => ({
      lower: i / binCount,
      upper: (i + 1) / binCount,
      midpoint: (i + 0.5) / binCount,
      n: 0,
      meanRaw: 0,
      meanCorrect: 0,
      meanCalibrated: 0,
    }));
    let brier = 0;
    for (const p of BOOTSTRAP_GOLD_SET) {
      const idx = Math.min(binCount - 1, Math.floor(p.rawConfidence * binCount));
      const bin = bins[idx]!; // idx ∈ [0, binCount-1] = bins index range
      bin.n += 1;
      bin.meanRaw += p.rawConfidence;
      bin.meanCorrect += p.correctness;
      const calibrated = applyMap(map, p.rawConfidence);
      bin.meanCalibrated += calibrated;
      // Brier/ECE on the CALIBRATED confidence — this panel validates that
      // the isotonic map reduces miscalibration. Using rawConfidence here
      // (the prior behaviour) reported the pre-fit error and made the map
      // look like a no-op no matter how good it was.
      brier += (calibrated - p.correctness) ** 2;
    }
    let ece = 0;
    for (const b of bins) {
      if (b.n === 0) continue;
      b.meanRaw /= b.n;
      b.meanCorrect /= b.n;
      b.meanCalibrated /= b.n;
      ece += (b.n / BOOTSTRAP_GOLD_SET.length) * Math.abs(b.meanCalibrated - b.meanCorrect);
    }
    brier /= Math.max(1, BOOTSTRAP_GOLD_SET.length);
    const curve = Array.from({ length: 21 }, (_, i) => {
      const raw = i / 20;
      return { raw, calibrated: applyMap(map, raw) };
    });
    const versions = await this.calibrationRefit.listVersions().catch(() => []);
    return {
      disabled: false,
      source,
      map,
      reliability: bins,
      ece,
      brier,
      curve,
      versions,
    } satisfies CalibrationResponse;
  }

  /**
   * Drop an ephemeral eval tenant. Two fences, both required: the target
   * is an `eval_*` tenant (never a real `co_<companyId>` database), and it
   * is the caller's own tenant unless the caller is the platform operator
   * (brain:platform_admin + the cross-tenant gate). Before the second one,
   * any tenant's brain:admin could drop any other eval tenant by naming it.
   */
  @Delete('tenants/:companyId')
  @RequireScopes('brain:admin')
  async dropTenant(
    @Req() req: AuthenticatedRequest,
    @Param('companyId') companyId: string,
  ): Promise<DropTenantResponse> {
    if (companyId !== req.brainAuth.companyId && !platformTenantCapable(req.brainAuth.scopes)) {
      throw new ForbiddenException('another workspace’s eval tenant is the platform operator’s');
    }
    if (!companyId.startsWith('eval_')) {
      throw new ForbiddenException(`Only ephemeral eval_* tenants can be dropped via admin API`);
    }
    await this.admin.dropTenantDatabase(companyId);
    return { dropped: companyId } satisfies DropTenantResponse;
  }
}
