import { Global, Module } from '@nestjs/common';
import { EmbedderService } from './embedder.service';
import { ExtractorService } from './extractor.service';
import { ExtractorRunnerService } from './extractor-runner.service';
import { ExtractorLlmService } from './extractor-llm.service';
import { ExtractorLocalService } from './extractor-local.service';
import { ExtractorRefineService } from './extractor-refine.service';
import { RerankerService } from './reranker.service';
import { CrossEncoderService } from './cross-encoder.service';
import { CROSS_ENCODER_SCORER_PROVIDER } from './cross-encoder/cross-encoder-scorer.provider';
import { ModelServiceClient } from './model-service/model-service.client';
import { PredicateRegistryService } from './predicate-registry.service';
import { PredicateSemanticsWorkService } from './predicate-semantics-work.service';
import { PredicateSemanticsJudgeService } from './predicate-semantics-judge.service';
import { PredicateIdentityJudgeService } from './predicate-identity-judge.service';
import { LocalPredicateSelectorService } from './local-predicate-selector.service';
import { ExtractorCacheService } from './extractor-cache.service';
import { LocalNerService } from './local-ner.service';
import { ExtractionPatternService } from './extraction-pattern.service';
import { CalibrationService } from './calibration/calibration.service';
import { CalibrationRefitService } from './calibration/calibration-refit.service';
import { CalibrationRefitRunnerService } from './calibration/calibration-refit-runner.service';
import { CalibrationRefitQueueService } from './calibration/calibration-refit-queue.service';
import { CalibrationRefitJobService } from './calibration/calibration-refit-job.service';
import { ReindexEmbeddingsService } from './embedder/reindex-embeddings.service';
import { ReindexEngineService } from './embedder/reindex-engine.service';
import { EmbeddingSpaceService } from './embedder/embedding-space.service';
import { EntityJudgeService } from './entity-judge.service';
import { MemoryModelReaderService } from './memory-model-reader.service';
import { IntentClassifierService } from '../admin/intent-classifier.service';
import { TenantSpendFlushService } from './tenant-spend-flush.service';

@Global()
@Module({
  // ScheduleModule.forRoot() lives in AppModule; @Cron providers here are
  // discovered by the global scheduler without a local registration.
  providers: [
    EmbedderService,
    ExtractorLlmService,
    ExtractorLocalService,
    ExtractorRefineService,
    ExtractorRunnerService,
    ExtractorService,
    RerankerService,
    CrossEncoderService,
    PredicateRegistryService,
    PredicateSemanticsWorkService,
    PredicateSemanticsJudgeService,
    PredicateIdentityJudgeService,
    LocalPredicateSelectorService,
    ExtractorCacheService,
    LocalNerService,
    ExtractionPatternService,
    IntentClassifierService,
    // Local cross-encoder (no-Cohere-key rerank), or the model host's
    // when MODEL_SERVICE_URL is set.
    CROSS_ENCODER_SCORER_PROVIDER,
    // The model host's client; inert unless MODEL_SERVICE_URL is set.
    ModelServiceClient,
    CalibrationService,
    CalibrationRefitRunnerService,
    CalibrationRefitQueueService,
    CalibrationRefitJobService,
    CalibrationRefitService,
    ReindexEngineService,
    ReindexEmbeddingsService,
    EmbeddingSpaceService,
    EntityJudgeService,
    // Read side of pack-declared memoryModel sections. Provided HERE (its
    // home dir, @Global module) rather than in AdminModule so there is
    // exactly ONE instance (one cache): DomainPackInstallService
    // invalidates it on install/upgrade/uninstall and the documents
    // pipeline (0110 external scenes/stateDeltas validation) reads it —
    // a second per-module instance would serve a stale cache the install
    // path cannot invalidate.
    MemoryModelReaderService,
    // Shares per-tenant model spend between replicas (the #853 budget).
    TenantSpendFlushService,
  ],
  exports: [
    EmbedderService,
    ExtractorService,
    // Exposed for dedicated indexer runs (src/indexers): a pack-scoped
    // extraction reuses the runner + cache directly with a filtered
    // snapshot instead of duplicating the engine.
    ExtractorRunnerService,
    RerankerService,
    CrossEncoderService,
    PredicateRegistryService,
    PredicateSemanticsWorkService,
    PredicateSemanticsJudgeService,
    PredicateIdentityJudgeService,
    LocalPredicateSelectorService,
    ExtractorCacheService,
    LocalNerService,
    ExtractionPatternService,
    CalibrationService,
    CalibrationRefitService,
    ReindexEmbeddingsService,
    EmbeddingSpaceService,
    EntityJudgeService,
    MemoryModelReaderService,
    // One NLI model per process: the chat router, the focus view and the
    // extractor's open-vocabulary value check share it.
    IntentClassifierService,
    ModelServiceClient,
  ],
})
export class AiModule {}
