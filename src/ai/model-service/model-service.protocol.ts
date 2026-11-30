import { z } from 'zod';
import type { NerSpan } from '../ner-aggregate';

/**
 * The wire contract between the model host (PROCESS_ROLE=models,
 * src/model-host.module.ts) and the api/worker processes that call it
 * over the internal compose network (MODEL_SERVICE_URL).
 *
 * Internal only: the host has no edge route and joins only the project's
 * own network, so this is not a published API — but both sides of one
 * deploy run the same image, and the shapes live in one file so they
 * cannot drift apart inside it.
 *
 * Every request carries a deadline (`budgetMs`) the host enforces on top
 * of the caller's own abort: a call the caller has stopped waiting for
 * must not keep a model busy.
 */

/** The four models the host serves, by what callers ask of them. */
export const MODEL_KINDS = ['embed', 'nli', 'ner', 'rerank'] as const;
export type ModelKind = (typeof MODEL_KINDS)[number];

export function isModelKind(value: string): value is ModelKind {
  return (MODEL_KINDS as readonly string[]).includes(value);
}

/**
 * Who is waiting. `request`: a caller on the request path (the api role
 * and the single-process `all`); `background`: a job (the worker role).
 * The host serves request calls first and caps background calls to a
 * share of each model's slots, so a night of bulk embeds cannot starve a
 * search's query embed or its rerank.
 */
export type ModelPriority = 'request' | 'background';
export const MODEL_PRIORITY_HEADER = 'x-model-priority';

/**
 * How long a call on a COLD model may wait for it to load, in ms. The
 * host unloads a model that has been idle (MODEL_IDLE_UNLOAD_MS_*), and a
 * call on it starts the load either way; this says whether the caller
 * waits for it. Absent: a `background` call waits within its budget, a
 * `request` call does not wait (it degrades while the model loads). The
 * embed client sets it per call class (model-service-embedder.provider.ts).
 */
export const MODEL_COLD_WAIT_HEADER = 'x-model-cold-wait-ms';
/**
 * A capability-probe call (`1`): the host serves it without counting it
 * as use — it neither pushes back the model's idle clock nor loads a cold
 * model; on a cold model that has loaded before it answers
 * `{ standby: true }` (available, idle) instead. A probe every 60 s per
 * pod would otherwise keep the embedder loaded for ever.
 */
export const MODEL_PROBE_HEADER = 'x-model-probe';
/** The host's answer to a probe of an idle-unloaded, loadable model. */
export interface ProbeStandby {
  standby: true;
}

/** Upper bound on any cold wait the host honours. */
export const MAX_COLD_WAIT_MS = 120_000;

/**
 * The host's JSON body limit, set explicitly in its bootstrap (main.ts)
 * rather than inherited from MAX_BODY_SIZE, so the callers can size their
 * requests under it.
 */
export const MODEL_HOST_BODY_LIMIT_BYTES = 8 * 1024 * 1024;
/**
 * Raw text per embed request: half the body limit, leaving room for JSON
 * escaping (a quote or non-ASCII character grows) — a bigger batch is
 * split by the client instead of failing the whole embedMany with a 413.
 */
export const EMBED_BATCH_MAX_BYTES = MODEL_HOST_BODY_LIMIT_BYTES / 2;

/** Path of the endpoint serving `kind`. */
export function modelPath(kind: ModelKind): string {
  return `/internal/${kind}`;
}

/**
 * A hosted model's lifecycle on the host:
 *   - `warm`: loaded; the next call runs it;
 *   - `cold`: not loaded (never yet, unloaded after idling, or its thread
 *     died) and loadable — a call starts the load;
 *   - `failed`: the last load attempt failed; latched until a load
 *     succeeds (the host keeps retrying behind the model's own backoff).
 */
export const MODEL_STATES = ['warm', 'cold', 'failed'] as const;
export type ModelState = (typeof MODEL_STATES)[number];

/** One model's state as the host reports it on `/ready`. */
export interface ModelStatus {
  /** This deployment configured the model (provider, flag, no vendor key). */
  enabled: boolean;
  /** Warm: the next call would run the model. */
  ready: boolean;
  /**
   * The host's lifecycle state (enabled models only). Absent from an
   * adapter's own status; the host fills it in. A caller treats `cold` as
   * usable: its call starts the load (model-service.client.ts available()).
   */
  state?: ModelState;
  /** A load is in progress right now. */
  loading?: boolean;
  /** The model has loaded successfully at least once since the host booted. */
  loadedOnce?: boolean;
  /** Idle time after which the host unloads it; 0 = never. */
  idleUnloadMs?: number;
  /** The model id the host loaded. */
  model: string;
  /**
   * embed only: the canonical embedding space the host's vectors are in.
   * A client whose own configured space differs refuses to use the host
   * (model-service-embedder.provider.ts) — vectors from a different space
   * are durable damage once persisted.
   */
  spaceId?: string;
  dim?: number;
  /** Requests currently running / waiting for a slot. */
  inFlight?: number;
  queued?: number;
  lastError?: string;
}

/**
 * `/ready` body. `ready` = the embedder can serve: warm, or cold after it
 * has loaded once since boot (model-host.service.ts readiness()).
 */
export interface ModelHostReadiness {
  ready: boolean;
  role: 'models';
  models: Record<ModelKind, ModelStatus>;
}

const budget = z.number().int().positive().max(120_000);

/**
 * embed: the OpenAI-compatible embeddings shape, so the coalescing client
 * the remote bge-m3 runtime already uses (bge-m3-remote.ts) speaks it
 * unchanged. `model` is checked against the host's own space: a request
 * for a different model is refused, not answered in the wrong space.
 */
export const EmbedRequest = z.object({
  model: z.string().min(1),
  input: z.array(z.string()).min(1).max(256),
});
export type EmbedRequest = z.infer<typeof EmbedRequest>;
export interface EmbedResponse {
  model: string;
  spaceId: string;
  data: { index: number; embedding: number[] }[];
}

/** nli: zero-shot classification (intent routing) or entailment. */
export const NliRequest = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('classify'),
    text: z.string().min(1),
    labels: z.array(z.string().min(1)).min(1).max(16),
    hypothesisTemplate: z.string().min(1),
    budgetMs: budget,
  }),
  z.object({
    op: z.literal('entail'),
    premise: z.string(),
    hypotheses: z.array(z.string()).min(1).max(256),
    budgetMs: budget,
  }),
]);
export type NliRequest = z.infer<typeof NliRequest>;
export type NliClassifyResponse = { labels: string[]; scores: number[] };
/** One label per hypothesis; null where the model gave none. */
export type NliEntailResponse = {
  labels: Array<'entailment' | 'neutral' | 'contradiction' | null>;
};

/** ner: entity spans already filtered by the host's minimum score. */
export const NerRequest = z.object({ text: z.string().min(1), budgetMs: budget });
export type NerRequest = z.infer<typeof NerRequest>;
export interface NerResponse {
  entities: NerSpan[];
}

/** rerank: raw cross-encoder logits per document, in input order. */
export const RerankRequest = z.object({
  query: z.string().min(1),
  documents: z.array(z.string()).min(1).max(256),
  budgetMs: budget,
});
export type RerankRequest = z.infer<typeof RerankRequest>;
/** null where the deadline left a document unscored (-Infinity locally). */
export interface RerankResponse {
  scores: Array<number | null>;
}
