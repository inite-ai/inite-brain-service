import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CompactionService } from './compaction.service';
import { CompactionRunnerService } from './compaction-runner.service';
import { RecomposeService } from './recompose.service';
import { CompactionQueueService } from './compaction-queue.service';
import { PromotionRunnerService } from './promotion-runner.service';
import { SUMMARY_GENERATOR } from './compaction.types';
import { ConcatSummaryGenerator, type SummaryGenerator } from './summary-generator';
import { LlmSummaryGenerator } from '../dreams/llm-summary.generator';
import { MetricsModule } from '../metrics/metrics.module';
import { MetricsService } from '../metrics/metrics.service';
import { EpisodesModule } from '../episodes/episodes.module';
import { envFlagNotDisabled } from '../common/env-validation';

/**
 * The SUMMARY_GENERATOR provider chooses between the no-LLM concat
 * fallback and the LLM-backed summarizer based on
 * DREAMS_LLM_SUMMARY_ENABLED. The runtime decision is made once at
 * boot — flipping the flag requires a restart.
 *
 * LlmSummaryGenerator itself ALSO falls back to concat behaviour on
 * any LLM failure, so the swap is safe: the worst case is the
 * existing concat output, never a hard error inside compaction.
 */
@Module({
  // EpisodesModule supplies ReadPinService so compaction stays inside the
  // tenant's live derived world instead of silently splitting it (W2).
  imports: [MetricsModule, EpisodesModule],
  providers: [
    CompactionService,
    CompactionRunnerService,
    CompactionQueueService,
    PromotionRunnerService,
    RecomposeService,
    {
      provide: SUMMARY_GENERATOR,
      // MetricsService is passed through: a factory-built generator gets no
      // @Optional() injection, so without it the summary metrics were never
      // emitted (found by the DI-resolution gate, #999).
      inject: [ConfigService, MetricsService],
      useFactory: (config: ConfigService, metrics: MetricsService): SummaryGenerator => {
        const llmEnabled = envFlagNotDisabled(config.get<string>('DREAMS_LLM_SUMMARY_ENABLED'));
        return llmEnabled ? new LlmSummaryGenerator(config, metrics) : new ConcatSummaryGenerator();
      },
    },
  ],
  exports: [CompactionService, SUMMARY_GENERATOR],
})
export class CompactionModule {}
