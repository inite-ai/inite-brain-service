import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { LRUCache } from '../common/lru-cache';
import { withGenAiCall } from '../common/gen-ai-observability';
import { MetricsService } from '../metrics/metrics.service';
import type { EmbedderProvider, EmbedPurpose } from './embedder/embedder-provider.interface';
import { createOpenAiClient, createOpenAiClientOrThrow } from './openai-client';
import { OpenAIEmbedderProvider } from './embedder/openai-embedder.provider';
import { BgeM3EmbedderProvider } from './embedder/bge-m3-embedder.provider';
import { RemoteBgeM3 } from './embedder/bge-m3-remote';
import { envFlagNotDisabled } from '../common/env-validation';
import type { WarmupStatus } from '../common/warmup-status';
import {
  DEFAULT_EMBEDDER_PROVIDER,
  declaredSpace,
  describeSpaceIncompatibility,
  embeddingSpaceIdFromProviderId,
  isEmbedderProviderName,
  spacesCompatible,
  type EmbedderProviderName,
  type EmbeddingNorm,
} from './embedder/embedding-space';
import { serverModelsRefused } from '../common/model-source';
import { ModelServiceClient } from './model-service/model-service.client';
import { ModelServiceEmbedderProvider } from './model-service/model-service-embedder.provider';

/** Minimum gap between two "serving on fallback" warnings. */
const FALLBACK_WARN_THROTTLE_MS = 10_000;
/** First retry after a failed primary warmup; doubles per failure. */
const WARMUP_RETRY_BASE_MS = 5_000;
/** Ceiling on the warmup retry interval. */
const WARMUP_RETRY_MAX_MS = 5 * 60_000;

/** The primary provider's warmup bookkeeping, in the shared vocabulary. */
export type EmbedderWarmupStatus = WarmupStatus;

/**
 * EmbedderService — thin facade in front of an EmbedderProvider.
 *
 * Two providers shipped:
 *   - openai (default, back-compat): text-embedding-3-* via the
 *     OpenAI SDK. Identical-text → identical vector (deterministic).
 *   - bge-m3: Xenova/bge-m3 via @xenova/transformers, local inference.
 *     Multilingual cross-lingual recall; warmup is retried with backoff
 *     (see `kickWarmup`) and, under the strict-space guard, a not-ready
 *     primary means the request path refuses (503) rather than answering
 *     from the OpenAI fallback's incompatible space.
 *
 * The cache lives here (not on the providers) so swapping providers
 * doesn't invalidate the existing LRU keys — the cache key includes
 * `provider.providerId` which already encodes model + dim, so OpenAI
 * and BGE-M3 entries cannot collide.
 */
