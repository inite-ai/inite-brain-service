/**
 * What CrossEncoderService needs from a cross-encoder runtime, and the DI
 * token it is provided under. Two runtimes implement it: the local
 * worker_thread model (local-cross-encoder.provider.ts) and the model
 * host over HTTP when MODEL_SERVICE_URL is set
 * (model-service/remote-cross-encoder.scorer.ts) — the process then loads
 * no reranker at all.
 *
 * An abstract class rather than an interface so it can be the injection
 * token itself.
 */
export abstract class CrossEncoderScorer {
  abstract readonly modelId: string;
  abstract isReady(): boolean;
  /** Load (or await) the model; never rejects. */
  abstract warmup(): Promise<void>;
  /**
   * Raw relevance logit per document, in input order; an EMPTY array on
   * any failure (the caller keeps the fusion order). `deadlineAt` is the
   * absolute epoch ms the caller wants its answer by; documents the
   * deadline leaves unscored come back as -Infinity.
   */
  abstract score(query: string, documents: string[], deadlineAt?: number): Promise<number[]>;
  abstract terminate(): Promise<void>;
  /** Its failure latch refuses a load right now (the model host's metrics). */
  loadBlocked(): boolean {
    return false;
  }
}
