/**
 * C-10/11/12/13/19. Only the maintenance timer and clock are controlled.
 * The daemon, HTTP server, provider and both connections to SQLite are real.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MemoryNodeId, PersonaId } from '@soul-harness/contracts';
import { createMemoryGraphService, createMemoryKeyProvider } from '@soul-harness/memory-graph';
import {
  createMemoryForgetAftercareRepository,
  createMemoryKeyLedgerRepository,
  createRepositories,
  forgetPersonaRecordsInTx,
  migrate,
  openStore,
  withWrite,
} from '@soul-harness/persistence';

import { API_TOKEN_FILE_NAME } from '../src/api/token.js';
import { loadConfig } from '../src/config.js';
import { SoulDaemon } from '../src/daemon.js';
import type { ScheduleMaintenance } from '../src/memory-maintenance.js';
import {
  createRecordingLogger,
  makeTempDir,
  removeTempDir,
  TEST_POLICY_ENV,
} from './helpers/harness.js';

const personaId = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC' as PersonaId;
const nodeId = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AB1' as MemoryNodeId;
const pointer = 'subjective:secret-pointer-0001';
const canary = 'private-e7-c5-test-material';
const key = { personaId, domain: 'subjective', keyPointer: pointer } as const;
const url = 'http://127.0.0.1:18700/v1';
const T = 1_800_000_000_000;

class ManualTimer {
  scheduled = 0;
  failCancel = false;
  readonly pending = new Map<() => void, number>();
  readonly schedule: ScheduleMaintenance = (run, ms) => {
    this.scheduled++;
    this.pending.set(run, ms);
    return () => {
      if (this.failCancel) throw new Error(canary);
      this.pending.delete(run);
    };
  };
  fire(): void {
    expect(this.pending.size).toBe(1);
    const [run] = this.pending.keys();
    if (run === undefined) throw new Error('missing maintenance timer');
    this.pending.delete(run);
    run();
  }
}

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()?.();
});

function fixture(realTimer = false) {
  const dir = makeTempDir('sh-c5-');
  const config = loadConfig({ SOUL_DATA_DIR: dir, ...TEST_POLICY_ENV }, process.cwd());
  const { logger, records } = createRecordingLogger();
  const timer = new ManualTimer();
  const time = { value: T };
  const now = () => time.value;
  const provider = createMemoryKeyProvider([{ ...key, key: randomBytes(32) }]);
  const store = openStore({ file: join(dir, 'soul.db') });
  migrate(store);
  const repos = createRepositories(store);
  const ledger = createMemoryKeyLedgerRepository(store, { now });
  const aftercare = createMemoryForgetAftercareRepository(store, { now });
  const daemon = new SoulDaemon({
    config,
    logger,
    keyProvider: provider,
    clock: () => new Date(time.value),
    ...(realTimer ? {} : { scheduleMaintenance: timer.schedule }),
  });
  cleanup.push(async () => {
    try {
      if (daemon.phase !== 'STOPPED') await daemon.stop();
    } finally {
      store.close();
      provider.destroyAll();
      removeTempDir(dir);
    }
  });
  repos.personas.insert({
    id: personaId,
    displayName: 'C5',
    state: 'STOPPED',
    createdAt: T,
    updatedAt: T,
  });
  function seed() {
    createMemoryGraphService({ store, keyProvider: provider, now }).createNode({
      id: nodeId,
      personaId,
      kind: 'Experience',
      vividness: 0.5,
      accessibility: 0.4,
      stability: 0.6,
      salience: 0.7,
      subjectiveConfidence: 0.8,
      payload: { text: canary, keyPointer: pointer },
    });
  }
  function commitOnly() {
    seed();
    const result = withWrite(store, (tx) =>
      forgetPersonaRecordsInTx(tx, { personaId, now: now() }),
    );
    expect(result).not.toBeNull();
    expect(ledger.getByPointer(personaId, pointer)?.state).toBe('pending_destroy');
    expect(aftercare.get(personaId, 2)?.stepsPending).toBe('checkpoint');
  }
  function auth() {
    const token = readFileSync(join(dir, API_TOKEN_FILE_NAME), 'utf8').trim();
    return { authorization: `Bearer ${token}` };
  }
  return {
    dir,
    daemon,
    logger,
    records,
    provider,
    ledger,
    aftercare,
    repos,
    store,
    timer,
    time,
    seed,
    commitOnly,
    auth,
  };
}

async function ready(): Promise<void> {
  const response = await fetch(url + '/health/ready');
  expect(response.status).toBe(200);
  expect(await response.json()).toStrictEqual({ status: 'ready' });
}

describe('C.5 daemon maintenance', () => {
  it('serves readiness before reconciliation, drains in D3 order and invalidates late callbacks', async () => {
    const f = fixture();
    f.commitOnly();
    expect(f.daemon.status.maintenance).toBeNull();
    const boot = f.daemon.start();
    expect(f.daemon.start()).toBe(boot);
    expect((await boot).phase).toBe('RUNNING');
    await ready();
    expect([...f.timer.pending.values()]).toEqual([0]);
    expect(f.timer.scheduled).toBe(1);
    expect(f.daemon.status.maintenance).toMatchObject({
      runs: 0,
      scheduled: true,
      keyLedger: null,
      aftercare: null,
    });
    expect(f.ledger.getByPointer(personaId, pointer)?.state).toBe('pending_destroy');
    expect(f.aftercare.get(personaId, 2)).not.toBeNull();
    f.timer.fire();
    expect(f.ledger.getByPointer(personaId, pointer)?.state).toBe('destroyed');
    expect(() => f.provider.resolveKey(key)).toThrow();
    expect(f.aftercare.get(personaId, 2)).toBeNull();
    expect(f.repos.personas.getById(personaId)?.epoch).toBe(2);
    expect(f.daemon.status.maintenance).toMatchObject({
      runs: 1,
      errors: 0,
      keyLedger: { counts: { destroyed: 1 } },
      aftercare: { total: 0 },
      keyReport: { contentDestroyed: 1 },
      aftercareReport: { completed: 1 },
    });
    const events = f.records.map((row) => row['event']);
    expect(events.indexOf('memory_key_destroyed')).toBeGreaterThan(
      events.indexOf('daemon_running'),
    );
    expect(events.indexOf('memory_aftercare_steps')).toBeGreaterThan(
      events.indexOf('memory_key_destroyed'),
    );
    expect(f.records).toContainEqual(
      expect.objectContaining({
        event: 'memory_aftercare_steps',
        keyStatus: 'not_responsible',
        derivedStatus: 'not_pending',
        checkpointStatus: 'ok',
        claimGeneration: 1,
        eraseEpoch: 2,
        failedSteps: '',
      }),
    );
    expect(f.records).toContainEqual(
      expect.objectContaining({
        event: 'memory_maintenance_run',
        runs: 1,
        pendingDestroy: 0,
        aftercarePending: 0,
      }),
    );
    expect([...f.timer.pending.values()]).toEqual([30_000]);
    const [late] = f.timer.pending.keys();
    const stopping = f.daemon.stop();
    expect(f.daemon.stop()).toBe(stopping);
    expect((await stopping).steps[0]).toEqual({ step: 'memory_maintenance', status: 'ok' });
    expect(f.daemon.status.maintenance).toBeNull();
    expect(f.daemon.status.storeOpen).toBe(false);
    const count = f.records.length;
    late?.();
    expect(f.timer.pending.size).toBe(0);
    expect(f.records).toHaveLength(count);
    expect(JSON.stringify(f.records)).not.toContain(pointer);
  });

  it('runs the default background timer against the durable queue without a status poll', async () => {
    const f = fixture(true);
    f.commitOnly();
    await f.daemon.start();
    await vi.waitFor(() => expect(f.aftercare.get(personaId, 2)).toBeNull(), { timeout: 3000 });
    expect(f.ledger.getByPointer(personaId, pointer)?.state).toBe('destroyed');
    expect(f.daemon.status.maintenance?.runs).toBe(1);
  });

  it('bounds each turn and drains the remaining backlog before returning to normal polling', async () => {
    const f = fixture();
    for (let i = 0; i < 33; i++) {
      const orphan = {
        personaId,
        keyPointer: 'subjective:batch-key-' + i,
        reservationOwner: 'old',
      };
      f.ledger.stage(orphan);
      f.ledger.abandon(orphan);
    }
    for (const eraseEpoch of [2, 3, 4]) {
      f.aftercare.enqueue({ personaId, eraseEpoch, stepsPending: 'checkpoint' });
    }
    await f.daemon.start();
    f.timer.fire();
    expect(f.ledger.countByState()).toMatchObject({ abandoned: 1, destroyed: 32 });
    expect(f.aftercare.listAll()).toHaveLength(2);
    expect([...f.timer.pending.values()]).toEqual([250]);
    f.timer.fire();
    expect(f.ledger.countByState()).toMatchObject({ abandoned: 0, destroyed: 33 });
    expect(f.aftercare.listAll()).toHaveLength(1);
    expect([...f.timer.pending.values()]).toEqual([250]);
    f.timer.fire();
    expect(f.aftercare.listAll()).toHaveLength(0);
    expect([...f.timer.pending.values()]).toEqual([30_000]);
  });

  it('reports failed cancellation but still fences queued callbacks and releases the store', async () => {
    const f = fixture();
    f.commitOnly();
    await f.daemon.start();
    f.timer.failCancel = true;
    await expect(f.daemon.stop()).rejects.toMatchObject({
      code: 'shutdown_failed',
      details: { first: 'memory_maintenance', failures: 1 },
    });
    expect(f.records).toContainEqual(
      expect.objectContaining({
        event: 'cleanup_failed',
        step: 'memory_maintenance',
        code: 'shutdown_failed',
      }),
    );
    expect(f.daemon.status).toMatchObject({ storeOpen: false, lockHeld: false, maintenance: null });
    const before = f.records.length;
    f.timer.fire();
    expect(f.timer.pending.size).toBe(0);
    expect(f.records).toHaveLength(before);
    expect(f.ledger.getByPointer(personaId, pointer)?.state).toBe('pending_destroy');
    expect(f.aftercare.get(personaId, 2)).not.toBeNull();
  });

  it('respects live claims and takes over both expired generations without re-forgetting', async () => {
    const f = fixture();
    f.commitOnly();
    const workerId = 'former-owner';
    expect(f.ledger.claimDestroy({ workerId })?.claimGeneration).toBe(1);
    expect(f.aftercare.claimNext({ workerId })?.claimGeneration).toBe(1);
    await f.daemon.start();
    f.timer.fire();
    f.time.value = T + 60_000;
    f.timer.fire();
    expect(f.aftercare.get(personaId, 2)).toMatchObject({
      claimedBy: workerId,
      claimGeneration: 1,
    });
    expect(f.ledger.getByPointer(personaId, pointer)?.state).toBe('destroying');
    f.time.value++;
    f.timer.fire();
    expect(f.ledger.getByPointer(personaId, pointer)).toMatchObject({
      state: 'destroyed',
      claimGeneration: 2,
    });
    expect(
      f.ledger.completeDestroying({ personaId, keyPointer: pointer, workerId, claimGeneration: 1 }),
    ).toBe(false);
    expect(f.aftercare.get(personaId, 2)).toBeNull();
    expect(f.records).toContainEqual(
      expect.objectContaining({ event: 'memory_aftercare_steps', claimGeneration: 2 }),
    );
    expect(f.repos.personas.getById(personaId)?.epoch).toBe(2);
  });

  it('keeps persisted backoff and reports long-term aftercare failures until the retry is due', async () => {
    const f = fixture();
    f.aftercare.enqueue({ personaId, eraseEpoch: 2, stepsPending: 'checkpoint' });
    const workerId = 'old';
    for (let generation = 1; generation <= 5; generation++) {
      expect(f.aftercare.claimNext({ workerId })?.claimGeneration).toBe(generation);
      expect(
        f.aftercare.fail({
          personaId,
          eraseEpoch: 2,
          claimGeneration: generation,
          workerId,
          errorCode: 'wal_checkpoint_busy',
          backoffBaseMs: 1000,
          backoffMaxMs: 1000,
        }),
      ).toBe(true);
      f.time.value += 1000;
    }
    f.time.value--;
    const before = f.aftercare.get(personaId, 2);
    await f.daemon.start();
    f.timer.fire();
    expect(f.aftercare.get(personaId, 2)).toEqual(before);
    expect(f.daemon.status.maintenance?.aftercare?.longTermFailures).toEqual([
      { personaId, eraseEpoch: 2, attempts: 5, lastErrorCode: 'wal_checkpoint_busy' },
    ]);
    expect(f.records).toContainEqual(
      expect.objectContaining({
        event: 'memory_aftercare_long_term_failure',
        level: 'error',
        lastErrorCode: 'wal_checkpoint_busy',
      }),
    );
    f.time.value++;
    f.timer.fire();
    expect(f.aftercare.get(personaId, 2)).toBeNull();
    expect(f.daemon.status.maintenance?.aftercare?.longTermFailures).toEqual([]);
  });

  it('reclaims abandoned, expired staged and abandoned-in-flight keys but leaves live reservations alone', async () => {
    const f = fixture();
    for (const name of ['abandoned', 'expired', 'claimed', 'live']) {
      const keyPointer = 'subjective:orphan.' + name;
      f.provider.injectKey({ ...key, keyPointer, key: randomBytes(32) });
      const reservation = { personaId, keyPointer, reservationOwner: 'creator' };
      f.ledger.stage({ ...reservation, leaseMs: name === 'live' ? 120_000 : 1000 });
      if (name === 'abandoned' || name === 'claimed') f.ledger.abandon(reservation);
      if (name === 'claimed')
        expect(
          f.ledger.acquireOrphanReclaim({ personaId, keyPointer, workerId: 'previous' })?.state,
        ).toBe('reclaiming');
    }
    f.time.value = T + 60_001;
    await f.daemon.start();
    f.timer.fire();
    expect(f.daemon.status.maintenance?.keyReport).toMatchObject({
      orphanDestroyed: 3,
      reclaimedOrphans: 2,
    });
    for (const name of ['abandoned', 'expired', 'claimed']) {
      const keyPointer = 'subjective:orphan.' + name;
      expect(f.ledger.getByPointer(personaId, keyPointer)).toMatchObject({
        state: 'destroyed',
        destructionOrigin: 'orphan',
      });
      expect(() => f.provider.resolveKey({ ...key, keyPointer })).toThrow();
    }
    expect(f.ledger.getByPointer(personaId, 'subjective:orphan.live')?.state).toBe('staged');
    f.provider.resolveKey({ ...key, keyPointer: 'subjective:orphan.live' }).fill(0);
  });

  it('recovers an HTTP forget key failure, exposes alerts internally and preserves public status', async () => {
    const f = fixture();
    f.seed();
    const invalidate = f.provider.invalidate.bind(f.provider);
    f.provider.invalidate = () => {
      throw Object.assign(new Error(canary), { code: 'secret_failure_canary' });
    };
    await f.daemon.start();
    const response = await fetch(url + '/memory/forget', {
      method: 'POST',
      headers: { ...f.auth(), 'content-type': 'application/json' },
      body: JSON.stringify({ personaId }),
    });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: { code: 'internal_error', message: 'internal error' },
    });
    expect(f.repos.memoryNodes.getById(personaId, nodeId)).toBeNull();
    expect(f.aftercare.get(personaId, 2)).toBeNull();
    expect(f.records).toContainEqual(
      expect.objectContaining({
        event: 'memory_forget_post_commit',
        level: 'error',
        keyFailureCount: 1,
        failedSteps: 'key',
        derivedStatus: 'not_applicable',
        checkpointStatus: 'ok',
        aftercareOutcome: 'completed',
      }),
    );
    for (let i = 0; i < 4; i++) {
      f.timer.fire();
      expect([...f.timer.pending.values()]).toEqual([30_000]);
      f.time.value += 30_000;
    }
    expect(f.ledger.getByPointer(personaId, pointer)).toMatchObject({
      state: 'pending_destroy',
      attemptCount: 5,
    });
    expect(f.daemon.status.maintenance?.keyLedger?.longTermFailures).toMatchObject([
      { personaId, attempts: 5, state: 'pending_destroy', lastErrorCode: 'key_invalidate_failed' },
    ]);
    expect(f.records).toContainEqual(
      expect.objectContaining({
        event: 'memory_key_long_term_failure',
        level: 'error',
        attempts: 5,
        lastErrorCode: 'key_invalidate_failed',
      }),
    );
    await ready();
    const status = await fetch(url + '/status', { headers: f.auth() });
    expect(status.status).toBe(200);
    const body = await status.json();
    expect(body).not.toHaveProperty('maintenance');
    const external = JSON.stringify([body, f.records]);
    for (const value of [
      pointer,
      canary,
      'secret_failure_canary',
      'invalid_event',
      'longTermFailures',
    ]) {
      expect(external).not.toContain(value);
    }
    f.provider.invalidate = invalidate;
    f.timer.fire();
    expect(f.ledger.getByPointer(personaId, pointer)?.state).toBe('destroyed');
    expect(f.daemon.status.maintenance?.keyLedger?.longTermFailures).toEqual([]);
    expect(f.repos.personas.getById(personaId)?.epoch).toBe(2);
  });

  it('isolates a failed ledger claim and a rejecting diagnostic from checkpoint and later polls', async () => {
    const f = fixture();
    f.commitOnly();
    withWrite(f.store, (tx) =>
      tx
        .prepare(
          "CREATE TRIGGER fail_claim BEFORE UPDATE ON memory_key_ledger BEGIN SELECT RAISE(ABORT, 'sensitive_claim_canary'); END",
        )
        .run(),
    );
    const error = f.logger.error;
    f.logger.error = (event, fields) => {
      error(event, fields);
      if (event === 'memory_maintenance_failed') return Promise.reject(new Error(canary));
    };
    await f.daemon.start();
    f.timer.fire();
    expect(f.daemon.status.maintenance).toMatchObject({
      runs: 1,
      errors: 1,
      scheduled: true,
      keyReport: null,
      aftercareReport: { completed: 1 },
    });
    expect(f.records).toContainEqual(
      expect.objectContaining({ event: 'memory_maintenance_failed', stage: 'key' }),
    );
    expect(JSON.stringify(f.records)).not.toContain('sensitive_claim_canary');
    expect(f.ledger.getByPointer(personaId, pointer)?.state).toBe('pending_destroy');
    expect(f.aftercare.get(personaId, 2)).toBeNull();
    await ready();
    withWrite(f.store, (tx) => tx.prepare('DROP TRIGGER fail_claim').run());
    f.timer.fire();
    expect(f.ledger.getByPointer(personaId, pointer)?.state).toBe('destroyed');
    expect(f.daemon.status.maintenance?.errors).toBe(1);
  });

  it('cancels an already armed startup pass on boot failure and leaves the queue recoverable', async () => {
    const f = fixture();
    f.commitOnly();
    let late: (() => void) | undefined;
    const info = f.logger.info;
    f.logger.info = (event, fields) => {
      if (event === 'daemon_running') {
        [late] = f.timer.pending.keys();
        throw new Error('fail after scheduling');
      }
      info(event, fields);
    };
    await expect(f.daemon.start()).rejects.toMatchObject({ code: 'startup_failed' });
    expect(f.daemon.status).toMatchObject({
      phase: 'FAILED',
      storeOpen: false,
      lockHeld: false,
      maintenance: null,
    });
    expect(f.timer.pending.size).toBe(0);
    expect(late).toBeDefined();
    const before = f.records.length;
    late?.();
    expect(f.records).toHaveLength(before);
    expect(f.ledger.getByPointer(personaId, pointer)?.state).toBe('pending_destroy');
    expect(f.aftercare.get(personaId, 2)).not.toBeNull();
  });
});

describe('C.5 maintenance logging', () => {
  it('keeps only typed metadata even for child bindings, nested values and lookalike error codes', () => {
    const { logger, records } = createRecordingLogger();
    logger
      .child({ dataDir: '/tmp/' + canary, keyPointer: pointer, body: canary })
      .error('memory_aftercare_steps', {
        personaId,
        eraseEpoch: 2,
        claimGeneration: 1,
        failedSteps: 'derived:derived_invalidation_failed,checkpoint:wal_checkpoint_busy',
        checkpointErrorCode: 'wal_checkpoint_busy',
        derivedStatus: 'failed',
        checkpointStatus: 'failed',
        keyRecovery: 'not_responsible',
        lastErrorCode: 'secret_failure_canary',
        keyTargets: { dataDir: '/tmp/' + canary },
        payload: canary,
        lockPath: '/tmp/' + canary,
        keyPointer: pointer,
        unknown: canary,
      });
    expect(records[0]).toMatchObject({
      event: 'memory_aftercare_steps',
      personaId,
      eraseEpoch: 2,
      claimGeneration: 1,
      failedSteps: 'derived:derived_invalidation_failed,checkpoint:wal_checkpoint_busy',
      checkpointErrorCode: 'wal_checkpoint_busy',
      lastErrorCode: '[redacted]',
      keyTargets: '[redacted]',
    });
    logger.info('memory_forget_post_commit', {
      personaId: canary,
      failedSteps: 'key:secret_failure_canary',
      keyDestroyed: -1,
    });
    expect(records[1]).toMatchObject({
      personaId: '[redacted]',
      failedSteps: '[redacted]',
      keyDestroyed: '[redacted]',
    });
    const output = JSON.stringify(records);
    for (const value of [
      pointer,
      canary,
      'secret_failure_canary',
      'keyPointer',
      'lockPath',
      'dataDir',
      'unknown',
    ]) {
      expect(output).not.toContain(value);
    }
  });
});
