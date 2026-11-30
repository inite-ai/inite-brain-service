import { Logger, ServiceUnavailableException } from '@nestjs/common';
import type { EmbedderProvider, EmbedPurpose } from '../embedder/embedder-provider.interface';
import {
  describeSpaceIncompatibility,
  embeddingSpaceIdFromProviderId,
  providerIdOf,
  spacesCompatible,
  type EmbeddingSpaceConfig,
} from '../embedder/embedding-space';
import { RemoteBgeM3 } from '../embedder/bge-m3-remote';
import type { ModelServiceClient } from './model-service.client';
import {
  EMBED_BATCH_MAX_BYTES,
  MODEL_COLD_WAIT_HEADER,
  MODEL_PROBE_HEADER,
  modelPath,
} from './model-service.protocol';

/** The BGE-M3 worker's own per-embed RPC deadline (bge-m3-embedder.provider.ts). */
const EMBED_TIMEOUT_MS = 30_000;
/**
 * How long a call may wait for an UNLOADED embedder on the host to load
 * (it unloads after MODEL_IDLE_UNLOAD_MS_EMBED of no calls). Per call class:
 *   - query (api, read): ~2 s, then the caller degrades as it does for an
 *     unavailable embedder — hybrid search answers lexical-only with
 *     `degraded: ["vector_leg"]`. All query embeds of one cold spell share
 *     ONE such window (a search embeds twice: prewarm and the leg), and the
 *     next spell gets a fresh one.
 *   - write (api, persisted: /v1/ingest/fact, link, MCP record_fact): a
 *     write has no degraded answer, so it waits for the load and answers
 *     503, as before, only when the load fails or outlasts this bound.
 *   - background (worker): jobs wait; a cold start must never fail a job.
 * The client deadline is the cold wait plus the ordinary embed deadline.
 */
