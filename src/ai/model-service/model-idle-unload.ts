import type { ConfigService } from '@nestjs/config';
import type { ModelKind } from './model-service.protocol';

/** DI token: per-model idle-unload times on the model host (ms; 0 = never). */
export const MODEL_IDLE_UNLOAD = Symbol('MODEL_IDLE_UNLOAD');
export type ModelIdleUnloadMs = Record<ModelKind, number>;

/**
 * The setting per model, and its default. The embedder idles out later
 * than the rest: every write and every query needs it, and its cold start
 * is the one a write waits for; NLI, NER and the reranker each degrade
 * while they load. Literal keys (not built from the kind) so the config
 * catalogue's reader check finds them.
 */
const SETTINGS: Record<ModelKind, { key: string; defaultMs: number }> = {
  embed: { key: 'MODEL_IDLE_UNLOAD_MS_EMBED', defaultMs: 30 * 60_000 },
  nli: { key: 'MODEL_IDLE_UNLOAD_MS_NLI', defaultMs: 10 * 60_000 },
  ner: { key: 'MODEL_IDLE_UNLOAD_MS_NER', defaultMs: 10 * 60_000 },
  rerank: { key: 'MODEL_IDLE_UNLOAD_MS_RERANK', defaultMs: 10 * 60_000 },
};

/**
 * MODEL_IDLE_UNLOAD_MS_<KIND>: how long the model host keeps a model with
 * no calls before it ends the model's worker_thread (model-lifecycle.ts).
 * Read only on PROCESS_ROLE=models; a process with in-process models
 * never unloads. A value that is not a non-negative integer falls back to
 * the default rather than meaning "never" by accident.
 */
export function modelIdleUnloadMs(config: ConfigService): ModelIdleUnloadMs {
  const out = {} as ModelIdleUnloadMs;
  for (const [kind, { key, defaultMs }] of Object.entries(SETTINGS) as Array<
    [ModelKind, (typeof SETTINGS)[ModelKind]]
  >) {
    const raw = config.get<string>(key)?.trim();
    const parsed = raw === undefined || raw === '' ? NaN : Number(raw);
    out[kind] = Number.isInteger(parsed) && parsed >= 0 ? parsed : defaultMs;
  }
  return out;
}
