/**
 * Cross-package consumer check — runtime half.
 *
 * Imports the packages by name (resolved through the workspace link) and asserts
 * that the built ESM entry actually exposes the intended surface. Runs after
 * `pnpm run build`, so it validates `dist/`, not the sources.
 *
 * For persistence this goes further than symbol sniffing: it opens a real
 * database file, runs the shipped migrations (proving `defaultMigrationsDir`
 * resolves correctly from `dist/`), writes through a repository, saves and reads
 * a checkpoint, and closes. That is the "future Runtime consumes this package"
 * claim, executed.
 */

import assert from 'node:assert/strict';
import { randomBytes as cryptoRandomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clearTimeout, setTimeout } from 'node:timers';

import {
  CAPABILITY_SCOPES,
  ERROR_MESSAGES,
  MEMORY_KIND_SEEDS,
  SCHEMAS,
  SCHEMA_IDS,
  STIMULUS_INPUT_VERSION,
  isCoreId,
  isMemoryNodeId,
  isPersonaId,
  isTaskId,
  isRetryableErrorCode,
  stimulusInputV1Schema,
} from '@soul-harness/contracts';
import * as activation from '@soul-harness/activation';
import * as attention from '@soul-harness/attention';
import * as factualRecord from '@soul-harness/factual-record';
import * as memoryGraph from '@soul-harness/memory-graph';
import * as memoryDynamics from '@soul-harness/memory-dynamics';
import * as perception from '@soul-harness/perception';
import * as persistence from '@soul-harness/persistence';
import * as runtime from '@soul-harness/runtime';

assert.equal(
  SCHEMA_IDS.length,
  Object.keys(SCHEMAS).length,
  'SCHEMA_IDS and SCHEMAS must stay one-to-one',
);
assert.equal(SCHEMA_IDS.includes('soul.ws.v2.auth'), true, 'v2 auth schema must be registered');
assert.equal(
  SCHEMA_IDS.includes('soul.ws.v2.shutting_down'),
  true,
  'v2 shutdown schema must be registered',
);
assert.equal(STIMULUS_INPUT_VERSION, 'soul.stimulus.input.v1');
assert.equal(SCHEMA_IDS.length, 34, 'SH-015 adds two local association messages');
for (const id of [
  'soul.memory.node.v1',
  'soul.memory.encode.proposal.v1',
  'soul.memory.read.response.v1',
  'soul.memory.association.request.v1',
  'soul.memory.association.response.v1',
  'soul.memory.rendered_view.v1',
  'soul.factual.gate.request.v1',
  'soul.factual.gate.response.v1',
]) {
  assert.equal(SCHEMA_IDS.includes(id), true, `${id} must be registered`);
}
assert.deepEqual(CAPABILITY_SCOPES, ['memory:read', 'memory:propose', 'factual:gate']);
assert.equal(MEMORY_KIND_SEEDS.includes('Experience'), true);
assert.equal(isMemoryNodeId('mem_01JQ8Z6B7P9R1T3V5X7Z9A2BDF'), true);
assert.equal(isRetryableErrorCode('factual_gate_denied'), false);
assert.equal(ERROR_MESSAGES.memory_proposal_stale, 'memory proposal is stale');
assert.equal(stimulusInputV1Schema.$id, 'soul.stimulus.input.v1');
assert.equal(isPersonaId('psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC'), true);
assert.equal(isCoreId('tsk_01JQ8Z6B7P9R1T3V5X7Z9A2BDF'), false);
assert.equal(ERROR_MESSAGES.schema_invalid, 'envelope failed schema validation');

// --- the published surface must not leak internals ---------------------------

for (const internal of [
  'databaseOf',
  'readDatabaseOf',
  'setReadGuardFaultForTests',
  'takeReadGuardFault',
  'createGuardedStatement',
  'currentTransactionMode',
  'assertStoreUsable',
]) {
  assert.equal(internal in persistence, false, `${internal} must not be exported`);
}

// E2 storage-foundation exports must be present.
assert.equal(persistence.KEY_DOMAINS.includes('subjective'), true);
assert.equal(persistence.KEY_DOMAINS.includes('factual'), true);
assert.equal(persistence.KEY_DOMAINS.includes('archive'), false);
assert.equal(persistence.isKeyPointerFor('subjective', 'subjective:key-00000001'), true);
assert.equal(persistence.isKeyPointerFor('factual', 'subjective:key-00000001'), false);
assert.equal(typeof persistence.walCheckpointTruncate, 'function');

const { createRepositories, isPersistenceError, migrate, openStore, withRead, withWrite } =
  persistence;

const PERSONA = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC';
const NOW = 1_731_700_000_000;
const dir = mkdtempSync(join(tmpdir(), 'sh-consumer-'));

let cleanupErrorToRethrow = null;