const COLD_WAIT_MS = { query: 2_000, write: 20_000, background: 60_000 } as const;
type EmbedLane = keyof typeof COLD_WAIT_MS;
/** After a query window has run out, how long before a new cold spell gets a fresh one. */
const QUERY_WINDOW_REARM_MS = 60_000;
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
  private readonly lanes: Record<EmbedLane, RemoteBgeM3>;
  private lastMismatchLogAt = 0;
  /** End of the current cold spell's shared query wait window (0 = none yet). */
  private queryWindowEndsAt = 0;

  constructor(
    private readonly space: EmbeddingSpaceConfig,
    private readonly client: ModelServiceClient,
  ) {
    this.providerId = providerIdOf(space);
    this.spaceId = embeddingSpaceIdFromProviderId(this.providerId, 'l2') ?? this.providerId;
    const lane = (name: EmbedLane): RemoteBgeM3 =>
      new RemoteBgeM3({
        url: `${client.url ?? ''}${modelPath('embed')}`,
        model: space.model,
        dim: space.dim,
        timeoutMs: EMBED_TIMEOUT_MS + COLD_WAIT_MS[name],
        maxBatchBytes: EMBED_BATCH_MAX_BYTES,
        fetchImpl: this.withColdWait(client.transport(), name),
      });
    this.lanes = { query: lane('query'), write: lane('write'), background: lane('background') };
  }

  /** The transport, with this lane's cold wait on every request. */
  private withColdWait(base: typeof fetch, name: EmbedLane): typeof fetch {
    return ((input: Parameters<typeof fetch>[0], init?: RequestInit) =>
      base(input, {
        ...init,
        headers: {
          ...(init?.headers as Record<string, string> | undefined),
          [MODEL_COLD_WAIT_HEADER]: String(this.coldWaitMs(name)),
        },
      })) as typeof fetch;
  }

  private coldWaitMs(name: EmbedLane): number {
    if (name !== 'query') return COLD_WAIT_MS[name];
    // The host waits only when it really is cold; while this process last
    // saw it warm the full window is harmless.
    if (this.client.ready('embed')) return COLD_WAIT_MS.query;
    const now = Date.now();
    if (now >= this.queryWindowEndsAt + QUERY_WINDOW_REARM_MS) {
      this.queryWindowEndsAt = now + COLD_WAIT_MS.query;
    }
    return Math.max(0, this.queryWindowEndsAt - now);
  }

  private lane(purpose: EmbedPurpose | undefined): RemoteBgeM3 {
    if (this.client.priority === 'background') return this.lanes.background;
    return purpose === 'write' ? this.lanes.write : this.lanes.query;
  }

  getDimensions(): number {
    return this.space.dim;
  }

  /**
   * The host is reachable, its embedder warm OR cold-loadable (an embed
   * starts the load and waits per its lane), and in this process's space.
   * Cold counts: the worker's claim gate is this predicate, and a gate
   * that waited for warm would never open on a host that loads on demand.
   */
  isReady(): boolean {
    return this.client.available('embed') && this.mismatch() === null;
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
    if (!this.client.available('embed')) {
      throw new Error(
        `model host embedder is not available yet (booting or failed)${tail(s.lastError)}`,
      );
    }
  }

  async embed(text: string, purpose?: EmbedPurpose): Promise<number[]> {
    const trimmed = text.trim();
    if (!trimmed) return new Array(this.space.dim).fill(0);
    this.assertSpace();
    return unavailableAs503(this.lane(purpose).embed(trimmed));
  }

  async embedMany(texts: string[], purpose?: EmbedPurpose): Promise<number[][]> {
    const trimmed = texts.map((t) => t.trim());
    const live = trimmed.filter((t) => t !== '');
    if (live.length > 0) this.assertSpace();
    const vectors =
      live.length > 0 ? await unavailableAs503(this.lane(purpose).embedBatch(live)) : [];
    let next = 0;
    return trimmed.map((t) => (t === '' ? new Array(this.space.dim).fill(0) : vectors[next++]!));
  }

  /**
   * The capability probe (EmbedderService.embedForProbe): proves the host
   * reachable, in this space and able to embed, WITHOUT counting as use.
   * An embedder the host has idle-unloaded answers null (available, idle)
   * after a fresh `/ready` read — the probe neither loads it nor keeps it
   * loaded; a warm one embeds with `x-model-probe: 1`, which does not push
   * its idle clock back. Failed, unreachable or another space: throws.
   */
  async probe(text: string): Promise<number[] | null> {
    this.assertSpace();
    if (!this.client.ready('embed')) {
      await this.client.refresh();
      this.assertSpace();
      if (!this.client.available('embed')) {
        throw new ServiceUnavailableException('model host embedder is not available');
      }
      if (!this.client.ready('embed')) return null;
    }
    const res = await unavailableAs503(
      this.client.transport()(`${this.client.url ?? ''}${modelPath('embed')}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [MODEL_PROBE_HEADER]: '1',
          [MODEL_COLD_WAIT_HEADER]: '0',
        },
        body: JSON.stringify({ model: this.space.model, input: [text] }),
        signal: AbortSignal.timeout(EMBED_TIMEOUT_MS),
      }),
    );
    if (!res.ok) {
      throw new ServiceUnavailableException(`model host embed probe answered ${res.status}`);
    }
    const body = (await res.json()) as {
      standby?: boolean;
      data?: { embedding?: unknown }[];
    };
    if (body.standby === true) return null;
    const vector = body.data?.[0]?.embedding;
    if (!Array.isArray(vector) || !vector.every((x) => typeof x === 'number')) {
      throw new Error('model host embed probe returned no vector');
    }
    return vector as number[];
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

/** Host statuses that mean "not now": the model is loading, busy or slow. */
const NOT_NOW = new Set([429, 503, 504]);

/**
 * A host that cannot embed NOW (cold past the lane's wait, full queue,
 * deadline, the caller's own timeout) answers the embedder's existing
 * contract — 503, retry — not a 500. Other failures pass through.
 */
async function unavailableAs503<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (e) {
    const err = e as Error & { status?: number };
    if (
      (err.status !== undefined && NOT_NOW.has(err.status)) ||
      err.name === 'TimeoutError' ||
      err.name === 'AbortError'
    ) {
      throw new ServiceUnavailableException(`model host embedder unavailable: ${err.message}`);
    }
    throw e;
  }
}

function tail(lastError: string | undefined): string {
  return lastError ? ` (${lastError})` : '';
}
