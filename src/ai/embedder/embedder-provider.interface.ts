/**
 * Phase 4.D — provider abstraction for the embedding stage.
 *
 * Lets the EmbedderService switch between OpenAI (text-embedding-3-*,
 * the existing path) and BGE-M3 (multilingual dense embeddings via
 * @xenova/transformers — see arXiv:2402.03216, 2024) via an env knob
 * without touching the call sites in HyPE / search / ingest.
 *
 * Provider implementations are responsible for:
 *   - returning a dense float vector of `getDimensions()` length
 *   - returning the zero vector for empty / whitespace input
 *   - reporting `isReady()` so the service can fall back gracefully
 *     when a model warmup is in progress or has failed
 */
/**
 * What the vector is for. `write`: it is about to be persisted (ingest,
 * link, record_fact, every job write), or it decides a write (an entity
 * name scan, predicate canonicalization) — there is no degraded answer, so a
 * provider whose model may be loading waits longer for it. `read`: a
 * query vector — the caller degrades (hybrid search → lexical) rather
 * than wait. Only the model-host provider tells them apart.
 */
export type EmbedPurpose = 'read' | 'write';

export interface EmbedderProvider {
  /** Stable identifier used in cache keys and metrics. */
  readonly providerId: string;

  /**
   * Total dimensions of the emitted vector. Constant per provider
   * instance — providers that vary dim by request are not supported.
   */
  getDimensions(): number;

  /**
   * True once the provider can serve `embed()` calls. For OpenAI this
   * is `true` right after construction; for BGE-M3 it flips after the
   * @xenova/transformers warmup resolves.
   */
  isReady(): boolean;

  /**
   * Optional: load the model. Resolves once `isReady()` is true; REJECTS
   * when the model could not be loaded (network, disk, a dead worker), so
   * the owner can retry — a warmup that swallows its own failure leaves
   * the provider permanently not-ready with nobody the wiser. Must be safe
   * to call again after a failure and after `isReady()` has flipped back
   * to false (e.g. a worker that died mid-life).
   */
  warmup?(): Promise<void>;

  /**
   * Optional: whether `warmup()` still has something to load even though
   * `isReady()` is true — a provider that can serve from a remote runtime
   * while its local fallback is cold. Absent ⇒ `!isReady()`.
   */
  needsWarmup?(): boolean;

  /** Embed a single string. Empty / whitespace → zero vector. */
  embed(text: string, purpose?: EmbedPurpose): Promise<number[]>;

  /**
   * Optional: embed a single string AND report API token usage. Only
   * vendors whose API bills tokens (OpenAI) implement this; local
   * providers (BGE-M3) have no tokens to report and leave it undefined,
   * so EmbedderService falls back to plain `embed()`. Lets the gen-ai
   * observability wrapper populate `gen_ai.usage.*` for embeddings —
   * which `embed()` alone can't, since a bare vector carries no usage.
   */
  embedWithUsage?(text: string): Promise<{ vector: number[]; usage?: { total_tokens?: number } }>;

  /**
   * Optional batched API. Providers that support it return one vector
   * per input in the same order. Implementations that don't override
   * fall back to N sequential `embed()` calls via the default in
   * EmbedderService — correct but pays N round-trips. OpenAI's
   * `/embeddings` endpoint accepts arrays up to 2048; BGE-M3 can
   * compute a batch in one pass.
   */
  embedMany?(texts: string[], purpose?: EmbedPurpose): Promise<number[][]>;

  /**
   * Optional: embed for the capability probe without counting as use.
   * `null` = the model is idle-unloaded but loadable (nothing was
   * embedded, nothing was loaded). Only the model-host provider has one.
   */
  probe?(text: string): Promise<number[] | null>;
}
