/**
 * Test fixture for ParseThread — a "decoder" that can be told to hang.
 * Runs inside the thread through the job-worker-runner envelope.
 *
 *   spin   — a synchronous infinite loop: the thread's own timers never
 *            fire again, only terminate() stops it.
 *   ticks  — an endless process.nextTick chain, the way pdf2json steps
 *            pages: it never reaches the timer phase either.
 *   echo   — returns the thread id and what it was given.
 *   throw  — fails like a decoder rejecting malformed bytes.
 */
import { threadId } from 'node:worker_threads';

export async function run(input: unknown): Promise<unknown> {
  const i = (input ?? {}) as { mode?: string; bytes?: Uint8Array };
  if (i.mode === 'spin') {
    for (;;) {
      // never returns
    }
  }
  if (i.mode === 'ticks') {
    await new Promise<void>(() => {
      const step = (): void => process.nextTick(step);
      step();
    });
  }
  if (i.mode === 'throw') throw new Error('malformed input');
  return { threadId, byteLength: i.bytes?.byteLength ?? 0 };
}
