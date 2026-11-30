import { Counter, Gauge, Histogram, type Registry } from 'prom-client';

/**
 * The model host's per-model lifecycle (src/ai/model-service/
 * model-lifecycle.ts, PROCESS_ROLE=models): the state as a one-hot gauge,
 * load attempts (boot, on demand, failed retries) by result, idle
 * unloads, and how long a successful load took — the cold start the
 * first call after an idle spell pays. Labelled by model kind only.
 */
export function modelHostMetrics(registry: Registry) {
  return {
    state: new Gauge({
      name: 'brain_model_host_model_state',
      help: 'Model host model lifecycle state: 1 for the current state (warm, cold, failed)',
      labelNames: ['model', 'state'] as const,
      registers: [registry],
    }),
    loads: new Counter({
      name: 'brain_model_host_loads_total',
      help: 'Model host model load attempts by result (warm, failed, skipped = latched/backoff)',
      labelNames: ['model', 'result'] as const,
      registers: [registry],
    }),
    unloads: new Counter({
      name: 'brain_model_host_unloads_total',
      help: 'Model host models unloaded after their idle time (worker_thread ended)',
      labelNames: ['model'] as const,
      registers: [registry],
    }),
    coldStart: new Histogram({
      name: 'brain_model_host_cold_start_seconds',
      help: 'Model host model load latency in seconds (successful loads)',
      labelNames: ['model'] as const,
      buckets: [0.5, 1, 2, 5, 10, 20, 30, 60, 120],
      registers: [registry],
    }),
  };
}
