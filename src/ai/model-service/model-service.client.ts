import {
  Injectable,
  Logger,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { normalizeProcessRole } from '../../common/process-role';
import { WorkerLoopService } from '../../jobs/worker-loop.service';
import { MetricsService } from '../../metrics/metrics.service';
import {
  MODEL_KINDS,
  MODEL_PRIORITY_HEADER,
  modelPath,
  type ModelHostReadiness,
  type ModelKind,
  type ModelPriority,
  type ModelStatus,
} from './model-service.protocol';
import { ModelServiceError } from './model-service.error';

/** How often the host's `/ready` is read while it is not ready / while it is. */
const POLL_UNREADY_MS = 2_000;
const POLL_READY_MS = 10_000;
/** One `/ready` read; the host answers it from memory. */
const PROBE_TIMEOUT_MS = 2_000;
/** Minimum gap between two "model host unreachable" warnings. */
const WARN_THROTTLE_MS = 30_000;
/**
 * Minimum gap between two "degraded: the host's model is loading" warnings
 * per model — about one per cold spell instead of one per call.
 */
const COLD_WARN_THROTTLE_MS = 5 * 60_000;
/** One warm per model per window, however many sessions start in it. */
const WARM_THROTTLE_MS = 30_000;
const WARM_TIMEOUT_MS = 5_000;
/** First wait after a background call met a full queue (429); doubles, capped. */
const BACKPRESSURE_BASE_MS = 100;
const BACKPRESSURE_MAX_MS = 2_000;

function sleep(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const t = setTimeout(resolve, ms);
    t.unref?.();
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        resolve();
      },
      { once: true },
    );
  });
}

/**
 * The api/worker side of the model host (PROCESS_ROLE=models).
 *
 * Why a separate process. On 2026-11-29 the api/worker split made two
 * processes each load every local ONNX model (BGE-M3, NLI, NER, the
 * cross-encoder), each in its own runtime with its own ORT session:
 * the worker crash-looped on its memory limit while warming models it
 * mostly never called, and the deploy failed. With MODEL_SERVICE_URL set
 * the models load ONCE per host, in the model host, and this process
 * loads none — there is no local fallback copy, because a fallback copy
 * is exactly the memory the split exists to give back.
 *
 * What this class owns: the host's readiness, polled from `/ready` (fast
 * while the host is warming, slow once it is ready) so each caller can
 * ask "is model X usable right now" synchronously and degrade exactly as
 * it does today when its local model is cold; and one `post()` with a
 * per-call deadline. A failed call marks the host unreachable at once,
 * so the next caller degrades without waiting for the next poll.
 *
 * Priority: an api process's calls are `request` (someone is waiting),
 * a worker's are `background`. The host serves request calls first and
 * caps background ones to a share of each model's slots; a background call
 * that meets a full queue (429) waits and retries inside its own deadline
 * rather than failing a job, a request call degrades at once.
 *
 * Inert unless MODEL_SERVICE_URL is set — and always inert on the model
 * host itself (validateEnv refuses that combination; this is the second
 * fence).
 */
