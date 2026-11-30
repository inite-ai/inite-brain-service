import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  NotFoundException,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiKeyGuard, RequireScopes } from '../auth/api-key.guard';
import { AuthenticatedRequest } from '../auth/api-key.types';
import { ApiKeyService } from '../auth/api-key.service';
import { resolvePlatformTenant } from '../auth/tenant-scope';
import {
  sceneBeliefPromotionEnabled,
  sceneEvidenceLinksEnabled,
  sceneFactBacklinkEnabled,
  sceneGistEmbeddingEnabled,
  sceneLlmEnrichmentEnabled,
  sceneSegmentationEnabled,
} from '../common/scene-flags';
import { SceneComposerService, SceneRunResult } from '../scenes/scene-composer.service';
import { sceneLaneLive } from './scene-maintenance.service';
import { SceneEnricherService, SceneEnrichResult } from '../scenes/scene-enricher.service';
import { SceneBacklinkService, SceneBacklinkResult } from '../scenes/scene-backlink.service';
import { BeliefPromotionService, BeliefPromotionResult } from '../beliefs/belief-promotion.service';
import {
  SceneEvidenceLinkerService,
  SceneEvidenceLinkResult,
} from '../scenes/scene-evidence-linker.service';
import {
  SceneGistEmbeddingService,
  SceneGistEmbedResult,
} from '../scenes/scene-gist-embedding.service';
import { parseBatchKeys } from '../common/batch-outcome';

/** Retry-selector belt: conversation ids, bounded like the nightly page. */
const KEYS_MAX = 1000;
const CONVERSATION_ID_MAX_CHARS = 128;

/** Purge param belt: DB stamps are short version slugs, not free text. */
// 128 (was 64): pack scene worlds (0110) are versioned
// `pack:<packId≤64>+<8-hex fp>` — up to 78 chars — and purge through this
// same verb. Still just an input bound on a path parameter.
const SEGMENTER_VERSION_MAX_CHARS = 128;

/**
 * Explicit triggers for the Brain v2 scene surface (shadow memory_episode
 * substrate, migration 0106):
 *
 *  - POST /scenes — the PR1 composer (LLM-free; embedding cost only when
 *    SCENES_TOPIC_BOUNDARY is on). Idempotent per (conversation ×
 *    segmenterVersion) — atomic delete-then-insert swap. When the PR2
 *    flags are on it also runs the enrichment/backlink passes after the
 *    swap.
 *  - POST /scenes/enrich — standalone re-enrichment (PR2): ONE structured
 *    LLM call per scene of the current effective segmenter version. 404
 *    unless BOTH the master flag and SCENES_LLM_ENRICHMENT are on.
 *    Idempotent (0118): scenes already at the current enrichmentVersion
 *    composite (prompt|scorer|model) are SKIPPED — a re-run with an
 *    unchanged configuration makes zero paid calls.
 *  - POST /scenes/embed-gists — standalone gist encoder pass (PR3): ONE
 *    bounded embedMany batch over the scenes of the current effective
 *    world that carry NO `gistEmbedding` yet, writing the vector (plus
 *    its `embeddingSpaceId` stamp) by
 *    primary-key UPDATE. 404 unless BOTH the master flag and
 *    SCENES_GIST_EMBEDDING are on. Idempotent by construction (a scene
 *    with a vector is never selected) and bounded per run, so a
 *    first-time backfill of a large world drains across invocations —
 *    this is also the BACKFILL verb for a world composed before the flag
 *    was turned on. Re-embedding EXISTING vectors into a new embedding
 *    space stays the reindex sweep's job, not this one's.
 *  - POST /scenes/backlink — standalone fact backlink (PR2): reconciles
 *    source.memoryEpisodeIds to the live scene membership of the
 *    effective version (stale pointers removed). 404 unless BOTH the
 *    master flag and SCENES_FACT_BACKLINK are on.
 *  - POST /scenes/evidence-links — scene evidence linker (MM-zoom PR1,
 *    migration 0123): typed scene-reconstructed_from->evidence edges
 *    from member episodes' source.evidenceRefs. 404 unless BOTH the
 *    master flag and SCENES_EVIDENCE_LINKS are on. Replay-idempotent
 *    (INSERT RELATION IGNORE over UNIQUE(in, out, kind)); a world
 *    without evidence refs is a graceful no-op.
 *  - POST /scenes/beliefs — belief promotion (Belief-A, migration 0120):
 *    folds ENRICHED scenes of the current effective segmenter version
 *    into semantic_belief upserts keyed by free-text (subject, field).
 *    404 unless BOTH the master flag and SCENES_BELIEF_PROMOTION are on.
 *    Replay-idempotent (deterministic revision ids + INSERT IGNORE +
 *    array::union stamps).
 *  - DELETE /scenes/versions/:segmenterVersion — purge one version's
 *    scene world (members → scenes, one transaction) and demote its
 *    projection ledger row to 'residual'. 404 when the master flag is
 *    off. Accepts fingerprinted version strings
 *    (`scene-segmenter-v1+<8hex>`, SCENES_VERSION_FINGERPRINT) — `+` is a
 *    literal character in a URL path segment — so abandoned fingerprint
 *    worlds are purged through the same verb.
 *
 * All flags are read at call time (runtime-mutable).
 */
