import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ContentEpoch, MemoryNodeId, PersonaId, StateVersion } from '@soul-harness/contracts';
import {
  createMemoryKeyProvider,
  type KeyProvider,
  type MemoryKeyProvider,
} from '@soul-harness/memory-graph';
import {
  createMemoryKeyLedgerRepository,
  createMemoryForgetAftercareRepository,
  createRepositories,
  migrate,
  openStore,
  withWrite,
  type Repositories,
  type Store,
} from '@soul-harness/persistence';

import {
  createAftercareWorker,
  createKeyLedgerWorker,
  runStartupReconciliation,
  scheduleStartupReconciliation,
  type MemoryMaintenanceLogger,
  type MaintenanceLogFields,
} from '../src/index.js';
function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function removeTempDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
}

function dbPathIn(dir: string): string {
  return join(dir, 'soul.db');
}

const PERSONA_A = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC' as PersonaId;
const PERSONA_B = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABD' as PersonaId;
const NODE_A = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AB1' as MemoryNodeId;
const NODE_B = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AB2' as MemoryNodeId;
const KEY_1 = 'subjective:key-00000001';
const KEY_2 = 'subjective:key-00000002';
const KEY_3 = 'subjective:key-00000003';
const T = 1_800_000_000_000;

interface CapturedLog {
  readonly level: string;
  readonly event: string;
  readonly fields: MaintenanceLogFields;
}

function loggerOf(logs: CapturedLog[]): MemoryMaintenanceLogger {
  return {
    info: (event, fields = {}) => logs.push({ level: 'info', event, fields }),
    warn: (event, fields = {}) => logs.push({ level: 'warn', event, fields }),
    error: (event, fields = {}) => logs.push({ level: 'error', event, fields }),
  };
}

interface Fixture {
  readonly dir: string;
  readonly store: Store;
  readonly repos: Repositories;
  readonly keyProvider: MemoryKeyProvider;
  readonly ledger: ReturnType<typeof createMemoryKeyLedgerRepository>;
  readonly aftercare: ReturnType<typeof createMemoryForgetAftercareRepository>;
  readonly clock: { value: number };
  readonly logs: CapturedLog[];
  readonly close: () => void;
}

let fixtures: Fixture[] = [];

beforeEach(() => {
  fixtures = [];
});

afterEach(() => {
  for (const fx of fixtures) {
    fx.close();
  }
  fixtures = [];
});

function makeFixture(): Fixture {
  const dir = makeTempDir('sh-maint-');
  const store = openStore({ file: dbPathIn(dir) });
  migrate(store);
  const clock = { value: T };
  const options = { now: () => clock.value };
  const repos = createRepositories(store, {}, options);
  for (const id of [PERSONA_A, PERSONA_B]) {
    repos.personas.insert({
      id,
      displayName: id,
      state: 'RUNNING',
      createdAt: 10,
      updatedAt: 10,
    });
  }
  const keyProvider = createMemoryKeyProvider([
    { personaId: PERSONA_A, domain: 'subjective', keyPointer: KEY_1, key: randomBytes(32) },
    { personaId: PERSONA_A, domain: 'subjective', keyPointer: KEY_2, key: randomBytes(32) },
    { personaId: PERSONA_A, domain: 'subjective', keyPointer: KEY_3, key: randomBytes(32) },
    { personaId: PERSONA_B, domain: 'subjective', keyPointer: KEY_1, key: randomBytes(32) },
  ]);
  const logs: CapturedLog[] = [];
  const ledger = createMemoryKeyLedgerRepository(store, options);
  const aftercare = createMemoryForgetAftercareRepository(store, options);
  const fx: Fixture = {
    dir,
    store,
    repos,
    keyProvider,
    ledger,
    aftercare,
    clock,
    logs,
    close: () => {
      keyProvider.destroyAll();
      try {
        store.close();
      } catch {
        // closed
      }
      removeTempDir(dir);
    },
  };
  fixtures.push(fx);
  return fx;
}