@Injectable()
export class ModelServiceClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ModelServiceClient.name);
  private readonly baseUrl: string | null;
  /** `authorization` for the model routes (MODEL_SERVICE_TOKEN), when set. */
  private readonly auth: Record<string, string>;
  private fetchImpl: typeof fetch = (input, init) => fetch(input, init);
  private last: ModelHostReadiness | null = null;
  private lastError: string | undefined;
  private lastWarnAt = 0;
  private readonly coldWarnedAt = new Map<ModelKind, number>();
  private readonly warmedAt = new Map<ModelKind, number>();
  private pollTimer: NodeJS.Timeout | null = null;
  private stopped = false;
  /** request (api, all) or background (worker), from PROCESS_ROLE. */
  readonly priority: ModelPriority;

  constructor(
    config: ConfigService,
    @Optional() private readonly workerLoop?: WorkerLoopService,
    @Optional() private readonly metrics?: MetricsService,
  ) {
    const url = config.get<string>('MODEL_SERVICE_URL')?.trim();
    const role = normalizeProcessRole(config.get<string>('PROCESS_ROLE'));
    this.baseUrl = url && role !== 'models' ? url.replace(/\/+$/, '') : null;
    this.priority = role === 'worker' ? 'background' : 'request';
    const token = config.get<string>('MODEL_SERVICE_TOKEN')?.trim();
    this.auth = token ? { authorization: `Bearer ${token}` } : {};
  }

  /** Test seam: replace the HTTP transport. */
  setFetchForTesting(f: typeof fetch): void {
    this.fetchImpl = f;
  }

  /** The host's base URL, or null when this process loads its own models. */
  get url(): string | null {
    return this.baseUrl;
  }

  /** True when this process calls the model host instead of loading models. */
  get enabled(): boolean {
    return this.baseUrl !== null;
  }

  onModuleInit(): void {
    if (!this.baseUrl) return;
    this.logger.log(`Models served by ${this.baseUrl}; no local model loads in this process`);
    void this.pollOnce();
  }

  onModuleDestroy(): void {
    this.stopped = true;
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = null;
  }

  /**
   * Hold the job loop's claims until `isOpen()` — the embedder registers
   * here so a worker does not take jobs it would fail (or answer from a
   * cold model) while the host is still warming. A no-op in a process
   * without the job loop (the host itself, unit fixtures).
   */
  gateJobClaims(name: string, isOpen: () => boolean): void {
    this.workerLoop?.registerClaimGate(name, isOpen);
  }

  /** The host's last report for `kind`; null while unreachable or never read. */
  status(kind: ModelKind): ModelStatus | null {
    return this.last?.models[kind] ?? null;
  }

  /** `kind` is enabled and warm on a reachable host. */
  ready(kind: ModelKind): boolean {
    const s = this.status(kind);
    return !!s && s.enabled && s.ready;
  }

  /**
   * `kind` can be called now: enabled on a reachable host and warm or
   * COLD — the host unloads idle models and a call starts the load
   * (background calls wait for it, request calls degrade while it runs).
   * Only a latched load failure (`failed`) makes it unavailable. Every
   * caller gates on this, not on ready(): gating on warm would never send
   * the call that warms an unloaded model, and the worker's claim gate
   * would stay shut for good.
   */
  available(kind: ModelKind): boolean {
    const s = this.status(kind);
    if (!s?.enabled) return false;
    // The host's own readiness predicate: warm, or cold AFTER a first
    // successful load. Cold before it is the host still booting — a 503
    // `/ready` — and must not open the worker's claim gate. A host without
    // lifecycle fields (an older image) reports only `ready`.
    if (s.state === undefined || s.loadedOnce === undefined) return s.ready;
    return s.state === 'warm' || (s.state === 'cold' && s.loadedOnce);
  }

  /**
   * Whether a caller should log the failure `e` of a `kind` call. A 503
   * from the host — the model is cold and loading, the call degraded — is
   * expected after every idle spell, so it is logged once per
   * COLD_WARN_THROTTLE_MS per model; every other failure is logged.
   */
  shouldWarn(kind: ModelKind, e: unknown): boolean {
    if (!(e instanceof ModelServiceError) || e.status !== 503) return true;
    const now = Date.now();
    const last = this.coldWarnedAt.get(kind);
    if (last !== undefined && now - last < COLD_WARN_THROTTLE_MS) return false;
    this.coldWarnedAt.set(kind, now);
    return true;
  }

  /**
   * Ask the host to load the idle-unloaded models among `kinds` now, so a
   * request that is about to come finds them warm. Fire-and-forget: a
   * failure only means the first call warms the model the usual way.
   * Throttled per model so a burst of sessions sends one warm.
   */
  warm(kinds: readonly ModelKind[]): void {
    if (!this.baseUrl) return;
    const now = Date.now();
    for (const kind of kinds) {
      const s = this.status(kind);
      if (!s?.enabled || s.state === 'warm' || s.loading) continue;
      if (now - (this.warmedAt.get(kind) ?? 0) < WARM_THROTTLE_MS) continue;
      this.warmedAt.set(kind, now);
      this.post(`${modelPath(kind)}/warm`, {}, WARM_TIMEOUT_MS).catch(() => undefined);
    }
  }

  /** Why the host is not usable, for the health surfaces. */
  unavailableReason(): string | undefined {
    return this.last ? undefined : (this.lastError ?? 'model host not reached yet');
  }

  /**
   * Read `/ready` now. Resolves with the report (a 503 body is still a
   * report: some models may be warm); rejects only when the host could
   * not be reached or answered something that is not a report.
   */
  async refresh(): Promise<ModelHostReadiness> {
    if (!this.baseUrl) throw new ModelServiceError('MODEL_SERVICE_URL is not set');
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/ready`, {
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      });
      const body = (await res.json().catch(() => null)) as ModelHostReadiness | null;
      if (!body || body.role !== 'models' || typeof body.models !== 'object') {
        throw new ModelServiceError(`model host /ready answered ${res.status} without a report`);
      }
      this.last = body;
      this.lastError = undefined;
      this.publish();
      return body;
    } catch (e) {
      this.markUnreachable(e);
      throw e;
    }
  }

  /**
   * POST `body` to `path` and return the parsed answer. `timeoutMs` is the
   * caller's whole budget for the call; a non-2xx answer, a network error
   * and a timeout all reject (each caller maps that onto its own degrade
   * contract). Network-level failures mark the host unreachable; an HTTP
   * error status does not — the host answered.
   */
  async post<T>(path: string, body: unknown, timeoutMs: number): Promise<T> {
    if (!this.baseUrl) throw new ModelServiceError('MODEL_SERVICE_URL is not set');
    const res = await this.send(`${this.baseUrl}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(Math.max(1, timeoutMs)),
    });
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).slice(0, 200);
      throw new ModelServiceError(
        `model host ${path} answered ${res.status}: ${detail}`,
        res.status,
      );
    }
    return (await res.json()) as T;
  }

  /**
   * The HTTP transport for a caller with its own request shape (the
   * coalescing embed client): the same send path as post() — token,
   * priority, backpressure and the unreachable bookkeeping.
   */
  transport(): typeof fetch {
    return ((input: Parameters<typeof fetch>[0], init?: RequestInit) =>
      this.send(input, init ?? {})) as typeof fetch;
  }

  /**
   * One call to the host. A background call that meets a full queue (429)
   * waits — 100 ms doubling to 2 s — and tries again until its own signal
   * gives up; then the 429 is the answer. A request call gets the 429 at
   * once and degrades.
   */
  private async send(input: Parameters<typeof fetch>[0], init: RequestInit): Promise<Response> {
    const headers = {
      ...(init.headers as Record<string, string> | undefined),
      ...this.auth,
      [MODEL_PRIORITY_HEADER]: this.priority,
    };
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await this.fetchImpl(input, { ...init, headers });
      } catch (e) {
        // A timeout is the host being slow, not gone; anything else is gone.
        if ((e as Error).name !== 'TimeoutError') this.markUnreachable(e);
        throw e;
      }
      this.noteRefusal(res.status);
      if (res.status !== 429 || this.priority !== 'background' || init.signal?.aborted) {
        return res;
      }
      await res.text().catch(() => '');
      await sleep(Math.min(BACKPRESSURE_BASE_MS * 2 ** attempt, BACKPRESSURE_MAX_MS), init.signal);
      if (init.signal?.aborted) return res;
    }
  }

  /**
   * 401/403: the host does not accept this process's MODEL_SERVICE_TOKEN.
   * Every model call would fail the same way, so the host counts as
   * unusable — readiness drops and callers degrade — instead of looking
   * ready on `/ready` (which takes no token) while every call fails.
   */
  private noteRefusal(status: number): void {
    if (status !== 401 && status !== 403) return;
    this.markUnreachable(new Error(`refused this process's MODEL_SERVICE_TOKEN (${status})`));
  }

  /** brain_model_host_ready{model}: what this process can use right now. */
  private publish(): void {
    if (!this.metrics || !this.baseUrl) return;
    for (const kind of MODEL_KINDS) {
      const st = this.status(kind);
      // A model the deploy did not enable is not a failure: no series.
      if (st && !st.enabled) this.metrics.modelHostReady.remove({ model: kind });
      else this.metrics.modelHostReady.set({ model: kind }, this.available(kind) ? 1 : 0);
    }
  }

  private markUnreachable(e: unknown): void {
    this.last = null;
    this.publish();
    this.lastError = `model host unreachable: ${(e as Error).message}`;
    const now = Date.now();
    if (now - this.lastWarnAt >= WARN_THROTTLE_MS) {
      this.lastWarnAt = now;
      this.logger.warn(`${this.lastError}; callers degrade until it answers`);
    }
    this.scheduleSoon();
  }

  /** Re-read soon after a failure instead of waiting out a slow poll. */
  private scheduleSoon(): void {
    if (this.stopped || !this.baseUrl) return;
    // Null it as well as clear it: schedule() arms nothing while a timer
    // is recorded, and a cleared-but-recorded timer would end the poll for
    // the life of the process.
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = null;
    this.schedule(POLL_UNREADY_MS);
  }

  private async pollOnce(): Promise<void> {
    this.pollTimer = null;
    if (this.stopped) return;
    const wasReady = this.last?.ready === true;
    try {
      const report = await this.refresh();
      if (report.ready !== wasReady) {
        this.logger.log(`model host ${report.ready ? 'ready' : 'not ready (warming)'}`);
      }
      this.schedule(report.ready ? POLL_READY_MS : POLL_UNREADY_MS);
    } catch {
      // markUnreachable already re-armed the poll.
    }
  }

  private schedule(ms: number): void {
    if (this.stopped || this.pollTimer) return;
    this.pollTimer = setTimeout(() => void this.pollOnce(), ms);
    // A pending poll must never keep the process (or a jest worker) alive.
    this.pollTimer.unref?.();
  }
}
