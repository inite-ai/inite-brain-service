import type { HostedModel } from './hosted-model';
import type { ModelKind, ModelState, ModelStatus } from './model-service.protocol';

/**
 * Minimum gap between two host-driven retries of a FAILED model. The
 * model's own latch / backoff still decides whether a retry loads
 * anything; this only keeps a `/ready` poll every 2 s from counting a
 * "load attempt" each time it finds the model failed.
 */
const FAILED_RETRY_MS = 30_000;

export type LoadResult = 'warm' | 'failed' | 'skipped';

/** One state change of one model. */
export interface StateChange {
  kind: ModelKind;
  from: ModelState | null;
  to: ModelState;
  status: ModelStatus;
}

/** What the host does with a model's lifecycle events (metrics, logs). */
export interface LifecycleEvents {
  transition(change: StateChange): void;
  /** `skipped`: the model's own latch refused the attempt; nothing loaded. */
  loaded(kind: ModelKind, elapsedMs: number, result: LoadResult): void;
  unloaded(kind: ModelKind, idleMs: number): void;
}

export interface LifecycleOptions {
  /** No calls for this long ⇒ unload; 0 = never. */
  idleUnloadMs: number;
  /** A call is running or waiting for a slot (the model's limiter). */
  busy: () => boolean;
}

/**
 * One hosted model's load / idle-unload lifecycle on the model host.
 *
 * Why. The first rollout measured the host warm at 3.77 GiB of its 4g
 * limit (memory.peak AT the limit) while traffic was mostly idle: four
 * ORT sessions resident around the clock for a few calls an hour. ORT
 * arenas never shrink while a session lives, so the only way to give the
 * memory back is to end the model's worker_thread — which is what
 * `unload()` asks the service to do after `idleUnloadMs` without a call.
 *
 * States (model-service.protocol.ts ModelState): `warm`, `cold` (not
 * loaded, loadable — a call starts the load), `failed` (the last load
 * attempt ended not warm; latched until one succeeds). Every load goes
 * through `load()`, which shares ONE in-flight attempt among all callers:
 * a burst of calls on a cold model is one load, not a storm of them.
 *
 * The idle clock starts when a load succeeds and is pushed back by every
 * call (start and end). The timer re-arms itself for the remaining idle
 * time instead of being reset per call, so a busy model costs no timer
 * churn; a model with a call running or queued is never unloaded.
 */
export class ModelLifecycle {
  private loading: Promise<boolean> | null = null;
  private unloading: Promise<void> | null = null;
  private failed = false;
  private loadedOnce = false;
  private lastUsedAt = Date.now();
  private lastRetryAt = 0;
  private idleTimer: NodeJS.Timeout | null = null;
  private lastState: ModelState | null = null;
  private stopped = false;

  constructor(
    private readonly model: HostedModel,
    private readonly opts: LifecycleOptions,
    private readonly events: LifecycleEvents,
  ) {}

  get idleUnloadMs(): number {
    return this.opts.idleUnloadMs;
  }

  /** Loaded successfully at least once since boot (the deploy gate's proof). */
  get hasLoaded(): boolean {
    return this.loadedOnce;
  }

  get isLoading(): boolean {
    return this.loading !== null;
  }

  /**
   * The state behind `status`, with the transition bookkeeping: a warm
   * model the host did not load itself (a service-side retry timer) still
   * counts as loaded and starts its idle clock.
   */
  state(status: ModelStatus): ModelState {
    let state: ModelState;
    if (status.ready) {
      state = 'warm';
      if (!this.loadedOnce || this.failed) this.lastUsedAt = Date.now();
      this.loadedOnce = true;
      this.failed = false;
      this.armIdle(this.opts.idleUnloadMs);
    } else {
      state = this.failed ? 'failed' : 'cold';
    }
    if (state !== this.lastState) {
      this.events.transition({ kind: this.model.kind, from: this.lastState, to: state, status });
      this.lastState = state;
    }
    return state;
  }

  /** A call arrived or finished: the idle clock starts again. */
  touch(): void {
    this.lastUsedAt = Date.now();
  }

  /**
   * Load the model, or join the load in flight. Resolves true when it is
   * warm afterwards; never rejects.
   */
  load(): Promise<boolean> {
    if (this.stopped) return Promise.resolve(this.model.status().ready);
    if (this.loading) return this.loading;
    if (this.model.status().ready && !this.unloading) return Promise.resolve(true);
    const started = Date.now();
    const blocked = this.model.loadBlocked();
    this.loading = (async () => {
      // An unload in progress finishes first: its terminate() would
      // otherwise land on the thread this load just started.
      if (this.unloading) await this.unloading;
      await this.model.load();
      return this.model.status().ready;
    })()
      .catch(() => false)
      .then((warm) => {
        const result = warm ? 'warm' : blocked ? 'skipped' : 'failed';
        this.events.loaded(this.model.kind, Date.now() - started, result);
        if (warm) {
          this.failed = false;
          this.loadedOnce = true;
          this.lastUsedAt = Date.now();
          this.armIdle(this.opts.idleUnloadMs);
        } else {
          this.failed = true;
          // The retry gap runs from this failure, whoever started the load.
          this.lastRetryAt = Date.now();
        }
        // Record the transition now rather than on the next read.
        this.state(this.model.status());
        return warm;
      })
      .finally(() => {
        this.loading = null;
      });
    return this.loading;
  }

  /**
   * Start (or join) a load and wait up to `ms` for it. False when the model
   * is not warm by then — the load keeps going for whoever calls next.
   */
  async waitWarm(ms: number): Promise<boolean> {
    const load = this.load();
    if (ms <= 0) return false;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), ms);
      timer.unref?.();
    });
    try {
      return await Promise.race([load, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Self-healing for a failed model: a retry at most every FAILED_RETRY_MS. */
  retryIfFailed(): void {
    if (!this.failed || this.loading || this.stopped) return;
    const now = Date.now();
    if (now - this.lastRetryAt < FAILED_RETRY_MS) return;
    this.lastRetryAt = now;
    void this.load();
  }

  stop(): void {
    this.stopped = true;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  private armIdle(delayMs: number): void {
    if (this.opts.idleUnloadMs <= 0 || this.idleTimer || this.stopped) return;
    this.idleTimer = setTimeout(() => this.idleCheck(), Math.max(1, delayMs));
    // An idle timer must never keep the process (or a jest worker) alive.
    this.idleTimer.unref?.();
  }

  private idleCheck(): void {
    this.idleTimer = null;
    if (this.stopped || !this.model.status().ready) return;
    const idleMs = this.opts.idleUnloadMs;
    if (this.loading || this.unloading || this.opts.busy()) {
      this.armIdle(idleMs);
      return;
    }
    const remaining = this.lastUsedAt + idleMs - Date.now();
    if (remaining > 0) {
      this.armIdle(remaining);
      return;
    }
    const idleFor = Date.now() - this.lastUsedAt;
    this.unloading = this.model
      .unload()
      .catch(() => undefined)
      .then(() => {
        // An in-thread runtime may have nothing to give back; only a model
        // that actually went cold counts as unloaded.
        if (!this.model.status().ready) this.events.unloaded(this.model.kind, idleFor);
        else this.armIdle(idleMs);
      })
      .finally(() => {
        this.unloading = null;
        this.state(this.model.status());
      });
  }
}
