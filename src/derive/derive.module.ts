import { Module } from '@nestjs/common';
import { EpisodesModule } from '../episodes/episodes.module';
import { IngestCoreModule } from '../ingest/ingest-core.module';
import { WindowDeriverService } from './window-deriver.service';
import { SegmentComposerService } from './segment-composer.service';

/**
 * The derive layer (episodes ← derive ← search, S5.4 in
 * test/engine-gates.unit-spec.ts): the window deriver that turns raw
 * episodes into derived facts, and the segment composer that builds the
 * embedded raw windows (episode_segment). Both lived in admin/ until #1002;
 * the operator routes that trigger them (AdminDeriveController,
 * ProjectionsController, AdminSegmentsController) and the scheduled scene
 * maintenance pass stay in admin/ and import this module.
 */
@Module({
  imports: [IngestCoreModule, EpisodesModule],
  providers: [WindowDeriverService, SegmentComposerService],
  exports: [WindowDeriverService, SegmentComposerService],
})
export class DeriveModule {}
