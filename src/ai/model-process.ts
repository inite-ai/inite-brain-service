import { fork, type ChildProcess } from 'node:child_process';

/**
 * The slice of a model runtime the services drive (the members of
 * `worker_threads.Worker` they always used); a test seam can hand in a
 * fake with the same members.
 */
export interface InferenceWorker {
  on(event: 'message', listener: (value: unknown) => void): unknown;
  on(event: 'error', listener: (err: Error) => void): unknown;
  on(event: 'exit', listener: (code: number) => void): unknown;
  postMessage(value: unknown): void;
  terminate(): Promise<unknown>;
}

/**
 * A model process, plus whether it keeps the parent's event loop alive:
 * `unref` while idle (an idle model never holds a process open), `ref`
 * while a call runs (a script awaiting the answer is not exited under it).
 * The members of `worker_threads.Worker` ParseThread drives.
 */
export interface ModelProcessHandle extends InferenceWorker {
  /** Settles with the exit code; a signal (SIGKILL) reads as 1. */
  terminate(): Promise<number>;
  ref(): void;
  unref(): void;
}

/**
 * Start a local model (bge-m3, NLI, NER, cross-encoder) in its own child
 * process, not a worker_thread.
 *
 * Why (04.12.2026). onnxruntime-node 1.14 (napi-v3, under
 * @xenova/transformers 2.17) is not context-aware: its binding registers
 * itself once per PROCESS. Once the thread that loaded it is terminated, a
 * second load in the same process fails with "Module did not
 * self-register" (Linux; reproduced with a one-node model in node:22-slim:
 * thread 1 runs, thread 2 fails, every forked process runs). The model
 * host ends a model's runtime after MODEL_IDLE_UNLOAD_MS_<KIND> idle
 * (#1022) and the next call loads it again, so after the first idle unload
 * every reload failed for good: 420 warmup attempts over 35 h, the
 * embedder fell back to OpenAI and the write guard refused every fact.
 * A process ends with its address space, so unloading gives the ORT arena
 * back to the OS for certain and the next fork loads the addon clean.
 * The same holds for the in-process runtimes (api/worker without a model
 * host) that replace a wedged runtime after an RPC timeout.
 *
 * `advanced` serialization keeps the structured clone the thread had
 * (typed arrays, nested objects). Debugger flags are dropped from the
 * inherited execArgv: a second process cannot bind the parent's inspector
 * port. The child exits when the channel closes (model-port.ts), so a
 * model never outlives the process that owns it.
 */
export function spawnModelProcess(scriptPath: string): ModelProcessHandle {
  const child = fork(scriptPath, [], {
    serialization: 'advanced',
    execArgv: process.execArgv.filter((a) => !a.startsWith('--inspect')),
  });
  return new ModelProcess(child);
}

class ModelProcess implements ModelProcessHandle {
  constructor(private readonly child: ChildProcess) {}

  on(event: 'message', listener: (value: unknown) => void): this;
  on(event: 'error', listener: (err: Error) => void): this;
  on(event: 'exit', listener: (code: number) => void): this;
  on(event: 'message' | 'error' | 'exit', listener: (arg: never) => void): this {
    if (event === 'exit') {
      // Killed by a signal (ours or the OOM killer) reads as a failure,
      // like a terminated thread's exit code 1.
      this.child.on('exit', (code) => (listener as (c: number) => void)(code ?? 1));
    } else {
      this.child.on(event, listener as (v: unknown) => void);
    }
    return this;
  }

  postMessage(value: unknown): void {
    // A closed channel surfaces as the child's 'error' event (the services
    // fail their pending calls there), never as a throw into the caller.
    if (!this.child.connected) {
      this.child.emit('error', new Error('model process channel closed'));
      return;
    }
    this.child.send(value as Parameters<ChildProcess['send']>[0], (err) => {
      if (err) this.child.emit('error', err);
    });
  }

  /** The child and its IPC channel both hold the loop; both follow. */
  ref(): void {
    this.child.ref();
    this.child.channel?.ref();
  }

  unref(): void {
    this.child.unref();
    this.child.channel?.unref();
  }

  /** SIGKILL and wait for the exit: the model holds nothing to flush. */
  terminate(): Promise<number> {
    const child = this.child;
    if (child.exitCode !== null || child.signalCode !== null) {
      return Promise.resolve(child.exitCode ?? 1);
    }
    return new Promise((resolve) => {
      child.once('exit', (code) => resolve(code ?? 1));
      // An unref'd child's exit does not hold the loop: without this a
      // shutdown awaiting terminate() could find the loop empty and end
      // the process before the hooks after it ran.
      child.ref();
      child.kill('SIGKILL');
    });
  }
}
