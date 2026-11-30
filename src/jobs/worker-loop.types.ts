import type { JobType } from './job-run.service';

/** Execution context handed to a registered job handler. */
export interface JobContext {
  runId: string;
  jobType: JobType;
  companyId: string;
  payload: Record<string, unknown> | null;
  attempts: number;
  /**
   * Aborts on: (a) handler exceeded leaseUntil and lost the claim;
   * (b) operator flipped cancelRequested via /admin/jobs/:id/cancel;
   * (c) pod shutdown. Handlers MUST pass this into long-running
   * primitives (fetch / OpenAI client / Surreal queries) so cancel
   * actually terminates the work instead of just flagging the row.
   */
  abortSignal: AbortSignal;
  /** For structured logs: pod identity that won the claim. */
  workerId: string;
}

export type JobHandler = (ctx: JobContext) => Promise<Record<string, unknown> | void>;

export interface RegisteredHandler {
  jobType: JobType;
  handler: JobHandler;
  /** Per-claim lease TTL — should be longer than typical handler runtime. */
  ttlSeconds: number;
  /** Max attempts before terminal-fail. */
  maxAttempts: number;
  /**
   * Route to JobWorkerPool instead of running in-thread. Required
   * companion: workerModule pointing at a CommonJS module that
   * exports `run(input): Promise<output>`.
   */
  cpuBound?: boolean;
  workerModule?: string | undefined;
}

/** Leader/lifecycle control surface the poller reads on each cycle. */
export interface PollControl {
  /** Cached leadership — refreshed by the renew tick and by confirmLeader(). */
  isLeader: () => boolean;
  /** Point-read the lease before taking a claim; false means end the loop. */
  confirmLeader: () => Promise<boolean>;
  /** Fencing epoch of the worker_loop lease, stamped on every claim. */
  epoch: () => number | null;
  signal: AbortSignal;
  /**
   * Observability hook: invoked with the number of in-flight dispatches
   * for a jobType whenever it changes. Only fired by the bounded-
   * concurrency loop (the default serial loop is untouched); wired to
   * the brain_worker_jobs_in_flight gauge by WorkerLoopService.
   */
  onInFlight?: (jobType: JobType, inFlight: number) => void;
  /**
   * The name of a registered claim gate that is closed right now, or null
   * when every gate is open (WorkerLoopService.registerClaimGate). While
   * one is closed the loop takes no claim and backs off as on an empty
   * queue — leadership and the loop itself stay.
   */
  claimsBlockedBy?: () => string | null;
}
