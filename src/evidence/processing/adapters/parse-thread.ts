import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Worker, type Transferable } from 'node:worker_threads';
import { spawnModelProcess } from '../../../ai/model-process';

/**
 * The slice of `worker_threads.Worker` the host drives — a test seam, so a
 * spec can watch the real thread's `exit` (the proof it was terminated).
 */
export interface ParseWorker {
  postMessage(value: unknown, transferList?: readonly Transferable[]): void;
  on(event: 'message', listener: (value: unknown) => void): unknown;
  on(event: 'error', listener: (err: Error) => void): unknown;
  on(event: 'exit', listener: (code: number) => void): unknown;
  terminate(): Promise<number>;
  ref(): void;
  unref(): void;
}

export interface ParseThreadOptions {
  /** The handler module: exports `run(input)` (the JobWorkerPool contract). */
  modulePath: string;
  /** Names the work in a deadline failure ("PDF parse exceeded …"). */
  label: string;
  /**
   * `thread` (default): a worker_thread, buffers transferred. `process`: a
   * forked process (spawnModelProcess), for a decode that loads
   * onnxruntime-node. That binding registers once per process, so after a
   * deadline terminated the thread that loaded it, every later load in the
   * same process failed with "Module did not self-register" (Linux; the
   * model host hit it on 04.12.2026). A process ends with its address
   * space and the next fork loads the binding clean. Messages to a
   * process are copied, never transferred: pass large inputs some other
   * way (the ASR adapter writes its samples to a file).
   */
  isolation?: 'thread' | 'process';
  /** Replaces `new Worker(path)`; tests only. */
  spawn?: (runnerPath: string) => ParseWorker;
}

interface InFlight {
  id: number;
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

/** `<dir>/<base>.js` after nest build, else the `.ts` source (dev / jest). */
export function resolveModule(dir: string, base: string): string {
  const js = join(dir, `${base}.js`);
  return existsSync(js) ? js : join(dir, `${base}.ts`);
}

/**
 * The transfer list for a view: its ArrayBuffer, moved rather than copied.
 * Only for a view that owns its buffer outright — the caller's guarantee
 * (a pooled Buffer's ArrayBuffer is shared with unrelated Buffers).
 */
export function transferOf(view: ArrayBufferView): ArrayBuffer[] {
  // The tag, not `instanceof`: a view built in another realm (a vm
  // context, jest) owns an ArrayBuffer this realm's constructor does not
  // recognise. A SharedArrayBuffer cannot be transferred and is excluded.
  const buf = view.buffer;
  return Object.prototype.toString.call(buf) === '[object ArrayBuffer]' ? [buf as ArrayBuffer] : [];
}

const RUNNER_PATH = resolveModule(join(__dirname, '..', '..', '..', 'jobs'), 'job-worker-runner');

/**
 * One dedicated worker thread for one kind of untrusted-bytes decode
 * (#1005): the PDF parse, the Whisper transcription. With `isolation:
 * 'process'` (Whisper, which loads onnxruntime-node) it is a forked
 * process instead, with the same envelope, deadline and lifecycle.
 *
 * WHY A THREAD AND NOT `withDeadline`. A deadline raced on the main thread
 * only works if the work yields. pdf2json steps pages with
 * `process.nextTick`, which never yields to the timer phase, so the 30 s
 * timer could not fire while a crafted PDF kept it busy; Whisper's mel
 * spectrogram and decode loop are plain CPU. Here the parent's timer runs
 * on the parent's event loop, which the decode never touches, and on
 * expiry it TERMINATES the thread — the one thing that stops a hung
 * synchronous loop. The next call gets a fresh thread.
 *
 * The thread runs the JobWorkerPool's envelope (`jobs/job-worker-runner`):
 * `{ id, kind: 'run', modulePath, input }` in, `{ id, ok, result | error }`
 * out, the handler module cached per thread (a loaded Whisper model stays
 * loaded between recordings). It is NOT a pool slot: a two-hour recording
 * must not hold up label propagation or token counting, and a terminated
 * decode must not cost another job its thread.
 *
 * One call at a time, in arrival order. The deadline arms when a call
 * reaches the thread, not while it waits, so a queued PDF is never charged
 * for the one ahead of it. The thread is spawned on first use and `unref`'d
 * while idle (it never holds a process open), `ref`'d while a call runs (a
 * script awaiting a transcript is not exited under it).
 */
export class ParseThread {
  private worker: ParseWorker | null = null;
  private inFlight: InFlight | null = null;
  private tail: Promise<unknown> = Promise.resolve();
  private nextId = 1;