function activateKey(fx: Fixture, pointer = KEY_1): void {
  const owner = 'owner';
  fx.ledger.stage({
    personaId: PERSONA_A,
    keyPointer: pointer,
    reservationOwner: owner,
    leaseMs: 1000,
  });
  fx.repos.memoryNodes.insert({
    id: pointer === KEY_1 ? NODE_A : NODE_B,
    personaId: PERSONA_A,
    sourceEventId: null,
    kind: 'EventMemory',
    payloadEnc: new Uint8Array([1, 2]),
    keyId: pointer,
    keyReservationOwner: owner,
    vividness: 0.5,
    accessibility: 0.4,
    stability: 0.6,
    salience: 0.7,
    subjectiveConfidence: 0.8,
    sourceImpression: 'direct',
    sourceGroup: 'g',
    causalRootId: null,
    emotionJson: null,
    subjectiveTime: 'today',
    contentEpoch: 1 as ContentEpoch,
    stateVersion: 0 as StateVersion,
    lifecycle: 'ACTIVE',
    createdAt: T,
    updatedAt: T,
  });
}

describe('SH-013 E7.R1-B1 — key ledger worker', () => {
  it('reclaims abandoned and lease-expired staged orphans, keeps unexpired ones, and exposes blocked staged rows', () => {
    const fx = makeFixture();
    fx.ledger.stage({
      personaId: PERSONA_A,
      keyPointer: 'subjective:orphan.abandoned',
      reservationOwner: 'o1',
    });
    fx.ledger.abandon({
      personaId: PERSONA_A,
      keyPointer: 'subjective:orphan.abandoned',
      reservationOwner: 'o1',
    });
    fx.keyProvider.injectKey({
      personaId: PERSONA_A,
      domain: 'subjective',
      keyPointer: 'subjective:orphan.abandoned',
      key: randomBytes(32),
    });
    fx.ledger.stage({
      personaId: PERSONA_A,
      keyPointer: 'subjective:orphan.expired',
      reservationOwner: 'o2',
      leaseMs: 1000,
    });
    fx.ledger.stage({
      personaId: PERSONA_A,
      keyPointer: 'subjective:orphan.live',
      reservationOwner: 'o3',
      leaseMs: 10_000,
    });
    // Unexpired staged row stays staged; expired staged row gets reclaimed.
    const worker = createKeyLedgerWorker({
      store: fx.store,
      keyProvider: fx.keyProvider,
      now: () => fx.clock.value,
      workerId: 'w1',
      claimLeaseMs: 1000,
      logger: loggerOf(fx.logs),
    });
    const before = worker.runOnce();
    expect(before.reclaimedOrphans).toBe(1); // abandoned reclaimed immediately
    expect(before.orphanDestroyed).toBe(1);
    expect(fx.ledger.getByPointer(PERSONA_A, 'subjective:orphan.abandoned')).toMatchObject({
      state: 'destroyed',
      destructionOrigin: 'orphan',
      reservationOwner: 'o1',
    });
    expect(fx.ledger.getByPointer(PERSONA_A, 'subjective:orphan.live')?.state).toBe('staged');
    expect(fx.ledger.getByPointer(PERSONA_A, 'subjective:orphan.expired')?.state).toBe('staged');
    expect(() =>
      fx.keyProvider.resolveKey({
        personaId: PERSONA_A,
        domain: 'subjective',
        keyPointer: 'subjective:orphan.abandoned',
      }),
    ).toThrow();

    fx.clock.value = T + 1001;
    const after = worker.runOnce();
    expect(after.reclaimedOrphans).toBe(1);
    expect(after.orphanDestroyed).toBe(1);
    expect(fx.ledger.getByPointer(PERSONA_A, 'subjective:orphan.expired')).toMatchObject({
      state: 'destroyed',
      destructionOrigin: 'orphan',
      reservationOwner: 'o2',
    });

    // Staged expired row referenced by content is withheld and exposed.
    fx.ledger.stage({
      personaId: PERSONA_A,
      keyPointer: 'subjective:orphan.blocked',
      reservationOwner: 'o4',
      leaseMs: 1000,
    });
    fx.repos.memoryNodes.insert({
      id: NODE_A,
      personaId: PERSONA_A,
      sourceEventId: null,
      kind: 'EventMemory',
      payloadEnc: new Uint8Array([3]),
      keyId: null,
      vividness: 0.5,
      accessibility: 0.4,
      stability: 0.6,
      salience: 0.7,
      subjectiveConfidence: 0.8,
      sourceImpression: 'direct',
      sourceGroup: 'g',
      causalRootId: null,
      emotionJson: null,
      subjectiveTime: 'today',
      contentEpoch: 1 as ContentEpoch,
      stateVersion: 0 as StateVersion,
      lifecycle: 'ACTIVE',
      createdAt: T,
      updatedAt: T,
    });
    withWrite(fx.store, (tx) =>
      tx
        .prepare('UPDATE memory_nodes SET key_id = ? WHERE persona_id = ? AND id = ?')
        .run('subjective:orphan.blocked', PERSONA_A, NODE_A),
    );
    fx.clock.value = T + 120_000;
    const blocked = worker.runOnce();
    expect(blocked.blockedStaged).toBeGreaterThanOrEqual(1);
    expect(fx.ledger.getByPointer(PERSONA_A, 'subjective:orphan.blocked')?.state).toBe('staged');
    expect(worker.health().blockedStaged.length).toBeGreaterThanOrEqual(1);
    expect(fx.logs.some((entry) => entry.event === 'memory_key_orphan_reclaim_blocked')).toBe(true);
  });

  it('destroys claimed content keys, treats absent invalidate as success, and exposes long-term failures', () => {
    const fx = makeFixture();
    activateKey(fx, KEY_1);
    fx.ledger.markPendingDestroy({ personaId: PERSONA_A, keyPointer: KEY_1 });
    // Make the key already absent: invalidate(false) must still complete (idempotent).
    fx.keyProvider.invalidate({ personaId: PERSONA_A, domain: 'subjective', keyPointer: KEY_1 });
    const worker = createKeyLedgerWorker({
      store: fx.store,
      keyProvider: fx.keyProvider,
      now: () => fx.clock.value,
      workerId: 'w1',
      logger: loggerOf(fx.logs),
    });
    const report = worker.runOnce();
    expect(report.contentDestroyed).toBe(1);
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_1)).toMatchObject({
      state: 'destroyed',
      destructionOrigin: 'content',
      ownerKind: 'node_payload',
      ownerId: NODE_A,
      claimedBy: null,
      claimGeneration: 1,
    });

    // Failing provider -> recoverable pending_destroy, fenced attempts, health + structured error.
    activateKey(fx, KEY_2);
    fx.ledger.markPendingDestroy({ personaId: PERSONA_A, keyPointer: KEY_2 });
    let fail = true;
    const flaky: Pick<KeyProvider, 'invalidate'> = {
      invalidate: (input) => {
        if (fail) {
          fail = false;
          const error = new Error('provider failure');
          (error as { code?: string }).code = 'provider_failure';
          throw error;
        }
        return fx.keyProvider.invalidate(input);
      },
    };
    const flakyWorker = createKeyLedgerWorker({
      store: fx.store,
      keyProvider: flaky,
      now: () => fx.clock.value,
      workerId: 'w2',
      attemptsAlertThreshold: 1,
      logger: loggerOf(fx.logs),
    });
    const failed = flakyWorker.runOnce();
    expect(failed.failed).toBe(1);
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_2)).toMatchObject({
      state: 'pending_destroy',
      claimedBy: null,
      claimedAt: null,
      attemptCount: 1,
      lastErrorCode: 'provider_failure',
      claimGeneration: 1,
    });
    expect(flakyWorker.health().longTermFailures).toEqual([
      expect.objectContaining({
        personaId: PERSONA_A,
        keyPointer: KEY_2,
        state: 'pending_destroy',
        attempts: 1,
        lastErrorCode: 'provider_failure',
      }),
    ]);
    expect(fx.logs.some((entry) => entry.event === 'memory_key_destroy_failed')).toBe(true);
    expect(fx.logs.some((entry) => entry.event === 'memory_key_long_term_failure')).toBe(true);
    // Logs expose metadata only, never key material or ciphertext.
    const serializedLogs = JSON.stringify(fx.logs);
    expect(serializedLogs).not.toMatch(/payloadEnc|ciphertext|key_material/u);

    const retried = flakyWorker.runOnce();
    expect(retried.contentDestroyed).toBe(1);
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_2)).toMatchObject({
      state: 'destroyed',
      destructionOrigin: 'content',
      attemptCount: 1,
      claimGeneration: 2,
    });
    expect(flakyWorker.health().longTermFailures).toEqual([]);
  });

  it('takes over an expired destroying lease with a new generation and fences the crashed worker', () => {
    const fx = makeFixture();
    activateKey(fx, KEY_3);
    fx.ledger.markPendingDestroy({ personaId: PERSONA_A, keyPointer: KEY_3 });
    const stale = fx.ledger.claimDestroy({ workerId: 'dead-worker', leaseMs: 1000 });
    expect(stale?.claimGeneration).toBe(1);
    const worker = createKeyLedgerWorker({
      store: fx.store,
      keyProvider: fx.keyProvider,
      now: () => fx.clock.value,
      workerId: 'w-new',
      claimLeaseMs: 1000,
    });
    fx.clock.value = T + 999;
    const early = worker.runOnce();
    expect(early.contentDestroyed).toBe(0);
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_3)?.state).toBe('destroying');
    fx.clock.value = T + 1001;
    const takeover = worker.runOnce();
    expect(takeover.contentDestroyed).toBe(1);
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_3)).toMatchObject({
      state: 'destroyed',
      claimGeneration: 2,
      claimedBy: null,
    });
    expect(
      fx.ledger.completeDestroying({
        personaId: PERSONA_A,
        keyPointer: KEY_3,
        claimGeneration: 1,
        workerId: 'dead-worker',
      }),
    ).toBe(false);
  });
});

