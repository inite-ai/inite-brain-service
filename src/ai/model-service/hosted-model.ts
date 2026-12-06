import type { NliLabel } from '../nli-entailment';
import type { ModelKind, ModelStatus } from './model-service.protocol';

/**
 * One model the host serves: whether it is configured and warm, how much
 * concurrency it takes, and how it answers one validated request. The
 * host (model-host.service.ts) owns admission, deadlines and HTTP; these
 * adapters own only "which service method answers this kind".
 *
 * Each wraps the SAME service the api/worker processes would otherwise
 * run in-process, with its own model process, warmup, retry and degrade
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
   * Start a load of the model, or join the one in flight. Settles (never
   * rejects) when that attempt ends; `status().ready` then says whether it
   * worked. The service's own failure latch / backoff decides whether an
   * attempt actually starts.
   */
  load(): Promise<void>;
  /**
   * The model's own failure latch / backoff refuses a load right now, so a
   * `load()` would end without trying (counted as `skipped`, not `failed`).
   */
  loadBlocked(): boolean;
  /**
   * Kill the model's process and drop its references, so the ORT arena
   * (which never shrinks while the session lives) goes back to the OS. A
   * process, not a worker_thread: onnxruntime-node 1.14 cannot be loaded
   * again in a process whose loading thread has ended (model-process.ts). The model is cold afterwards, and only an explicit `load()`
   * brings it back — the service's own readiness re-arm stays quiet.
   */
  unload(): Promise<void>;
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
  load(): Promise<void>;
  loadBlocked(): boolean;
  unload(): Promise<void>;
}
