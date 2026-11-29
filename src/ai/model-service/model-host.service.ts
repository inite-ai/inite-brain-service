import {
  BadRequestException,
  GatewayTimeoutException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Semaphore } from '../../common/semaphore';
import { RequestRejected, type HostedModel } from './hosted-model';
import {
  MODEL_KINDS,
  isModelKind,
  type ModelHostReadiness,
  type ModelKind,
  type ModelStatus,
} from './model-service.protocol';

/** DI token: the models this host serves (built in src/model-host.module.ts). */
export const HOSTED_MODELS = Symbol('HOSTED_MODELS');

/**
 * Requests allowed to WAIT per model beyond the ones running. Past it the
 * host answers 503 at once and the caller degrades — a queue that grows
 * without bound only turns a slow model into a slow model with a memory
 * problem, and every caller has a deadline shorter than that queue.
 */
const MAX_QUEUED = 64;
/** Deadline for a request that carries none (embed: the worker's own RPC budget). */
const DEFAULT_BUDGET_MS = 30_000;

interface Slot {
  model: HostedModel;
  limiter: Semaphore;
}

/**
 * The model host's request path: per-model admission (a concurrency cap
 * and a bounded wait queue), a deadline on every call — time spent
 * waiting for a slot counts against it, and a request whose deadline
 * passed while it waited never reaches the model — and the readiness
 * report `/ready` serves.
 *
 * Errors map onto statuses the callers already degrade on: 503 for "not
 * now" (cold, disabled, queue full), 504 for a missed deadline, 400 for a
 * malformed body. Messages never carry request content.
 */
@Injectable()
export class ModelHostService {
  private readonly logger = new Logger(ModelHostService.name);
  private readonly slots = new Map<ModelKind, Slot>();

  constructor(@Inject(HOSTED_MODELS) models: HostedModel[]) {
    for (const model of models) {
      this.slots.set(model.kind, {
        model,
        limiter: new Semaphore(Math.max(1, model.maxConcurrent)),
      });
    }
  }

  /** Every ENABLED model warm = ready. A model this deploy did not enable does not count. */
  readiness(): ModelHostReadiness {
    const models = {} as Record<ModelKind, ModelStatus>;
    let ready = true;
    for (const kind of MODEL_KINDS) {
      const slot = this.slots.get(kind);
      const status: ModelStatus = slot
        ? {
            ...slot.model.status(),
            inFlight: slot.limiter.inFlight(),
            queued: slot.limiter.pending(),
          }
        : { enabled: false, ready: false, model: '' };
      if (status.enabled && !status.ready) ready = false;
      models[kind] = status;
    }
    return { ready, role: 'models', models };
  }

  async serve(kind: string, body: unknown): Promise<unknown> {
    const slot = isModelKind(kind) ? this.slots.get(kind) : undefined;
    if (!slot) throw new NotFoundException();
    let request: { budgetMs?: number };
    try {
      request = slot.model.parse(body);
    } catch {
      throw new BadRequestException(`malformed ${kind} request`);
    }
    if (!slot.model.status().enabled) {
      throw new ServiceUnavailableException(`${kind} is not enabled on this host`);
    }
    if (
      slot.limiter.inFlight() >= slot.model.maxConcurrent &&
      slot.limiter.pending() >= MAX_QUEUED
    ) {
      throw new ServiceUnavailableException(`${kind} queue is full`);
    }
    const budgetMs = request.budgetMs ?? DEFAULT_BUDGET_MS;
    const deadlineAt = Date.now() + budgetMs;
    let result: unknown;
    try {
      result = await withDeadline(
        slot.limiter.run(() => {
          if (Date.now() >= deadlineAt) throw deadlineError(kind);
          return slot.model.serve(request);
        }),
        budgetMs,
        kind,
      );
    } catch (e) {
      throw this.mapError(kind, e);
    }
    if (result === null) throw new ServiceUnavailableException(`${kind} cannot answer now`);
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
