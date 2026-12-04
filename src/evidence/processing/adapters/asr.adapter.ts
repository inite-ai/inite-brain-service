import { Injectable, OnApplicationShutdown } from '@nestjs/common';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  evidenceAsrEnabled,
  evidenceAsrModel,
  evidenceMaxBytes,
} from '../../../common/evidence-flags';
import type { EvidenceModality } from '../../../common/evidence-taxonomy';
import { EVIDENCE_UPLOAD_MEDIA_TYPES, normalizeUploadMediaType } from '../../upload-media-types';
import type { ProcessorAdapter, ProcessorInput, ProcessorOutput } from '../processor-adapter';
import { openAssetBytes, withDeadline } from './adapter-io';
import { ASR_SAMPLE_RATE, decodeToPcm, ffmpegPath } from './audio-decode';
import { ParseThread, resolveModule, transferOf } from './parse-thread';

/** One timed piece of transcript, as Whisper returns it (seconds; end null at the tail). */
export interface AsrChunk {
  timestamp: [number, number | null];
  text: string;
}

/** Whisper over 16 kHz mono samples. */
export type Transcriber = (
  samples: Float32Array,
  opts: { language?: string | undefined },
) => Promise<AsrChunk[]>;

/** Longest recording transcribed: two hours. */
const MAX_SECONDS = 2 * 60 * 60;
/** Wall-clock bound on decoding a recording. */
const DECODE_DEADLINE_MS = 10 * 60_000;
/** Transcript windows: one cited fragment per minute of audio. */
const WINDOW_MS = 60_000;
/** Whisper's own chunking: 30 s windows with 5 s of overlap, the model's design. */
const CHUNK_S = 30;
const STRIDE_S = 5;

/** A test double for the transcriber; production never sets it. */
let testTranscriber: Transcriber | undefined;

/** Test seam: the transcriber the adapter uses (a real model is never loaded in unit tests). */
export function setTranscriberForTesting(t: Transcriber | undefined): void {
  testTranscriber = t;
}

/**
 * AsrAdapter — speech to text, locally (#900 step 4). Audio was accepted,
 * stored and never read; a meeting recording or a voice note was mute to
 * memory. ffmpeg decodes any accepted container (and the sound of a video)
 * to 16 kHz mono; Whisper (transformers.js, EVIDENCE_ASR_MODEL) transcribes
 * it. No key and no network once the model is in the transformers cache.
 *
 * LANGUAGE. Whisper in transformers.js v2 does not detect the language: it
 * transcribes as English, and a Russian recording came back translated
 * ("The bill is number 2026118…"). The run reads in the tenant's own
 * language (ProcessorInput.tenantLang, the broker's most common turn
 * language), the same rule OCR follows; it rides the fingerprint.
 *
 * OUTPUT. One output per minute of audio with a `timeRange` locator, so a
 * fact can cite "this minute of this recording"; the words carry into
 * memory through the evidence → document bridge (asr carries words).
 * Empty speech fails the run rather than storing nothing as a reading.
 *
 * OFF THE EVENT LOOP (#1005). Whisper runs in this adapter's own child
 * process (asr.worker-job.ts via ParseThread, `isolation: 'process'`),
 * loaded there once and kept. The deadline kills that process: a
 * CPU-bound decode on the main thread could not be stopped at all, only
 * abandoned while it kept the loop.
 *
 * A PROCESS, NOT A THREAD. Until 04.12.2026 this was a worker_thread.
 * onnxruntime-node 1.14 registers its binding once per process, so once a
 * deadline had terminated the thread that loaded Whisper, every later
 * recording in that worker failed with "Module did not self-register"
 * (Linux; the same failure took the model host's embedder down, see
 * src/ai/model-process.ts). A process copies its messages instead of
 * taking a transfer, and a two-hour recording is ~460 MB of samples: they
 * go to the process through a private temp file instead, written, then
 * released here, so the peak stays one copy as it was with the transfer.
 */
@Injectable()
export class AsrAdapter implements ProcessorAdapter, OnApplicationShutdown {
  readonly capability = 'asr' as const;
  readonly version = 'audio-asr-whisper-v1';

  private readonly thread = new ParseThread({
    modulePath: resolveModule(__dirname, 'asr.worker-job'),
    label: 'speech recognition',
    isolation: 'process',
  });

  async onApplicationShutdown(): Promise<void> {
    await this.thread.close();
  }

