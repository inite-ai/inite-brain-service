import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { EmbedderService } from './ai/embedder.service';
import { LocalNerService } from './ai/local-ner.service';
import { CrossEncoderService } from './ai/cross-encoder.service';
import { CrossEncoderScorer } from './ai/cross-encoder/cross-encoder-scorer';
import { CROSS_ENCODER_SCORER_PROVIDER } from './ai/cross-encoder/cross-encoder-scorer.provider';
import { ModelServiceClient } from './ai/model-service/model-service.client';
import { ModelHostController } from './ai/model-service/model-host.controller';
import { HOSTED_MODELS, ModelHostService } from './ai/model-service/model-host.service';
import { MODEL_IDLE_UNLOAD, modelIdleUnloadMs } from './ai/model-service/model-idle-unload';
import type { HostedModel } from './ai/model-service/hosted-model';
import { EmbedHostedModel } from './ai/model-service/embed-hosted-model';
import { NliHostedModel } from './ai/model-service/nli-hosted-model';
import { NerHostedModel } from './ai/model-service/ner-hosted-model';
import { RerankHostedModel } from './ai/model-service/rerank-hosted-model';
import { IntentClassifierService } from './ai/intent-classifier.service';
import { MetricsService } from './metrics/metrics.service';
import { MetricsController } from './metrics/metrics.controller';

/** One process per model: requests beyond this wait their turn on the host. */
const SINGLE_THREAD_CONCURRENCY = 2;

/**
 * The model host — PROCESS_ROLE=models (main.ts boots this instead of
 * AppModule). Every local ONNX model, each in its own process
 * (src/ai/model-process.ts), warmed once per host and served to the api/worker processes
 * over internal HTTP; those processes set MODEL_SERVICE_URL and load none.
 *
 * Deliberately small: no tenant database (only the boot-time settings
 * read every role does), no job loop, no crons, no API keys, no
 * public routes — only the four model services, the routes in
 * ModelHostController and the configuration they read. Each model keeps
 * the same switches it has in-process (EMBEDDER_PROVIDER, CHAT_ROUTE_NLI_
 * ENABLED, EXTRACTOR_LOCAL_NER_ENABLED, no COHERE_API_KEY for the local
 * reranker), and the host warms exactly the ones its configuration enables
 * — once at boot, then on demand: a model idle for MODEL_IDLE_UNLOAD_MS_<KIND>
 * is unloaded and the next call loads it (model-lifecycle.ts).
 *
 * ModelServiceClient is provided because the model services take it; on
 * this role it is always inert (MODEL_SERVICE_URL is refused at boot and
 * ignored by the client).
 */
@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, envFilePath: ['.env.local', '.env'] })],
  // /metrics: the host's RSS and event-loop lag are what its memory
  // budget is set from (MetricsService has no dependencies of its own).
  controllers: [ModelHostController, MetricsController],
  providers: [
    MetricsService,
    ModelServiceClient,
    EmbedderService,
    IntentClassifierService,
    LocalNerService,
    CrossEncoderService,
    CROSS_ENCODER_SCORER_PROVIDER,
    {
      provide: EmbedHostedModel,
      useFactory: (config: ConfigService, embedder: EmbedderService) =>
        new EmbedHostedModel(
          embedder,
          parseInt(config.get<string>('BGE_M3_CONCURRENCY', '4'), 10) || 4,
        ),
      inject: [ConfigService, EmbedderService],
    },
    {
      provide: NliHostedModel,
      useFactory: (nli: IntentClassifierService) =>
        new NliHostedModel(nli, SINGLE_THREAD_CONCURRENCY),
      inject: [IntentClassifierService],
    },
    {
      provide: NerHostedModel,
      useFactory: (ner: LocalNerService) => new NerHostedModel(ner, SINGLE_THREAD_CONCURRENCY),
      inject: [LocalNerService],
    },
    {
      provide: RerankHostedModel,
      useFactory: (rerank: CrossEncoderService, scorer: CrossEncoderScorer) =>
        new RerankHostedModel(rerank, scorer, SINGLE_THREAD_CONCURRENCY),
      inject: [CrossEncoderService, CrossEncoderScorer],
    },
    {
      provide: MODEL_IDLE_UNLOAD,
      useFactory: modelIdleUnloadMs,
      inject: [ConfigService],
    },
    {
      provide: HOSTED_MODELS,
      useFactory: (...models: HostedModel[]): HostedModel[] => models,
      inject: [EmbedHostedModel, NliHostedModel, NerHostedModel, RerankHostedModel],
    },
    ModelHostService,
  ],
})
export class ModelHostModule {}
