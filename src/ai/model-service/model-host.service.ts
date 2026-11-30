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
} from '@nestjs/common';
import { MetricsService } from '../../metrics/metrics.service';
import { RequestRejected, type HostedModel } from './hosted-model';
import { PriorityLimiter } from './priority-limiter';
import {
  MODEL_KINDS,
  isModelKind,
  type ModelHostReadiness,
  type ModelKind,
  type ModelPriority,
  type ModelStatus,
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
  /** Last reported usability, for logging transitions once. */
  wasReady: boolean | null;
}

/**
 * The model host's request path: per-model admission (a concurrency cap
 * and a bounded wait queue), a deadline on every call — time spent
 * waiting for a slot counts against it, and a request whose deadline
 * passed while it waited never reaches the model — and the readiness
 * report `/ready` serves.
 *
 * Errors map onto statuses the callers already degrade on: 503 for "not
 * now" (cold, disabled), 429 for a full queue, 504 for a missed deadline,
 * 400 for a malformed body. Messages never carry request content.
 *
 * Self-healing: a model that is enabled but not warm (its worker_thread
 * crashed, or an RPC timeout latched it) is asked to warm up again on
 * every readiness read and every refused call. The service's own failure
 * latch decides whether that actually starts a load — this only makes
 * sure somebody asks, because on the host no request ever reaches a cold
 * model to trigger it.
 */
@Injectable()
export class ModelHostService {
  private readonly logger = new Logger(ModelHostService.name);
  private readonly slots = new Map<ModelKind, Slot>();

  constructor(
    @Inject(HOSTED_MODELS) models: HostedModel[],
    // Provided by ModelHostModule; optional only for unit fixtures.
    private readonly metrics?: MetricsService,
  ) {
    for (const model of models) {
      this.slots.set(model.kind, {
        model,
        limiter: new PriorityLimiter(Math.max(1, model.maxConcurrent), MAX_QUEUED),
        wasReady: null,
      });
    }
  }

  /**
   * Ready = the embedder is warm (or this deploy serves no embeddings).
   * Every model's state is in the body either way, and in
   * brain_model_host_ready{model}.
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
    return { ready: !gate.enabled || gate.ready, role: 'models', models };
  }

  /** A model's status, with the re-warm kick, the metric and a transition log. */
  private observe(slot: Slot): ModelStatus {
    const status = slot.model.status();
    if (status.enabled && !status.ready) slot.model.rewarm?.();
    if (!status.enabled) {
      this.metrics?.modelHostReady.remove({ model: slot.model.kind });
      return status;
    }
    this.metrics?.modelHostReady.set({ model: slot.model.kind }, status.ready ? 1 : 0);
    if (slot.wasReady !== status.ready) {
      if (status.ready) this.logger.log(`${slot.model.kind} (${status.model}) is warm`);
      else if (slot.wasReady === true || status.lastError) {
        this.logger.warn(
          `${slot.model.kind} (${status.model}) is not warm` +
            (status.lastError ? `: ${status.lastError}` : ''),
        );
      }
      slot.wasReady = status.ready;
    }
    return status;
  }

  async serve(kind: string, body: unknown, priority: ModelPriority = 'request'): Promise<unknown> {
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
    const budgetMs = request.budgetMs ?? DEFAULT_BUDGET_MS;
    const deadlineAt = Date.now() + budgetMs;
    const run = slot.limiter.tryRun(priority, () => {
      if (Date.now() >= deadlineAt) throw deadlineError(kind);
      return slot.model.serve(request);
    });
    if (!run) throw new HttpException(`${kind} queue is full`, HttpStatus.TOO_MANY_REQUESTS);
    let result: unknown;
    try {
      result = await withDeadline(run, budgetMs, kind);
    } catch (e) {
      throw this.mapError(kind, e);
    }
    if (result === null) {
      slot.model.rewarm?.();
      throw new ServiceUnavailableException(`${kind} cannot answer now`);
    }
    return result;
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
