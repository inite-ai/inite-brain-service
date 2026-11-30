import { Logger } from '@nestjs/common';
import { CrossEncoderScorer } from '../cross-encoder/cross-encoder-scorer';
import type { ModelServiceClient } from './model-service.client';
import { modelPath, type RerankRequest, type RerankResponse } from './model-service.protocol';

/**
 * Round-trip allowance inside the caller's deadline: the host's own
 * scoring loop stops this much earlier than the caller's budget, so the
 * partial result crosses the network before the caller's stage timer
 * fires — the same reason the local scorer stops SCORE_MARGIN_MS early.
 */
const NETWORK_MARGIN_MS = 100;

/**
 * The cross-encoder served by the model host (MODEL_SERVICE_URL). Same
 * contract as the local worker: raw logits in input order, -Infinity for
 * what the deadline left unscored, an empty array on any failure — so
 * CrossEncoderService keeps the fusion order exactly as it does when the
 * local model is cold or times out.
 */
export class RemoteCrossEncoderScorer extends CrossEncoderScorer {
  private readonly logger = new Logger(RemoteCrossEncoderScorer.name);

  constructor(
    readonly modelId: string,
    private readonly client: ModelServiceClient,
    /** Budget when the caller gives no deadline (the local RPC timeout). */
    private readonly defaultTimeoutMs: number,
  ) {
    super();
  }

  /** Warm or cold-loadable on the host: a cold call starts the load and degrades. */
  isReady(): boolean {
    return this.client.available('rerank');
  }

  /** The host warms the model; nothing loads here. */
  async warmup(): Promise<void> {}

  async terminate(): Promise<void> {}

  async score(query: string, documents: string[], deadlineAt?: number): Promise<number[]> {
    if (documents.length === 0 || !this.isReady()) return [];
    const stopAt = deadlineAt ?? Date.now() + this.defaultTimeoutMs;
    const timeoutMs = stopAt - Date.now();
    const budgetMs = Math.floor(timeoutMs - NETWORK_MARGIN_MS);
    if (budgetMs <= 0) return [];
    const body: RerankRequest = { query, documents, budgetMs };
    try {
      const res = await this.client.post<RerankResponse>(modelPath('rerank'), body, timeoutMs);
      if (!Array.isArray(res.scores) || res.scores.length !== documents.length) return [];
      return res.scores.map((v) =>
        typeof v === 'number' && Number.isFinite(v) ? v : Number.NEGATIVE_INFINITY,
      );
    } catch (e) {
      if (this.client.shouldWarn('rerank', e)) {
        this.logger.warn(`model host rerank failed: ${(e as Error).message} — fusion order kept`);
      }
      return [];
    }
  }
}