  configParts(input?: ProcessorInput): string[] {
    return [
      `model=${evidenceAsrModel()}`,
      `lang=${input?.tenantLang ?? 'none'}`,
      `chunk=${String(CHUNK_S)}/${String(STRIDE_S)}`,
      `window=${String(WINDOW_MS)}`,
    ];
  }

  accepts(modality: EvidenceModality, mediaType: string): boolean {
    if (!evidenceAsrEnabled() || ffmpegPath() === null) return false;
    if (modality !== 'audio' && modality !== 'video') return false;
    return EVIDENCE_UPLOAD_MEDIA_TYPES[modality].includes(normalizeUploadMediaType(mediaType));
  }

  async process(input: ProcessorInput): Promise<ProcessorOutput[]> {
    const bytes = await openAssetBytes(input, evidenceMaxBytes());
    const samples = await decodeToPcm(bytes, {
      maxSeconds: MAX_SECONDS,
      deadlineMs: DECODE_DEADLINE_MS,
    });
    const seconds = samples.length / ASR_SAMPLE_RATE;
    // CPU Whisper small runs at about half real time; four times the
    // duration plus model warm-up is a generous bound.
    const deadlineMs = 120_000 + seconds * 4_000;
    const chunks = testTranscriber
      ? await withDeadline(testTranscriber(samples, { language: input.tenantLang }), {
          ms: deadlineMs,
          label: 'speech recognition',
        })
      : await this.transcribe(samples, { language: input.tenantLang, deadlineMs });
    const outputs = windows(chunks, seconds * 1000).map((w) => ({
      kind: 'asr' as const,
      content: w.text,
      lang: input.tenantLang,
      locator: { kind: 'timeRange' as const, startMs: w.startMs, endMs: w.endMs },
      label: `${clock(w.startMs)}–${clock(w.endMs)}`,
    }));
    if (outputs.length === 0) throw new Error('no speech recognised in the recording');
    return outputs;
  }

  /**
   * Whisper in the ASR process. `samples` goes by a private temp file
   * (removed when the call settles, deadline included) and is released
   * here once written: unusable after, as it was when transferred.
   */
  private async transcribe(
    samples: Float32Array,
    opts: { language: string | undefined; deadlineMs: number },
  ): Promise<AsrChunk[]> {
    const dir = await mkdtemp(join(tmpdir(), 'brain-asr-'));
    try {
      const samplesPath = join(dir, 'samples.f32');
      await writeFile(
        samplesPath,
        new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength),
        { mode: 0o600 },
      );
      const sampleCount = samples.length;
      release(samples);
      const { chunks } = await this.thread.run<{ chunks: AsrChunk[] }>(
        {
          samplesPath,
          sampleCount,
          model: evidenceAsrModel(),
          language: opts.language,
          chunkS: CHUNK_S,
          strideS: STRIDE_S,
        },
        { deadlineMs: opts.deadlineMs },
      );
      return chunks;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}

/**
 * Whisper's chunks folded into fixed windows of WINDOW_MS: each chunk goes
 * to the window its start falls in; a window's span is its chunks' span.
 */
export function windows(
  chunks: readonly AsrChunk[],
  durationMs: number,
): Array<{ startMs: number; endMs: number; text: string }> {
  const byWindow = new Map<number, { startMs: number; endMs: number; texts: string[] }>();
  for (const c of chunks) {
    const text = c.text.trim();
    if (!text) continue;
    const startMs = Math.max(0, Math.round(c.timestamp[0] * 1000));
    const endMs = Math.round((c.timestamp[1] ?? durationMs / 1000) * 1000);
    const key = Math.floor(startMs / WINDOW_MS);
    const w = byWindow.get(key) ?? { startMs, endMs, texts: [] };
    w.startMs = Math.min(w.startMs, startMs);
    w.endMs = Math.max(w.endMs, endMs, w.startMs + 1);
    w.texts.push(text);
    byWindow.set(key, w);
  }
  return [...byWindow.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, w]) => ({ startMs: w.startMs, endMs: w.endMs, text: w.texts.join(' ') }));
}

/**
 * Give the samples' memory back now rather than at the caller's return: a
 * transfer into a discarded clone detaches the buffer (only one the view
 * owns outright, transferOf's rule).
 */
function release(view: ArrayBufferView): void {
  for (const buf of transferOf(view)) structuredClone(buf, { transfer: [buf] });
}

function clock(ms: number): string {
  const s = Math.floor(ms / 1000);
  return `${String(Math.floor(s / 60))}:${String(s % 60).padStart(2, '0')}`;
}
