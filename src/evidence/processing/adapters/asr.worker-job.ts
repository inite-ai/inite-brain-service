/**
 * Whisper transcription, run inside the ASR adapter's dedicated child
 * process (#1005, see ./parse-thread.ts, `isolation: 'process'`).
 * transformers.js computes the mel spectrogram and runs the decode loop on
 * whatever thread calls it; on the main thread a recording froze every
 * request and job for minutes. Here it blocks only this process, and the
 * adapter's deadline kills it. A process, not a worker_thread:
 * onnxruntime-node cannot load again in a process whose loading thread was
 * terminated (src/ai/model-process.ts).
 *
 * Contract (job-worker-runner envelope):
 * `run({ samplesPath, sampleCount, model, language, chunkS, strideS })` →
 * `{ chunks }`, Whisper's timed pieces. The samples are 16 kHz mono
 * float32, in a private file the adapter wrote and removes (`samples`, a
 * Float32Array, is still read when a thread caller passes it inline); the
 * chunking comes from the adapter too, so the fingerprint and the decode
 * can never disagree.
 *
 * The pipeline is loaded once per process and kept, so a second recording
 * does not reload the model; a deadline kills the process and the model
 * with it, and the next call forks a new one that loads it again.
 *
 * Import chain: no Nest/DI. The one relative import (the transformers
 * cache helper every load site routes through) is resolved the way
 * label-propagation.worker-job.ts does it, because under dev / jest this
 * .ts runs through Node's type stripping, which does no extension search.
 */

interface AsrChunk {
  timestamp: [number, number | null];
  text: string;
}

type AsrPipeline = (
  samples: Float32Array,
  opts: Record<string, unknown>,
) => Promise<{ chunks?: AsrChunk[]; text?: string }>;

const pipelines = new Map<string, Promise<AsrPipeline>>();

type CacheModule = typeof import('../../../ai/transformers-cache');

async function loadCacheHelper(): Promise<CacheModule> {
  try {
    return (await import('../../../ai/transformers-cache.js')) as CacheModule;
  } catch {
    const tsSpecifier = '../../../ai/transformers-cache' + '.ts';
    return (await import(tsSpecifier)) as CacheModule;
  }
}

function loadPipeline(model: string): Promise<AsrPipeline> {
  let p = pipelines.get(model);
  if (!p) {
    p = (async () => {
      const transformers = await import('@xenova/transformers');
      (await loadCacheHelper()).applyTransformersCacheDir(transformers);
      return (await transformers.pipeline(
        'automatic-speech-recognition',
        model,
      )) as unknown as AsrPipeline;
    })();
    // A failed load must not be cached: the next recording retries it.
    void p.catch(() => pipelines.delete(model));
    pipelines.set(model, p);
  }
  return p;
}

/**
 * The samples: inline (a thread caller that transferred them), or from the
 * file the adapter wrote (`samplesPath`, raw little-endian float32, exactly
 * `sampleCount` of them) when this runs in a forked process.
 */
async function samplesOf(i: {
  samples?: unknown;
  samplesPath?: unknown;
  sampleCount?: unknown;
}): Promise<Float32Array | null> {
  if (i.samples instanceof Float32Array) return i.samples;
  if (typeof i.samplesPath !== 'string' || typeof i.sampleCount !== 'number') return null;
  const { readFile } = await import('node:fs/promises');
  const bytes = await readFile(i.samplesPath);
  if (bytes.byteLength !== i.sampleCount * 4) {
    throw new Error(
      `speech recognition samples file holds ${String(bytes.byteLength)} bytes, expected ${String(i.sampleCount * 4)}`,
    );
  }
  // A Float32Array needs a 4-byte-aligned offset; copy only when it is not.
  return bytes.byteOffset % 4 === 0
    ? new Float32Array(bytes.buffer, bytes.byteOffset, i.sampleCount)
    : new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}

export async function run(input: unknown): Promise<{ chunks: AsrChunk[] }> {
  const fields = (input ?? {}) as {
    samples?: unknown;
    samplesPath?: unknown;
    sampleCount?: unknown;
    model?: unknown;
    language?: unknown;
    chunkS?: unknown;
    strideS?: unknown;
  };
  const { model, language, chunkS, strideS } = fields;
  const samples = await samplesOf(fields);
  if (
    samples === null ||
    typeof model !== 'string' ||
    typeof chunkS !== 'number' ||
    typeof strideS !== 'number'
  ) {
    throw new Error(
      'speech recognition needs { samples | samplesPath + sampleCount, model, chunkS, strideS }',
    );
  }
  const asr = await loadPipeline(model);
  const out = await asr(samples, {
    chunk_length_s: chunkS,
    stride_length_s: strideS,
    return_timestamps: true,
    task: 'transcribe',
    ...(typeof language === 'string' && language ? { language } : {}),
  });
  return {
    chunks: out.chunks ?? (out.text ? [{ timestamp: [0, null], text: out.text }] : []),
  };
}
