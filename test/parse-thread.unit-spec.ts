/**
 * ParseThread (#1005): a deadline on an untrusted-bytes decode actually
 * stops it. The decode runs in a REAL worker thread (the job-worker-runner
 * envelope loading a .ts fixture through Node's type stripping); a hung
 * decode — a synchronous spin, or a nextTick chain like pdf2json's — must
 * be cut off at the deadline, the thread must be terminated (its 'exit'
 * fires), and the next call must get a fresh thread.
 */
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { ParseThread, type ParseWorker } from '../src/evidence/processing/adapters/parse-thread';

const FIXTURE = join(__dirname, 'fixtures', 'hung-parse-worker-job.ts');

/** A real Worker, recorded so the spec can watch each thread's exit. */
function recordingSpawn() {
  const spawned: Array<{ worker: Worker; exited: Promise<number> }> = [];
  const spawn = (runnerPath: string): ParseWorker => {
    const worker = new Worker(runnerPath);
    const exited = new Promise<number>((resolve) => worker.once('exit', resolve));
    spawned.push({ worker, exited });
    return worker;
  };
  return { spawned, spawn };
}

describe('ParseThread', () => {
  let thread: ParseThread;
  afterEach(async () => {
    await thread.close();
  });

  it('a deadline terminates a thread stuck in a synchronous loop', async () => {
    const { spawned, spawn } = recordingSpawn();
    thread = new ParseThread({ modulePath: FIXTURE, label: 'test parse', spawn });
    const started = Date.now();
    await expect(thread.run({ mode: 'spin' }, { deadlineMs: 1_500 })).rejects.toThrow(
      'test parse exceeded its 1500ms deadline',
    );
    const elapsed = Date.now() - started;
    expect(elapsed).toBeGreaterThanOrEqual(1_400);
    expect(elapsed).toBeLessThan(5_000);
    expect(spawned).toHaveLength(1);
    // The thread is gone, not merely abandoned.
    await expect(spawned[0]!.exited).resolves.toBe(1);
  });

  it('a deadline cuts off a nextTick chain that starves in-thread timers (pdf2json)', async () => {
    const { spawned, spawn } = recordingSpawn();
    thread = new ParseThread({ modulePath: FIXTURE, label: 'PDF parse', spawn });
    await expect(thread.run({ mode: 'ticks' }, { deadlineMs: 1_500 })).rejects.toThrow(
      /PDF parse exceeded its 1500ms deadline/,
    );
    await expect(spawned[0]!.exited).resolves.toBe(1);
  });

  it('the call after a deadline runs on a fresh thread', async () => {
    const { spawned, spawn } = recordingSpawn();
    thread = new ParseThread({ modulePath: FIXTURE, label: 'test parse', spawn });
    await expect(thread.run({ mode: 'spin' }, { deadlineMs: 1_000 })).rejects.toThrow(/deadline/);
    const after = await thread.run<{ threadId: number }>({ mode: 'echo' }, { deadlineMs: 10_000 });
    expect(spawned).toHaveLength(2);
    expect(after.threadId).toBe(spawned[1]!.worker.threadId);
    expect(after.threadId).not.toBe(spawned[0]!.worker.threadId);
  });

  it('reuses one thread across calls, transfers bytes, and surfaces decoder errors', async () => {
    const { spawned, spawn } = recordingSpawn();
    thread = new ParseThread({ modulePath: FIXTURE, label: 'test parse', spawn });
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const first = await thread.run<{ threadId: number; byteLength: number }>(
      { mode: 'echo', bytes },
      { deadlineMs: 10_000, transfer: [bytes.buffer] },
    );
    expect(first.byteLength).toBe(4);
    // Transferred, not copied: the sender's view is detached.
    expect(bytes.byteLength).toBe(0);
    await expect(thread.run({ mode: 'throw' }, { deadlineMs: 10_000 })).rejects.toThrow(
      'malformed input',
    );
    const third = await thread.run<{ threadId: number }>({ mode: 'echo' }, { deadlineMs: 10_000 });
    expect(third.threadId).toBe(first.threadId);
    expect(spawned).toHaveLength(1);
  });

  it('calls run one at a time; a queued call is not charged for the one ahead', async () => {
    const { spawn } = recordingSpawn();
    thread = new ParseThread({ modulePath: FIXTURE, label: 'test parse', spawn });
    const hung = thread.run({ mode: 'spin' }, { deadlineMs: 1_000 });
    // Queued behind ~1 s of spinning with a deadline shorter than that wait.
    const queued = thread.run<{ threadId: number }>({ mode: 'echo' }, { deadlineMs: 800 });
    await expect(hung).rejects.toThrow(/deadline/);
    await expect(queued).resolves.toEqual(expect.objectContaining({ byteLength: 0 }));
  });
});