@Injectable()
export class EmbedderService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(EmbedderService.name);
  private lastFallbackWarnAt = 0;
  // Warmup lifecycle of the primary (see kickWarmup).
  private warmupInFlight: Promise<void> | null = null;
  private warmupTimer: NodeJS.Timeout | null = null;
  private warmupFailures = 0;
  private nextWarmupAt = 0;
  private lastWarmupError: string | undefined;
  private stopped = false;
  /**
   * The model host unloaded the primary after it idled (unloadPrimary).
   * While parked, nothing but an explicit loadPrimary() starts a warmup —
   * not a readiness read, not a refused embed, not a retry timer — or the
   * host's next `/ready` poll would load straight back what it just gave
   * back to the OS.
   */
  private parked = false;
  private readonly cache: LRUCache<string, number[]>;
  private readonly primary: EmbedderProvider;
  private readonly fallback: EmbedderProvider | null;
  /**
   * The canonical space id of the PRIMARY (configured) provider — the space
   * a tenant's rows are expected to be in once reindexed. Computed once at
   * boot from the provider's model+dim+norm; the strict-space guard compares
   * the serving provider's space against this. Not a boolean flag, so it is
   * safe to capture in the constructor.
   */
  private readonly primarySpaceIdValue: string;

  constructor(
    private readonly configService: ConfigService,
    @Optional() private readonly metrics?: MetricsService,
    // Always provided where EmbedderService is (AiModule, the model host);
    // optional only for unit fixtures that construct the service directly.
    private readonly modelService?: ModelServiceClient,
  ) {
    const cacheSize = parseInt(this.configService.get<string>('EMBEDDING_CACHE_SIZE', '2000'), 10);
    this.cache = new LRUCache<string, number[]>(cacheSize);

    const configured = this.configService.get<string>(
      'EMBEDDER_PROVIDER',
      DEFAULT_EMBEDDER_PROVIDER,
    );
    const providerName: EmbedderProviderName = isEmbedderProviderName(configured)
      ? configured
      : DEFAULT_EMBEDDER_PROVIDER;
    if (providerName === 'bge-m3') {
      // MODEL_SERVICE_URL: the model host serves bge-m3 and this process
      // loads no copy of it — not even as a fallback (model-service.client.ts).
      this.primary = this.modelService?.enabled
        ? new ModelServiceEmbedderProvider(declaredSpace('bge-m3'), this.modelService)
        : this.buildBgeM3Provider();
      // The OpenAI fallback is OPTIONAL here: under the default-on strict
      // space guard it can never serve a bge-m3 corpus anyway (a 1536-wide
      // answer against 1024-wide rows is refused), so this constructor does
      // not demand the key. That is NOT the same as "a bge-m3 deployment
      // needs no OPENAI_API_KEY": validateEnv() requires it at boot and
      // every LLM path (extractor, generator, verifier, deriver, chat
      // router, multi-hop planner) still builds its client eagerly with
      // createOpenAiClientOrThrow. With no fallback a not-ready primary
      // answers 503 until warmup completes — the same outcome the guard
      // produces.
      // Harness mode buys no embedding either: no fallback, warmup is waited out.
      this.fallback = serverModelsRefused() ? null : this.buildOpenAIProvider({ required: false });
      this.logger.log(
        this.modelService?.enabled
          ? `Embedder primary=bge-m3 served by the model host (${this.modelService.url}); ` +
              `no local model in this process`
          : this.fallback
            ? `Embedder primary=bge-m3 fallback=openai (until warmup completes)`
            : `Embedder primary=bge-m3, no fallback: requests answer 503 until warmup completes`,
      );
    } else {
      this.primary = this.buildOpenAIProvider({ required: true });
      this.fallback = null;
      this.logger.log(`Embedder primary=openai`);
    }
    this.primarySpaceIdValue = this.spaceIdOf(this.primary);
  }

  async onModuleInit(): Promise<void> {
    // A worker started before the model host is warm holds its claims
    // until the remote embedder is ready, instead of failing (or 503-
    // retrying) every write job it takes in the meantime.
    if (this.primary instanceof ModelServiceEmbedderProvider) {
      this.modelService?.gateJobClaims('embedder (model host)', () => this.isReady());
    }
    // Never awaited: a cold bge-m3 warmup (~340 MB ONNX pull) would hold
    // NestFactory.create past the liveness deadline and get the container
    // killed before /health could answer. The primary stays not-ready until
    // warmup resolves and `/ready` reports that truthfully.
    this.kickWarmup('boot');
  }

  /**
   * Stop retrying and terminate the BGE-M3 worker thread. A worker_threads
   * Worker keeps the event loop alive until terminated; without this the
   * process (and the e2e jest run) hangs on close.
   */
  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    if (this.warmupTimer) {
      clearTimeout(this.warmupTimer);
      this.warmupTimer = null;
    }
    if (this.primary instanceof BgeM3EmbedderProvider) {
      await this.primary.terminate();
    }
  }

  /**
   * Start a warmup attempt for the primary unless one is running, the
   * primary is already ready, or the backoff from the last failure has not
   * elapsed. Idempotent and cheap, so it is safe to call from any path that
   * discovers the primary not-ready.
   *
   * One failed attempt used to be terminal: warmup fired once at module
   * init, swallowed its own error, and nothing ever tried again — so a
   * single HF download hiccup at boot left every embed refused by the
   * strict-space guard for the life of the process, with /health green.
   * Now a failure schedules the next attempt (5s, doubling, capped at 5
   * min), and both `isReady()` and the embed path re-arm one whenever they
   * find the primary not-ready — which also covers a worker that died
   * after a successful warmup.
   */
  private kickWarmup(trigger: 'boot' | 'retry' | 'readiness' | 'serve' | 'demand'): void {
    const primary = this.primary;
    const needs = primary.needsWarmup ? primary.needsWarmup() : !primary.isReady();
    if (this.parked && trigger !== 'demand') return;
    if (!primary.warmup || this.stopped || !needs || this.warmupInFlight) return;
    if (Date.now() < this.nextWarmupAt) return;
    const attempt = this.warmupFailures + 1;
    this.warmupInFlight = primary
      .warmup()
      .then(() => {
        this.warmupFailures = 0;
        this.nextWarmupAt = 0;
        this.lastWarmupError = undefined;
        this.logger.log(
          `embedder primary '${this.primarySpaceIdValue}' ready ` +
            `(warmup attempt ${attempt}, trigger=${trigger})`,
        );
      })
      .catch((e: unknown) => {
        this.warmupFailures = attempt;
        this.lastWarmupError = (e as Error).message;
        const delay = Math.min(WARMUP_RETRY_BASE_MS * 2 ** (attempt - 1), WARMUP_RETRY_MAX_MS);
        this.nextWarmupAt = Date.now() + delay;
        this.logger.warn(
          `embedder primary '${this.primarySpaceIdValue}' warmup attempt ${attempt} failed ` +
            `(${this.lastWarmupError}); retrying in ${Math.round(delay / 1000)}s`,
        );
        this.scheduleWarmupRetry(delay);
      })
      .finally(() => {
        this.warmupInFlight = null;
      });
  }

  private scheduleWarmupRetry(delayMs: number): void {
    if (this.stopped) return;
    if (this.warmupTimer) clearTimeout(this.warmupTimer);
    this.warmupTimer = setTimeout(() => {
      this.warmupTimer = null;
      this.kickWarmup('retry');
    }, delayMs);
    // A pending retry must never keep the process (or a jest worker) alive.
    this.warmupTimer.unref?.();
  }

  /**
   * Load the primary now (the model host: a call on an unloaded embedder,
   * or its boot warmup) and un-park it. Settles when the attempt ends —
   * never rejects; `warmupStatus().ready` says whether it worked. Joins a
   * warmup already in flight; the failure backoff still applies.
   */
  loadPrimary(): Promise<void> {
    this.parked = false;
    this.kickWarmup('demand');
    return this.warmupInFlight ?? Promise.resolve();
  }

  /**
   * Terminate the local BGE-M3 worker_thread and park the primary
   * (the model host, after MODEL_IDLE_UNLOAD_MS_EMBED of no calls). ORT
   * never shrinks its arena, so only ending the thread returns the memory.
   * A no-op for any other primary.
   */
  async unloadPrimary(): Promise<void> {
    if (!(this.primary instanceof BgeM3EmbedderProvider) || this.warmupInFlight) return;
    this.parked = true;
    if (this.warmupTimer) {
      clearTimeout(this.warmupTimer);
      this.warmupTimer = null;
    }
    await this.primary.terminate();
  }

  /**
   * The model host serves this process's embeddings (MODEL_SERVICE_URL).
   * Readiness then reports the embedder without gating on it: a down host
   * degrades the replica rather than taking it out of rotation.
   */
  servedByModelHost(): boolean {
    return this.primary instanceof ModelServiceEmbedderProvider;
  }

  /** Warmup bookkeeping for the health surfaces. */
  warmupStatus(): EmbedderWarmupStatus {
    const status: EmbedderWarmupStatus = {
      ready: this.primary.isReady(),
      failures: this.warmupFailures,
      inFlight: this.warmupInFlight !== null,
    };
    if (this.lastWarmupError !== undefined) status.lastError = this.lastWarmupError;
    if (this.nextWarmupAt > Date.now())
      status.nextRetryAt = new Date(this.nextWarmupAt).toISOString();
    return status;
  }

  /**
   * `/ready` probe. Up = the next embed would answer in the CONFIGURED
   * space. Defined as exactly that question, so "ready" cannot mean
   * anything other than "answers are in the space the corpus is in".
   *
   * The old form ORed the fallback in — "is somebody able to answer" —
   * and OpenAIEmbedderProvider.isReady() is unconditionally true, so
   * `/ready` was green from the first millisecond of boot whenever
   * `EMBEDDER_PROVIDER=bge-m3`. That broke
   * the one gate the rollout playbook depends on: deploy-brain.yml tells
   * the operator to run the embedding reindex "after /ready returns 200
   * (model warm)". With /ready green during warmup, the sweep runs on the
   * OpenAI fallback and rewrites every vector in every table at 1536 wide
   * for a tenant whose space is bge-m3/1024 — mass, durable poisoning.
   *
   * Nothing external gates on this route (Traefik routes only /v1, /mcp,
   * /health, /registry; the container healthcheck probes /health; the
   * deploy's readiness loop is `continue-on-error`), so reporting the
   * truth here takes no traffic out of rotation — it only makes the
   * operator's documented gate real. Liveness stays on /health, which is
   * unchanged and still answers during warmup.
   */
  isReady(): boolean {
    const ready = this.servesPrimarySpace();
    // A readiness poll is the one signal a service with no traffic still
    // receives, so it doubles as the re-arm for a primary that is not
    // ready (failed warmup, dead worker). Backoff-bound and idempotent.
    if (!ready) this.kickWarmup('readiness');
    return ready;
  }

  /**
   * True when the request path would answer from a space OTHER than the
   * configured one — the warmup window, or a failed warmup. Surfaced to
   * the admin health grid so the degraded state is legible instead of
   * rendering a green `ok` row.
   */
  isServingDegraded(): boolean {
    return !this.servesPrimarySpace();
  }

  /**
   * THE predicate. Readiness, the degraded flag and the write guard are
   * all this one expression, so they cannot disagree with each other or
   * with what `embed()` actually does.
   *
   * Stated as a property rather than a checklist: `/ready` is green iff
   * the provider that would serve the very next call is in the configured
   * space. There is no way to be "ready" while answering from a different
   * space, because that is the same question. The old form asked a
   * different one — "is SOMEBODY able to answer" — which is why `/ready`
   * was green from boot while every answer came from the wrong space.
   */
  private servesPrimarySpace(): boolean {
    const provider = this.servingProvider();
    // No fallback configured: the selector hands back the primary even
    // while it is cold, and "same space" alone would call that ready —
    // yet the next embed answers 503 (serveProvider). Not serving at all
    // is not serving the primary's space.
    if (provider === this.primary && !provider.isReady()) return false;
    return spacesCompatible(this.spaceIdOf(provider), this.primarySpaceIdValue);
  }

  /**
   * Embed a single string. Routes to the primary provider when it is
   * ready, otherwise to the fallback (back-compat with the OpenAI path).
   * Result is cached by (providerId, text); cache survives provider
   * swaps but cannot serve cross-provider hits because the key carries
   * the providerId.
   *
   * `purpose: 'write'` for a vector that decides a write without being
   * persisted itself (the entity name scan, predicate canonicalization,
   * the slot gate, extraction's predicate ranking, document routing): a
   * degraded answer there is durable damage (a duplicate entity, a
   * near-duplicate predicate), so it waits for a loading model like a
   * write does (embedder-provider.interface.ts EmbedPurpose).
   */
  async embed(text: string, purpose: EmbedPurpose = 'read'): Promise<number[]> {
    return this.embedCached(text, purpose);
  }

  private async embedCached(text: string, purpose: EmbedPurpose): Promise<number[]> {
    const trimmed = text.trim();
    const provider = this.serveProvider();
    if (!trimmed) return new Array(provider.getDimensions()).fill(0);
    const key = this.cacheKey(provider.providerId, trimmed);
    const hit = this.cache.get(key);
    if (hit) return hit;
    const vector = await this.embedThrough(provider, trimmed, purpose);
    this.cache.set(key, vector);
    return vector;
  }

  /**
   * Embed WITHOUT reading or writing the cache.
   *
   * For the capability probe (src/metrics/capability-probe.service.ts),
   * which measures the width of a vector the embedder actually produced.
   * Through `embed()` a fixed probe string would be a cache hit from the
   * second tick onwards, and the probe would then be measuring the LRU —
   * a green signal that proves nothing, which is the exact class of bug
   * it exists to catch. Nothing on the request path should use this: the
   * cache is there for a reason.
   */
  async embedUncached(text: string): Promise<number[]> {
    const trimmed = text.trim();
    if (!trimmed) return new Array(this.getDimensions()).fill(0);
    return this.embedThrough(this.serveProvider(), trimmed, 'read');
  }

  /**
   * The capability probe's embed. Like {@link embedUncached}, except that
   * a provider with a probe of its own (the model host) answers through
   * it: `null` means "available but idle" — the host's embedder is
   * unloaded and loadable, and the probe must neither warm it up nor
   * count as a use that keeps it loaded. Every other failure still
   * throws (failed, unreachable, another space).
   */
  async embedForProbe(text: string): Promise<number[] | null> {
    const trimmed = text.trim();
    const provider = this.serveProvider();
    if (trimmed && provider === this.primary && provider.probe) return provider.probe(trimmed);
    return this.embedUncached(text);
  }

  /** The provider call itself, with its gen_ai span + token accounting. */
  private async embedThrough(
    provider: EmbedderProvider,
    trimmed: string,
    purpose: EmbedPurpose,
  ): Promise<number[]> {
    // Provider IDs encode `${vendor}:${model}:${dim}` (see
    // OpenAIEmbedderProvider / BgeM3EmbedderProvider). We split for
    // gen_ai.system + gen_ai.request.model; OpenAI is the only vendor
    // whose API returns usage{total_tokens}, so the metric's token
    // counter populates only on that branch (BGE is local — no API
    // tokens to count). Cache hits skip the wrapper entirely so the
    // metric reflects real API calls, not memoised reads.
    const [vendor, model] = provider.providerId.split(':');
    const isOpenAI = vendor === 'openai';
    // Return `{ vector, usage }` from the wrapped fn so withGenAiCall can
    // read `.usage` and populate the embedding token counter. A bare
    // vector has no usage, which is why the metric used to read 0.
    const { vector } = await withGenAiCall<{
      vector: number[];
      usage?: { total_tokens?: number };
    }>(
      {
        kind: 'embed',
        spanName: 'gen_ai.embed',
        system: isOpenAI ? 'openai' : 'huggingface',
        model: model ?? '_',
      },
      this.metrics,
      async () =>
        provider.embedWithUsage
          ? provider.embedWithUsage(trimmed)
          : { vector: await provider.embed(trimmed, purpose) },
    );
    return vector;
  }

  getDimensions(): number {
    return this.servingProvider().getDimensions();
  }

  /**
   * Width of the PRIMARY (configured) provider — the width a tenant's rows
   * are expected to be, independent of who happens to be serving right now.
   *
   * `getDimensions()` reads the ACTIVE provider, so during the bge-m3
   * warmup window it answers 1536 (the OpenAI fallback) for a deployment
   * whose corpus is 1024. Any consumer baking a width into durable state —
   * HNSW `DIMENSION` DDL above all — must use this instead, or it builds
   * an index the primary can never write to.
   */
  primaryDimensions(): number {
    return this.primary.getDimensions();
  }

  /**
   * Embed text that is about to be PERSISTED. Fails closed when the
   * serving provider's space is incompatible with the configured primary.
   *
   * Read and write are asymmetric on purpose. A cross-space READ is
   * transient and self-healing: it returns a bad ranking (or a 503) for the
   * seconds the primary is warming, and is correct again afterwards. A
   * cross-space WRITE is durable damage — the vector columns are
   * `option<array<float>>` with no width, so SurrealDB accepts a 1536-wide
   * vector into a 1024-wide corpus silently and forever. Afterwards
   * `vector::similarity::cosine` raises "The two vectors must be of the
   * same dimension" for EVERY row of that table (one poisoned row breaks
   * the whole query), the `<|K,DIST|>` operator quietly skips the
   * mismatched rows, and `DEFINE INDEX … HNSW DIMENSION 1024` refuses to
   * build at all. All three verified against SurrealDB 3.2.4.
   *
   * So there is no configuration in which persisting a fallback-width
   * vector is the desired outcome, and this guard is unconditional rather
   * than flag-gated: failing an ingest with a 503 the caller can retry is
   * strictly better than accepting a write that poisons the tenant.
   */
  async embedForWrite(text: string): Promise<number[]> {
    this.assertWriteSpaceSafe();
    const vector = await this.embedCached(text, 'write');
    this.assertWriteWidth(vector.length);
    return vector;
  }

  /**
   * {@link embedManyForWrite} without the LRU: the model host's embed
   * endpoint. The caller (api/worker) keeps its own cache, so a second one
   * here would only hold every embedded text's vector in one more process
   * — beyond the reach of the forget path's evictAll(), which runs in the
   * caller. Same space guards: the host never answers from a fallback.
   */
  async embedManyUncachedForWrite(texts: string[]): Promise<number[][]> {
    this.assertWriteSpaceSafe();
    const provider = this.serveProvider();
    const trimmed = texts.map((t) => t.trim());
    const vectors = provider.embedMany
      ? await provider.embedMany(trimmed)
      : await Promise.all(trimmed.map((t) => provider.embed(t)));
    if (vectors.length !== trimmed.length) {
      throw new Error(
        `embedMany(${provider.providerId}) returned ${vectors.length} vectors for ${trimmed.length} inputs`,
      );
    }
    for (const v of vectors) this.assertWriteWidth(v.length);
    return vectors;
  }

  /** Batched {@link embedForWrite}. The reindex sweep and every composer
   *  batch go through here. */
  async embedManyForWrite(texts: string[]): Promise<number[][]> {
    this.assertWriteSpaceSafe();
    const vectors = await this.embedManyCached(texts, 'write');
    for (const v of vectors) this.assertWriteWidth(v.length);
    return vectors;
  }

  /**
   * Refuse when the provider that would serve is not in the primary's
   * space. Checked BEFORE the embed so a doomed batch costs no inference.
   */
  private assertWriteSpaceSafe(): void {
    if (this.servesPrimarySpace()) return;
    const servingSpace = this.spaceIdOf(this.servingProvider());
    const reason = describeSpaceIncompatibility(servingSpace, this.primarySpaceIdValue);
    if (reason === null) {
      // Same space, nobody serving: a cold primary with no fallback.
      throw new ServiceUnavailableException(
        `embedding write guard: the primary embedder '${this.primarySpaceIdValue}' is not ready ` +
          `and no fallback is configured; retry once warmup completes.`,
      );
    }
    throw new ServiceUnavailableException(
      `embedding write guard: refusing to persist a vector produced in ` +
        `'${servingSpace}' into a corpus in '${this.primarySpaceIdValue}' (${reason}). ` +
        `The primary embedder is still warming up; retry once it is ready.`,
    );
  }

  /**
   * Post-check on the produced width. The pre-check can race: warmup may
   * fail (or a worker may die) between the check and the inference, which
   * would flip the serving provider mid-call. Width is the invariant that
   * actually matters, so assert it on the result too.
   */
  private assertWriteWidth(width: number): void {
    const expected = this.primary.getDimensions();
    if (width === expected) return;
    throw new ServiceUnavailableException(
      `embedding write guard: produced a ${width}-wide vector but the ` +
        `configured embedder is ${expected}-wide (${this.primarySpaceIdValue}). ` +
        `Refusing to persist a mismatched vector.`,
    );
  }

  /**
   * Batched embed. Used by ingest / predicate-registry bootstrap /
   * dreams dedup / reindex — anywhere we'd otherwise N×embed() in a
   * loop. Caches per-text the same way as embed(); the underlying
   * provider's `embedMany` is invoked only for the cache-missed
   * subset, then the results are stitched back together in original
   * order.
   */
  async embedMany(texts: string[]): Promise<number[][]> {
    return this.embedManyCached(texts, 'read');
  }

  private async embedManyCached(texts: string[], purpose: EmbedPurpose): Promise<number[][]> {
    if (texts.length === 0) return [];
    const provider = this.serveProvider();
    const out: number[][] = new Array(texts.length);
    const missIdx: number[] = [];
    const missTexts: string[] = [];
    for (let i = 0; i < texts.length; i++) {
      const trimmed = texts[i]?.trim() ?? '';
      if (!trimmed) {
        out[i] = new Array(this.getDimensions()).fill(0);
        continue;
      }
      const k = this.cacheKey(provider.providerId, trimmed);
      const hit = this.cache.get(k);
      if (hit) {
        out[i] = hit;
      } else {
        missIdx.push(i);
        missTexts.push(trimmed);
      }
    }
    if (missTexts.length > 0) {
      // Use the provider's batched endpoint when available; fall back
      // to per-text embed() otherwise. The fallback keeps the API
      // safe for providers that haven't implemented embedMany yet
      // (e.g. third-party plugins).
      const vecs = provider.embedMany
        ? await provider.embedMany(missTexts, purpose)
        : await Promise.all(missTexts.map((t) => provider.embed(t, purpose)));
      // A provider that returns fewer vectors than inputs (or a hole) would
      // otherwise cache `undefined` and write it as the row's embedding,
      // silently corrupting the vector store. Fail loud instead.
      if (vecs.length !== missTexts.length) {
        throw new Error(
          `embedMany(${provider.providerId}) returned ${vecs.length} vectors ` +
            `for ${missTexts.length} inputs`,
        );
      }
      for (const [j, text] of missTexts.entries()) {
        const vec = vecs[j];
        if (!Array.isArray(vec) || vec.length === 0) {
          throw new Error(
            `embedMany(${provider.providerId}) produced an empty/invalid ` + `vector at index ${j}`,
          );
        }
        const k = this.cacheKey(provider.providerId, text);
        this.cache.set(k, vec);
        const outIdx = missIdx[j]; // parallel to missTexts
        if (outIdx !== undefined) out[outIdx] = vec;
      }
    }
    return out;
  }

  /**
   * Test/diagnostic surface — no business code should depend on cache
   * shape. The `inFlight` + `waiting` fields are kept at 0 for back-
   * compat with admin /v1/admin/router-stats consumers; concurrency
   * accounting now lives on the per-provider Semaphore and is not
   * surfaced here.
   */
  /**
   * Drop every cached (providerId, text) → vector entry. Used by the
   * GDPR forget path: the cache is keyed on raw text, so a forgotten
   * subject's identifying text would otherwise linger as a cache key in
   * process memory. Returns the number of entries evicted. Best-effort,
   * process-local — forget is rare enough that the cold-cache cost is
   * acceptable.
   */
  evictAll(): number {
    const n = this.cache.size;
    this.cache.clear();
    return n;
  }

  cacheStats(): {
    size: number;
    inFlight: number;
    waiting: number;
    provider: string;
  } {
    return {
      size: this.cache.size,
      inFlight: 0,
      waiting: 0,
      provider: this.servingProvider().providerId,
    };
  }

  /**
   * The provider that would answer the next call. PURE — no metrics, no
   * logging — because `servesPrimarySpace()` (and therefore `/ready` and
   * every health probe) calls it. Observability of an actual fallback
   * serve belongs on the embed path, not on the selector.
   */
  private servingProvider(): EmbedderProvider {
    if (this.primary.isReady()) return this.primary;
    if (this.fallback) return this.fallback;
    return this.primary;
  }

  /**
   * Record that the fallback served instead of the primary. Previously
   * this substitution left no trace at all: the only fallback-related
   * logging fires on warmup FAILURE, so the ordinary warmup window — when
   * every request is silently answered in the wrong embedding space — was
   * invisible in both logs and metrics. (`embedMany`, which the reindex
   * sweep uses, does not even emit a gen_ai span.)
   *
   * A counter carries the signal; the log line is throttled to once per
   * 10s so a busy warmup window cannot flood the log.
   */
  private noteFallbackServe(): void {
    this.metrics?.embedderFallbackServes.inc({ primary: this.primarySpaceIdValue });
    const now = Date.now();
    if (now - this.lastFallbackWarnAt < FALLBACK_WARN_THROTTLE_MS) return;
    this.lastFallbackWarnAt = now;
    this.logger.warn(
      `embedder serving on FALLBACK: primary '${this.primarySpaceIdValue}' is not ready; ` +
        `answering in '${this.spaceIdOf(this.fallback!)}'. Vector writes are refused ` +
        `until the primary warms up; reads are cross-space and unreliable.`,
    );
  }

  /**
   * The canonical space id of the provider that would serve RIGHT NOW.
   * Every vector writer stamps it as `embeddingSpaceId` beside the vector
   * (via `spaceStamp`) so a row declares the space it was embedded in.
   */
  activeSpaceId(): string {
    return this.spaceIdOf(this.servingProvider());
  }

  /**
   * The space id of the PRIMARY (configured) provider — the space a
   * tenant's rows are expected to be in once reindex completes. Stable for
   * the life of the process (embedder config is boot-time).
   */
  primarySpaceId(): string {
    return this.primarySpaceIdValue;
  }

  /**
   * The serving provider for an actual embed call. Byte-identical to
   * `servingProvider()` with a default-on space guard: a query
   * that would be embedded in a space INCOMPATIBLE with the primary
   * (configured) space — the warmup-window failover from bge-m3 (1024) to
   * the OpenAI fallback (1536) is the canonical case — is refused rather
   * than silently cross-space-compared against the target rows. Read the
   * flag per-call so an operator flip takes effect without a restart.
   */
  private serveProvider(): EmbedderProvider {
    if (!this.primary.isReady()) this.kickWarmup('serve');
    const provider = this.servingProvider();
    if (provider === this.primary && !this.primary.isReady()) {
      // No fallback to fail over to (or none configured): the same 503 the
      // strict guard would give, instead of the provider's bare
      // "not ready" Error surfacing as a 500.
      throw new ServiceUnavailableException(
        `embedder primary '${this.primarySpaceIdValue}' is not ready and no fallback is ` +
          `configured; retry once warmup completes.`,
      );
    }
    const servingSpace = this.spaceIdOf(provider);
    if (
      envFlagNotDisabled(this.configService.get<string>('EMBEDDING_SPACE_STRICT')) &&
      !spacesCompatible(servingSpace, this.primarySpaceIdValue)
    ) {
      const reason = describeSpaceIncompatibility(servingSpace, this.primarySpaceIdValue);
      // 503, not 500: this is transient — the primary provider is warming
      // up (or has failed warmup); the query is refused ONLY because a
      // cross-space compare would be meaningless, not because of a bug.
      throw new ServiceUnavailableException(
        `embedding space strict-guard: refusing to serve a query in '${servingSpace}' ` +
          `against rows in '${this.primarySpaceIdValue}' (${reason}). The primary ` +
          `embedder is not ready; retry once warmup completes.`,
      );
    }
    // Count only actual fallback serves, not requests refused by the guard.
    if (provider !== this.primary) this.noteFallbackServe();
    return provider;
  }

  /**
   * The canonical embedding-space id of a provider: its providerId
   * (`vendor:model:dim`) plus normalization. A provider whose id is not the
   * expected three-part shape (e.g. a test stub) falls back to its raw
   * providerId, which is only ever compatible with a byte-identical id — so
   * the guard never guesses a cross-space compare is safe.
   */
  private spaceIdOf(provider: EmbedderProvider): string {
    return (
      embeddingSpaceIdFromProviderId(provider.providerId, this.normOf(provider)) ??
      provider.providerId
    );
  }

  /**
   * Output normalization of a provider. Both shipped providers emit unit
   * vectors (OpenAI by API contract; bge-m3 via `normalize:true`), so `l2`
   * is the house default. A genuinely non-normalized provider must be a
   * DISTINCT space, so it would override this before shipping.
   */
  private normOf(_provider: EmbedderProvider): EmbeddingNorm {
    return 'l2';
  }

  // Model identity and width come from the declaration, never from env.
  // The four knobs that used to set them are deliberately gone: a width
  // is a property of the model, so an operator "configuring" one could
  // only desynchronise the store from what the model emits. Concurrency
  // and the worker toggle stay — they are genuinely deployment-shaped and
  // cannot make a vector the wrong width.
  private buildOpenAIProvider(opts: { required: true }): OpenAIEmbedderProvider;
  private buildOpenAIProvider(opts: { required: false }): OpenAIEmbedderProvider | null;
  private buildOpenAIProvider(opts: { required: boolean }): OpenAIEmbedderProvider | null {
    // Required when OpenAI is the primary (the canonical configuration
    // error at construction); optional as the bge-m3 fallback.
    const client = opts.required
      ? createOpenAiClientOrThrow(this.configService)
      : createOpenAiClient(this.configService);
    if (!client) return null;
    return new OpenAIEmbedderProvider({
      client,
      space: declaredSpace('openai'),
      concurrency: parseInt(this.configService.get<string>('OPENAI_CONCURRENCY', '8'), 10),
    });
  }

  private buildBgeM3Provider(): BgeM3EmbedderProvider {
    const space = declaredSpace('bge-m3');
    return new BgeM3EmbedderProvider({
      space,
      // The same model over HTTP serves first when a key is configured
      // (bge-m3-remote.ts has the measurements); the local runtime below
      // stays loaded as the fallback. No key ⇒ local only, as before — a
      // self-hosted deployment never phones out unless it is told to.
      remote: this.buildRemoteBgeM3(space.dim),
      concurrency: parseInt(this.configService.get<string>('BGE_M3_CONCURRENCY', '4'), 10),
      // Inference runs in a worker_thread unless BGE_M3_WORKER=0. It
      // shipped opt-in ("tests assume in-thread") while every document
      // said default-on, and production ran the in-thread path for
      // months: on its 2-vCPU host a 1024-dim embed costs hundreds of
      // milliseconds and every ingest embeds a batch, so the main event
      // loop — HTTP, the health probe, the scoped-pool re-signin — stood
      // still for seconds at a time ("scoped signin timed out" in the
      // logs). Tests construct the provider directly and stub the
      // pipeline; nothing in them reads this default.
      useWorker: envFlagNotDisabled(this.configService.get<string>('BGE_M3_WORKER')),
    });
  }

  private buildRemoteBgeM3(dim: number): RemoteBgeM3 | undefined {
    const apiKey = this.configService.get<string>('BGE_M3_REMOTE_API_KEY')?.trim();
    if (!apiKey) return undefined;
    return new RemoteBgeM3({
      url: this.configService.get<string>(
        'BGE_M3_REMOTE_URL',
        'https://openrouter.ai/api/v1/embeddings',
      ),
      model: this.configService.get<string>('BGE_M3_REMOTE_MODEL', 'baai/bge-m3'),
      apiKey,
      dim,
    });
  }

  private cacheKey(providerId: string, text: string): string {
    return createHash('sha256').update(`${providerId}:${text}`).digest('hex');
  }
}
