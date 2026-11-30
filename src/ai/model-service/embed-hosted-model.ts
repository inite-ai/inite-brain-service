import type { EmbedderService } from '../embedder.service';
import {
  declaredSpace,
  embeddingSpaceIdFromProviderId,
  providerIdOf,
  spacesCompatible,
} from '../embedder/embedding-space';
import { parseWith, RequestRejected, type HostedModel } from './hosted-model';
import { EmbedRequest, type EmbedResponse, type ModelStatus } from './model-service.protocol';

/**
 * embed: bge-m3 through EmbedderService's write path, uncached — its
 * space guards hold here too, so the host never answers from a fallback
 * in another space. A request naming any other model is refused.
 */
export class EmbedHostedModel implements HostedModel {
  readonly kind = 'embed' as const;
  readonly parse = parseWith<EmbedRequest>(EmbedRequest);

  constructor(
    private readonly embedder: EmbedderService,
    readonly maxConcurrent: number,
  ) {}

  /** EMBEDDER_PROVIDER=bge-m3 here: the only embedder the host serves. */
  private enabled(): boolean {
    const bge = providerIdOf(declaredSpace('bge-m3'));
    const bgeSpace = embeddingSpaceIdFromProviderId(bge, 'l2') ?? bge;
    return spacesCompatible(this.embedder.primarySpaceId(), bgeSpace);
  }

  status(): ModelStatus {
    const space = declaredSpace('bge-m3');
    const warm = this.embedder.warmupStatus();
    return {
      enabled: this.enabled(),
      // warmupStatus().ready, not isReady(): a status read must not re-arm
      // a warmup — the host decides when an unloaded embedder loads.
      ready: this.enabled() && warm.ready,
      model: space.model,
      spaceId: this.embedder.primarySpaceId(),
      dim: this.embedder.primaryDimensions(),
      ...(warm.lastError !== undefined ? { lastError: warm.lastError } : {}),
    };
  }

  load(): Promise<void> {
    return this.embedder.loadPrimary();
  }

  unload(): Promise<void> {
    return this.embedder.unloadPrimary();
  }

  /** In its retry backoff, with no attempt running. */
  loadBlocked(): boolean {
    const w = this.embedder.warmupStatus();
    return !w.inFlight && w.nextRetryAt !== undefined;
  }

  async serve(request: unknown): Promise<EmbedResponse | null> {
    const req = request as EmbedRequest;
    if (!this.enabled() || !this.embedder.warmupStatus().ready) return null;
    const space = declaredSpace('bge-m3');
    if (req.model !== space.model) {
      throw new RequestRejected(
        `this host embeds with ${providerIdOf(space)}, not '${req.model}' — refusing to mix spaces`,
      );
    }
    const vectors = await this.embedder.embedManyUncachedForWrite(req.input);
    return {
      model: space.model,
      spaceId: this.embedder.primarySpaceId(),
      data: vectors.map((embedding, index) => ({ index, embedding })),
    };
  }
}
