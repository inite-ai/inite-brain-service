/**
 * Speech recognition loads Whisper again after a deadline killed the
 * decode (04.12.2026).
 *
 * The ASR adapter decodes in a ParseThread and the decode deadline kills
 * it. While that was a worker_thread, the kill was the last time Whisper
 * could load in that process on Linux: onnxruntime-node 1.14 registers its
 * binding once per process, and the next thread's load threw "Module did
 * not self-register" (the same failure that took the model host's
 * embedder down, test/model-process-reload.unit-spec.ts). ParseThread now
 * runs that decode as a forked process (`isolation: 'process'`).
 *
 * This spec drives the real runner envelope, the real binding and a real
 * ORT session: load, killed by the deadline, load again, and pins the
 * adapter's wiring (process isolation, samples by a private temp file that
 * is gone afterwards).
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ParseThread } from '../src/evidence/processing/adapters/parse-thread';
import { AsrAdapter } from '../src/evidence/processing/adapters/asr.adapter';

const FIXTURE = join(__dirname, 'fixtures', 'ort-parse-worker-job.ts');
const MODEL = join(__dirname, 'fixtures', 'identity.onnx');
const ORT = require.resolve('onnxruntime-node', {
  paths: [dirname(require.resolve('@xenova/transformers'))],
});

interface OrtReply {
  y: number[];
  pid: number;
}

describe("ParseThread isolation: 'process'", () => {
  let thread: ParseThread;
  afterEach(async () => {
    await thread.close();
  });

  it('loads the ORT binding again after a deadline killed the process that loaded it', async () => {
    thread = new ParseThread({ modulePath: FIXTURE, label: 'test decode', isolation: 'process' });
    const ort = (x: number[]) =>
      thread.run<OrtReply>(
        { mode: 'ort', ortPath: ORT, modelPath: MODEL, x },
        { deadlineMs: 20_000 },
      );

    const first = await ort([1.5, -2.5]);
    expect(first.y).toEqual([1.5, -2.5]);
    expect(first.pid).not.toBe(process.pid);

    await expect(thread.run({ mode: 'spin' }, { deadlineMs: 1_000 })).rejects.toThrow(
      'test decode exceeded its 1000ms deadline',
    );

    const second = await ort([3, 4]);
    expect(second.y).toEqual([3, 4]);
    expect(second.pid).not.toBe(first.pid);

    // The process stays between calls, the model with it.
    const third = await ort([5, 6]);
    expect(third.pid).toBe(second.pid);
  });

  it('surfaces a decoder error and keeps the process', async () => {
    thread = new ParseThread({ modulePath: FIXTURE, label: 'test decode', isolation: 'process' });
    await expect(
      thread.run(
        { mode: 'ort', ortPath: ORT, modelPath: join(__dirname, 'nope.onnx') },
        {
          deadlineMs: 20_000,
        },
      ),
    ).rejects.toThrow(/nope\.onnx|Load model/);
    const after = await thread.run<OrtReply>(
      { mode: 'ort', ortPath: ORT, modelPath: MODEL, x: [7, 8] },
      { deadlineMs: 20_000 },
    );
    expect(after.y).toEqual([7, 8]);
  });
});

describe('the ASR adapter hands Whisper its samples through a private file', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('runs in a process, writes the samples, releases them here, and removes the file', async () => {
    const adapter = new AsrAdapter();
    const thread = (adapter as unknown as { thread: ParseThread }).thread;
    expect((thread as unknown as { opts: { isolation?: string } }).opts.isolation).toBe('process');

    let seen: { samplesPath: string; sampleCount: number; bytes: Buffer } | null = null;
    jest.spyOn(thread, 'run').mockImplementation((input: unknown) => {
      const i = input as { samplesPath: string; sampleCount: number; samples?: unknown };
      expect(i.samples).toBeUndefined();
      seen = { ...i, bytes: readFileSync(i.samplesPath) };
      return Promise.resolve({ chunks: [{ timestamp: [0, 1], text: 'hi' }] });
    });

    const samples = Float32Array.from([0.25, -0.5, 1]);
    const transcribe = (
      adapter as unknown as {
        transcribe(
          s: Float32Array,
          o: { language: string | undefined; deadlineMs: number },
        ): Promise<unknown>;
      }
    ).transcribe.bind(adapter);
    await expect(transcribe(samples, { language: 'en', deadlineMs: 1_000 })).resolves.toEqual([
      { timestamp: [0, 1], text: 'hi' },
    ]);

    const got = seen as { samplesPath: string; sampleCount: number; bytes: Buffer } | null;
    expect(got?.sampleCount).toBe(3);
    expect(Array.from(new Float32Array(got!.bytes.buffer, got!.bytes.byteOffset, 3))).toEqual([
      0.25, -0.5, 1,
    ]);
    // Released here, as the transfer used to detach it; the file is gone.
    expect(samples.byteLength).toBe(0);
    expect(existsSync(got!.samplesPath)).toBe(false);
  });

  it('removes the file when the decode fails', async () => {
    const adapter = new AsrAdapter();
    const thread = (adapter as unknown as { thread: ParseThread }).thread;
    let path = '';
    jest.spyOn(thread, 'run').mockImplementation((input: unknown) => {
      path = (input as { samplesPath: string }).samplesPath;
      return Promise.reject(new Error('speech recognition exceeded its 1000ms deadline'));
    });
    const transcribe = (
      adapter as unknown as {
        transcribe(
          s: Float32Array,
          o: { language: string | undefined; deadlineMs: number },
        ): Promise<unknown>;
      }
    ).transcribe.bind(adapter);
    await expect(
      transcribe(Float32Array.from([1]), { language: undefined, deadlineMs: 1_000 }),
    ).rejects.toThrow(/deadline/);
    expect(path).not.toBe('');
    expect(existsSync(path)).toBe(false);
  });
});
