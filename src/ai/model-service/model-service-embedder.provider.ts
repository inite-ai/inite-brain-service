import { Logger } from '@nestjs/common';
import type { EmbedderProvider } from '../embedder/embedder-provider.interface';
import {
  describeSpaceIncompatibility,
  embeddingSpaceIdFromProviderId,
  providerIdOf,
  spacesCompatible,
  type EmbeddingSpaceConfig,
} from '../embedder/embedding-space';
import { RemoteBgeM3 } from '../embedder/bge-m3-remote';
import type { ModelServiceClient } from './model-service.client';
import { EMBED_BATCH_MAX_BYTES, modelPath } from './model-service.protocol';

/** The BGE-M3 worker's own per-embed RPC deadline (bge-m3-embedder.provider.ts). */
const EMBED_TIMEOUT_MS = 30_000;
/** Minimum gap between two space-mismatch errors in the log. */
const MISMATCH_LOG_THROTTLE_MS = 60_000;

/**
 * BGE-M3 served by the model host (PROCESS_ROLE=models) — the
 * EmbedderService primary when MODEL_SERVICE_URL is set, in place of the
 * local worker_thread. There is no local model behind it: until the host
 * is warm this provider is not ready, and EmbedderService answers 503 /
 * refuses writes exactly as it does while a local model warms.
 *
 * Space safety. The provider id is THIS process's declared bge-m3 space,
 * and the provider is ready only while the host reports vectors in a
 * compatible space (its `/ready` `spaceId`); the host additionally
 * refuses an embed whose `model` is not its own, and every vector is
 * width-checked on arrival (bge-m3-remote.ts). A host started with a
 * different embedder therefore makes this process unready — 503, never a
 * vector from another space persisted beside the tenant's rows.
 *
 * Transport: the coalescing client the remote bge-m3 runtime already
 * uses — parallel single embeds within a few ms travel as one request.
 */
export class ModelServiceEmbedderProvider implements EmbedderProvider {
  readonly providerId: string;
  private readonly logger = new Logger(ModelServiceEmbedderProvider.name);
  private readonly spaceId: string;
  private readonly http: RemoteBgeM3;
  private lastMismatchLogAt = 0;

  constructor(
    private readonly space: EmbeddingSpaceConfig,
    private readonly client: ModelServiceClient,
  ) {
    this.providerId = providerIdOf(space);
    this.spaceId = embeddingSpaceIdFromProviderId(this.providerId, 'l2') ?? this.providerId;
    this.http = new RemoteBgeM3({
      url: `${client.url ?? ''}${modelPath('embed')}`,
      model: space.model,
      dim: space.dim,
      timeoutMs: EMBED_TIMEOUT_MS,
      maxBatchBytes: EMBED_BATCH_MAX_BYTES,
      fetchImpl: client.transport(),
    });
  }

  getDimensions(): number {
    return this.space.dim;
  }

  /** The host is reachable, its embedder warm, and in this process's space. */
  isReady(): boolean {
    return this.client.ready('embed') && this.mismatch() === null;
  }

  /**
   * One read of the host's `/ready`. Rejects with the reason when the host
   * cannot serve this process's space yet, so EmbedderService's warmup
   * bookkeeping (the `/ready` detail) names it. Readiness itself follows
   * the client's poll; this only makes the reason legible sooner.
   */
  async warmup(): Promise<void> {
    await this.client.refresh();
    const s = this.client.status('embed');
    if (!s?.enabled) throw new Error('model host does not serve embeddings (EMBEDDER_PROVIDER)');
    const mismatch = this.mismatch();
    if (mismatch) throw new Error(mismatch);
    if (!s.ready) throw new Error(`model host embedder is still warming${tail(s.lastError)}`);
  }

  async embed(text: string): Promise<number[]> {
    const trimmed = text.trim();
    if (!trimmed) return new Array(this.space.dim).fill(0);
    this.assertSpace();
    return this.http.embed(trimmed);
  }

  async embedMany(texts: string[]): Promise<number[][]> {
    const trimmed = texts.map((t) => t.trim());
    const live = trimmed.filter((t) => t !== '');
    if (live.length > 0) this.assertSpace();
    const vectors = live.length > 0 ? await this.http.embedBatch(live) : [];
    let next = 0;
    return trimmed.map((t) => (t === '' ? new Array(this.space.dim).fill(0) : vectors[next++]!));
  }

  /** Refuse before sending when the host last reported another space. */
  private assertSpace(): void {
    const mismatch = this.mismatch();
    if (mismatch) throw new Error(mismatch);
  }

  /** Why the host's space is not this process's, or null when it is. */
  private mismatch(): string | null {
    const status = this.client.status('embed');
    // Unreachable or not serving embeddings: not ready for that reason.
    if (!status?.enabled) return null;
    const hostSpace = status.spaceId;
    if (hostSpace !== undefined && spacesCompatible(hostSpace, this.spaceId)) return null;
    const reason =
      hostSpace === undefined
        ? `model host reports no embedding space — refusing vectors it cannot vouch for`
        : `model host embeds in '${hostSpace}' but this process's space is '${this.spaceId}' ` +
          `(${describeSpaceIncompatibility(hostSpace, this.spaceId)}) — refusing it`;
    const now = Date.now();
    if (now - this.lastMismatchLogAt >= MISMATCH_LOG_THROTTLE_MS) {
      this.lastMismatchLogAt = now;
      this.logger.error(reason);
    }
    return reason;
  }
}

function tail(lastError: string | undefined): string {
  return lastError ? ` (${lastError})` : '';
}
