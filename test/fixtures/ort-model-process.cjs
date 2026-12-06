/**
 * Test fixture for test/model-process-reload.unit-spec.ts: a model script
 * the way src/ai/*.worker.ts are, with the real onnxruntime-node binding
 * (the one @xenova/transformers loads) and a one-node model
 * (identity.onnx: y = Identity(x), float[2], 72 bytes) instead of a
 * downloaded one. Plain CommonJS so Node runs it as-is in a forked process.
 *
 * Protocol (the services'): `{ id, kind, payload }` in, `{ id, ok,
 * result | error }` out. `warmup` loads the binding and builds a session,
 * `run` runs it.
 */
const { dirname, join } = require('node:path');

let session = null;
let ort = null;

function loadOrt() {
  const transformers = require.resolve('@xenova/transformers');
  return require(require.resolve('onnxruntime-node', { paths: [dirname(transformers)] }));
}

async function handle(msg) {
  if (msg.kind === 'warmup') {
    ort = loadOrt();
    session = await ort.InferenceSession.create(join(__dirname, 'identity.onnx'));
    return { ready: true, pid: process.pid };
  }
  if (msg.kind === 'run') {
    const x = new ort.Tensor('float32', Float32Array.from(msg.payload.x), [2]);
    const out = await session.run({ x });
    return Array.from(out.y.data);
  }
  throw new Error(`unknown kind ${msg.kind}`);
}

process.once('disconnect', () => process.exit(0));
process.on('message', (msg) => {
  handle(msg).then(
    (result) => process.send({ id: msg.id, ok: true, result }),
    (e) => process.send({ id: msg.id, ok: false, error: e.message }),
  );
});
