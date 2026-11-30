import type { CrossEncoderService } from '../cross-encoder.service';
import type { CrossEncoderScorer } from '../cross-encoder/cross-encoder-scorer';
import { parseWith, type HostedModel } from './hosted-model';
import { RerankRequest, type ModelStatus, type RerankResponse } from './model-service.protocol';

/**
 * rerank: the local cross-encoder's raw logits, stopped at the caller's
 * budget. Enabled exactly when CrossEncoderService would use the local
 * model (no Cohere key) — the same predicate, not a second one.
 */
export class RerankHostedModel implements HostedModel {
  readonly kind = 'rerank' as const;
  readonly parse = parseWith<RerankRequest>(RerankRequest);

  constructor(
    private readonly service: CrossEncoderService,
    private readonly scorer: CrossEncoderScorer,
    readonly maxConcurrent: number,
  ) {}

  status(): ModelStatus {
    const enabled = this.service.isLocalOnly();
    return { enabled, ready: enabled && this.scorer.isReady(), model: this.scorer.modelId };
  }

  load(): Promise<void> {
    return this.scorer.warmup();
  }

  unload(): Promise<void> {
    return this.scorer.terminate();
  }

  loadBlocked(): boolean {
    return this.scorer.loadBlocked();
  }

  async serve(request: unknown): Promise<RerankResponse | null> {
    const req = request as RerankRequest;
    if (!this.status().ready) return null;
    const logits = await this.scorer.score(req.query, req.documents, Date.now() + req.budgetMs);
    if (logits.length !== req.documents.length) return null;
    // -Infinity (unscored by the deadline) travels as null.
    return { scores: logits.map((v) => (Number.isFinite(v) ? v : null)) };
  }
}