@Controller('v1/admin')
@UseGuards(ApiKeyGuard)
export class AdminScenesController {
  // eslint-disable-next-line max-params
  constructor(
    private readonly composer: SceneComposerService,
    private readonly enricher: SceneEnricherService,
    private readonly backlinker: SceneBacklinkService,
    private readonly beliefs: BeliefPromotionService,
    private readonly evidenceLinker: SceneEvidenceLinkerService,
    private readonly gistEncoder: SceneGistEmbeddingService,
    private readonly apiKeys: ApiKeyService,
  ) {}

  /**
   * `keys` — retry selector: compose exactly these conversation ids (the
   * `outcome.failed[].key` of a previous run), skipping the full
   * enumeration. Mutually exclusive with `conversationId`.
   */
  @Post('maintenance/scenes')
  @RequireScopes('brain:admin')
  async run(
    @Req() req: AuthenticatedRequest,
    @Body() body: { tenant?: string; conversationId?: string; keys?: string[] } = {},
  ): Promise<SceneRunResult> {
    if (!sceneSegmentationEnabled()) throw new NotFoundException();
    const keys = parseBatchKeys(body.keys, {
      maxKeys: KEYS_MAX,
      maxLength: CONVERSATION_ID_MAX_CHARS,
    });
    if (keys !== undefined && body.conversationId !== undefined) {
      throw new BadRequestException('pass either conversationId or keys, not both');
    }
    const tenant = this.resolveTenant(req, body.tenant);
    if (keys !== undefined) {
      return this.composer.run(tenant, { conversationIds: keys, sceneLaneLive });
    }
    return this.composer.run(
      tenant,
      body.conversationId !== undefined
        ? { conversationId: body.conversationId, sceneLaneLive }
        : { sceneLaneLive },
    );
  }

  @Post('maintenance/scenes/enrich')
  @RequireScopes('brain:admin')
  async enrich(
    @Req() req: AuthenticatedRequest,
    @Body() body: { tenant?: string; conversationId?: string } = {},
  ): Promise<SceneEnrichResult> {
    if (!sceneSegmentationEnabled() || !sceneLlmEnrichmentEnabled()) {
      throw new NotFoundException();
    }
    const tenant = this.resolveTenant(req, body.tenant);
    return this.enricher.enrich(
      tenant,
      body.conversationId !== undefined ? { conversationId: body.conversationId } : {},
    );
  }

