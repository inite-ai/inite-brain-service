import { parentPort } from 'node:worker_threads';

/** The model runtime's side of the channel to the service that owns it. */
export interface ModelPort {
  postMessage(value: unknown): void;
  onMessage<T>(listener: (msg: T) => void): void;
}

/**
 * The channel a model script (`*.worker.ts`) talks to its owner over: the
 * IPC channel of a forked process (spawnModelProcess, model-process.ts, how
 * the services run them) or a worker_thread's parentPort. Null when the
 * script was neither forked nor spawned as a thread.
 *
 * A forked model exits when its channel closes: a parent that died without
 * killing it (OOM, SIGKILL) must not leave a model pinning memory.
 */
export function modelPort(): ModelPort | null {
  const port = parentPort;
  if (port) {
    return {
      postMessage: (v) => port.postMessage(v),
      onMessage: (listener) => {
        port.on('message', listener);
      },
    };
  }
  const send = process.send?.bind(process);
  if (!send) return null;
  process.once('disconnect', () => process.exit(0));
  return {
    postMessage: (v) => {
      send(v as Parameters<typeof send>[0]);
    },
    onMessage: (listener) => {
      process.on('message', listener as (msg: unknown) => void);
    },
  };
}
