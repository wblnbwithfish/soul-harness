import { DatabaseSync } from 'node:sqlite';

import { afterEach, describe, expect, it } from 'vitest';
import type { MemoryNodeId } from '@soul-harness/contracts';
import type { KeyProvider } from '@soul-harness/memory-graph';
import { walCheckpointTruncate } from '@soul-harness/persistence';

import {
  createAftercareWorker,
  createKeyLedgerWorker,
  isMemoryDynamicsError,
  runStartupReconciliation,
  type DerivedIndexInvalidator,
  type MemoryDynamicsError,
} from '../src/index.js';
import {
  CANARY,
  CLOCK,
  KEY_A1,
  KEY_A2,
  KEY_A3,
  NODE_A1,
  PERSONA_A,
  makeR1CFixture,
  seedPersonaA,
  type R1CFixture,
} from './r1c-fixture.js';

const fixtures: R1CFixture[] = [];

afterEach(() => {
  while (fixtures.length > 0) {
    fixtures.pop()?.close();
  }
});

function fixture(options: { readonly busyTimeoutMs?: number } = {}): R1CFixture {
  const fx = makeR1CFixture(options);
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

function postCommitLog(fx: R1CFixture): Record<string, unknown> {
  const entry = fx.logs.find((log) => log.event === 'memory_forget_post_commit');
  expect(entry).toBeDefined();
  return entry?.fields as Record<string, unknown>;
}

function failingProvider(
  fx: R1CFixture,
  failPointers: readonly string[],
): Pick<KeyProvider, 'invalidate'> {
  return {
    invalidate: (input) => {
      if (failPointers.includes(input.keyPointer)) {
        const error = new Error('provider down');
        (error as { code?: string }).code = 'provider_down';
        throw error;
      }
      return fx.keyProvider.invalidate(input);
    },
  };
}

function holdCheckpointBusy(fx: R1CFixture): { readonly release: () => void } {
  const other = new DatabaseSync(fx.file);
  other.exec('BEGIN');
  other.prepare('SELECT count(*) FROM personas').get();
  return {
    release: () => {
      try {
        other.exec('ROLLBACK');
      } finally {
        other.close();
      }
    },
  };
}

describe('R1-C.4 — post-commit D3 orchestration and error mapping (D matrix)', () => {
  it('D-01: executes key -> derived -> checkpoint in order', () => {
    const fx = fixture();
    seedPersonaA(fx);
    const order: string[] = [];
    const provider: Pick<KeyProvider, 'invalidate'> = {
      invalidate: (input) => {
        order.push(`key:${input.keyPointer}`);
        return fx.keyProvider.invalidate(input);
      },
    };
    const derived: DerivedIndexInvalidator[] = [
      {
        name: 'vector',
        invalidatePersona: (personaId) => {
          // Key step must be complete and the checkpoint task must still be
          // pending when derived invalidation runs.
          expect(personaId).toBe(PERSONA_A);
          expect(fx.ledger.getByPointer(PERSONA_A, KEY_A1)?.state).toBe('destroyed');
          expect(fx.ledger.getByPointer(PERSONA_A, KEY_A2)?.state).toBe('destroyed');
          expect(fx.ledger.getByPointer(PERSONA_A, KEY_A3)?.state).toBe('destroyed');
          expect(fx.aftercare.get(PERSONA_A, 2)?.stepsPending).toBe('checkpoint');
          order.push('derived:vector');
        },
      },
      {
        name: 'lexical',
        invalidatePersona: () => order.push('derived:lexical'),
      },
    ];
    const dynamics = fx.dynamics({
      workerId: 'dyn-d01',
      keyProvider: provider,
      derivedIndexes: derived,
    });

    const result = dynamics.forgetPersona({ personaId: PERSONA_A });

    expect(result.invalidatedKeys).toBe(3);
    expect(result.invalidatedDerivedIndexes).toBe(2);
    expect(order).toStrictEqual([
      `key:${KEY_A1}`,
      `key:${KEY_A2}`,
      `key:${KEY_A3}`,
      'derived:vector',
      'derived:lexical',
    ]);
    expect(fx.aftercare.get(PERSONA_A, 2)).toBeNull();
    expect(postCommitLog(fx)).toMatchObject({
      keyTargets: 3,
      keyDestroyed: 3,
      keyInvalidated: 3,
      derivedStatus: 'ok',
      derivedOk: 2,
      checkpointStatus: 'ok',
      failedSteps: '',
    });
  });

  it('D-02: key failure still runs derived and checkpoint and reports the complete failure set', () => {
    const fx = fixture();
    seedPersonaA(fx);
    const derivedCalls: string[] = [];
    const dynamics = fx.dynamics({
      workerId: 'dyn-d02',
      keyProvider: failingProvider(fx, [KEY_A2]),
      derivedIndexes: [{ name: 'vector', invalidatePersona: () => derivedCalls.push('vector') }],
    });

    const error = errorOf(() => dynamics.forgetPersona({ personaId: PERSONA_A }));

    expect(error.code).toBe('memory_dynamics_key_invalidation_failed');
    expect(error.details).toMatchObject({ failedSteps: 'key' });
    expect(derivedCalls).toStrictEqual(['vector']);
    expect(fx.aftercare.get(PERSONA_A, 2)).toBeNull();
    expect(postCommitLog(fx)).toMatchObject({
      keyTargets: 3,
      keyDestroyed: 2,
      keyInvalidated: 2,
      keyIncomplete: 1,
      keyFailureCount: 1,
      derivedStatus: 'ok',
      derivedOk: 1,
      checkpointStatus: 'ok',
      failedSteps: 'key',
    });
  });

  it('D-03: one derived invalidator failing does not stop the remaining invalidators', () => {
    const fx = fixture();
    seedPersonaA(fx);
    const calls: string[] = [];
    const dynamics = fx.dynamics({
      workerId: 'dyn-d03',
      derivedIndexes: [
        {
          name: 'broken',
          invalidatePersona: () => {
            calls.push('broken');
            const error = new Error('derived down');
            (error as { code?: string }).code = 'derived_down';
            throw error;
          },
        },
        { name: 'healthy', invalidatePersona: () => calls.push('healthy') },
      ],
    });

    const error = errorOf(() => dynamics.forgetPersona({ personaId: PERSONA_A }));

    expect(error.code).toBe('memory_dynamics_derived_invalidation_failed');
    expect(error.details).toMatchObject({ failedSteps: 'derived' });
    expect(calls).toStrictEqual(['broken', 'healthy']);
    expect(postCommitLog(fx)).toMatchObject({
      keyDestroyed: 3,
      derivedStatus: 'failed',
      derivedOk: 1,
      derivedFailureCount: 1,
      checkpointStatus: 'ok',
      failedSteps: 'derived',
    });
  });

  it('D-04: derived failure does not block checkpoint execution and settlement', () => {
    const fx = fixture();
    seedPersonaA(fx);
    const dynamics = fx.dynamics({
      workerId: 'dyn-d04',
      derivedIndexes: [
        {
          name: 'broken',
          invalidatePersona: () => {
            const error = new Error('derived down');
            (error as { code?: string }).code = 'derived_down';
            throw error;
          },
        },
      ],
    });

    const error = errorOf(() => dynamics.forgetPersona({ personaId: PERSONA_A }));

    expect(error.code).toBe('memory_dynamics_derived_invalidation_failed');
    expect(fx.aftercare.get(PERSONA_A, 2)).toBeNull();
    expect(postCommitLog(fx)).toMatchObject({
      derivedStatus: 'failed',
      checkpointStatus: 'ok',
      failedSteps: 'derived',
    });
  });

  it('D-05: checkpoint-only failure maps to checkpoint_failed (HTTP 503) and retains a recoverable task', () => {
    const fx = fixture({ busyTimeoutMs: 50 });
    seedPersonaA(fx);
    const dynamics = fx.dynamics({ workerId: 'dyn-d05' });
    const busy = holdCheckpointBusy(fx);
    let error: MemoryDynamicsError;
    try {
      error = errorOf(() => dynamics.forgetPersona({ personaId: PERSONA_A }));
    } finally {
      busy.release();
    }

    expect(error.code).toBe('memory_dynamics_checkpoint_failed');
    expect(error.details).toMatchObject({ failedSteps: 'checkpoint' });
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_A1)?.state).toBe('destroyed');
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_A2)?.state).toBe('destroyed');
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_A3)?.state).toBe('destroyed');
    expect(fx.repos.personas.getById(PERSONA_A)?.epoch).toBe(2);
    expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_A1)).toBeNull();
    expect(fx.aftercare.get(PERSONA_A, 2)).toMatchObject({
      stepsPending: 'checkpoint',
      attempts: 1,
      lastErrorCode: 'wal_checkpoint_busy',
      nextAttemptAt: CLOCK + 30_000,
      claimedBy: null,
    });
    expect(postCommitLog(fx)).toMatchObject({
      keyDestroyed: 3,
      derivedStatus: 'not_applicable',
      checkpointStatus: 'failed',
      checkpointErrorCode: 'wal_checkpoint_busy',
      failedSteps: 'checkpoint',
    });

    // Recovery is driven by the persisted aftercare row, not a second forget.
    fx.clock.value = CLOCK + 30_000;
    const recovery = createAftercareWorker({
      store: fx.store,
      now: () => fx.clock.value,
      workerId: 'dyn-d05-recovery',
      hooks: { checkpoint: () => walCheckpointTruncate(fx.store) },
    });
    const recovered = recovery.processExact({ personaId: PERSONA_A, eraseEpoch: 2 });
    expect(recovered).toMatchObject({
      claimed: true,
      outcome: 'completed',
      checkpointSettled: true,
    });
    expect(fx.aftercare.get(PERSONA_A, 2)).toBeNull();
    expect(fx.repos.personas.getById(PERSONA_A)?.epoch).toBe(2);
  });

  it('D-06: key-only failure maps to key_invalidation_failed (HTTP 500)', () => {
    const fx = fixture();
    seedPersonaA(fx);
    const dynamics = fx.dynamics({
      workerId: 'dyn-d06',
      keyProvider: failingProvider(fx, [KEY_A1, KEY_A2, KEY_A3]),
    });

    const error = errorOf(() => dynamics.forgetPersona({ personaId: PERSONA_A }));

    expect(error.code).toBe('memory_dynamics_key_invalidation_failed');
    expect(error.details).toMatchObject({ failedSteps: 'key' });
    expect(fx.aftercare.get(PERSONA_A, 2)).toBeNull();
    expect(postCommitLog(fx)).toMatchObject({
      keyDestroyed: 0,
      keyIncomplete: 3,
      derivedStatus: 'not_applicable',
      checkpointStatus: 'ok',
      failedSteps: 'key',
    });
  });

  it('D-07: derived-only failure maps to derived_invalidation_failed (HTTP 500)', () => {
    const fx = fixture();
    seedPersonaA(fx);
    const dynamics = fx.dynamics({
      workerId: 'dyn-d07',
      derivedIndexes: [
        {
          name: 'broken',
          invalidatePersona: () => {
            const error = new Error('derived down');
            (error as { code?: string }).code = 'derived_down';
            throw error;
          },
        },
      ],
    });

    const error = errorOf(() => dynamics.forgetPersona({ personaId: PERSONA_A }));

    expect(error.code).toBe('memory_dynamics_derived_invalidation_failed');
    expect(error.details).toMatchObject({ failedSteps: 'derived' });
    expect(fx.aftercare.get(PERSONA_A, 2)).toBeNull();
    expect(postCommitLog(fx)).toMatchObject({
      keyDestroyed: 3,
      derivedStatus: 'failed',
      checkpointStatus: 'ok',
      failedSteps: 'derived',
    });
  });

  it('D-08: all applicable steps failing preserves the complete failure set and maps to key failure first', () => {
    const fx = fixture({ busyTimeoutMs: 50 });
    seedPersonaA(fx);
    const dynamics = fx.dynamics({
      workerId: 'dyn-d08',
      keyProvider: failingProvider(fx, [KEY_A1, KEY_A2, KEY_A3]),
      derivedIndexes: [
        {
          name: 'broken',
          invalidatePersona: () => {
            const error = new Error('derived down');
            (error as { code?: string }).code = 'derived_down';
            throw error;
          },
        },
      ],
    });
    const busy = holdCheckpointBusy(fx);
    let error: MemoryDynamicsError;
    try {
      error = errorOf(() => dynamics.forgetPersona({ personaId: PERSONA_A }));
    } finally {
      busy.release();
    }

    expect(error.code).toBe('memory_dynamics_key_invalidation_failed');
    expect(error.details).toMatchObject({ failedSteps: 'key,derived,checkpoint' });
    expect(postCommitLog(fx)).toMatchObject({
      keyTargets: 3,
      keyDestroyed: 0,
      keyIncomplete: 3,
      keyFailureCount: 3,
      derivedStatus: 'failed',
      derivedFailureCount: 1,
      checkpointStatus: 'failed',
      checkpointErrorCode: 'wal_checkpoint_busy',
      failedSteps: 'key,derived,checkpoint',
    });
    expect(fx.aftercare.get(PERSONA_A, 2)).toMatchObject({
      stepsPending: 'checkpoint',
      attempts: 1,
      lastErrorCode: 'wal_checkpoint_busy',
    });
    for (const pointer of [KEY_A1, KEY_A2, KEY_A3]) {
      expect(fx.ledger.getByPointer(PERSONA_A, pointer)).toMatchObject({
        state: 'pending_destroy',
        attemptCount: 1,
        lastErrorCode: 'key_invalidate_failed',
      });
    }
  });

  it('D-09: K-A without derived objects explicitly records derived as not_applicable', () => {
    const fx = fixture();
    seedPersonaA(fx);
    const dynamics = fx.dynamics({ workerId: 'dyn-d09' });

    const result = dynamics.forgetPersona({ personaId: PERSONA_A });

    expect(result.invalidatedDerivedIndexes).toBe(0);
    expect(result.invalidatedKeys).toBe(3);
    expect(postCommitLog(fx)).toMatchObject({
      derivedStatus: 'not_applicable',
      derivedOk: 0,
      derivedFailureCount: 0,
      failedSteps: '',
    });
  });

  it('D-10: ledger inconsistency rolls back the whole transaction and maps to an internal failure', () => {
    const fx = fixture();
    seedPersonaA(fx);
    fx.rawRun(
      'DELETE FROM memory_key_ledger WHERE persona_id = ? AND key_pointer = ?',
      PERSONA_A,
      KEY_A1,
    );
    const dynamics = fx.dynamics({ workerId: 'dyn-d10' });

    const error = errorOf(() => dynamics.forgetPersona({ personaId: PERSONA_A }));

    expect(error.code).toBe('memory_dynamics_transaction_failed');
    expect(error.details).toMatchObject({ causeCode: 'key_ledger_transition_rejected' });
    expect(fx.repos.personas.getById(PERSONA_A)?.epoch).toBe(1);
    expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_A1)).not.toBeNull();
    expect(
      fx.repos.memoryNodes.getById(PERSONA_A, NODE_A1)?.payloadEnc?.byteLength ?? 0,
    ).toBeGreaterThan(0);
    expect(fx.repos.erasureTombstones.listPageByPersona({ personaId: PERSONA_A })).toEqual([]);
    expect(fx.aftercare.listAll()).toEqual([]);
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_A2)?.state).toBe('active');
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_A3)?.state).toBe('active');
    expect(fx.logs.find((log) => log.event === 'memory_forget_post_commit')).toBeUndefined();
  });

  it('D-11: invalid request arguments remain invalid_argument and missing persona remains not_found', () => {
    const fx = fixture();
    const dynamics = fx.dynamics({ workerId: 'dyn-d11' });

    expect(errorOf(() => dynamics.forgetPersona({ personaId: 'bad' as never })).code).toBe(
      'memory_dynamics_invalid_argument',
    );
    expect(
      errorOf(() => dynamics.forgetPersona({ personaId: PERSONA_A, reasonCode: 42 as never })).code,
    ).toBe('memory_dynamics_invalid_argument');
    expect(
      errorOf(() =>
        dynamics.forgetPersona({ personaId: 'psn_01JQ8Z3K5M7P9R2T4V6X8Z9ZZZ' as never }),
      ).code,
    ).toBe('memory_dynamics_persona_not_found');
  });

  it('D-12: a missing persona leaves ledger, aftercare and tombstones untouched', () => {
    const fx = fixture();
    const dynamics = fx.dynamics({ workerId: 'dyn-d12' });

    const error = errorOf(() =>
      dynamics.forgetPersona({ personaId: 'psn_01JQ8Z3K5M7P9R2T4V6X8Z9ZZZ' as never }),
    );

    expect(error.code).toBe('memory_dynamics_persona_not_found');
    expect(fx.ledger.countByState()).toMatchObject({
      active: 0,
      pending_destroy: 0,
      destroying: 0,
      destroyed: 0,
    });
    expect(fx.aftercare.listAll()).toEqual([]);
  });

  it('D-13: public response fields stay compatible and carry the real checkpoint result', () => {
    const fx = fixture();
    seedPersonaA(fx);
    const dynamics = fx.dynamics({ workerId: 'dyn-d13' });

    const result = dynamics.forgetPersona({ personaId: PERSONA_A, reasonCode: 'user_request' });

    expect(Object.keys(result).sort()).toStrictEqual([
      'checkpoint',
      'clearedActivationStates',
      'deletedEdges',
      'deletedFragments',
      'deletedNodes',
      'epoch',
      'invalidatedDerivedIndexes',
      'invalidatedKeys',
      'personaId',
      'tombstonesWritten',
      'version',
    ]);
    expect(result.checkpoint).toEqual({
      logFrames: expect.any(Number),
      checkpointedFrames: expect.any(Number),
    });
    expect(result.personaId).toBe(PERSONA_A);
    expect(result.epoch).toBe(2);
    expect(result.version).toBe(1);
    expect(result.deletedNodes).toBe(2);
    expect(result.deletedFragments).toBe(1);
    expect(result.tombstonesWritten).toBe(2);
    expect(result.invalidatedKeys).toBe(3);
    expect(result.invalidatedDerivedIndexes).toBe(0);
  });

  it('D-14: response and maintenance logs never contain plaintext, key material or ciphertext', () => {
    const fx = fixture();
    seedPersonaA(fx);
    const dynamics = fx.dynamics({ workerId: 'dyn-d14' });

    const result = dynamics.forgetPersona({ personaId: PERSONA_A });

    const serializedResponse = JSON.stringify(result);
    const serializedLogs = JSON.stringify(fx.logs);
    expect(serializedResponse).not.toContain(CANARY);
    expect(serializedResponse).not.toContain('subjective:');
    expect(serializedLogs).not.toContain(CANARY);
    expect(serializedLogs).not.toContain('subjective:');
    for (const entry of fx.logs) {
      for (const value of Object.values(entry.fields)) {
        expect(
          typeof value === 'string' ||
            typeof value === 'number' ||
            typeof value === 'boolean' ||
            value === null,
        ).toBe(true);
      }
    }
    expect(postCommitLog(fx)['failedSteps']).toBe('');
  });

  it('D-15: explicit input.now drives the transaction while workers keep sampling their own clock', () => {
    const fx = fixture();
    seedPersonaA(fx);
    const workerNow = 1_900_000_000_000;
    const dynamics = fx.dynamics({ workerId: 'dyn-d15', now: () => workerNow });
    const explicitNow = CLOCK + 555;

    const result = dynamics.forgetPersona({ personaId: PERSONA_A, now: explicitNow });

    expect(result.epoch).toBe(2);
    expect(fx.repos.personas.getById(PERSONA_A)?.updatedAt).toBe(explicitNow);
    expect(fx.repos.erasureTombstones.getById(PERSONA_A, NODE_A1)?.erasedAt).toBe(explicitNow);
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_A1)?.updatedAt).toBe(workerNow);
    expect(fx.aftercare.get(PERSONA_A, 2)).toBeNull();
  });

  it('D-16: delayed maintenance retries after a completed forget do not harm new-epoch content', () => {
    const fx = fixture();
    seedPersonaA(fx);
    const dynamics = fx.dynamics({ workerId: 'dyn-d16' });
    expect(dynamics.forgetPersona({ personaId: PERSONA_A }).epoch).toBe(2);

    const newKey = 'subjective:key-00000077';
    fx.keyProvider.injectKey({
      personaId: PERSONA_A,
      domain: 'subjective',
      keyPointer: newKey,
      key: new Uint8Array(32).fill(9),
    });
    const newNode = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AB8' as MemoryNodeId;
    fx.graph.createNode({
      id: newNode,
      personaId: PERSONA_A,
      kind: 'Experience',
      vividness: 0.5,
      accessibility: 0.4,
      stability: 0.6,
      salience: 0.7,
      subjectiveConfidence: 0.8,
      payload: { text: 'new-epoch-content-d16', keyPointer: newKey },
    });

    // Global key worker, aftercare worker and startup reconciliation all run
    // without touching the new key or content.
    expect(
      createKeyLedgerWorker({
        store: fx.store,
        keyProvider: fx.keyProvider,
        now: () => fx.clock.value,
        workerId: 'd16-key',
      }).runOnce().contentDestroyed,
    ).toBe(0);
    const aftercareReport = runStartupReconciliation({
      store: fx.store,
      now: () => fx.clock.value,
      workerId: 'd16-aftercare',
      hooks: { checkpoint: () => walCheckpointTruncate(fx.store) },
    });
    expect(aftercareReport.claimed).toBe(0);
    expect(fx.aftercare.listAll()).toEqual([]);
    expect(fx.ledger.getByPointer(PERSONA_A, newKey)?.state).toBe('active');
    expect(fx.graph.getNode(PERSONA_A, newNode)?.node.nodeId).toBe(newNode);
    expect(
      fx.keyProvider.resolveKey({
        personaId: PERSONA_A,
        domain: 'subjective',
        keyPointer: newKey,
      }).byteLength,
    ).toBe(32);
  });
});