  @Post('maintenance/scenes/embed-gists')
  @RequireScopes('brain:admin')
  async embedGists(
    @Req() req: AuthenticatedRequest,
    @Body() body: { tenant?: string; conversationId?: string } = {},
  ): Promise<SceneGistEmbedResult> {
    // Double-gate idiom: controller 404 here + the service's defensive
    // early return (off = zero queries, no embed call, byte-identical).
    if (!sceneSegmentationEnabled() || !sceneGistEmbeddingEnabled()) {
      throw new NotFoundException();
    }
    const tenant = this.resolveTenant(req, body.tenant);
    return this.gistEncoder.run(
      tenant,
      body.conversationId !== undefined ? { conversationId: body.conversationId } : {},
    );
  }

  @Post('maintenance/scenes/backlink')
  @RequireScopes('brain:admin')
  async backlink(
    @Req() req: AuthenticatedRequest,
    @Body() body: { tenant?: string; conversationId?: string } = {},
  ): Promise<SceneBacklinkResult> {
    if (!sceneSegmentationEnabled() || !sceneFactBacklinkEnabled()) {
      throw new NotFoundException();
    }
    const tenant = this.resolveTenant(req, body.tenant);
    return this.backlinker.run(
      tenant,
      body.conversationId !== undefined ? { conversationId: body.conversationId } : {},
    );
  }

  @Post('maintenance/scenes/evidence-links')
  @RequireScopes('brain:admin')
  async evidenceLinks(
    @Req() req: AuthenticatedRequest,
    @Body() body: { tenant?: string; conversationId?: string } = {},
  ): Promise<SceneEvidenceLinkResult> {
    // Double-gate idiom: controller 404 here + the service's defensive
    // early return (off = zero queries, byte-identical prod).
    if (!sceneSegmentationEnabled() || !sceneEvidenceLinksEnabled()) {
      throw new NotFoundException();
    }
    const tenant = this.resolveTenant(req, body.tenant);
    return this.evidenceLinker.run(
      tenant,
      body.conversationId !== undefined ? { conversationId: body.conversationId } : {},
    );
  }

  @Post('maintenance/scenes/beliefs')
  @RequireScopes('brain:admin')
  async promoteBeliefs(
    @Req() req: AuthenticatedRequest,
    @Body() body: { tenant?: string; conversationId?: string } = {},
  ): Promise<BeliefPromotionResult> {
    // Double-gate idiom: controller 404 here + the service's defensive
    // early return (off = zero queries, byte-identical prod).
    if (!sceneSegmentationEnabled() || !sceneBeliefPromotionEnabled()) {
      throw new NotFoundException();
    }
    const tenant = this.resolveTenant(req, body.tenant);
    return this.beliefs.run(
      tenant,
      body.conversationId !== undefined ? { conversationId: body.conversationId } : {},
    );
  }

  @Delete('maintenance/scenes/versions/:segmenterVersion')
  @RequireScopes('brain:admin')
  async purgeVersion(
    @Req() req: AuthenticatedRequest,
    @Param('segmenterVersion') segmenterVersion: string,
    @Body() body: { tenant?: string } = {},
  ): Promise<{ scenes: number; members: number }> {
    if (!sceneSegmentationEnabled()) throw new NotFoundException();
    const version = (segmenterVersion ?? '').trim();
    if (version === '' || version.length > SEGMENTER_VERSION_MAX_CHARS) {
      throw new BadRequestException(
        `segmenterVersion must be non-empty and at most ${SEGMENTER_VERSION_MAX_CHARS} characters`,
      );
    }
    const tenant = this.resolveTenant(req, body.tenant);
    return this.composer.purgeVersion(tenant, version);
  }

  /** ONE tenant-resolution seam for every scene verb (0104 cache facade). */
  private resolveTenant(req: AuthenticatedRequest, requested: string | undefined): string {
    return resolvePlatformTenant(req, requested, {
      knownTenants: () => this.apiKeys.knownCompanyIds(),
    });
  }
}