try {
  const store = openStore({ file: join(dir, 'soul.db') });

  const result = migrate(store);
  const expectedMigrations = persistence
    .loadMigrationsFromDir(persistence.defaultMigrationsDir())
    .map((migration) => migration.version);
  assert.deepEqual(result.applied, expectedMigrations, 'the shipped migrations must apply');
  assert.equal(result.currentVersion, expectedMigrations.at(-1));
  assert.equal(result.currentVersion, 17, 'SH-015 must migrate through 0017');

  const repos = createRepositories(store);
  assert.equal(typeof repos.events.setAttentionOutcome, 'function');
  assert.equal(typeof repos.memoryEncodes.write, 'function');
  repos.personas.insert({
    id: PERSONA,
    displayName: 'Consumer',
    state: 'RUNNING',
    createdAt: NOW,
    updatedAt: NOW,
  });
  repos.runtimeState.upsert({ personaId: PERSONA, state: 'RUNNING', epoch: 1, updatedAt: NOW });
  repos.checkpoints.save({
    personaId: PERSONA,
    epoch: 1,
    refs: { cursor: 'consumer:0' },
    updatedAt: NOW + 1,
  });

  const loaded = repos.checkpoints.load(PERSONA);
  assert.equal(loaded.status, 'present');
  assert.equal(loaded.stored.checkpoint.refs.cursor, 'consumer:0');
  assert.equal(repos.personas.getById(PERSONA).displayName, 'Consumer');
  assert.equal(repos.personas.getById(PERSONA).securityMode, 'subjective_forgetting');

  // SH-013 E2 storage foundation smoke: memory graph, activation, factual, gate audit.
  const NODE_A = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0ABC';
  const NODE_B = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0ABD';
  const FRAG_A = 'frg_01JQ8Z3K5M7P9R2T4V6X8Z0ABC';
  const EDGE_A = 'edg_01JQ8Z3K5M7P9R2T4V6X8Z0ABC';
  const EVENT_A = 'evt_01JQ8Z3K5M7P9R2T4V6X8Z0ABC';
  const OTHER_PERSONA = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABD';
  const RECORD_A = 'fact-record-a';
  const SUBJECTIVE_KEY = 'subjective:key-00000001';
  const FACTUAL_KEY = 'factual:key-00000001';
  const bytes = new Uint8Array([1, 2, 3, 250]);
  const emotion = {
    schema: 'soul.memory.emotion.v1',
    vector: [0.25, -0.5, 1],
    labels: ['positive', 'mixed'],
  };

  // B1/B2 contract: a keyed content row inserts through a staged ledger
  // reservation, and every encrypted content row owns its own pointer
  // (OD-9=A) — the fragment uses a second pointer, not NODE_A's.
  const nodeKeyOwner = 'consumer:node-a-payload';
  repos.memoryKeyLedger.stage({
    personaId: PERSONA,
    keyPointer: SUBJECTIVE_KEY,
    reservationOwner: nodeKeyOwner,
  });
  const node = repos.memoryNodes.insert({
    id: NODE_A,
    personaId: PERSONA,
    sourceEventId: EVENT_A,
    kind: 'EventMemory',
    payloadEnc: bytes,
    keyId: SUBJECTIVE_KEY,
    keyReservationOwner: nodeKeyOwner,
    vividness: 0.5,
    accessibility: 0.4,
    stability: 0.6,
    salience: 0.7,
    subjectiveConfidence: 0.8,
    sourceImpression: 'direct',
    sourceGroup: 'group-1',
    causalRootId: null,
    emotionJson: emotion,
    subjectiveTime: 'today',
    contentEpoch: 1,
    stateVersion: 0,
    lifecycle: 'ACTIVE',
    createdAt: NOW,
    updatedAt: NOW,
  });
  assert.equal(node.id, NODE_A);
  assert.equal(Array.from(node.payloadEnc).join(','), '1,2,3,250');
  assert.equal(node.emotionJson.schema, 'soul.memory.emotion.v1');
  assert.equal(repos.memoryNodes.getById(OTHER_PERSONA, NODE_A), null);
  repos.memoryNodes.insert({
    ...node,
    id: NODE_B,
    payloadEnc: null,
    keyId: null,
    emotionJson: null,
  });
  // R1-B2.R2: updateCas returns { updated, retiredKeyPointer } on success.
  const cas = repos.memoryNodes.updateCas({
    personaId: PERSONA,
    id: NODE_A,
    expectedStateVersion: 0,
    expectedContentEpoch: 1,
    changes: { vividness: 0.9, lifecycle: 'FADING', contentEpoch: 2 },
    updatedAt: NOW + 10,
  });
  assert.equal(cas.retiredKeyPointer, null);
  assert.equal(cas.updated.stateVersion, 1);
  assert.equal(cas.updated.contentEpoch, 2);
  assert.equal(
    repos.memoryNodes.updateCas({
      personaId: PERSONA,
      id: NODE_A,
      expectedStateVersion: 0,
      changes: { vividness: 0.1 },
      updatedAt: NOW + 20,
    }),
    null,
  );

  const fragmentKey = 'subjective:key-00000002';
  const fragmentKeyOwner = 'consumer:frag-a-content';
  repos.memoryKeyLedger.stage({
    personaId: PERSONA,
    keyPointer: fragmentKey,
    reservationOwner: fragmentKeyOwner,
  });
  const fragment = repos.memoryFragments.insert({
    id: FRAG_A,
    personaId: PERSONA,
    nodeId: NODE_A,
    ordinal: 1,
    contentEnc: bytes,
    keyId: fragmentKey,
    keyReservationOwner: fragmentKeyOwner,
  });
  assert.equal(fragment.nodeId, NODE_A);
  const edge = repos.memoryEdges.insert({
    id: EDGE_A,
    personaId: PERSONA,
    srcId: NODE_A,
    dstId: NODE_B,
    relation: 'CausedBy',
    weight: 0.5,
    gain: 0.1,
    decay: 0.2,
    directional: false,
    stateVersion: 0,
  });
  assert.equal(edge.directional, false);

  assert.equal(
    repos.activationStates.replaceForPersona(PERSONA, [
      { nodeId: NODE_A, activation: 0.5, updatedTick: 1 },
    ]),
    1,
  );
  assert.equal(repos.activationStates.listPageByPersona({ personaId: PERSONA }).length, 1);
  assert.equal(repos.activationStates.clear(PERSONA), 1);

  const factual = repos.factualRecords.insert({
    id: RECORD_A,
    personaId: PERSONA,
    contentEnc: bytes,
    encKeyId: FACTUAL_KEY,
    sourceEventId: EVENT_A,
    ciphertextSha256: 'a'.repeat(64),
    createdAt: NOW,
    updatedAt: NOW,
  });
  assert.equal(factual.id, RECORD_A);
  assert.equal(repos.factualRecords.getById(OTHER_PERSONA, RECORD_A), null);
  const audit = repos.factualGateAudits.append({
    personaId: PERSONA,
    recordId: RECORD_A,
    at: NOW,
    caller: 'gate:consumer',
    resultCode: 'granted',
  });
  assert.equal(audit.resultCode, 'granted');
  assert.equal(repos.factualGateAudits.listPageByPersona({ personaId: PERSONA }).length, 1);

  const checkpointResult = persistence.walCheckpointTruncate(store);
  assert.equal(typeof checkpointResult.logFrames, 'number');
  assert.equal(typeof checkpointResult.checkpointedFrames, 'number');

  // Transaction surface: no arbitrary SQL entry point, read scopes are read-only.
  withWrite(store, (tx) => {
    assert.equal('exec' in tx, false, 'Tx must not expose exec');
  });

  const readCount = withRead(
    store,
    (tx) => tx.prepare('SELECT count(*) AS n FROM personas').get().n,
  );
  assert.equal(readCount, 1);

  let rejected = false;
  try {
    withRead(store, (tx) => tx.prepare('INSERT INTO personas (id) VALUES (?)').run('psn_x'));
  } catch (error) {
    rejected = isPersistenceError(error) && error.code === 'statement_blocked';
  }
  assert.equal(rejected, true, 'read scope must refuse writes');

  store.close();
  assert.throws(
    () => repos.personas.getById(PERSONA),
    (error) => isPersistenceError(error) && error.code === 'store_closed',
  );
} finally {
  // Best-effort cleanup: on Windows, node:sqlite may still hold the temp DB
  // file handle for a short window after store.close(), making rmSync throw
  // EPERM even with retries. The checks have already completed at this point,
  // so a failed cleanup must not mask a passing run (SH-013 E7.R1-B2).
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  } catch (cleanupError) {
    if (cleanupError?.code !== 'EPERM') cleanupErrorToRethrow = cleanupError;
    else console.log('[warn] temporary-dir cleanup hit Windows EPERM flake; checks already passed');
  }
}
if (cleanupErrorToRethrow !== null) {
  throw cleanupErrorToRethrow;
}

// --- runtime: allocator, persona lifecycle, and in-process ingress ----------

for (const absent of ['createRuntime', 'enqueueTask', 'recover', 'checkpointAll']) {
  assert.equal(absent in runtime, false, `${absent} must not be exported yet`);
}

assert.equal('acceptStimulus' in runtime, false, 'acceptStimulus is a method, not a free function');
assert.equal(typeof runtime.createStimulusIngress, 'function');
assert.equal(runtime.DEDUPE_BODY_UNVERIFIABLE_METRIC, 'dedupe.body_unverifiable');

assert.equal(typeof runtime.createPersonaLifecycle, 'function');
assert.equal(runtime.PERSONA_DISPLAY_NAME_MAX_LENGTH, 128);

const allocated = runtime.allocatePersonaId();
assert.equal(typeof allocated, 'string');
assert.equal(allocated.length, 30);
assert.equal(isPersonaId(allocated), true);
assert.equal(isCoreId(runtime.allocateTaskId()), false);
assert.equal(isTaskId(runtime.allocateTaskId()), true);
assert.equal(runtime.ID_ALLOCATION_MAX_ATTEMPTS, 8);
assert.equal(runtime.ID_ENTROPY_BYTES, 10);

const fixed = runtime.allocateEventId({
  now: () => 0,
  randomBytes: () => new Uint8Array(10),
});
assert.equal(fixed, `evt_${'0'.repeat(26)}`);

let occupied = true;
const retried = runtime.allocateEventId({
  now: () => 0,
  randomBytes: () => {
    const bytes = new Uint8Array(10);
    bytes[0] = occupied ? 1 : 2;
    return bytes;
  },
  isOccupied: () => {
    const taken = occupied;
    occupied = false;
    return taken;
  },
});
assert.notEqual(retried, fixed);
assert.equal(isCoreId(retried), true);

assert.throws(
  () =>
    runtime.allocateRunId({
      now: () => 0,
      randomBytes: () => new Uint8Array(10),
      isOccupied: () => true,
      maxAttempts: 2,
    }),
  (error) => runtime.isRuntimeError(error) && error.code === 'id_collision',
);