describe('SH-013 E7.R1-B1 — aftercare worker protocol', () => {
  it('executes D3 order key -> derived -> checkpoint and deletes the last step directly', () => {
    const fx = makeFixture();
    fx.aftercare.enqueue({
      personaId: PERSONA_A,
      eraseEpoch: 2,
      stepsPending: 'derived,checkpoint',
    });
    const order: string[] = [];
    const worker = createAftercareWorker({
      store: fx.store,
      now: () => fx.clock.value,
      workerId: 'ac-w1',
      hooks: {
        invalidateKeys: () => order.push('keys'),
        invalidateDerived: () => order.push('derived'),
        checkpoint: () => order.push('checkpoint'),
      },
    });
    const report = worker.runOnce();
    expect(report).toEqual({
      claimed: 1,
      completed: 1,
      failed: 0,
      lostFencing: 0,
      partiallyCleared: 0,
    });
    expect(order).toEqual(['keys', 'derived', 'checkpoint']);
    expect(fx.aftercare.get(PERSONA_A, 2)).toBeNull();
  });

  it('retains failed steps with persisted backoff, still attempts later steps, and resumes after due time', () => {
    const fx = makeFixture();
    fx.aftercare.enqueue({
      personaId: PERSONA_A,
      eraseEpoch: 2,
      stepsPending: 'derived,checkpoint',
    });
    let failDerived = true;
    const order: string[] = [];
    const worker = createAftercareWorker({
      store: fx.store,
      now: () => fx.clock.value,
      workerId: 'ac-w1',
      backoffBaseMs: 1000,
      backoffMaxMs: 4000,
      hooks: {
        invalidateKeys: () => order.push('keys'),
        invalidateDerived: () => {
          order.push('derived');
          if (failDerived) {
            const error = new Error('derived failed');
            (error as { code?: string }).code = 'derived_failed';
            throw error;
          }
        },
        checkpoint: () => order.push('checkpoint'),
      },
    });
    const failed = worker.runOnce();
    expect(failed.failed).toBe(1);
    expect(order).toEqual(['keys', 'derived', 'checkpoint']);
    const row = fx.aftercare.get(PERSONA_A, 2);
    expect(row).toMatchObject({
      stepsPending: 'derived',
      attempts: 1,
      lastErrorCode: 'derived_failed',
      lastFailedAt: T,
      nextAttemptAt: T + 1000,
      claimedBy: null,
    });

    // Not due yet -> runtime/startup must not bypass backoff.
    fx.clock.value = T + 999;
    const earlyRuntime = createAftercareWorker({
      store: fx.store,
      now: () => fx.clock.value,
      workerId: 'ac-runtime',
      hooks: {},
    });
    // Missing hooks would fail if claimed; no claim should happen during backoff.
    expect(earlyRuntime.runOnce().claimed).toBe(0);
    expect(
      runStartupReconciliation({
        store: fx.store,
        now: () => fx.clock.value,
        workerId: 'ac-startup',
        hooks: {},
      }).claimed,
    ).toBe(0);

    fx.clock.value = T + 1000;
    failDerived = false;
    order.length = 0;
    const resumed = worker.runOnce();
    expect(resumed.completed).toBe(1);
    // Only derived was still pending; D3 key hook still precedes it, checkpoint is not rerun.
    expect(order).toEqual(['keys', 'derived']);
    expect(fx.aftercare.get(PERSONA_A, 2)).toBeNull();
  });

  it('keeps all steps when key invalidation fails and does not run derived/checkpoint', () => {
    const fx = makeFixture();
    fx.aftercare.enqueue({
      personaId: PERSONA_A,
      eraseEpoch: 2,
      stepsPending: 'derived,checkpoint',
    });
    const order: string[] = [];
    const worker = createAftercareWorker({
      store: fx.store,
      now: () => fx.clock.value,
      workerId: 'ac-w1',
      hooks: {
        invalidateKeys: () => {
          order.push('keys');
          const error = new Error('key fail');
          (error as { code?: string }).code = 'key_invalidate_failed';
          throw error;
        },
        invalidateDerived: () => order.push('derived'),
        checkpoint: () => order.push('checkpoint'),
      },
    });
    const report = worker.runOnce();
    expect(report.failed).toBe(1);
    expect(order).toEqual(['keys']);
    expect(fx.aftercare.get(PERSONA_A, 2)).toMatchObject({
      stepsPending: 'derived,checkpoint',
      attempts: 1,
      lastErrorCode: 'key_invalidate_failed',
      claimedBy: null,
    });
  });

  it('shares claim rules with startup reconciliation and scheduled startup does not run synchronously', async () => {
    const fx = makeFixture();
    fx.aftercare.enqueue({ personaId: PERSONA_A, eraseEpoch: 2, stepsPending: 'checkpoint' });
    fx.aftercare.enqueue({ personaId: PERSONA_B, eraseEpoch: 2, stepsPending: 'derived' });
    const order: string[] = [];
    const options = {
      store: fx.store,
      now: () => fx.clock.value,
      workerId: 'ac-startup',
      hooks: {
        invalidateDerived: (personaId: string) => order.push(`derived:${personaId}`),
        checkpoint: () => order.push('checkpoint'),
      },
    };
    let captured: (() => void) | null = null;
    const promise = scheduleStartupReconciliation(options, (run) => {
      captured = run;
    });
    expect(captured).not.toBeNull();
    // Nothing claimed before the scheduled callback runs (readiness not blocked).
    expect(fx.aftercare.listAll().every((row) => row.claimedBy === null)).toBe(true);
    captured!();
    const report = await promise;
    expect(report.completed).toBe(2);
    expect(order).toEqual(['checkpoint', `derived:${PERSONA_B}`]);
    expect(fx.aftercare.listAll()).toEqual([]);
  });
});
