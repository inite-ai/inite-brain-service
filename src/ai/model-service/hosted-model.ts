import type { NliLabel } from '../../admin/nli-entailment';
import type { ModelKind, ModelStatus } from './model-service.protocol';

/**
 * One model the host serves: whether it is configured and warm, how much
 * concurrency it takes, and how it answers one validated request. The
 * host (model-host.service.ts) owns admission, deadlines and HTTP; these
 * adapters own only "which service method answers this kind".
 *
 * Each wraps the SAME service the api/worker processes would otherwise
 * run in-process, with its own worker_thread, warmup, retry and degrade
 * logic unchanged — the host is that code in one process, not a copy.
 */
export interface HostedModel {
  readonly kind: ModelKind;
  /** Concurrent requests the model runs before the rest wait. */
  readonly maxConcurrent: number;
  status(): ModelStatus;
  /** Parse `body`; throws a `RequestRejected` when it is not a request. */
  parse(body: unknown): object & { budgetMs?: number };
  /** Answer one parsed request; `null` means "cannot answer now" (503). */
  serve(request: unknown): Promise<unknown>;
  /**
   * Ask the service to load the model again (fire-and-forget). Its own
   * failure latch / backoff decides whether a load actually starts.
   */
  rewarm?(): void;
}

/** A body that is not a request for this model (400). */
export class RequestRejected extends Error {}

/** A HostedModel `parse` from a zod schema: anything it rejects is a 400. */
export function parseWith<T>(schema: { safeParse(v: unknown): { success: boolean; data?: T } }) {
  return (body: unknown): T => {
    const r = schema.safeParse(body);
    if (!r.success) throw new RequestRejected('malformed request');
    return r.data as T;
  };
}

/** The NLI surface the host needs; IntentClassifierService provides it. */
export interface NliRuntime {
  isReady(): boolean;
  stats(): { enabled: boolean; model: string };
  warmupStatus(): { lastError?: string };
  zeroShot(
    text: string,
    labels: string[],
    hypothesisTemplate: string,
  ): Promise<{ labels: string[]; scores: number[] }>;
  nli(premise: string, hypotheses: string[]): Promise<Array<NliLabel | undefined>>;
  ensureWarm(): void;
}
