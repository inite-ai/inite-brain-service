/**
 * The child process that owns the BGE-M3 model.
 * It ran as a worker_thread until 04.12.2026; see src/ai/model-process.ts
 * for why a model now gets a process of its own (spawnModelProcess).
 *
 * Why a dedicated worker: @xenova/transformers' BGE-M3 runs ONNX
 * inference (WASM or native) on the main thread by default. A single
 * 1024-dim embedding burns 20-200ms of CPU; with N concurrent embeds
 * the event loop stops for that whole window, which freezes every
 * other tenant's request. Hosting the model in a worker_thread
 * confines the blocking to a dedicated event loop and lets the main
 * loop keep serving HTTP while inference is in flight.
 *
 * Protocol: parent posts `{ id, kind, payload }`; worker replies with
 * `{ id, ok, result | error }`. id is opaque to the worker — parent
 * uses it to demux concurrent requests.
 *
 * Lifecycle: parent calls `warmup` exactly once on boot. The reply
 * tells parent the worker is ready; until then embed/embedMany RPCs
 * queue inside the worker's message handler (so an early HTTP request
 * can wait without the parent's awareness).
 */
import { modelPort } from '../model-port';

interface WorkerConfig {
  modelId: string;
  dimensions: number;
}

interface FeatureExtractionPipeline {
  (
    input: string | string[],
    opts?: { pooling?: 'cls' | 'mean'; normalize?: boolean },
  ): Promise<{ data: Float32Array | number[] }>;
}

type Inbound =
  | { id: number; kind: 'warmup'; payload: WorkerConfig }
  | { id: number; kind: 'embed'; payload: { text: string } }
  | { id: number; kind: 'embedMany'; payload: { texts: string[] } };

type Outbound =
  { id: number; ok: true; result: unknown } | { id: number; ok: false; error: string };

const port = modelPort();
if (!port) {
  throw new Error('bge-m3.worker must be run as a model process (spawnModelProcess)');
}

let pipeline: FeatureExtractionPipeline | null = null;
let dimensions = 1024;
let warmupPromise: Promise<void> | null = null;

function reply(msg: Outbound): void {
  port!.postMessage(msg);
}

async function warmup(cfg: WorkerConfig): Promise<void> {
  if (warmupPromise) return warmupPromise;
  warmupPromise = (async () => {
    dimensions = cfg.dimensions;
    const transformers = await import('@xenova/transformers');
    // transformers.js v2 ignores TRANSFORMERS_CACHE / HF_HOME and defaults to
    // a root-owned dir under node_modules — so in Docker the model silently
    // re-downloads on every restart. Point it at the env cache (the
    // Dockerfile provisions /app/.cache, node-owned) so the cache sticks.
    const cacheDir = process.env.TRANSFORMERS_CACHE ?? process.env.HF_HOME;
    if (cacheDir) {
      (transformers as unknown as { env: { cacheDir?: string } }).env.cacheDir = cacheDir;
    }
    pipeline = (await transformers.pipeline(
      'feature-extraction',
      cfg.modelId,
    )) as unknown as FeatureExtractionPipeline;
  })();
  return warmupPromise;
}

function shapeVector(raw: Iterable<number>): number[] {
  const v = Array.from(raw);
  if (v.length === dimensions) return v;
  if (v.length > dimensions) return v.slice(0, dimensions);
  const padded = new Array(dimensions).fill(0);
  for (let i = 0; i < v.length; i++) padded[i] = v[i];
  return padded;
}

async function embed(text: string): Promise<number[]> {
  if (!pipeline) throw new Error('BGE-M3 pipeline not ready');
  const trimmed = text.trim();
  if (!trimmed) return new Array(dimensions).fill(0);
  const out = await pipeline(trimmed, { pooling: 'cls', normalize: true });
  return shapeVector(out.data as Iterable<number>);
}

async function embedMany(texts: string[]): Promise<number[][]> {
  if (!pipeline) throw new Error('BGE-M3 pipeline not ready');
  const out: number[][] = new Array(texts.length);
  for (let i = 0; i < texts.length; i++) {
    out[i] = await embed(texts[i] ?? '');
  }
  return out;
}

const onMessage = async (msg: Inbound): Promise<void> => {
  try {
    if (msg.kind === 'warmup') {
      await warmup(msg.payload);
      reply({ id: msg.id, ok: true, result: { ready: true } });
      return;
    }
    if (warmupPromise) await warmupPromise;
    if (msg.kind === 'embed') {
      reply({ id: msg.id, ok: true, result: await embed(msg.payload.text) });
      return;
    }
    if (msg.kind === 'embedMany') {
      reply({
        id: msg.id,
        ok: true,
        result: await embedMany(msg.payload.texts),
      });
      return;
    }
  } catch (e) {
    reply({ id: msg.id, ok: false, error: (e as Error).message });
  }
};

// The message listener is void-returning and each message is handled
// independently, so the async work runs detached. onMessage already reports
// business failures to the parent via reply(); the .catch guards only a
// catastrophic reply()/port failure from becoming an unhandledRejection.
port.onMessage((msg: Inbound) => {
  void onMessage(msg).catch((err) => {
    console.error(`bge-m3 worker handler crashed: ${(err as Error).message}`);
  });
});