  constructor(private readonly opts: ParseThreadOptions) {}

  /**
   * Run the module's `run(input)` in the thread, bounded by `deadlineMs`.
   * `transfer` moves buffers instead of copying them (a recording's
   * samples are hundreds of MB); a transferred buffer is unusable here
   * afterwards.
   */
  run<R>(
    input: unknown,
    limits: { deadlineMs: number; transfer?: readonly Transferable[] },
  ): Promise<R> {
    const call = this.tail.then(() => this.execute(input, limits));
    this.tail = call.catch(() => undefined);
    return call as Promise<R>;
  }

  /** Terminate the thread (shutdown); a call in flight rejects. */
  async close(): Promise<void> {
    const w = this.worker;
    if (!w) return;
    this.drop(w, new Error(`${this.opts.label} thread closed`));
    await w.terminate().catch(() => undefined);
  }

  private execute(
    input: unknown,
    limits: { deadlineMs: number; transfer?: readonly Transferable[] },
  ): Promise<unknown> {
    const w = this.ensureWorker();
    const id = this.nextId++;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        // Settle first, then kill: the 'exit' that follows finds nothing
        // in flight and only clears the slot.
        this.drop(
          w,
          new Error(`${this.opts.label} exceeded its ${String(limits.deadlineMs)}ms deadline`),
        );
        void w.terminate().catch(() => undefined);
      }, limits.deadlineMs);
      this.inFlight = { id, resolve, reject, timer };
      w.ref();
      const msg = { id, kind: 'run', modulePath: this.opts.modulePath, input };
      if (this.opts.isolation === 'process') w.postMessage(msg);
      else w.postMessage(msg, limits.transfer ?? []);
    });
  }

  private ensureWorker(): ParseWorker {
    if (this.worker) return this.worker;
    const w = this.opts.spawn
      ? this.opts.spawn(RUNNER_PATH)
      : this.opts.isolation === 'process'
        ? spawnModelProcess(RUNNER_PATH)
        : new Worker(RUNNER_PATH);
    // Every listener is scoped to ITS thread: a terminated thread's late
    // 'exit' must not tear down the one that replaced it.
    w.on('message', (raw) => this.onMessage(w, raw));
    w.on('error', (err) => this.drop(w, err));
    w.on('exit', (code) => this.drop(w, new Error(`${this.opts.label} thread exited (${code})`)));
    w.unref();
    this.worker = w;
    return w;
  }

  private onMessage(w: ParseWorker, raw: unknown): void {
    const msg = raw as { id: number; ok: boolean; result?: unknown; error?: string; name?: string };
    const call = this.inFlight;
    // id 0 is the runner's boot ack; anything else unmatched is stale.
    if (w !== this.worker || !call || msg.id !== call.id) return;
    this.settle(w);
    if (msg.ok) {
      call.resolve(msg.result);
      return;
    }
    const err = new Error(msg.error ?? `${this.opts.label} failed`);
    if (msg.name) err.name = msg.name;
    call.reject(err);
  }

  /** Clear the in-flight call; the thread stays for the next one. */
  private settle(w: ParseWorker): void {
    if (this.inFlight) clearTimeout(this.inFlight.timer);
    this.inFlight = null;
    w.unref();
  }

  /** The thread is gone (deadline, crash, exit): fail its call, forget it. */
  private drop(w: ParseWorker, err: Error): void {
    if (w !== this.worker) return;
    const call = this.inFlight;
    this.settle(w);
    this.worker = null;
    call?.reject(err);
  }
}