const runtimeDir = mkdtempSync(join(tmpdir(), 'sh-consumer-runtime-'));
try {
  const runtimeStore = persistence.openStore({ file: join(runtimeDir, 'soul.db') });
  persistence.migrate(runtimeStore);
  const noop = { debug() {}, info() {}, warn() {}, error() {} };
  const life = runtime.createPersonaLifecycle({
    store: runtimeStore,
    logger: noop,
    bootId: 'consumer-boot',
  });
  const created = await life.createPersona({ displayName: 'Consumer' });
  assert.equal(isPersonaId(created.id), true);
  assert.equal(created.state, 'CREATED');
  assert.equal(created.epoch, 1);
  assert.equal(created.version, 0);
  const started = await life.startPersona(created.id);
  assert.equal(started.state, 'RUNNING');
  assert.equal(started.version, 2);
  assert.equal(started.bootId, 'consumer-boot');
  assert.equal(started.epoch, 1);
  assert.equal(started.runtimeState.epoch, 1);
  const suspended = await life.suspendPersona(created.id);
  assert.equal(suspended.state, 'SUSPENDED');
  const resumed = await life.resumePersona(created.id);
  assert.equal(resumed.state, 'RUNNING');
  const stopped = await life.stopPersona(created.id);
  assert.equal(stopped.state, 'STOPPED');
  assert.equal(stopped.version, 6);
  const restored = life.restorePersona(created.id);
  assert.equal(restored.id, created.id);
  assert.equal(life.listPersonas().length, 1);
  await life.startPersona(created.id);
  await assert.rejects(
    life.startPersona(created.id),
    (error) => runtime.isRuntimeError(error) && error.code === 'illegal_transition',
  );
  const bus = runtime.createStimulusIngress({
    store: runtimeStore,
    logger: noop,
    now: () => 8_000,
    config: { queueCapacity: 2, bufferTtlMs: 1_000, personaAdmissionCapacity: 8 },
  });
  const canary = 'consumer-canary-body';
  const accepted = await bus.acceptStimulus({
    stimulus: {
      schema: STIMULUS_INPUT_VERSION,
      personaId: created.id,
      adapterId: 'minecraft',
      source: 'minecraft.chat',
      adapterEventRef: 'mc-consumer',
      requestNonce: 'NQ7xK2mR9tVb4Wc8',
      payload: { kind: 'mc.world', version: 1, text: canary },
    },
  });
  assert.equal(accepted.outcome, 'accepted');
  assert.equal(accepted.audited, false);
  assert.equal(accepted.receivedAt, 8_000);
  assert.equal(accepted.archiveState, 'none');
  const again = await bus.acceptStimulus({
    stimulus: {
      schema: STIMULUS_INPUT_VERSION,
      personaId: created.id,
      adapterId: 'minecraft',
      source: 'minecraft.chat',
      adapterEventRef: 'mc-consumer',
      requestNonce: 'NQ7xK2mR9tVb4Wc8',
      payload: { kind: 'mc.world', version: 1, text: 'different-body' },
    },
  });
  assert.equal(again.outcome, 'duplicate');
  assert.equal(again.eventId, accepted.eventId);
  assert.equal(again.bodyVerified, false);
  assert.equal(bus.metrics()[runtime.DEDUPE_BODY_UNVERIFIABLE_METRIC], 1);
  const buffered = bus.readBuffered(created.id, accepted.eventId);
  assert.equal(buffered.payload.text, canary);
  const stored = persistence
    .createRepositories(runtimeStore)
    .events.getById({ personaId: created.id, id: accepted.eventId });
  assert.equal(stored.status, 'accepted');
  assert.equal(stored.archiveState, 'none');
  assert.equal(stored.summary, null);
  assert.equal(JSON.stringify(stored).includes(canary), false);
  bus.close();
  runtimeStore.close();
} finally {
  rmSync(runtimeDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}

// --- runtime: SH-008D D2/D3/D4 — Recovery, Scheduler, and the Store lease ----

for (const internal of ['acquireStoreLease', 'hasStoreLease']) {
  assert.equal(internal in runtime, false, `${internal} must not be exported`);
}
assert.equal(typeof runtime.recoverRuntime, 'function');
assert.equal(typeof runtime.createScheduler, 'function');

const POLICY = { maxAttempts: 3, retryBackoffMs: 0 };
const noop = { debug() {}, info() {}, warn() {}, error() {} };
const noopTimers = { setTimeout: () => 0, clearTimeout: () => {} };
const TASK_ID = `tsk_${'0'.repeat(24)}01`;
const EVENT_ID = `evt_${'0'.repeat(24)}02`;

const openConsumerStore = (prefix) => {
  const dir = mkdtempSync(join(tmpdir(), `sh-consumer-${prefix}-`));
  const store = persistence.openStore({ file: join(dir, 'soul.db') });
  persistence.migrate(store);
  return { dir, store, repos: persistence.createRepositories(store) };
};
const closeConsumerStore = ({ dir, store }) => {
  store.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
};

// 3.1 Recovery against a real migrated database, through the built package.
{
  const fixture = openConsumerStore('recovery');
  try {
    const report = await runtime.recoverRuntime({
      store: fixture.store,
      logger: noop,
      policy: POLICY,
      now: () => NOW,
    });
    assert.equal(report.incomplete, null, 'empty database recovery must be complete');
    assert.deepEqual(report.tasks, { requeued: 0, failed: 0 });
    assert.deepEqual(report.events, { expired: 0 });
    assert.equal(report.personasScanned, 0);
  } finally {
    closeConsumerStore(fixture);
  }
}

// 3.2 Scheduler lifecycle, through the built package.
{
  const fixture = openConsumerStore('scheduler');
  try {
    fixture.repos.personas.insert({
      id: PERSONA,
      displayName: 'Scheduler consumer',
      state: 'RUNNING',
      createdAt: NOW,
      updatedAt: NOW,
    });
    const scheduler = runtime.createScheduler({
      store: fixture.store,
      logger: noop,
      policy: POLICY,
      handlers: { 'thought.run': () => undefined },
      now: () => NOW,
      timers: noopTimers,
    });
    assert.equal(scheduler.state, 'created');
    scheduler.start();
    assert.equal(scheduler.state, 'running');
    await scheduler.stop();
    assert.equal(scheduler.state, 'stopped');
    assert.deepEqual(scheduler.stats(), { state: 'stopped', activeHandlers: 0, activeUnits: 0 });
    assert.throws(
      () => scheduler.start(),
      (error) => runtime.isRuntimeError(error) && error.code === 'illegal_transition',
    );
    await scheduler.stop(); // repeated stop is idempotent
  } finally {
    closeConsumerStore(fixture);
  }
}

// 3.3-A Scheduler lease blocks Recovery, and Recovery runs after stop.
{
  const fixture = openConsumerStore('lease-a');
  try {
    fixture.repos.personas.insert({
      id: PERSONA,
      displayName: 'Lease A',
      state: 'RUNNING',
      createdAt: NOW,
      updatedAt: NOW,
    });
    fixture.repos.tasks.insertQueuedTask({
      id: TASK_ID,
      personaId: PERSONA,
      kind: 'thought.run',
      channel: 'inner',
    });
    fixture.repos.events.commitP1Envelope({
      id: EVENT_ID,
      personaId: PERSONA,
      source: 'minecraft.chat',
      adapterId: 'minecraft',
      adapterEventRef: 'lease-a-1',
      receivedAt: NOW,
      updatedAt: NOW,
      admissionEpoch: 1,
      outcome: { status: 'accepted' },
    });
    const scheduler = runtime.createScheduler({
      store: fixture.store,
      logger: noop,
      policy: POLICY,
      handlers: { 'thought.run': () => undefined },
      now: () => NOW,
      timers: noopTimers,
    });
    const tasksBefore = fixture.repos.tasks.listByPersonaState({
      personaId: PERSONA,
      state: 'queued',
    });
    const eventBefore = fixture.repos.events.getById({ personaId: PERSONA, id: EVENT_ID });
    await assert.rejects(
      runtime.recoverRuntime({
        store: fixture.store,
        logger: noop,
        policy: POLICY,
        now: () => NOW,
      }),
      (error) => runtime.isRuntimeError(error) && error.code === 'illegal_transition',
    );
    assert.deepEqual(
      fixture.repos.tasks.listByPersonaState({ personaId: PERSONA, state: 'queued' }),
      tasksBefore,
      'a rejected Recovery must not change task rows',
    );
    assert.deepEqual(
      fixture.repos.events.getById({ personaId: PERSONA, id: EVENT_ID }),
      eventBefore,
      'a rejected Recovery must not change event rows',
    );
    await scheduler.stop();
    const report = await runtime.recoverRuntime({
      store: fixture.store,
      logger: noop,
      policy: POLICY,
      now: () => NOW,
    });
    assert.equal(report.incomplete, null, 'Recovery must run after Scheduler stop');
  } finally {
    closeConsumerStore(fixture);
  }
}

// 3.3-B Recovery lease blocks Scheduler creation inside the scan body.
//
// The `recovery_started` logger callback is invoked by `runRecovery` after the
// wrapper acquired the lease and before the scan queries run. Attempting to
// create the Scheduler from that callback is therefore a deterministic in-body
// probe: no sleep, no race, and no test-only production API.
{
  const fixture = openConsumerStore('lease-b');
  let reentrantScheduler = null;
  try {
    let startedCalls = 0;
    let reentrantError = null;
    const reentrantLogger = {
      debug() {},
      info(event) {
        if (event !== 'recovery_started') {
          return;
        }
        startedCalls += 1;
        try {
          reentrantScheduler = runtime.createScheduler({
            store: fixture.store,
            logger: noop,
            policy: POLICY,
            handlers: { 'thought.run': () => undefined },
            now: () => NOW,
            timers: noopTimers,
          });
        } catch (error) {
          // The probe must never escape the logger callback.
          reentrantError = error;
        }
      },
      warn() {},
      error() {},
    };

    const report = await runtime.recoverRuntime({
      store: fixture.store,
      logger: reentrantLogger,
      policy: POLICY,
      now: () => NOW,
    });

    assert.equal(startedCalls, 1, 'recovery_started must fire exactly once');
    assert.notEqual(reentrantError, null, 'Scheduler creation inside Recovery must fail');
    assert.equal(runtime.isRuntimeError(reentrantError), true);
    assert.equal(reentrantError.code, 'illegal_transition');
    assert.equal(report.incomplete, null);

    const scheduler = runtime.createScheduler({
      store: fixture.store,
      logger: noop,
      policy: POLICY,
      handlers: { 'thought.run': () => undefined },
      now: () => NOW,
      timers: noopTimers,
    });
    assert.equal(scheduler.state, 'created');
    await scheduler.stop();
    assert.equal(scheduler.state, 'stopped');
  } finally {
    if (reentrantScheduler !== null) {
      await reentrantScheduler.stop();
    }
    closeConsumerStore(fixture);
  }
}

// 3.4 The lease is held until stop finishes, not released when stop begins.
{
  const fixture = openConsumerStore('lease-stop');
  try {
    fixture.repos.personas.insert({
      id: PERSONA,
      displayName: 'Lease stop',
      state: 'RUNNING',
      createdAt: NOW,
      updatedAt: NOW,
    });
    fixture.repos.tasks.insertQueuedTask({
      id: TASK_ID,
      personaId: PERSONA,
      kind: 'thought.run',
      channel: 'inner',
    });
    let releaseHandler;
    const gate = new Promise((resolve) => {
      releaseHandler = resolve;
    });
    const scheduler = runtime.createScheduler({
      store: fixture.store,
      logger: noop,
      policy: POLICY,
      handlers: { 'thought.run': () => gate },
      now: () => NOW,
      timers: noopTimers,
    });
    scheduler.start();
    await scheduler.tick();
    assert.equal(scheduler.stats().activeHandlers, 1);

    const stopping = scheduler.stop();
    assert.equal(scheduler.state, 'stopping');
    await assert.rejects(
      runtime.recoverRuntime({
        store: fixture.store,
        logger: noop,
        policy: POLICY,
        now: () => NOW,
      }),
      (error) => runtime.isRuntimeError(error) && error.code === 'illegal_transition',
    );

    releaseHandler();
    await stopping;
    assert.equal(scheduler.state, 'stopped');
    assert.equal(scheduler.stats().activeHandlers, 0);
    const report = await runtime.recoverRuntime({
      store: fixture.store,
      logger: noop,
      policy: POLICY,
      now: () => NOW,
    });
    assert.equal(report.incomplete, null, 'lease must be released only after stop completes');
  } finally {
    closeConsumerStore(fixture);
  }
}

// 3.5 A claimed task that dies RUNNING is requeued, claimed again under a new
// run id, and completed by the Scheduler itself.
//
// The first claim runs in a child process that exits without settling, which
// is the crash. The stale run is rejected while the second claim is still
// RUNNING. The handler is then released so the Scheduler, not the test, writes
// the completion.
{
  const dir = mkdtempSync(join(tmpdir(), 'sh-consumer-redispatch-'));
  const file = join(dir, 'soul.db');
  const taskId = `tsk_${'0'.repeat(24)}09`;
  const opened = persistence.openStore({ file });
  persistence.migrate(opened);
  const seeded = persistence.createRepositories(opened);
  seeded.personas.insert({
    id: PERSONA,
    displayName: 'Redispatch',
    state: 'RUNNING',
    createdAt: NOW,
    updatedAt: NOW,
  });
  seeded.tasks.insertQueuedTask({
    id: taskId,
    personaId: PERSONA,
    kind: 'thought.run',
    channel: 'inner',
  });
  opened.close();

  const childSource = `import * as persistence from '@soul-harness/persistence';
import * as runtime from '@soul-harness/runtime';

const file = process.argv[1];
const personaId = process.argv[2];
const taskId = process.argv[3];
const store = persistence.openStore({ file });
const repos = persistence.createRepositories(store);
const scheduler = runtime.createScheduler({
  store,
  logger: { debug() {}, info() {}, warn() {}, error() {} },
  policy: { maxAttempts: 3, retryBackoffMs: 0 },
  handlers: { 'thought.run': () => new Promise(() => {}) },
  now: () => ${NOW},
  timers: { setTimeout: () => 0, clearTimeout: () => {} },
});
scheduler.start();
await scheduler.tick();
const row = repos.tasks.getById({ personaId, id: taskId });
if (row === null || row.state !== 'running' || row.runId === null) {
  console.error('claim did not leave a running row');
  process.exit(1);
}
process.stdout.write(JSON.stringify({ state: row.state, attempt: row.attempt, runId: row.runId }));
try { store.close(); } catch { /* the process is exiting */ }
process.exit(0);
`;

  const claimed = await new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ['--input-type=module', '--eval', childSource, file, PERSONA, taskId],
      { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 10_000);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(`crash claim exited ${code}: ${stderr}`));
        return;
      }
      resolve(JSON.parse(stdout));
    });
  });

  assert.equal(claimed.state, 'running');
  assert.equal(claimed.attempt, 1);
  assert.equal(typeof claimed.runId, 'string');
  const runA = claimed.runId;

  const store = persistence.openStore({ file });
  try {
    const repos = persistence.createRepositories(store);
    const report = await runtime.recoverRuntime({
      store,
      logger: noop,
      policy: POLICY,
      now: () => NOW,
    });
    assert.equal(report.incomplete, null, 'recovery after a crash must complete');
    assert.equal(report.tasks.requeued, 1);
    const requeued = repos.tasks.getById({ personaId: PERSONA, id: taskId });
    assert.equal(requeued.state, 'queued');
    assert.equal(requeued.attempt, 1);
    assert.equal(requeued.runId, runA);

    let releaseHandler;
    const gate = new Promise((resolve) => {
      releaseHandler = resolve;
    });
    const scheduler = runtime.createScheduler({
      store,
      logger: noop,
      policy: POLICY,
      handlers: { 'thought.run': () => gate },
      now: () => NOW,
      timers: noopTimers,
    });
    scheduler.start();
    await scheduler.tick();
    const second = repos.tasks.getById({ personaId: PERSONA, id: taskId });
    assert.equal(second.state, 'running');
    assert.equal(second.attempt, 2);
    assert.notEqual(second.runId, runA);
    const runB = second.runId;

    const stale = repos.tasks.completeTask({
      id: taskId,
      personaId: PERSONA,
      runId: runA,
      expectedAttempt: 1,
      finishedAt: NOW,
    });
    assert.equal(stale, null, 'the crashed run must not be able to complete the task');
    assert.equal(repos.tasks.getById({ personaId: PERSONA, id: taskId }).state, 'running');
    assert.equal(repos.tasks.getById({ personaId: PERSONA, id: taskId }).runId, runB);

    releaseHandler();
    await scheduler.stop();
    const done = repos.tasks.getById({ personaId: PERSONA, id: taskId });
    assert.equal(done.state, 'done', 'the scheduler must complete the recovered run');
    assert.equal(done.runId, runB);
    assert.equal(done.attempt, 2);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
}

