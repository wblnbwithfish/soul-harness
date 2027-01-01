/** Optional LocalSemanticScorer. Only the caller chooses a trusted encoder installation. */
import { isAbsolute } from 'node:path';
import { Worker } from 'node:worker_threads';
import { acceptAssociationHit, assess } from './strengths.mjs';

function failed() {
  return new Error('local encoder unavailable');
}
function valid(text) {
  return typeof text === 'string' && text.trim() && Buffer.byteLength(text) <= 1024;
}

// Export the uncalibrated values for the synthetic benchmark only. Never send them to the daemon.
export async function cosines(home, query, passages, signal) {
  if (
    typeof home !== 'string' ||
    !isAbsolute(home) ||
    signal.aborted ||
    !valid(query) ||
    !Array.isArray(passages) ||
    passages.length > 32 ||
    !passages.every(valid) ||
    passages.reduce((n, t) => n + Buffer.byteLength(t), 0) > 16384
  )
    throw failed();
  if (!passages.length) return [];
  const worker = new Worker(new URL('./worker.mjs', import.meta.url), {
    workerData: { home, query, passages },
    env: {},
    execArgv: [],
    stdout: true,
    stderr: true,
  });
  worker.stdout.resume();
  worker.stderr.resume();
  let abort;
  try {
    const values = await new Promise((resolve, reject) => {
      abort = () => reject(failed());
      worker.once('error', abort);
      worker.once('exit', abort);
      worker.once('messageerror', abort);
      worker.once('message', resolve);
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
    });
    if (
      signal.aborted ||
      !Array.isArray(values) ||
      values.length !== passages.length ||
      values.some((n) => !Number.isFinite(n) || Math.abs(n) > 1)
    )
      throw failed();
    return values;
  } finally {
    signal.removeEventListener('abort', abort);
    await worker.terminate();
  }
}

/** @returns {import('@soul-harness/adapter-sdk').LocalSemanticScorer} */
export function localScorer(home) {
  const score = async (query, passages, signal) =>
    assess(query, passages, await cosines(home, query, passages, signal)).scores;
  return Object.assign(score, { acceptAssociationHit });
}
