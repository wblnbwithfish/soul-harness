/** One short-lived worker per scoring request. No shared state across personas. */
import { workerData, parentPort } from 'node:worker_threads';
import { createRequire } from 'node:module';
import { join, sep } from 'node:path';
import { readFileSync, realpathSync } from 'node:fs';
import { files, readAsset } from './assets.mjs';

const { home, query, passages } = workerData;
const install = join(home, 'node_modules');
const load = createRequire(join(home, 'package.json'));
function dependency(id, name, version) {
  const lib = realpathSync(join(install, name));
  const meta = JSON.parse(readFileSync(join(lib, 'package.json'), 'utf8'));
  if (
    meta.version !== version ||
    meta.name !== name ||
    !realpathSync(load.resolve(id)).startsWith(lib + sep)
  )
    throw new Error('unexpected model runtime');
  return load(id);
}

globalThis.fetch = () => {
  throw new Error('offline only');
};
const [model, vocab, config] = files.map((file) => readAsset(join(home, 'assets'), file));
const { Tokenizer } = dependency('@huggingface/tokenizers', '@huggingface/tokenizers', '0.3.0');
const ort = dependency('onnxruntime-web/wasm', 'onnxruntime-web', '1.24.3');
ort.env.wasm.numThreads = 1;
ort.env.wasm.proxy = false;
ort.env.logLevel = 'error';
const tokenizer = new Tokenizer(JSON.parse(vocab.toString()), JSON.parse(config.toString()));
const session = await ort.InferenceSession.create(model, {
  executionProviders: ['wasm'],
  enableCpuMemArena: false,
  logSeverityLevel: 3,
});

async function encode(text) {
  const tokens = tokenizer.encode(text);
  const ids = tokens.ids;
  if (ids.length > 512 || ids[0] !== 101 || ids.at(-1) !== 102)
    throw new Error('unexpected token sequence');
  if (!ids.some((id) => id > 103) || !/[\p{L}\p{N}]/u.test(text)) return null;
  const tensor = (x) => new ort.Tensor('int64', BigInt64Array.from(x, BigInt), [1, x.length]);
  const inputs = {
    input_ids: tensor(ids),
    attention_mask: tensor(tokens.attention_mask),
    token_type_ids: tensor(tokens.token_type_ids ?? ids.map(() => 0)),
  };
  let output;
  try {
    ({ last_hidden_state: output } = await session.run(inputs, ['last_hidden_state']));
    if (
      output.type !== 'float32' ||
      output.dims.length !== 3 ||
      output.dims[0] !== 1 ||
      output.dims[1] !== ids.length ||
      output.dims[2] !== 512
    )
      throw new Error('unexpected embedding shape');
    // BGE short-to-short retrieval. First token, L2 normalized, no query instruction.
    const cls = output.data.slice(0, 512);
    const norm = Math.hypot(...cls);
    if (!Number.isFinite(norm) || norm === 0) throw new Error('unexpected embedding norm');
    for (let i = 0; i < cls.length; i++) cls[i] /= norm;
    return cls;
  } finally {
    for (const item of Object.values(inputs)) {
      item.data.fill(0n);
      item.dispose();
    }
    if (output) {
      output.data.fill(0);
      output.dispose();
    }
    ids.fill(0);
  }
}

async function measure() {
  const ref = await encode(query);
  if (!ref) return passages.map(() => 0);
  try {
    const result = [];
    for (const text of passages) {
      const vector = await encode(text);
      if (!vector) {
        result.push(0);
        continue;
      }
      const dot = vector.reduce((sum, x, i) => sum + x * ref[i], 0);
      vector.fill(0);
      result.push(Math.min(1, Math.max(-1, dot)));
    }
    return result;
  } finally {
    ref.fill(0);
  }
}
let values;
try {
  values = await measure();
} finally {
  await session.release();
}
parentPort.postMessage(values);
