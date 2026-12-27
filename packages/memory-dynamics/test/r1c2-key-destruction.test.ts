import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';
import type { MemoryNodeId } from '@soul-harness/contracts';
import {
  createMemoryGraphService,
  createMemoryKeyProvider,
  type KeyProvider,
} from '@soul-harness/memory-graph';
import {
  activateStagedKeyInTx,
  createRepositories,
  openStore,
  verifySchema,
  walCheckpointTruncate,
  withWrite,
} from '@soul-harness/persistence';

import {
  createKeyLedgerWorker,
  isMemoryDynamicsError,
  type MemoryDynamicsError,
} from '../src/index.js';
import {
  CANARY,
  CLOCK,
  FRAG_A1,
  KEY_A1,
  KEY_A2,
  KEY_A3,
  KEY_B1,
  NODE_A1,
  PERSONA_A,
  PERSONA_B,
  insertUnkeyedNode,
  makeR1CFixture,
  seedPersonaA,
  seedPersonaB,
  type R1CFixture,
} from './r1c-fixture.js';

const fixtures: R1CFixture[] = [];

afterEach(() => {
  while (fixtures.length > 0) {
    fixtures.pop()?.close();
  }
});

function fixture(): R1CFixture {
  const fx = makeR1CFixture();
  fixtures.push(fx);
  return fx;
}

function errorOf(run: () => unknown): MemoryDynamicsError {
  try {
    run();
  } catch (error) {
    expect(isMemoryDynamicsError(error)).toBe(true);
    return error as MemoryDynamicsError;
  }
  throw new Error('expected MemoryDynamicsError');
}

function keyResolves(fx: R1CFixture, personaId = PERSONA_A, keyPointer = KEY_A1): boolean {
  try {
    fx.keyProvider.resolveKey({ personaId, domain: 'subjective', keyPointer });
    return true;
  } catch {
    return false;
  }
}

function logField(fx: R1CFixture, field: string): unknown {
  const entry = fx.logs.find((log) => log.event === 'memory_forget_post_commit');
  return entry?.fields[field];
}

