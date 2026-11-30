/**
 * PROCESS_ROLE — one-env convenience mapping for splitting the single
 * do-everything deployment into an HTTP-only pod and a jobs/crons pod.
 *
 * The split machinery already exists piecewise:
 *   - WORKER_LOOP_ENABLED=0 disables the job_run claim/dispatch loop,
 *   - leader leases arbitrate singleton crons across pods,
 *   - cron enqueues are dedupKey-idempotent (double-fire collapses).
 *
 * PROCESS_ROLE bundles the right flags per role so an operator sets ONE
 * env instead of remembering the combination:
 *
 *   all    (default) — no changes; byte-identical single-process behavior.
 *   api             — WORKER_LOOP_ENABLED=0 (no job claiming) and
 *                     JOB_WORKER_POOL_SIZE=1: the pool is not only the job
 *                     dispatcher's — search output shaping (tokenBudget
 *                     counting, search.service applyOutputShaping) runs
 *                     on it from the request path, so one thread stays.
 *                     Crons still fire but are enqueue-only /
 *                     leader-lease-gated — see docs/operations.md.
 *   worker          — no flag changes: the queue loop, the crons and the
 *                     pool keep their defaults, and the HTTP server stays
 *                     up (healthcheck, readiness gate, /metrics; nothing
 *                     routes traffic to it). It used to turn the NLI model
 *                     off as "chat routing only", but extraction grounds
 *                     open-vocabulary values through the same model
 *                     (extractor-runner groundOpenValues) and extraction
 *                     runs here.
 *   models          — the model host (src/model-host.module.ts): a small
 *                     Nest app with NO job loop, crons, tenant database or public
 *                     routes that warms every enabled local ONNX model
 *                     once and serves them to api/worker over internal
 *                     HTTP (MODEL_SERVICE_URL on those roles). main.ts
 *                     boots ModelHostModule instead of AppModule, so the
 *                     queue flags have nothing to apply to.
 *
 * Precedence: a flag the operator set explicitly ALWAYS wins — the role
 * only fills in unset flags. Applied (and skipped-because-explicit)
 * decisions are returned as log lines for the bootstrap logger.
 *
 * Guard rail: PROCESS_ROLE=api|worker with JOBS_QUEUE_MODE != enqueue is
 * a misconfiguration (inline mode executes jobs inside the API process,
 * defeating the split) — validateEnv() fails boot on that combination.
 *
 * MUST run before NestFactory.create: WORKER_LOOP_ENABLED and
 * JOB_WORKER_POOL_SIZE are captured from the environment during module
 * init.
 */

const PROCESS_ROLES = ['api', 'worker', 'all', 'models'] as const;
export type ProcessRole = (typeof PROCESS_ROLES)[number];

/** Trim + lowercase; unset means 'all'. */
export function normalizeProcessRole(value: string | undefined): string {
  return (value ?? 'all').trim().toLowerCase();
}

export function isProcessRole(value: string): value is ProcessRole {
  return (PROCESS_ROLES as readonly string[]).includes(value);
}

interface RoleDefault {
  name: string;
  value: string;
  reason: string;
}

// Values below MUST match how each reader parses its flag:
//   - WorkerLoopService: `(env.WORKER_LOOP_ENABLED ?? '1') !== '0'`
//     → the only disabling value is the literal '0'.
//   - JobWorkerPool: `parseInt(config.get('JOB_WORKER_POOL_SIZE', '2'))`
//     → the thread count; '0' disables the pool.
const ROLE_DEFAULTS: Record<ProcessRole, RoleDefault[]> = {
  all: [],
  api: [
    {
      name: 'WORKER_LOOP_ENABLED',
      value: '0',
      reason: 'api role does not claim/dispatch queued jobs',
    },
    {
      name: 'JOB_WORKER_POOL_SIZE',
      value: '1',
      reason: 'one worker_threads slot for request-path offloads (search tokenBudget shaping)',
    },
  ],
  worker: [],
  models: [],
};

/**
 * Apply the PROCESS_ROLE flag bundle to `env`, mutating ONLY flags the
 * operator left unset. Returns human-readable log lines describing what
 * was applied (and what was skipped because explicit env wins).
 *
 * Unknown roles apply nothing — validateEnv() rejects them at boot, so
 * this function never has to guess.
 */
export function applyProcessRole(env: NodeJS.ProcessEnv): string[] {
  const role = normalizeProcessRole(env.PROCESS_ROLE);
  if (!isProcessRole(role)) return [];
  const lines: string[] = [];
  for (const def of ROLE_DEFAULTS[role]) {
    const explicit = env[def.name];
    if (explicit !== undefined) {
      lines.push(
        `PROCESS_ROLE=${role}: ${def.name} explicitly set to "${explicit}" — role default (${def.value}) not applied`,
      );
      continue;
    }
    env[def.name] = def.value;
    lines.push(`PROCESS_ROLE=${role}: applied ${def.name}=${def.value} (${def.reason})`);
  }
  return lines;
}

/**
 * Which locally hosted models a role warms at BOOT. Every model sits in
 * its own worker_thread with its own ORT session, so each one a role
 * loads but never calls is resident memory for nothing — and on the
 * 2026-11-29 split both roles loaded all four (bge-m3, NLI, NER,
 * cross-encoder): the worker crash-looped on its 3 GB limit every ~35 s
 * while loading a reranker no job ever calls.
 *
 *   - cross-encoder: request path only (search rerank, synthesize
 *     evidence, MCP relevance) — no job consumer. Not warmed on worker.
 *   - local NER: extraction (extract_documents, index_document, relearn,
 *     pack seed, source sync) — queued in enqueue mode. Not warmed on
 *     api; a rare inline caller (ingest/document mode=sync) still
 *     lazy-loads it on first use and degrades to LLM-only until then.
 *   - bge-m3 and NLI serve both roles (query embeds + job writes; claim
 *     check + extraction grounding) and are not role-gated.
 *
 * A boot warmup, not a capability switch: a role that skips one still
 * loads it lazily if a caller ever needs it.
 */
export type RoleWarmedModel = 'cross-encoder' | 'local-ner';

const ROLE_SKIPS_WARMUP: Record<ProcessRole, readonly RoleWarmedModel[]> = {
  all: [],
  api: ['local-ner'],
  worker: ['cross-encoder'],
  // The model host exists to keep every model warm.
  models: [],
};

/** True unless this process's role leaves `model` cold at boot. */
export function roleWarmsAtBoot(model: RoleWarmedModel, roleValue: string | undefined): boolean {
  const role = normalizeProcessRole(roleValue);
  if (!isProcessRole(role)) return true;
  return !ROLE_SKIPS_WARMUP[role].includes(model);
}
