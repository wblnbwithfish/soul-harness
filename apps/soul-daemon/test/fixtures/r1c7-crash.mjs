/**
 * Crash only at an acknowledged boundary. The parent waits for the marker,
 * kills this process and observes close before inspecting the same SQLite file.
 * All lifecycle and maintenance code is loaded from the repository build.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, statSync, writeSync } from 'node:fs';
import { basename, join } from 'node:path';
import { createMemoryGraphService } from '@soul-harness/memory-graph';
import {
  createAftercareWorker,
  createKeyLedgerWorker,
  createMemoryDynamics,
} from '@soul-harness/memory-dynamics';
import {
  createRepositories,
  forgetPersonaRecordsInTx,
  migrate,
  openStore,
  walCheckpointTruncate,
  withWrite,
} from '@soul-harness/persistence';

import { loadConfig } from '../../dist/config.js';
import { SoulDaemon } from '../../dist/daemon.js';
import { createLocalKeyProvider } from '../../dist/memory-key-provider.js';
import { createLogger } from '../../dist/logger.js';

const dir = process.env.SOUL_DATA_DIR;
const phase = process.env.SOUL_TEST_C7_PHASE;
const time = Number(process.env.SOUL_TEST_C7_NOW);
assert.ok(dir && basename(dir).startsWith('sh-r1c7-') && Number.isSafeInteger(time));
const file = join(dir, 'soul.db');
const personaId = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC';
const nodeId = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AB1';
const pointer = 'subjective:c7-pointer-0001';
const contentKey = { personaId, domain: 'subjective', keyPointer: pointer };
const now = () => time;

function barrier(at) {
  assert.equal(at, phase);
  writeSync(1, JSON.stringify({ event: 'c7_barrier', at, pid: process.pid }) + '\n');
  // Do not return to the statement that would settle the claim. A lost parent
  // cannot leave a permanently blocked process.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60_000);
  process.exit(71);
}

if (phase === 'restart' || phase === 'during-recovery') {
  assert.ok(existsSync(file));
  const logger = createLogger({
    level: 'info',
    sink(line) {
      writeSync(1, line + '\n');
      if (phase === 'during-recovery' && JSON.parse(line).event === 'memory_key_destroyed') {
        barrier('during-recovery');
      }
    },
  });
  // Real startup, timer, store, provider and workers. The injected clock allows
  // the parent to restart on both sides of a lease/backoff boundary.
  const daemon = new SoulDaemon({
    config: loadConfig(process.env, process.cwd()),
    clock: () => new Date(time),
    logger,
  });
  await daemon.start();
} else {
  assert.ok(!existsSync(file));
  const store = openStore({ file });
  migrate(store);
  const repos = createRepositories(store);
  repos.personas.insert({
    id: personaId,
    displayName: 'C7',
    state: 'STOPPED',
    createdAt: time,
    updatedAt: time,
  });
  const seed = randomBytes(32);
  const keyProvider = createLocalKeyProvider(dir);
  keyProvider.open();
  keyProvider.injectKey({ ...contentKey, key: seed });
  seed.fill(0);
  const graph = createMemoryGraphService({ store, keyProvider, now });
  graph.createNode({
    id: nodeId,
    personaId,
    kind: 'Experience',
    vividness: 0.5,
    accessibility: 0.4,
    stability: 0.6,
    salience: 0.7,
    subjectiveConfidence: 0.8,
    payload: { text: 'C7-forgotten-canary', keyPointer: pointer },
  });
  assert.equal(repos.memoryKeyLedger.getByPointer(personaId, pointer).state, 'active');

  if (phase === 'invalidated') {
    const invalidate = keyProvider.invalidate.bind(keyProvider);
    keyProvider.invalidate = (input) => {
      assert.deepEqual(input, contentKey);
      assert.equal(invalidate(input), true);
      assert.throws(() => keyProvider.resolveKey(input), { code: 'memory_key_invalidated' });
      barrier('invalidated');
    };
    createMemoryDynamics({ store, keyProvider, now }).forgetPersona({ personaId });
  } else {
    const result = withWrite(store, (tx) => forgetPersonaRecordsInTx(tx, { personaId, now: time }));
    assert.equal(result.epoch, 2);
    assert.deepEqual(result.retiredKeyPointers, [pointer]);
    if (phase === 'committed') barrier('committed');

    assert.equal(phase, 'checkpointed');
    const keys = createKeyLedgerWorker({ store, keyProvider, now });
    assert.equal(keys.runOnce().contentDestroyed, 1);
    createAftercareWorker({
      store,
      now,
      hooks: {
        checkpoint() {
          const wal = file + '-wal';
          assert.ok(statSync(wal).size > 0);
          walCheckpointTruncate(store);
          assert.equal(statSync(wal).size, 0);
          barrier('checkpointed');
        },
      },
    }).runOnce();
  }
  throw new Error('expected crash boundary was not reached');
}