// --- SH-013 E3 memory-graph package-name consumer smoke ---------------------

for (const internal of [
  'serviceInternals',
  'tokenize',
  'createMemoryNodeRepository',
  'createMemoryEdgeRepository',
  'createMemoryFragmentRepository',
  'createRepositories',
  'openStore',
  'databaseOf',
  'isKeyPointerFor',
]) {
  assert.equal(internal in memoryGraph, false, `${internal} must not be exported`);
}
assert.equal(memoryGraph.MEMORY_KEY_DOMAINS.includes('subjective'), true);
assert.equal(memoryGraph.MEMORY_KEY_DOMAINS.includes('factual'), true);
assert.equal(memoryGraph.MEMORY_KEY_DOMAINS.includes('archive'), false);
assert.equal(typeof memoryGraph.createMemoryGraphService, 'function');
assert.equal(typeof memoryGraph.createMemoryKeyProvider, 'function');
assert.equal(typeof memoryGraph.openLexicalIndexSession, 'function');
assert.equal(typeof memoryGraph.openVectorIndexSession, 'function');
assert.equal(typeof memoryGraph.createInMemoryVectorIndexFactory, 'function');
assert.equal(typeof memoryGraph.createDeterministicEmbeddingProvider, 'function');
assert.equal(typeof memoryGraph.createVolatileVectorIndexCache, 'function');

