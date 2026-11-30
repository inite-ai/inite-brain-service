import type { FactoryProvider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { envFlagNotDisabled } from '../../common/env-validation';
import { ModelServiceClient } from '../model-service/model-service.client';
import { RemoteCrossEncoderScorer } from '../model-service/remote-cross-encoder.scorer';
import { CrossEncoderScorer } from './cross-encoder-scorer';
import { LocalCrossEncoderProvider } from './local-cross-encoder.provider';

/**
 * The cross-encoder runtime, for AiModule and the model host alike.
 * Construction is cheap either way — the local ONNX model lazy-loads on
 * first use (or the boot warmup), and the remote one loads nothing — so
 * it is always provided; CrossEncoderService uses it when Cohere is not
 * configured. MODEL_SERVICE_URL set ⇒ the model host scores and no
 * reranker loads in this process.
 */
export const CROSS_ENCODER_SCORER_PROVIDER: FactoryProvider<CrossEncoderScorer> = {
  provide: CrossEncoderScorer,
  useFactory: (config: ConfigService, modelService: ModelServiceClient): CrossEncoderScorer => {
    const modelId = config.get<string>(
      'SEARCH_CROSS_ENCODER_LOCAL_MODEL',
      'Xenova/bge-reranker-base',
    );
    const scoreTimeoutMs = parseInt(
      config.get<string>('SEARCH_STAGE_BUDGET_CROSS_ENCODER_MS', '2000'),
      10,
    );
    if (modelService.enabled) {
      return new RemoteCrossEncoderScorer(modelId, modelService, scoreTimeoutMs);
    }
    return new LocalCrossEncoderProvider({
      modelId,
      // ONNX inference runs in a worker_thread by default so it never
      // blocks the main event loop; SEARCH_CROSS_ENCODER_LOCAL_WORKER=0
      // keeps the in-thread path (benchmarks / constrained envs).
      useWorker: envFlagNotDisabled(config.get<string>('SEARCH_CROSS_ENCODER_LOCAL_WORKER')),
      scoreTimeoutMs,
    });
  },
  inject: [ConfigService, ModelServiceClient],
};
