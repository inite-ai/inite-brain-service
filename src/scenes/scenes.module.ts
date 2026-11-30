import { Module } from '@nestjs/common';
import { EpisodesModule } from '../episodes/episodes.module';
import { IngestCoreModule } from '../ingest/ingest-core.module';
import { ScenesController } from './scenes.controller';
import { ScenesService } from './scenes.service';
import { SceneComposerService } from './scene-composer.service';
import { SceneEnricherService } from './scene-enricher.service';
import { SceneSummaryWorkService } from './scene-summary-work.service';
import { SceneBacklinkService } from './scene-backlink.service';
import { SceneEvidenceLinkerService } from './scene-evidence-linker.service';
import { SceneVersionService } from './scene-version';
import { SceneGistEmbeddingService } from './scene-gist-embedding.service';

/**
 * The scene plane: the read surface (controller + ScenesService) and the
 * writers that build it — the composer and its post-swap passes (enricher,
 * fact backlinker, evidence linker, gist encoder), the version resolver and
 * the harness summary work. The writers lived in admin/ until #1002; the
 * operator routes that trigger them (AdminScenesController) and the
 * scheduled maintenance pass stay in admin/ and import this module.
 */
@Module({
  imports: [IngestCoreModule, EpisodesModule],
  controllers: [ScenesController],
  providers: [
    ScenesService,
    SceneComposerService,
    SceneEnricherService,
    SceneSummaryWorkService,
    SceneBacklinkService,
    SceneEvidenceLinkerService,
    SceneVersionService,
    SceneGistEmbeddingService,
  ],
  exports: [
    ScenesService,
    SceneComposerService,
    SceneEnricherService,
    SceneSummaryWorkService,
    SceneBacklinkService,
    SceneEvidenceLinkerService,
    SceneVersionService,
    SceneGistEmbeddingService,
  ],
})
export class ScenesModule {}
