import {
  BadRequestException,
  GatewayTimeoutException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { MetricsService } from '../../metrics/metrics.service';
import { RequestRejected, type HostedModel } from './hosted-model';
import { ModelLifecycle, type LifecycleEvents, type StateChange } from './model-lifecycle';
import { PriorityLimiter } from './priority-limiter';
import { MODEL_IDLE_UNLOAD, type ModelIdleUnloadMs } from './model-idle-unload';
import {
  MAX_COLD_WAIT_MS,
  MODEL_KINDS,
  MODEL_STATES,
  isModelKind,
  type ModelHostReadiness,
  type ModelKind,
  type ModelPriority,
  type ModelState,
  type ModelStatus,
  type ProbeStandby,
} from './model-service.protocol';

/** DI token: the models this host serves (built in src/model-host.module.ts). */
export const HOSTED_MODELS = Symbol('HOSTED_MODELS');

/**
 * Requests allowed to WAIT per model and priority beyond the ones
 * running. Past it the host answers 429 at once: a request caller
 * degrades, a background caller backs off and retries inside its own
 * deadline (model-service.client.ts). A queue that grows without bound
 * only turns a slow model into a slow model with a memory problem.
 */
const MAX_QUEUED = 64;
/**
 * The model the host's /ready gates on. Vectors are the one thing reads
 * and writes cannot do without; NLI, NER and the reranker each have a
 * degrade path, so their load failures are reported (detail, metric,
 * log) rather than failing every deploy — a gated Hub repo or a corrupt
 * cache entry used to degrade, not roll back a release.
 */
const GATING_MODEL: ModelKind = 'embed';
/** Deadline for a request that carries none (embed: the worker's own RPC budget). */
const DEFAULT_BUDGET_MS = 30_000;

interface Slot {
  model: HostedModel;
  limiter: PriorityLimiter;
  life: ModelLifecycle;
  /** Calls waiting for this model to load (bounded like the slot queue). */
  coldWaiters: number;
}

/** One call's admission inputs, as the controller hands them over. */
export interface ServeOptions {
  priority?: ModelPriority;
  /** `x-model-cold-wait-ms`, when the caller sent one. */
  coldWaitMs?: number;
  /** `x-model-probe: 1`: not a use — no idle-clock push, no load (protocol). */
  probe?: boolean;
}

/**
 * The model host's request path: per-model admission (a concurrency cap
 * and a bounded wait queue), a deadline on every call — time spent
 * waiting for a slot counts against it, and a request whose deadline
 * passed while it waited never reaches the model — the per-model
 * load / idle-unload lifecycle (model-lifecycle.ts), and the readiness
 * report `/ready` serves.
 *
 * Errors map onto statuses the callers already degrade on: 503 for "not
 * now" (cold, loading, failed, disabled), 429 for a full queue, 504 for
 * a missed deadline, 400 for a malformed body. Messages never carry
 * request content.
 *
 * Load on demand. Every enabled model loads once at boot — the embedder's
 * boot load is what the deploy gate waits for — and then unloads after
 * MODEL_IDLE_UNLOAD_MS_<KIND> without a call. A call on a cold model
 * starts the load (one load, shared by every caller) and then:
 *   - waits for it up to its cold wait — a `background` call by default
 *     within its whole budget, a `request` call not at all unless it
 *     asked (`x-model-cold-wait-ms`; the embed client asks ~2 s for a
 *     query vector, longer for a write);
 *   - past that answers 503, and the caller degrades exactly as it does
 *     for a model that is not there (fusion order, [], undefined,
 *     lexical-only search) while the load carries on.
 *
 * Self-healing: a FAILED model (its last load attempt did not end warm)
 * is retried from readiness reads and calls, at most every 30 s; its own
 * failure latch decides whether that actually loads anything. A cold
 * model is not reloaded by a readiness read — that is what unloading it
 * was for — only by a call.
 */
@Injectable()
export class ModelHostService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(ModelHostService.name);
  private readonly slots = new Map<ModelKind, Slot>();

  constructor(
    @Inject(HOSTED_MODELS) models: HostedModel[],
    // Both provided by ModelHostModule; optional only for unit fixtures
    // (no idle times there = never unload).
    private readonly metrics?: MetricsService,
    @Inject(MODEL_IDLE_UNLOAD) idle?: ModelIdleUnloadMs,
  ) {
    const events = this.lifecycleEvents();
    for (const model of models) {
      const limiter = new PriorityLimiter(Math.max(1, model.maxConcurrent), MAX_QUEUED);
      const life = new ModelLifecycle(
        model,
        {
          idleUnloadMs: idle?.[model.kind] ?? 0,
          busy: () => limiter.inFlight() > 0 || limiter.pending() > 0,
        },
        events,
      );
      this.slots.set(model.kind, { model, limiter, life, coldWaiters: 0 });
    }
  }

  /**
   * Boot warmup of every enabled model, through the lifecycle so it is the
   * same shared load a call would join. The embedder's is the one that
   * matters: /ready stays 503 until it has loaded once, so a deploy only
   * goes green on a host that has proved it can load its embedder.
   */
  onApplicationBootstrap(): void {
    for (const slot of this.slots.values()) {
      if (slot.model.status().enabled) void slot.life.load();
    }
  }

  onModuleDestroy(): void {
    for (const slot of this.slots.values()) slot.life.stop();
  }

  /**
   * Ready = the embedder can serve (or this deploy serves no embeddings):
   * warm, or cold after it has loaded once since boot — an idle-unloaded
   * embedder loads on the next call, so it must not take the host out of
   * the deploy gate or close the worker's claim gate. Before its first
   * successful load, and while a load failure is latched, the host is
   * not ready. Every model's state is in the body either way.
   */
  readiness(): ModelHostReadiness {
    const models = {} as Record<ModelKind, ModelStatus>;
    for (const kind of MODEL_KINDS) {
      const slot = this.slots.get(kind);
      models[kind] = slot
        ? {
            ...this.observe(slot),
            inFlight: slot.limiter.inFlight(),
            queued: slot.limiter.pending(),
          }
        : { enabled: false, ready: false, model: '' };
    }
    const gate = models[GATING_MODEL];
    const servable = gate.state === 'warm' || (gate.state === 'cold' && gate.loadedOnce === true);
    return { ready: !gate.enabled || servable, role: 'models', models };
  }

  /** A model's status with its lifecycle state, metrics and the failed-retry kick. */
  private observe(slot: Slot): ModelStatus {
    const status = slot.model.status();
    const kind = slot.model.kind;
    if (!status.enabled) {
      this.metrics?.modelHostReady.remove({ model: kind });
      for (const state of MODEL_STATES)
        this.metrics?.modelHost.state.remove({ model: kind, state });
      return status;
    }
    const state = slot.life.state(status);
    if (state === 'failed') slot.life.retryIfFailed();
    // Usable = warm or cold-loadable; an idle-unloaded model is not an outage.
    this.metrics?.modelHostReady.set({ model: kind }, state === 'failed' ? 0 : 1);
    for (const s of MODEL_STATES) {
      this.metrics?.modelHost.state.set({ model: kind, state: s }, s === state ? 1 : 0);
    }
    return {
      ...status,
      state,
      loading: slot.life.isLoading,
      loadedOnce: slot.life.hasLoaded,
      idleUnloadMs: slot.life.idleUnloadMs,
    };
  }

  /**
   * Start loading `kind` if it is idle-unloaded, without serving a call:
   * a caller that knows a request is coming (an agent's session just
   * started) warms the model so the first query does not degrade while it
   * loads. Counts as use (pushes back the idle clock). Returns the state.
   */
  warm(kind: string): ModelStatus {
    const slot = isModelKind(kind) ? this.slots.get(kind) : undefined;
    if (!slot) throw new NotFoundException();
    const status = this.observe(slot);
    if (!status.enabled) return status;
    slot.life.touch();
    if (status.state !== 'warm' && !slot.life.isLoading) void slot.life.load();
    return status;
  }

  async serve(kind: string, body: unknown, opts: ServeOptions = {}): Promise<unknown> {
    const slot = isModelKind(kind) ? this.slots.get(kind) : undefined;
    if (!slot) throw new NotFoundException();
    let request: { budgetMs?: number };
    try {
      request = slot.model.parse(body);
    } catch {
      throw new BadRequestException(`malformed ${kind} request`);
    }
    const status = this.observe(slot);
    if (!status.enabled) {
      throw new ServiceUnavailableException(`${kind} is not enabled on this host`);
    }
    const priority = opts.priority ?? 'request';
    const asked = coldWaitFor(priority, request.budgetMs, opts.coldWaitMs);
    // No budget in the body (embed): the ordinary deadline starts after
    // the cold wait the caller asked for. A budgeted call waits inside it.
    const budgetMs = request.budgetMs ?? DEFAULT_BUDGET_MS + asked;
    const coldWait = Math.min(asked, budgetMs);
    const deadlineAt = Date.now() + budgetMs;
    if (opts.probe && status.state !== 'warm') return probeAnswer(kind, status);
    if (!opts.probe) slot.life.touch();
    if (status.state !== 'warm' && !(await this.waitForLoad(slot, status.state, coldWait))) {
      throw new ServiceUnavailableException(
        `${kind} is ${slot.life.isLoading ? 'loading' : (status.state ?? 'cold')}; not served now`,
      );
    }
    const run = slot.limiter.tryRun(priority, () => {
      if (Date.now() >= deadlineAt) throw deadlineError(kind);
      return slot.model.serve(request);
    });
    if (!run) throw new HttpException(`${kind} queue is full`, HttpStatus.TOO_MANY_REQUESTS);
    let result: unknown;
    try {
      result = await withDeadline(run, Math.max(1, deadlineAt - Date.now()), kind);
    } catch (e) {
      throw this.mapError(kind, e);
    } finally {
      if (!opts.probe) slot.life.touch();
    }
    if (result === null) {
      // The model went cold under the call (a crashed thread): load it again.
      void slot.life.load();
      throw new ServiceUnavailableException(`${kind} cannot answer now`);
    }
    return result;
  }

  /**
   * Wait for a cold model's load, with the waiters bounded like the slot
   * queue: past MAX_QUEUED a call answers 429 at once (a background caller
   * backs off and retries, a request caller degrades) instead of a load
   * collecting an unbounded crowd.
   */
  private async waitForLoad(
    slot: Slot,
    state: ModelState | undefined,
    waitMs: number,
  ): Promise<boolean> {
    if (waitMs > 0 && slot.coldWaiters >= MAX_QUEUED) {
      void slot.life.load();
      throw new HttpException(
        `${slot.model.kind} is loading and its wait queue is full`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    slot.coldWaiters++;
    try {
      return await warmWithin(slot, state, waitMs);
    } finally {
      slot.coldWaiters--;
    }
  }

  private lifecycleEvents(): LifecycleEvents {
    return {
      transition: (change) => this.logTransition(change),
      loaded: (kind, elapsedMs, result) => {
        this.metrics?.modelHost.loads.inc({ model: kind, result });
        if (result === 'warm') {
          this.metrics?.modelHost.coldStart.observe({ model: kind }, elapsedMs / 1000);
        }
      },
      unloaded: (kind, idleMs) => {
        this.metrics?.modelHost.unloads.inc({ model: kind });
        this.logger.log(`${kind} unloaded after ${Math.round(idleMs / 1000)}s without a call`);
      },
    };
  }

  /** One log line per state change; ids and model names only. */
  private logTransition({ kind, from, to, status }: StateChange): void {
    const name = `${kind} (${status.model})`;
    if (to === 'warm') {
      this.logger.log(`${name} is warm${from ? ` (was ${from})` : ''}`);
    } else if (to === 'failed') {
      this.logger.warn(`${name} failed to load${status.lastError ? `: ${status.lastError}` : ''}`);
    } else if (from !== null) {
      this.logger.log(`${name} is cold (was ${from}); it loads on the next call`);
    }
  }

  private mapError(kind: string, e: unknown): Error {
    if (e instanceof RequestRejected) return new BadRequestException(e.message);
    // The deadline (504), and a space-guard refusal from the embedder (503:
    // "not now", like a cold model), already carry their status.
    if (e instanceof GatewayTimeoutException || e instanceof ServiceUnavailableException) return e;
    this.logger.warn(`${kind} failed: ${(e as Error).message}`);
    return new InternalServerErrorException(`${kind} failed`);
  }
}

/**
 * A probe of a model that is not warm: idle-unloaded after a successful
 * load is "available" (standby) — loading it for a probe would defeat the
 * unload; anything else (never loaded, failed) is the probe's failure.
 */
function probeAnswer(kind: string, status: ModelStatus): ProbeStandby {
  if (status.state === 'cold' && status.loadedOnce) return { standby: true };
  throw new ServiceUnavailableException(`${kind} is ${status.state ?? 'cold'}; probe not served`);
}

/**
 * Wait up to `ms` for a model that is not warm. A cold one starts (or
 * joins) its load; a failed one only joins a retry already running —
 * calls do not re-arm a failed load faster than its retry gap.
 */
async function warmWithin(slot: Slot, state: ModelState | undefined, ms: number): Promise<boolean> {
  if (state === 'failed' && !slot.life.isLoading) return false;
  return slot.life.waitWarm(ms);
}

/**
 * How long a call on a cold model waits for the load: what it asked for
 * (capped), else its whole budget when it is background work and nothing
 * when someone is waiting on the answer — a request degrades instead.
 */
function coldWaitFor(
  priority: ModelPriority,
  budgetMs: number | undefined,
  asked: number | undefined,
): number {
  if (asked !== undefined) return Math.min(Math.max(0, asked), MAX_COLD_WAIT_MS);
  if (priority === 'request') return 0;
  return budgetMs ?? DEFAULT_BUDGET_MS;
}

/**
 * Bound a call's wall-clock. Promise.race attaches a handler to `p`
 * immediately, so a rejection that lands after the deadline is handled.
 */
function withDeadline<T>(p: Promise<T>, ms: number, kind: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(deadlineError(kind)), ms);
  });
  return Promise.race([p, deadline]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function deadlineError(kind: string): GatewayTimeoutException {
  return new GatewayTimeoutException(`${kind} deadline`);
}
