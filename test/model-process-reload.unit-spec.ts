/**
 * A local model can be loaded, unloaded and loaded again in the same
 * process (04.12.2026).
 *
 * The model host ends a model after MODEL_IDLE_UNLOAD_MS_<KIND> idle and
 * the next call loads it again (#1022). While each model lived in a
 * worker_thread, that reload failed for good on Linux: onnxruntime-node
 * 1.14 registers its binding once per process, and a second thread's load
 * after the first thread ended threw "Module did not self-register"
 * (reproduced in node:22-slim with the session below: thread 1 runs,
 * thread 2 fails, every forked process runs). In production the embedder
 * never came back, fell back to OpenAI, and every fact write was refused
 * for 35 h.
 *
 * So a model runs in a child process (spawnModelProcess). This spec drives
 * the real binding and a real ORT session through it — load, kill, load,
 * kill, load — with a one-node model instead of a downloaded one, and pins
 * that no model service goes back to worker_threads.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnModelProcess, type InferenceWorker } from '../src/ai/model-process';

const FIXTURE = join(__dirname, 'fixtures', 'ort-model-process.cjs');

interface Reply {
  id: number;
  ok: boolean;
  result?: unknown;
  error?: string;
}

/** One RPC over the services' `{ id, kind, payload }` protocol. */
function rpc(w: InferenceWorker, id: number, kind: string, payload: unknown = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${kind} timed out`)), 20_000);
    w.on('message', (m) => {
      const reply = m as Reply;
      if (reply.id !== id) return;
      clearTimeout(timer);
      resolve(reply);
    });
    w.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    w.postMessage({ id, kind, payload });
  });
}

describe('spawnModelProcess: a model loads again after it was unloaded', () => {
  const alive: InferenceWorker[] = [];

  afterAll(async () => {
    await Promise.all(alive.map((w) => w.terminate()));
  });

  it('loads the ORT binding, runs a session, and does it again after every kill', async () => {
    const pids = new Set<number>();
    for (let cycle = 1; cycle <= 3; cycle++) {
      const w = spawnModelProcess(FIXTURE);
      alive.push(w);
      const exited = new Promise<number>((resolve) => w.on('exit', resolve));

      const warm = await rpc(w, 1, 'warmup');
      expect(warm.error).toBeUndefined();
      expect(warm.ok).toBe(true);
      pids.add((warm.result as { pid: number }).pid);

      const run = await rpc(w, 2, 'run', { x: [1.5, -2.5] });
      expect(run).toEqual({ id: 2, ok: true, result: [1.5, -2.5] });

      // The idle unload: the process ends, and with it the ORT arena.
      await w.terminate();
      expect(await exited).toBe(1);
    }
    expect(pids.size).toBe(3);
  });

  it('reports a message to an ended process as an error event, not a throw', async () => {
    const w = spawnModelProcess(FIXTURE);
    alive.push(w);
    await rpc(w, 1, 'warmup');
    await w.terminate();
    const err = new Promise<Error>((resolve) => w.on('error', resolve));
    expect(() => w.postMessage({ id: 2, kind: 'run', payload: { x: [0, 0] } })).not.toThrow();
    expect((await err).message).toMatch(/channel closed/);
    // terminate() on an ended process is a no-op that still settles.
    await expect(w.terminate()).resolves.toBe(1);
  });

  it('every ONNX model service spawns its model as a process, never a worker_thread', () => {
    const services = [
      'src/ai/embedder/bge-m3-embedder.provider.ts',
      'src/ai/cross-encoder/local-cross-encoder.provider.ts',
      'src/ai/local-ner.service.ts',
      'src/ai/intent-classifier.service.ts',
    ];
    const scripts = [
      'src/ai/embedder/bge-m3.worker.ts',
      'src/ai/cross-encoder/cross-encoder.worker.ts',
      'src/ai/local-ner.worker.ts',
      'src/ai/intent-classifier.worker.ts',
    ];
    const read = (f: string) => readFileSync(join(__dirname, '..', f), 'utf8');
    for (const f of services) {
      expect({ f, threads: read(f).includes('worker_threads') }).toEqual({ f, threads: false });
      expect({ f, spawns: read(f).includes('spawnModelProcess') }).toEqual({ f, spawns: true });
    }
    for (const f of scripts) {
      expect({ f, port: read(f).includes('modelPort()') }).toEqual({ f, port: true });
    }
  });
});
