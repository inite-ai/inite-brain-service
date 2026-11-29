/**
 * Whisper transcription, run inside the ASR adapter's dedicated worker
 * thread (#1005, see ./parse-thread.ts). transformers.js computes the mel
 * spectrogram and runs the decode loop on whatever thread calls it; on the
 * main thread a recording froze every request and job for minutes. Here
 * it blocks only this thread, and the adapter's deadline terminates it.
 *
 * Contract (job-worker-runner envelope):
 * `run({ samples, model, language, chunkS, strideS })` → `{ chunks }`,
 * Whisper's timed pieces. `samples` is 16 kHz mono Float32Array,
 * transferred (not copied) by the adapter; the chunking comes from the
 * adapter too, so the fingerprint and the decode can never disagree.
 *
 * The pipeline is loaded once per thread and kept, so a second recording
 * does not reload the model; a deadline kills the thread and the model
 * with it, and the next call loads it again.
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

export async function run(input: unknown): Promise<{ chunks: AsrChunk[] }> {
  const { samples, model, language, chunkS, strideS } = (input ?? {}) as {
    samples?: unknown;
    model?: unknown;
    language?: unknown;
    chunkS?: unknown;
    strideS?: unknown;
  };
  if (
    !(samples instanceof Float32Array) ||
    typeof model !== 'string' ||
    typeof chunkS !== 'number' ||
    typeof strideS !== 'number'
  ) {
    throw new Error('speech recognition needs { samples, model, chunkS, strideS }');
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