const mgDir = mkdtempSync(join(tmpdir(), 'sh-consumer-memory-graph-'));
try {
  const store = persistence.openStore({ file: join(mgDir, 'soul.db') });
  try {
    persistence.migrate(store);
    const repos = persistence.createRepositories(store);
    repos.personas.insert({
      id: PERSONA,
      displayName: 'Memory consumer',
      state: 'RUNNING',
      createdAt: NOW,
      updatedAt: NOW,
    });
    const pointer = 'subjective:key-consumer01';
    // B2 (OD-9=A): the fragment owns its own pointer, not the node payload's.
    const fragmentPointer = 'subjective:key-consumer02';
    const contentKey = cryptoRandomBytes(32);
    const fragmentContentKey = cryptoRandomBytes(32);
    const provider = memoryGraph.createMemoryKeyProvider([
      { personaId: PERSONA, domain: 'subjective', keyPointer: pointer, key: contentKey },
      {
        personaId: PERSONA,
        domain: 'subjective',
        keyPointer: fragmentPointer,
        key: fragmentContentKey,
      },
    ]);
    const graph = memoryGraph.createMemoryGraphService({
      store,
      keyProvider: provider,
      now: () => NOW,
    });
    const nodeId = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AB1';
    const fragmentId = 'frg_01JQ8Z3K5M7P9R2T4V6X8Z0AB1';
    const canary = 'CONSUMER_MEMORY_CANARY_8f3a7c1e5b2d';
    // Verify the published runtime, persistence and SQL files work together.
    const empty = runtime.openMemoryAssociation({ store, personaId: PERSONA });
    assert.equal(empty.status, 'ready');
    assert.equal(empty.step({ now: 0 }).idle, true);
    graph.createNode({
      id: nodeId,
      personaId: PERSONA,
      kind: 'Experience',
      vividness: 0.5,
      accessibility: 0.5,
      stability: 0.5,
      salience: 0.5,
      subjectiveConfidence: 0.5,
      payload: { text: canary, keyPointer: pointer },
    });
    assert.throws(() => empty.step({ now: 1 }), { code: 'version_conflict' });
    assert.equal(empty.closed, true);
    graph.createFragment({
      id: fragmentId,
      personaId: PERSONA,
      nodeId,
      ordinal: 0,
      content: { text: 'alpha beta beta', keyPointer: fragmentPointer },
    });
    const read = graph.getNode(PERSONA, nodeId);
    assert.equal(read.payload.take(), canary);
    assert.equal(read.payload.consumed, true);
    assert.equal(JSON.stringify(read).includes(canary), false);
    assert.equal(`${read.payload}`.includes(canary), false);

    const session = memoryGraph.openLexicalIndexSession(graph, { personaId: PERSONA });
    assert.equal(session.search('beta')[0].fragmentId, fragmentId);
    session.close();
    assert.throws(
      () => session.search('alpha'),
      (error) =>
        memoryGraph.isMemoryGraphError(error) && error.code === 'memory_index_session_closed',
    );

    const vector = memoryGraph.createInMemoryVectorIndexFactory().open({
      personaId: PERSONA,
      dimension: 2,
      budget: { maxEntries: 1 },
    });
    vector.upsert({ fragmentId, vector: new Float32Array([1, 0]) });
    assert.equal(vector.search(new Float32Array([1, 0]))[0].fragmentId, fragmentId);
    assert.throws(
      () =>
        vector.upsert({
          fragmentId: 'frg_01JQ8Z3K5M7P9R2T4V6X8Z0AB2',
          vector: new Float32Array([0, 1]),
        }),
      (error) =>
        memoryGraph.isMemoryGraphError(error) && error.code === 'memory_index_budget_exceeded',
    );
    vector.close();
    assert.throws(
      () => vector.search(new Float32Array([1, 0])),
      (error) =>
        memoryGraph.isMemoryGraphError(error) && error.code === 'memory_index_session_closed',
    );

    // Tamper the stored ciphertext: decryption must fail closed without content.
    const row = repos.memoryNodes.getById(PERSONA, nodeId);
    const tampered = Buffer.from(row.payloadEnc);
    tampered[tampered.length - 1] ^= 0xff;
    persistence.withWrite(store, (tx) => {
      tx.prepare('UPDATE memory_nodes SET payload_enc = ? WHERE id = ?').run(tampered, nodeId);
    });
    assert.throws(
      () => graph.getNode(PERSONA, nodeId),
      (error) => memoryGraph.isMemoryGraphError(error) && error.code === 'memory_decrypt_failed',
    );

    assert.equal(
      provider.invalidate({ personaId: PERSONA, domain: 'subjective', keyPointer: pointer }),
      true,
    );
    assert.throws(
      () => provider.resolveKey({ personaId: PERSONA, domain: 'subjective', keyPointer: pointer }),
      (error) => memoryGraph.isMemoryGraphError(error) && error.code === 'memory_key_invalidated',
    );

    const ftsTables = persistence.withRead(store, (tx) =>
      tx.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'memory_fts%'").all(),
    );
    assert.equal(ftsTables.length, 0, 'Plan A: no FTS tables');
    const versions = persistence.withRead(store, (tx) =>
      tx.prepare('SELECT version FROM schema_migrations ORDER BY version ASC').all(),
    );
    assert.equal(versions.at(-1).version, 17, 'SH-015 adds migration 0017');

    // Canary scan: no plaintext marker on disk or in WAL.
    const canaryBytes = Buffer.from(canary, 'utf8');
    const scanned = readdirSync(mgDir);
    for (const name of scanned) {
      assert.equal(
        readFileSync(join(mgDir, name)).includes(canaryBytes),
        false,
        `canary leaked into ${name}`,
      );
    }
    provider.destroyAll();
  } finally {
    store.close();
  }
  await assert.rejects(import('@soul-harness/memory-graph/src/index.ts'));
  await assert.rejects(import('@soul-harness/memory-graph/dist/crypto/aead.js'));
} finally {
  rmSync(mgDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}

// --- SH-013 E4 factual-record package-name consumer smoke -------------------

for (const internal of [
  'createFactualRecordServiceInternal',
  'createMemoryKeyProvider',
  'createRepositories',
  'openStore',
  'encrypt',
  'decrypt',
  'randomBytes',
]) {
  assert.equal(internal in factualRecord, false, `${internal} must not be exported`);
}
assert.equal(factualRecord.COMPLETE_RECORD_NOTICE_VERSION, 'complete_record_notice_v1');
assert.equal(factualRecord.COMPLETE_RECORD_NOTICE.statements.length, 3);
assert.equal(factualRecord.FACTUAL_RECORD_ERROR_CODES.includes('factual_gate_denied'), true);
assert.equal(factualRecord.FACTUAL_RECORD_ERROR_CODES.length, 10);
assert.equal(typeof factualRecord.createEmptyKeyProvider, 'function');
const emptyFactualProvider = factualRecord.createEmptyKeyProvider();
assert.equal(typeof emptyFactualProvider.injectKey, 'function');
emptyFactualProvider.destroyAll();
assert.equal(
  factualRecord.isFactualRecordError(new factualRecord.FactualRecordError('factual_gate_denied')),
  true,
);

const frDir = mkdtempSync(join(tmpdir(), 'sh-consumer-factual-record-'));
try {
  const store = persistence.openStore({ file: join(frDir, 'soul.db') });
  try {
    persistence.migrate(store);
    const repos = persistence.createRepositories(store);
    const FR_PERSONA = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC';
    repos.personas.insert({
      id: FR_PERSONA,
      displayName: 'Factual consumer',
      state: 'RUNNING',
      createdAt: NOW,
      updatedAt: NOW,
    });
    const frPointer = 'factual:key-consumer01';
    const provider = memoryGraph.createMemoryKeyProvider([
      {
        personaId: FR_PERSONA,
        domain: 'factual',
        keyPointer: frPointer,
        key: cryptoRandomBytes(32),
      },
    ]);
    const service = factualRecord.createFactualRecordService({
      store,
      keyProvider: provider,
      now: () => NOW,
    });
    const canary = 'CONSUMER_FACTUAL_CANARY_7a3f9c21e5d2';
    assert.throws(
      () => service.createRecord({ personaId: FR_PERSONA, content: canary, keyPointer: frPointer }),
      (error) => factualRecord.isFactualRecordError(error) && error.code === 'factual_write_denied',
    );
    const enabled = service.switchMode({
      personaId: FR_PERSONA,
      targetMode: 'complete_record',
      actor: 'consumer',
      disposition: 'new_records_only',
      noticeVersion: factualRecord.COMPLETE_RECORD_NOTICE_VERSION,
    });
    assert.equal(enabled.changed, true);
    assert.equal(enabled.auditRecorded, true);
    assert.equal(enabled.completeRecordNotice.statements.length, 3);
    const record = service.createRecord({
      personaId: FR_PERSONA,
      content: canary,
      keyPointer: frPointer,
    });
    assert.equal(record.personaId, FR_PERSONA);
    const gate = service.readViaGate({
      personaId: FR_PERSONA,
      recordId: record.recordId,
      caller: 'consumer-adapter',
    });
    assert.equal(gate.content.take(), canary);
    assert.equal(JSON.stringify(gate).includes(canary), false);
    assert.throws(
      () => gate.content.take(),
      (error) =>
        memoryGraph.isMemoryGraphError(error) && error.code === 'memory_plaintext_consumed',
    );
    assert.equal(
      repos.factualGateAudits.listPageByPersona({ personaId: FR_PERSONA })[0].resultCode,
      'granted',
    );
    const disabled = service.switchMode({
      personaId: FR_PERSONA,
      targetMode: 'subjective_forgetting',
      actor: 'consumer',
      disposition: 'retain_ciphertext_without_key',
    });
    assert.equal(disabled.changed, true);
    assert.equal(disabled.securityMode, 'subjective_forgetting');
    assert.throws(
      () =>
        service.readViaGate({
          personaId: FR_PERSONA,
          recordId: record.recordId,
          caller: 'consumer-adapter',
        }),
      (error) => factualRecord.isFactualRecordError(error) && error.code === 'factual_gate_denied',
    );
    const canaryBytes = Buffer.from(canary, 'utf8');
    for (const name of readdirSync(frDir)) {
      assert.equal(
        readFileSync(join(frDir, name)).includes(canaryBytes),
        false,
        `canary leaked into ${name}`,
      );
    }
    provider.destroyAll();
  } finally {
    store.close();
  }
  await assert.rejects(import('@soul-harness/factual-record/src/index.ts'));
  await assert.rejects(
    import('@soul-harness/factual-record/dist/service/factual-record-service.js'),
  );
} finally {
  rmSync(frDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}

// --- SH-013 E5 attention/perception gates + encoder submitter consumer smoke --

assert.equal(attention.DEFAULT_ATTENTION_OUTCOME, 'partially_aware');
assert.equal(typeof attention.createAttentionGate, 'function');
assert.equal(attention.ENCODE_ATTENTION_OUTCOMES.includes('forced_control'), true);
assert.equal(attention.isEncodingAttentionOutcome('ignored'), false);
const consumerGate = attention.createAttentionGate();
assert.equal(
  consumerGate.evaluate({
    adapterId: 'minecraft',
    source: 'minecraft.chat',
    salience: 0,
    receivedAt: NOW,
    occurredAt: null,
    hasSession: false,
  }),
  'partially_aware',
);
assert.equal(perception.ENCODE_TASK_KIND, 'stimulus.encode');
assert.equal(perception.isEncodeEligibleOutcome('fully_aware'), true);
assert.equal(perception.isEncodeEligibleOutcome('queued'), false);
const schedule = perception.computeEncodeSchedule({
  receivedAt: NOW,
  expiresAt: NOW + 60_000,
  now: NOW,
});
assert.equal(schedule.windowMs, 30_000);
assert.equal(schedule.scheduledAt, NOW + 30_000);
assert.equal(schedule.scheduledAt < schedule.expiresAt, true);
const tight = perception.computeEncodeSchedule({
  receivedAt: NOW,
  expiresAt: NOW + 200,
  now: NOW + 190,
});
assert.equal(tight.windowMs, 100);
assert.equal(tight.scheduledAt, NOW + 199);
assert.equal(typeof perception.createPerceptionService, 'function');

assert.equal(typeof runtime.createMemorySubmitter, 'function');
assert.equal(typeof runtime.createEncodeTaskHandler, 'function');
assert.equal(typeof runtime.createMemoryEncodeSessionCleanup, 'function');
assert.equal(typeof runtime.isMemorySubmitError, 'function');
assert.equal(runtime.MEMORY_FRAGMENT_MAX_BYTES, 8192);
assert.equal(runtime.MEMORY_BATCH_MAX_BYTES, 32768);
assert.equal(runtime.MEMORY_ENCODE_TASK_KIND, 'stimulus.encode');

const e5Dir = mkdtempSync(join(tmpdir(), 'sh-consumer-e5-'));
try {
  const store = persistence.openStore({ file: join(e5Dir, 'soul.db') });
  try {
    persistence.migrate(store);
    const repos = persistence.createRepositories(store);
    const E5_PERSONA = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC';
    const E5_EVENT = 'evt_01JQ8Z3K5M7P9R2T4V6X8Z0ABC';
    repos.personas.insert({
      id: E5_PERSONA,
      displayName: 'E5 consumer',
      state: 'RUNNING',
      createdAt: NOW,
      updatedAt: NOW,
    });
    repos.events.commitP1Envelope({
      id: E5_EVENT,
      personaId: E5_PERSONA,
      source: 'minecraft.chat',
      adapterId: 'minecraft',
      adapterEventRef: 'e5-consumer-1',
      receivedAt: NOW - 1_000,
      updatedAt: NOW - 1_000,
      admissionEpoch: 1,
      outcome: { status: 'accepted' },
    });
    assert.equal(
      repos.events.setAttentionOutcome({
        id: E5_EVENT,
        personaId: E5_PERSONA,
        outcome: 'partially_aware',
        updatedAt: NOW - 999,
      })?.attentionOutcome,
      'partially_aware',
    );
    const provider = memoryGraph.createMemoryKeyProvider([]);
    const submitter = runtime.createMemorySubmitter({
      store,
      logger: noop,
      keyProvider: provider,
      bufferTtlMs: 60_000,
      now: () => NOW,
    });
    const canary = 'CONSUMER_E5_CANARY_5c1e9d7f';
    const submitted = submitter.submitProposal({
      boundPersonaId: E5_PERSONA,
      proposal: {
        personaId: E5_PERSONA,
        sourceEventId: E5_EVENT,
        baseVersion: 0,
        baseEpoch: 1,
        nodes: [{ tempId: 'n1', kind: 'Experience', text: canary }],
        edges: [],
      },
    });
    assert.equal(submitted.status, 'committed');
    assert.equal(submitted.nodeIds.length, 1);
    assert.equal(submitted.fragmentIds.length, 1);
    const duplicate = submitter.submitProposal({
      boundPersonaId: E5_PERSONA,
      proposal: {
        personaId: E5_PERSONA,
        sourceEventId: E5_EVENT,
        baseVersion: 0,
        baseEpoch: 1,
        nodes: [{ tempId: 'n2', kind: 'Event' }],
        edges: [],
      },
    });
    assert.equal(duplicate.status, 'duplicate');
    assert.equal(duplicate.nodeIds.length, 1);
    assert.equal(
      persistence.withRead(
        store,
        (tx) => tx.prepare('SELECT COUNT(*) AS n FROM memory_nodes').get().n,
      ),
      1,
    );
    assert.equal(
      persistence.withRead(
        store,
        (tx) => tx.prepare('SELECT content_epoch FROM memory_nodes').get().content_epoch,
      ),
      1,
    );

    // E6 read service over the real E5 rows: real SQLite, one-shot decrypt, no writes.
    const graph = memoryGraph.createMemoryGraphService({
      store,
      keyProvider: provider,
      now: () => NOW,
    });
    const readService = runtime.createMemoryReadService({
      store,
      memoryGraph: graph,
      logger: noop,
      now: () => NOW,
    });
    const readInput = {
      boundPersonaId: E5_PERSONA,
      body: { personaId: E5_PERSONA, seedNodeIds: submitted.nodeIds },
    };
    const readResult = readService.read(readInput);
    assert.equal(readResult.baseVersion, 0);
    assert.equal(readResult.activeSet.baseEpoch, 1);
    assert.equal(readResult.truncated, false);
    assert.deepEqual(readResult.fragmentBudget, {
      maxFragments: 256,
      maxBytes: 262_144,
      returnedFragments: 1,
      returnedBytes: Buffer.byteLength(canary, 'utf8'),
      truncated: false,
    });
    assert.deepEqual(
      readResult.activeSet.nodes.map((node) => node.nodeId),
      submitted.nodeIds,
    );
    assert.equal(readResult.activeSet.fragments.length, 1);
    assert.equal(readResult.activeSet.fragments[0].text, canary);
    const secondRead = readService.read(readInput);
    assert.equal(secondRead.activeSet.fragments[0].text, canary);
    const defaultRead = readService.read({
      boundPersonaId: E5_PERSONA,
      body: { personaId: E5_PERSONA },
    });
    assert.equal(defaultRead.truncated, false);
    assert.deepEqual(defaultRead.activeSet.nodes, []);
    assert.deepEqual(defaultRead.activeSet.edges, []);
    assert.deepEqual(defaultRead.activeSet.fragments, []);
    assert.equal(defaultRead.fragmentBudget.returnedFragments, 0);
    const baselineRead = readService.read({
      boundPersonaId: E5_PERSONA,
      body: { personaId: E5_PERSONA, seedMode: 'baseline' },
    });
    assert.equal(baselineRead.truncated, false);
    assert.deepEqual(
      baselineRead.activeSet.nodes.map((node) => node.nodeId),
      submitted.nodeIds,
    );
    assert.equal(baselineRead.activeSet.fragments[0].text, canary);
    assert.equal(baselineRead.fragmentBudget.returnedFragments, 1);
    assert.equal(
      persistence.withRead(
        store,
        (tx) => tx.prepare('SELECT COUNT(*) AS n FROM memory_nodes').get().n,
      ),
      1,
    );
    const bridge = runtime.createAssociationReadService({ store, reads: readService });
    const association = (body) =>
      bridge.read({ body, capabilityId: 'consumer-reader', boundPersonaId: E5_PERSONA });
    const owner = { personaId: E5_PERSONA, selection: { seedMode: 'baseline' } };
    const window = association({ ...owner, phase: 'prepare' });
    assert.equal(window.phase, 'prepared');
    assert.equal(window.candidates.length, 1);
    assert.equal(window.candidates[0].text, canary);
    const ranked = { ...owner, phase: 'resolve', receipt: window.receipt, scores: [0.8] };
    const found = association(ranked);
    assert.equal(found.phase, 'resolved');
    assert.equal(found.hits[0].semantic, true);
    assert.equal(found.hits[0].text, canary);
    assert.throws(() => association(ranked), { code: 'untrusted_source' });
    bridge.dispose();
    readService.dispose();

    // E6 volatile vector index over the same real encrypted fragments.
    const embedder = memoryGraph.createDeterministicEmbeddingProvider();
    const vectorSession = memoryGraph.openVectorIndexSession(graph, {
      personaId: E5_PERSONA,
      embeddingProvider: embedder,
    });
    const vectorHits = vectorSession.search(embedder.embed(canary));
    assert.equal(vectorHits[0].fragmentId, submitted.fragmentIds[0]);
    assert.equal(JSON.stringify(vectorHits).includes(canary), false);
    assert.equal(JSON.stringify(vectorSession).includes(canary), false);
    const vectorCache = memoryGraph.createVolatileVectorIndexCache();
    const cached = vectorCache.refresh({ service: graph, personaId: E5_PERSONA, baseEpoch: 1 });
    assert.equal(cached.search(embedder.embed(canary))[0].fragmentId, submitted.fragmentIds[0]);
    vectorCache.invalidateNode(E5_PERSONA, submitted.nodeIds[0]);
    assert.equal(vectorCache.get(E5_PERSONA), null);
    vectorSession.close();
    vectorCache.close();

    const canaryBytes = Buffer.from(canary, 'utf8');
    for (const name of readdirSync(e5Dir)) {
      assert.equal(
        readFileSync(join(e5Dir, name)).includes(canaryBytes),
        false,
        `E5 canary leaked into ${name}`,
      );
    }
    provider.destroyAll();
  } finally {
    store.close();
  }
  await assert.rejects(import('@soul-harness/attention/src/index.ts'));
  await assert.rejects(import('@soul-harness/perception/src/index.ts'));
} finally {
  rmSync(e5Dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}

// --- SH-013 E6 activation numeric engine consumer smoke -----------------------

assert.equal(activation.ACTIVATION_DEFAULTS.maxHops, 2);
assert.equal(activation.ACTIVATION_DEFAULTS.maxActiveNodes, 20);
assert.equal(activation.ACTIVATION_ERROR_CODES.includes('activation_state_closed'), true);
assert.equal(activation.activationHubFactor(16, 8), 0.5);
const ACT_BODY = '01JQ8Z3K5M7P9R2T4V6X8Z';
const ACT_PERSONA = `psn_${ACT_BODY}P001`;
const ACT_NODE_1 = `mem_${ACT_BODY}A001`;
const ACT_NODE_2 = `mem_${ACT_BODY}A002`;
const ACT_EDGE_1 = `edg_${ACT_BODY}E001`;
const actGraph = {
  personaId: ACT_PERSONA,
  nodes: [
    { nodeId: ACT_NODE_1, personaId: ACT_PERSONA, lifecycle: 'ACTIVE', contentEpoch: 1 },
    { nodeId: ACT_NODE_2, personaId: ACT_PERSONA, lifecycle: 'ACTIVE', contentEpoch: 1 },
  ],
  edges: [
    {
      edgeId: ACT_EDGE_1,
      personaId: ACT_PERSONA,
      srcId: ACT_NODE_1,
      dstId: ACT_NODE_2,
      relation: 'Episodic',
      weight: 1,
      gain: 1,
      decay: 0,
      confidence: 1,
      directional: true,
    },
  ],
};
const actInput = {
  personaId: ACT_PERSONA,
  baseEpoch: 1,
  now: 1_000,
  dtMs: 0,
  seeds: [{ nodeId: ACT_NODE_1, activation: 1 }],
  graph: actGraph,
};
const actResult = activation.stepActivation(actInput);
assert.deepEqual(
  actResult.nodes.map((node) => [node.nodeId, node.activation]),
  [
    [ACT_NODE_1, 1],
    [ACT_NODE_2, 0.5],
  ],
);
assert.deepEqual(
  actResult.edges.map((edge) => [edge.edgeId, edge.activation]),
  [[ACT_EDGE_1, 0.5]],
);
const actEngine = activation.createActivationEngine();
assert.equal(actEngine.step(actInput).nodes.length, 2);
actEngine.resetPersona(ACT_PERSONA);
actEngine.dispose();
assert.equal(actEngine.closed, true);
assert.throws(
  () => actEngine.step(actInput),
  (error) =>
    error instanceof activation.ActivationError && error.code === 'activation_state_closed',
);

// D8 allocator smoke through the built runtime entry.
assert.equal(runtime.ALLOCATABLE_PREFIXES.includes('mem'), true);
assert.equal(runtime.ALLOCATABLE_PREFIXES.includes('edg'), true);
assert.equal(runtime.ALLOCATABLE_PREFIXES.includes('frg'), true);
assert.equal(runtime.allocateMemoryNodeId().length, 30);
assert.equal(runtime.allocateMemoryEdgeId().length, 30);
assert.equal(runtime.allocateMemoryFragmentId().length, 30);

// --- SH-013 E7 memory-dynamics consumer smoke (real SQLite + real keys) -------

assert.equal(typeof memoryDynamics.createMemoryDynamics, 'function');
assert.equal(typeof memoryDynamics.isMemoryDynamicsError, 'function');
assert.equal(
  memoryDynamics.MEMORY_DYNAMICS_ERROR_CODES.includes('memory_dynamics_persona_not_found'),
  true,
);
{
  const e7Dir = mkdtempSync(join(tmpdir(), 'sh-consumer-e7-'));
  const e7Store = persistence.openStore({ file: join(e7Dir, 'soul.db') });
  try {
    persistence.migrate(e7Store);
    const e7Repos = persistence.createRepositories(e7Store);
    const e7Persona = 'psn_01JQ8Z3K5M7P9R2T4V6X8ZA701';
    const e7Node = 'mem_01JQ8Z3K5M7P9R2T4V6X8ZA701';
    const e7Canary = 'CONSUMER-E7-FORGET-CANARY-19c4';
    const e7Key = 'subjective:key-00000071';
    e7Repos.personas.insert({
      id: e7Persona,
      displayName: 'E7 consumer',
      state: 'STOPPED',
      createdAt: NOW,
      updatedAt: NOW,
    });
    const e7Provider = memoryGraph.createMemoryKeyProvider([
      { personaId: e7Persona, domain: 'subjective', keyPointer: e7Key, key: cryptoRandomBytes(32) },
    ]);
    const e7Graph = memoryGraph.createMemoryGraphService({
      store: e7Store,
      keyProvider: e7Provider,
      now: () => NOW,
    });
    e7Graph.createNode({
      id: e7Node,
      personaId: e7Persona,
      kind: 'Experience',
      vividness: 0.5,
      accessibility: 0.4,
      stability: 0.6,
      salience: 0.7,
      subjectiveConfidence: 0.8,
      payload: { text: e7Canary, keyPointer: e7Key },
    });
    // E7C is opt-in. The existing read API alone never advances cycle progress.
    let observedAt = NOW;
    const reader = runtime.createMemoryReadService({ store: e7Store, memoryGraph: e7Graph });
    const observe = () =>
      runtime.beginObservedConsolidation({
        store: e7Store,
        reader,
        personaId: e7Persona,
        now: () => observedAt,
      });
    try {
      assert.equal(observe().status, 'not_running');
      e7Repos.personas.updateState({ id: e7Persona, state: 'RUNNING', updatedAt: observedAt });
      const cycle = observe();
      assert.equal(cycle.status, 'ready');
      assert.equal(cycle.recallTrigger, 'rendered');
      const read = cycle.read({
        boundPersonaId: e7Persona,
        body: { personaId: e7Persona, seedNodeIds: [e7Node] },
      });
      assert.equal(read.response.activeSet.nodes[0].nodeId, e7Node);
      assert.equal(read.rendered([e7Node]), true);
      assert.equal(e7Repos.memoryNodes.getById(e7Persona, e7Node).accessibility, 0.4);
      observedAt = cycle.endMs;
      assert.deepEqual(cycle.finish(true), { status: 'committed', updated: 1, skipped: 0 });
      assert.equal(e7Repos.memoryNodes.getById(e7Persona, e7Node).accessibility, 0.5);
      assert.equal(e7Repos.memoryConsolidation.snapshot(e7Persona).throughMs, observedAt);
      assert.equal(e7Graph.getNode(e7Persona, e7Node).payload.take(), e7Canary);
      e7Repos.personas.updateState({ id: e7Persona, state: 'STOPPED', updatedAt: observedAt });
    } finally {
      reader.dispose();
    }
    const e7Dynamics = memoryDynamics.createMemoryDynamics({
      store: e7Store,
      keyProvider: e7Provider,
      now: () => observedAt,
    });
    const e7Result = e7Dynamics.forgetPersona({ personaId: e7Persona, reasonCode: 'consumer' });
    assert.equal(e7Result.epoch, 2);
    assert.equal(e7Result.deletedNodes, 1);
    assert.equal(e7Result.tombstonesWritten, 1);
    assert.equal(e7Repos.memoryNodes.getById(e7Persona, e7Node), null);
    assert.equal(e7Repos.erasureTombstones.getById(e7Persona, e7Node)?.eraseEpoch, 2);
    assert.equal(e7Repos.personas.getById(e7Persona)?.epoch, 2);
    const e7CanaryBytes = Buffer.from(e7Canary, 'utf8');
    for (const name of readdirSync(e7Dir)) {
      assert.equal(
        readFileSync(join(e7Dir, name)).includes(e7CanaryBytes),
        false,
        `E7 canary leaked into ${name}`,
      );
    }
    e7Provider.destroyAll();
  } finally {
    e7Store.close();
    rmSync(e7Dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
}

console.log(
  `consumer-check ok: package-name imports resolved, ${SCHEMA_IDS.length} schemas, persistence E2E ok, runtime persona lifecycle and P1 ingress ok, recovery and scheduler E2E ok, Store lease mutual exclusion ok, recovered task redispatch ok, memory-graph AEAD/key/forget/index/canary/vector E2E ok, factual-record E4 write/gate/mode/audit/canary E2E ok, attention/perception gates E5 encoder submitter batch/canary E2E ok, E6 activation numeric engine and read-only memory read/vector E2E ok, E7 memory-dynamics forget/tombstone/epoch/checkpoint/canary E2E ok, E7C observed consolidation E2E ok, SH-015 association invalidation and single-use semantic reads ok`,
);