describe('R1-C.2 — exact key destruction (K matrix)', () => {
  it('K-01: destroys every retired node/fragment key through the ledger state machine', () => {
    const fx = fixture();
    seedPersonaA(fx);
    const dynamics = fx.dynamics({ workerId: 'dyn-k01' });

    const result = dynamics.forgetPersona({ personaId: PERSONA_A, reasonCode: 'user_request' });

    expect(result.invalidatedKeys).toBe(3);
    expect(result.deletedNodes).toBe(2);
    expect(result.deletedFragments).toBe(1);
    for (const pointer of [KEY_A1, KEY_A2, KEY_A3]) {
      expect(fx.ledger.getByPointer(PERSONA_A, pointer)).toMatchObject({
        state: 'destroyed',
        destructionOrigin: 'content',
        attemptCount: 0,
      });
      expect(keyResolves(fx, PERSONA_A, pointer)).toBe(false);
    }
    expect(fx.aftercare.get(PERSONA_A, 2)).toBeNull();
    expect(logField(fx, 'keyTargets')).toBe(3);
    expect(logField(fx, 'keyDestroyed')).toBe(3);
    expect(logField(fx, 'keyInvalidated')).toBe(3);
    expect(logField(fx, 'failedSteps')).toBe('');
  });

  it('K-02: forgetting unkeyed content succeeds with zero invalidations', () => {
    const fx = fixture();
    insertUnkeyedNode(fx, NODE_A1);
    const dynamics = fx.dynamics({ workerId: 'dyn-k02' });

    const result = dynamics.forgetPersona({ personaId: PERSONA_A });

    expect(result.deletedNodes).toBe(1);
    expect(result.invalidatedKeys).toBe(0);
    expect(result.tombstonesWritten).toBe(1);
    expect(result.checkpoint).toEqual({
      logFrames: expect.any(Number),
      checkpointedFrames: expect.any(Number),
    });
    expect(fx.aftercare.get(PERSONA_A, 2)).toBeNull();
    expect(logField(fx, 'keyTargets')).toBe(0);
    expect(logField(fx, 'keyDestroyed')).toBe(0);
  });

  it('K-03: an already-absent provider key completes idempotently and counts zero removals', () => {
    const fx = fixture();
    seedPersonaA(fx);
    // Simulate a key that vanished before the ledger was settled.
    expect(
      fx.keyProvider.invalidate({ personaId: PERSONA_A, domain: 'subjective', keyPointer: KEY_A1 }),
    ).toBe(true);
    expect(
      fx.keyProvider.invalidate({ personaId: PERSONA_A, domain: 'subjective', keyPointer: KEY_A2 }),
    ).toBe(true);
    expect(
      fx.keyProvider.invalidate({ personaId: PERSONA_A, domain: 'subjective', keyPointer: KEY_A3 }),
    ).toBe(true);
    const dynamics = fx.dynamics({ workerId: 'dyn-k03' });

    const result = dynamics.forgetPersona({ personaId: PERSONA_A });

    expect(result.invalidatedKeys).toBe(0);
    for (const pointer of [KEY_A1, KEY_A2, KEY_A3]) {
      expect(fx.ledger.getByPointer(PERSONA_A, pointer)?.state).toBe('destroyed');
    }
    expect(fx.aftercare.get(PERSONA_A, 2)).toBeNull();
    expect(logField(fx, 'keyTargets')).toBe(3);
    expect(logField(fx, 'keyDestroyed')).toBe(3);
    expect(logField(fx, 'keyInvalidated')).toBe(0);
  });

  it('K-04: one provider failure does not stop the remaining exact targets', () => {
    const fx = fixture();
    seedPersonaA(fx);
    const provider: Pick<KeyProvider, 'invalidate'> = {
      invalidate: (input) => {
        if (input.keyPointer === KEY_A2) {
          const error = new Error('provider down');
          (error as { code?: string }).code = 'provider_unavailable';
          throw error;
        }
        return fx.keyProvider.invalidate(input);
      },
    };
    const dynamics = fx.dynamics({ workerId: 'dyn-k04', keyProvider: provider });

    const error = errorOf(() => dynamics.forgetPersona({ personaId: PERSONA_A }));

    expect(error.code).toBe('memory_dynamics_key_invalidation_failed');
    expect(error.details).toMatchObject({ failedSteps: 'key' });
    expect(logField(fx, 'keyTargets')).toBe(3);
    expect(logField(fx, 'keyDestroyed')).toBe(2);
    expect(logField(fx, 'keyInvalidated')).toBe(2);
    expect(logField(fx, 'keyIncomplete')).toBe(1);
    expect(logField(fx, 'keyFailureCount')).toBe(1);
    expect(logField(fx, 'failedSteps')).toBe('key');
    // The independent checkpoint step still ran and durably settled.
    expect(logField(fx, 'checkpointStatus')).toBe('ok');
    expect(fx.aftercare.get(PERSONA_A, 2)).toBeNull();
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_A1)?.state).toBe('destroyed');
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_A3)?.state).toBe('destroyed');
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_A2)).toMatchObject({
      state: 'pending_destroy',
      attemptCount: 1,
      lastErrorCode: 'key_invalidate_failed',
    });
    expect(keyResolves(fx, PERSONA_A, KEY_A1)).toBe(false);
    expect(keyResolves(fx, PERSONA_A, KEY_A3)).toBe(false);
    expect(keyResolves(fx, PERSONA_A, KEY_A2)).toBe(true);
  });

  it('K-05: multiple target failures are all reported in the complete failure set', () => {
    const fx = fixture();
    seedPersonaA(fx);
    const worker = createKeyLedgerWorker({
      store: fx.store,
      keyProvider: {
        invalidate: (input) => {
          if (input.keyPointer === KEY_A1 || input.keyPointer === KEY_A3) {
            const error = new Error('provider down');
            (error as { code?: string }).code = 'provider_down';
            throw error;
          }
          return fx.keyProvider.invalidate(input);
        },
      },
      now: () => fx.clock.value,
      workerId: 'dyn-k05-key',
    });
    for (const pointer of [KEY_A1, KEY_A2, KEY_A3]) {
      expect(fx.ledger.markPendingDestroy({ personaId: PERSONA_A, keyPointer: pointer })).toBe(
        true,
      );
    }

    const report = worker.destroyExact({
      personaId: PERSONA_A,
      keyPointers: [KEY_A1, KEY_A2, KEY_A3],
    });

    expect(report).toMatchObject({
      targets: 3,
      destroyed: 1,
      invalidated: 1,
      incomplete: 2,
      succeeded: false,
    });
    expect(report.failures).toStrictEqual([
      { keyPointer: KEY_A1, errorCode: 'key_invalidate_failed' },
      { keyPointer: KEY_A3, errorCode: 'key_invalidate_failed' },
    ]);
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_A1)).toMatchObject({
      state: 'pending_destroy',
      attemptCount: 1,
      lastErrorCode: 'key_invalidate_failed',
    });
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_A3)).toMatchObject({
      state: 'pending_destroy',
      attemptCount: 1,
      lastErrorCode: 'key_invalidate_failed',
    });
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_A2)?.state).toBe('destroyed');
  });

  it('K-06: provider success with interrupted ledger completion stays recoverable and idempotent', () => {
    const fx = fixture();
    seedPersonaA(fx);
    const worker = createKeyLedgerWorker({
      store: fx.store,
      keyProvider: fx.keyProvider,
      now: () => fx.clock.value,
      workerId: 'dyn-k06-key',
    });
    for (const pointer of [KEY_A1, KEY_A2, KEY_A3]) {
      expect(fx.ledger.markPendingDestroy({ personaId: PERSONA_A, keyPointer: pointer })).toBe(
        true,
      );
    }
    // Fault injection: ledger completion fails after the provider removed keys.
    fx.rawExec(
      `CREATE TRIGGER block_key_destroyed BEFORE UPDATE ON memory_key_ledger
       WHEN NEW.state = 'destroyed'
       BEGIN SELECT RAISE(ABORT, 'settlement_blocked'); END;`,
    );

    const first = worker.destroyExact({
      personaId: PERSONA_A,
      keyPointers: [KEY_A1, KEY_A2, KEY_A3],
    });

    expect(first).toMatchObject({
      targets: 3,
      destroyed: 0,
      invalidated: 3,
      incomplete: 3,
      succeeded: false,
    });
    expect(first.failures.every((failure) => failure.errorCode === 'key_settlement_failed')).toBe(
      true,
    );
    for (const pointer of [KEY_A1, KEY_A2, KEY_A3]) {
      expect(fx.ledger.getByPointer(PERSONA_A, pointer)).toMatchObject({
        state: 'destroying',
        claimedBy: 'dyn-k06-key',
        claimGeneration: 1,
      });
      // The provider already removed the key material.
      expect(keyResolves(fx, PERSONA_A, pointer)).toBe(false);
    }

    fx.rawExec('DROP TRIGGER block_key_destroyed');
    // Lease expires; a fresh worker takes over the expired destroying rows,
    // treats the absent keys as idempotent success and completes the ledger.
    fx.clock.value = CLOCK + 61_000;
    const recoveryWorker = createKeyLedgerWorker({
      store: fx.store,
      keyProvider: fx.keyProvider,
      now: () => fx.clock.value,
      workerId: 'dyn-k06-recovery',
    });
    const recovered = recoveryWorker.destroyExact({
      personaId: PERSONA_A,
      keyPointers: [KEY_A1, KEY_A2, KEY_A3],
    });
    expect(recovered).toMatchObject({
      targets: 3,
      destroyed: 3,
      invalidated: 0,
      incomplete: 0,
      succeeded: true,
    });
    for (const pointer of [KEY_A1, KEY_A2, KEY_A3]) {
      expect(fx.ledger.getByPointer(PERSONA_A, pointer)).toMatchObject({
        state: 'destroyed',
        claimGeneration: 2,
      });
    }
  });

  it('K-07: an expired destroying lease is taken over with a new generation and fences the old worker', () => {
    const fx = fixture();
    seedPersonaA(fx);
    expect(fx.ledger.markPendingDestroy({ personaId: PERSONA_A, keyPointer: KEY_A1 })).toBe(true);
    const oldClaim = fx.ledger.claimDestroy({ workerId: 'old-worker', leaseMs: 1000 });
    expect(oldClaim).toMatchObject({
      keyPointer: KEY_A1,
      state: 'destroying',
      claimedBy: 'old-worker',
      claimGeneration: 1,
    });
    fx.clock.value = CLOCK + 1001;
    const worker = createKeyLedgerWorker({
      store: fx.store,
      keyProvider: fx.keyProvider,
      now: () => fx.clock.value,
      workerId: 'new-worker',
      claimLeaseMs: 1000,
    });

    const report = worker.destroyExact({ personaId: PERSONA_A, keyPointers: [KEY_A1] });

    expect(report).toMatchObject({ targets: 1, destroyed: 1, invalidated: 1, succeeded: true });
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_A1)).toMatchObject({
      state: 'destroyed',
      claimGeneration: 2,
    });
    expect(
      fx.ledger.completeDestroying({
        personaId: PERSONA_A,
        keyPointer: KEY_A1,
        claimGeneration: 1,
        workerId: 'old-worker',
      }),
    ).toBe(false);
    expect(
      fx.ledger.failDestroying({
        personaId: PERSONA_A,
        keyPointer: KEY_A1,
        claimGeneration: 1,
        workerId: 'old-worker',
        errorCode: 'old_worker_failed',
      }),
    ).toBe(false);
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_A1)?.state).toBe('destroyed');
  });

  it('K-08: a new-epoch key written after forget is untouched by delayed recovery work', () => {
    const fx = fixture();
    seedPersonaA(fx);
    const dynamics = fx.dynamics({ workerId: 'dyn-k08' });
    expect(dynamics.forgetPersona({ personaId: PERSONA_A }).epoch).toBe(2);

    const newKey = 'subjective:key-00000099';
    fx.keyProvider.injectKey({
      personaId: PERSONA_A,
      domain: 'subjective',
      keyPointer: newKey,
      key: new Uint8Array(32).fill(7),
    });
    const newNode = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AB9' as MemoryNodeId;
    fx.graph.createNode({
      id: newNode,
      personaId: PERSONA_A,
      kind: 'Experience',
      vividness: 0.5,
      accessibility: 0.4,
      stability: 0.6,
      salience: 0.7,
      subjectiveConfidence: 0.8,
      payload: { text: 'new-epoch-content', keyPointer: newKey },
    });

    // Delayed recovery runs the global workers and re-runs exact destruction of
    // the old pointers; the new key must stay active and usable.
    expect(
      createKeyLedgerWorker({
        store: fx.store,
        keyProvider: fx.keyProvider,
        now: () => fx.clock.value,
        workerId: 'k08-global',
      }).runOnce().contentDestroyed,
    ).toBe(0);
    const repeated = createKeyLedgerWorker({
      store: fx.store,
      keyProvider: fx.keyProvider,
      now: () => fx.clock.value,
      workerId: 'k08-exact',
    }).destroyExact({ personaId: PERSONA_A, keyPointers: [KEY_A1, KEY_A2, KEY_A3] });
    expect(repeated).toMatchObject({ targets: 3, destroyed: 3, invalidated: 0, succeeded: true });

    expect(fx.ledger.getByPointer(PERSONA_A, newKey)?.state).toBe('active');
    expect(
      fx.keyProvider.resolveKey({
        personaId: PERSONA_A,
        domain: 'subjective',
        keyPointer: newKey,
      }).byteLength,
    ).toBe(32);
    expect(fx.graph.getNode(PERSONA_A, newNode)?.node.nodeId).toBe(newNode);
    expect(fx.aftercare.listAll()).toEqual([]);
  });

  it('K-09: the same pointer string owned by another persona is isolated', () => {
    const fx = fixture();
    seedPersonaA(fx);
    seedPersonaB(fx);
    expect(KEY_B1).toBe(KEY_A1);
    const dynamics = fx.dynamics({ workerId: 'dyn-k09' });

    const result = dynamics.forgetPersona({ personaId: PERSONA_A });

    expect(result.invalidatedKeys).toBe(3);
    expect(keyResolves(fx, PERSONA_A, KEY_A1)).toBe(false);
    expect(
      fx.keyProvider.resolveKey({
        personaId: PERSONA_B,
        domain: 'subjective',
        keyPointer: KEY_B1,
      }).byteLength,
    ).toBe(32);
    expect(fx.ledger.getByPointer(PERSONA_B, KEY_B1)?.state).toBe('active');
    expect(
      fx.graph.getNode(PERSONA_B, 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AB9' as MemoryNodeId)?.node.nodeId,
    ).toBe('mem_01JQ8Z3K5M7P9R2T4V6X8Z0AB9');
  });

  it('K-10: exact destruction reaches this request targets behind a backlog larger than LIMIT 20', () => {
    const fx = fixture();
    seedPersonaA(fx);
    // Build 25 older pending_destroy rows for another persona.
    const backlogPointers: string[] = [];
    for (let index = 1; index <= 25; index += 1) {
      const pointer = `subjective:backlog-${String(index).padStart(4, '0')}`;
      backlogPointers.push(pointer);
      fx.ledger.stage({
        personaId: PERSONA_B,
        keyPointer: pointer,
        reservationOwner: `owner-${index}`,
        leaseMs: 1000,
      });
    }
    withWrite(fx.store, (tx) => {
      for (let index = 1; index <= 25; index += 1) {
        activateStagedKeyInTx(
          tx,
          {
            personaId: PERSONA_B,
            keyPointer: backlogPointers[index - 1] as string,
            reservationOwner: `owner-${index}`,
            ownerKind: 'node_payload',
            ownerId: `owner-node-${index}`,
          },
          { now: () => fx.clock.value },
        );
      }
    });
    for (const pointer of backlogPointers) {
      expect(fx.ledger.markPendingDestroy({ personaId: PERSONA_B, keyPointer: pointer })).toBe(
        true,
      );
    }
    const dynamics = fx.dynamics({ workerId: 'dyn-k10' });

    const result = dynamics.forgetPersona({ personaId: PERSONA_A });

    expect(result.invalidatedKeys).toBe(3);
    for (const pointer of [KEY_A1, KEY_A2, KEY_A3]) {
      expect(fx.ledger.getByPointer(PERSONA_A, pointer)?.state).toBe('destroyed');
    }
    // The other persona backlog was not claimed or counted by this request.
    for (const pointer of backlogPointers) {
      expect(fx.ledger.getByPointer(PERSONA_B, pointer)).toMatchObject({
        state: 'pending_destroy',
        attemptCount: 0,
      });
    }
    expect(logField(fx, 'keyTargets')).toBe(3);
    expect(logField(fx, 'keyInvalidated')).toBe(3);
  });

  it('K-11: a valid lease held by another worker is reported as incomplete, never success', () => {
    const fx = fixture();
    seedPersonaA(fx);
    for (const pointer of [KEY_A1, KEY_A2]) {
      expect(fx.ledger.markPendingDestroy({ personaId: PERSONA_A, keyPointer: pointer })).toBe(
        true,
      );
    }
    const other = fx.ledger.claimDestroy({
      workerId: 'other-worker',
      leaseMs: 60_000,
      personaId: PERSONA_A,
      keyPointer: KEY_A1,
    });
    expect(other).toMatchObject({
      keyPointer: KEY_A1,
      state: 'destroying',
      claimedBy: 'other-worker',
    });
    const worker = createKeyLedgerWorker({
      store: fx.store,
      keyProvider: fx.keyProvider,
      now: () => fx.clock.value,
      workerId: 'dyn-k11',
    });

    const report = worker.destroyExact({
      personaId: PERSONA_A,
      keyPointers: [KEY_A1, KEY_A2],
    });

    expect(report).toMatchObject({
      targets: 2,
      destroyed: 1,
      invalidated: 1,
      incomplete: 1,
      succeeded: false,
    });
    expect(report.failures).toStrictEqual([
      { keyPointer: KEY_A1, errorCode: 'key_claim_unavailable' },
    ]);
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_A1)).toMatchObject({
      state: 'destroying',
      claimedBy: 'other-worker',
      claimGeneration: 1,
    });
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_A2)?.state).toBe('destroyed');
    expect(keyResolves(fx, PERSONA_A, KEY_A1)).toBe(true);
  });

  it('K-12: never calls invalidateDomain; old ciphertext becomes undecryptable only via exact key destruction', () => {
    const fx = fixture();
    seedPersonaA(fx);
    const backupDir = mkdtempSync(join(tmpdir(), 'sh-r1c-k12-backup-'));
    const backupFile = join(backupDir, 'soul.db');
    try {
      walCheckpointTruncate(fx.store);
      copyFileSync(fx.file, backupFile);
      let domainInvalidations = 0;
      const exactCalls: string[] = [];
      const wrapped: Pick<KeyProvider, 'invalidate'> & {
        invalidateDomain: KeyProvider['invalidateDomain'];
      } = {
        invalidate: (input) => {
          exactCalls.push(input.keyPointer);
          return fx.keyProvider.invalidate(input);
        },
        invalidateDomain: () => {
          domainInvalidations += 1;
          throw new Error('invalidateDomain must never be called');
        },
      };
      const wrappedDynamics = fx.dynamics({ workerId: 'dyn-k12', keyProvider: wrapped });

      const result = wrappedDynamics.forgetPersona({ personaId: PERSONA_A });

      expect(result.invalidatedKeys).toBe(3);
      expect(domainInvalidations).toBe(0);
      expect(exactCalls).toStrictEqual([KEY_A1, KEY_A2, KEY_A3]);
      expect(JSON.stringify(result)).not.toContain(CANARY);
      expect(fx.logs.every((log) => !JSON.stringify(log.fields).includes(CANARY))).toBe(true);

      // Restore the pre-forget ciphertext snapshot: rows still hold ciphertext,
      // but the exact keys are destroyed and cannot decrypt.
      const restoredStore = openStore({ file: backupFile });
      try {
        verifySchema(restoredStore);
        const restoredRepos = createRepositories(restoredStore);
        const surviving = restoredRepos.memoryNodes.getById(PERSONA_A, NODE_A1);
        expect(surviving).not.toBeNull();
        expect(surviving?.payloadEnc?.byteLength ?? 0).toBeGreaterThan(0);
        expect(restoredRepos.memoryFragments.getById(PERSONA_A, FRAG_A1)).not.toBeNull();
        const destroyedService = createMemoryGraphService({
          store: restoredStore,
          keyProvider: fx.keyProvider,
          now: () => CLOCK,
        });
        let destroyedError: unknown;
        try {
          destroyedService.getNode(PERSONA_A, NODE_A1);
        } catch (error) {
          destroyedError = error;
        }
        expect((destroyedError as { code?: string } | undefined)?.code).toBe(
          'memory_key_invalidated',
        );
        const freshProvider = createMemoryKeyProvider([]);
        try {
          const freshService = createMemoryGraphService({
            store: restoredStore,
            keyProvider: freshProvider,
            now: () => CLOCK,
          });
          let freshError: unknown;
          try {
            freshService.getNode(PERSONA_A, NODE_A1);
          } catch (error) {
            freshError = error;
          }
          expect((freshError as { code?: string } | undefined)?.code).toBe('memory_key_not_found');
        } finally {
          freshProvider.destroyAll();
        }
      } finally {
        restoredStore.close();
      }
    } finally {
      rmSync(backupDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });
});
