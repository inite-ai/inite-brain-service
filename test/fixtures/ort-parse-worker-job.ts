/**
 * Test fixture for ParseThread `isolation: 'process'`: a decoder that loads
 * the real onnxruntime-node binding (the one @xenova/transformers loads,
 * and with it Whisper) and runs a one-node model (identity.onnx), or hangs
 * until the deadline kills it. Runs through the job-worker-runner envelope.
 *
 *   ort   — load the binding from `ortPath`, build a session from
 *           `modelPath`, run it on `x`; returns y and the pid.
 *   spin  — a synchronous infinite loop: only the deadline's kill stops it.
 *
 * The paths come in the input: this .ts runs through Node's type
 * stripping as ESM, where neither `require` nor a hoisted
 * `onnxruntime-node` (pnpm keeps it under @xenova/transformers) exists.
 */
interface Ort {
  InferenceSession: {
    create(path: string): Promise<{
      run(feeds: Record<string, unknown>): Promise<Record<string, { data: Float32Array }>>;
    }>;
  };
  Tensor: new (type: string, data: Float32Array, dims: number[]) => unknown;
}

export async function run(input: unknown): Promise<unknown> {
  const i = (input ?? {}) as { mode?: string; ortPath?: string; modelPath?: string; x?: number[] };
  if (i.mode === 'spin') {
    for (;;) {
      // never returns
    }
  }
  const mod = (await import(i.ortPath ?? 'onnxruntime-node')) as Ort & { default?: Ort };
  const ort = mod.default ?? mod;
  const session = await ort.InferenceSession.create(i.modelPath ?? '');
  const out = await session.run({
    x: new ort.Tensor('float32', Float32Array.from(i.x ?? [0, 0]), [2]),
  });
  return { y: Array.from(out.y!.data), pid: process.pid };
}
