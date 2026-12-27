/**
 * SH-013 E7.R1-C.2..C.4.R1 — independent review fixes.
 *
 * Real SQLite + real repositories + real workers covering:
 *   F-01 strict sync provider/hook/invalidator return contract
 *   F-02 safe internal error classification and sensitive metadata protection
 *   F-03 settlement failures never short-circuit independent D3 steps
 *   N-01 real partiallyCleared accounting
 */

import { afterEach, describe, expect, it } from 'vitest';
import type { KeyProvider } from '@soul-harness/memory-graph';
import { activateStagedKeyInTx, walCheckpointTruncate, withWrite } from '@soul-harness/persistence';

import {
  createAftercareWorker,
  createKeyLedgerWorker,
  isMemoryDynamicsError,
  type MemoryDynamicsError,
  type MemoryMaintenanceLogger,
} from '../src/index.js';
import {
  CANARY,
  CLOCK,
  KEY_A1,
  KEY_A2,
  KEY_A3,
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

function keyResolves(fx: R1CFixture, keyPointer: string): boolean {
  try {
    fx.keyProvider.resolveKey({
      personaId: PERSONA_A,
      domain: 'subjective',
      keyPointer,
    });
    return true;
  } catch {
    return false;
  }
}

function checkpointOk(): { readonly logFrames: number; readonly checkpointedFrames: number } {
  return { logFrames: 5, checkpointedFrames: 5 };
}

function throwUnknown(value: unknown): never {
  throw value;
}

function activateKey(fx: R1CFixture, pointer = KEY_A1): void {
  const owner = 'owner';
  fx.ledger.stage({
    personaId: PERSONA_A,
    keyPointer: pointer,
    reservationOwner: owner,
    leaseMs: 60_000,
  });
  withWrite(fx.store, (tx) => {
    activateStagedKeyInTx(
      tx,
      {
        personaId: PERSONA_A,
        keyPointer: pointer,
        reservationOwner: owner,
        ownerKind: 'node_payload',
        ownerId: `owner-${pointer}`,
      },
      { now: () => fx.clock.value },
    );
  });
  expect(fx.ledger.markPendingDestroy({ personaId: PERSONA_A, keyPointer: pointer })).toBe(true);
}

function invalidProvider(
  fx: R1CFixture,
  badPointer: string,
  value: unknown,
): Pick<KeyProvider, 'invalidate'> {
  return {
    invalidate: (input) =>
      input.keyPointer === badPointer
        ? (value as unknown as boolean)
        : fx.keyProvider.invalidate(input),
  };
}

function throwingProvider(
  fx: R1CFixture,
  badPointer: string,
  thrown: unknown,
): Pick<KeyProvider, 'invalidate'> {
  return {
    invalidate: (input) => {
      if (input.keyPointer === badPointer) {
        throwUnknown(thrown);
      }
      return fx.keyProvider.invalidate(input);
    },
  };
}

async function expectNoUnhandled(run: () => void | Promise<void>): Promise<void> {
  const unhandled: unknown[] = [];
  const handler = (reason: unknown): void => {
    unhandled.push(reason);
  };
  process.on('unhandledRejection', handler);
  try {
    await run();
    await new Promise((resolve) => setTimeout(resolve, 30));
  } finally {
    process.off('unhandledRejection', handler);
  }
  expect(unhandled).toEqual([]);
}

describe('R1 review fixes — F-01 synchronous return contract', () => {
  it('F01-01: provider strict true/false semantics count removals only for true', () => {
    const fx = fixture();
    seedPersonaA(fx);
    let calls = 0;
    const provider: Pick<KeyProvider, 'invalidate'> = {
      invalidate: (input) => {
        calls += 1;
        if (input.keyPointer === KEY_A1) return true;
        if (input.keyPointer === KEY_A2) return false;
        return fx.keyProvider.invalidate(input);
      },
    };
    const dynamics = fx.dynamics({ workerId: 'dyn-f0101', keyProvider: provider });

    const result = dynamics.forgetPersona({ personaId: PERSONA_A });

    expect(calls).toBe(3);
    // true (KEY_A1) + true (real provider KEY_A3) counted; false (KEY_A2) is
    // idempotent completion and never counted as removed.
    expect(result.invalidatedKeys).toBe(2);
    for (const pointer of [KEY_A1, KEY_A2, KEY_A3]) {
      expect(fx.ledger.getByPointer(PERSONA_A, pointer)?.state).toBe('destroyed');
    }
    expect(keyResolves(fx, KEY_A2)).toBe(true);
    expect(fx.aftercare.get(PERSONA_A, 2)).toBeNull();
  });

  it('F01-02: global worker accepts strict false as idempotent destruction', () => {
    const fx = fixture();
    activateKey(fx, KEY_A1);
    const worker = createKeyLedgerWorker({
      store: fx.store,
      keyProvider: { invalidate: () => false },
      now: () => fx.clock.value,
      workerId: 'w-f0102',
      logger: fx.logger,
    });

    const report = worker.runOnce();

    expect(report).toMatchObject({ contentDestroyed: 1, failed: 0, lostFencing: 0 });
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_A1)).toMatchObject({
      state: 'destroyed',
      destructionOrigin: 'content',
    });
    expect(keyResolves(fx, KEY_A1)).toBe(true);
  });

  it('F01-03: invalid provider sync returns enter failure settlement without blocking other targets', () => {
    const invalidValues: readonly { readonly label: string; readonly value: unknown }[] = [
      { label: 'undefined', value: undefined },
      { label: 'null', value: null },
      { label: 'number', value: 1 },
      { label: 'string', value: 'true' },
      { label: 'object', value: {} },
      { label: 'array', value: [] },
    ];
    for (const { label, value } of invalidValues) {
      const fx = fixture();
      seedPersonaA(fx);
      const dynamics = fx.dynamics({
        workerId: `dyn-f0103-${label}`,
        keyProvider: invalidProvider(fx, KEY_A2, value),
      });

      const error = errorOf(() => dynamics.forgetPersona({ personaId: PERSONA_A }));

      expect(error.code).toBe('memory_dynamics_key_invalidation_failed');
      expect(error.details).toMatchObject({ failedSteps: 'key' });
      expect(fx.ledger.getByPointer(PERSONA_A, KEY_A2)).toMatchObject({
        state: 'pending_destroy',
        attemptCount: 1,
        lastErrorCode: 'provider_invalid_return',
        claimedBy: null,
      });
      expect(fx.ledger.getByPointer(PERSONA_A, KEY_A1)?.state).toBe('destroyed');
      expect(fx.ledger.getByPointer(PERSONA_A, KEY_A3)?.state).toBe('destroyed');
      expect(keyResolves(fx, KEY_A2)).toBe(true);
      expect(fx.aftercare.get(PERSONA_A, 2)).toBeNull();
      const log = fx.logs.find((entry) => entry.event === 'memory_forget_post_commit');
      expect(log?.fields).toMatchObject({
        keyTargets: 3,
        keyDestroyed: 2,
        keyInvalidated: 2,
        keyIncomplete: 1,
        keyFailureCount: 1,
        failedSteps: 'key',
      });
    }
  });

  it('F01-04: provider Promise/thenable returns are rejected and produce no unhandled rejection', async () => {
    await expectNoUnhandled(() => {
      const asyncValues: readonly { readonly label: string; readonly make: () => unknown }[] = [
        { label: 'pending', make: () => new Promise<boolean>(() => undefined) },
        { label: 'resolved-true', make: () => Promise.resolve(true) },
        { label: 'resolved-false', make: () => Promise.resolve(false) },
        { label: 'rejected', make: () => Promise.reject(new Error('late provider rejection')) },
        {
          label: 'thenable',
          make: () => ({
            then(resolve: (value: boolean) => void): void {
              resolve(true);
            },
          }),
        },
        {
          label: 'throwing-then-getter',
          make: () => ({
            get then(): unknown {
              throw new Error('hostile then getter');
            },
          }),
        },
      ];
      for (const { label, make } of asyncValues) {
        const fx = fixture();
        seedPersonaA(fx);
        const dynamics = fx.dynamics({
          workerId: `dyn-f0104-${label}`,
          keyProvider: invalidProvider(fx, KEY_A2, make()),
        });

        const error = errorOf(() => dynamics.forgetPersona({ personaId: PERSONA_A }));

        expect(error.code).toBe('memory_dynamics_key_invalidation_failed');
        expect(fx.ledger.getByPointer(PERSONA_A, KEY_A2)).toMatchObject({
          state: 'pending_destroy',
          attemptCount: 1,
          lastErrorCode: 'async_return_rejected',
          claimedBy: null,
        });
        expect(fx.ledger.getByPointer(PERSONA_A, KEY_A1)?.state).toBe('destroyed');
        expect(fx.ledger.getByPointer(PERSONA_A, KEY_A3)?.state).toBe('destroyed');
        expect(keyResolves(fx, KEY_A2)).toBe(true);
      }
    });
  });

  it('F01-05: global worker failure-settles invalid provider returns for content and orphan reclaim', async () => {
    await expectNoUnhandled(() => {
      const scenarios: readonly {
        readonly label: string;
        readonly make: () => unknown;
        readonly expected: string;
      }[] = [
        { label: 'invalid', make: () => undefined, expected: 'provider_invalid_return' },
        {
          label: 'async',
          make: () => Promise.reject(new Error('late global rejection')),
          expected: 'async_return_rejected',
        },
      ];
      for (const scenario of scenarios) {
        const fx = fixture();
        const badValue = scenario.make();
        activateKey(fx, KEY_A1);
        fx.ledger.stage({
          personaId: PERSONA_A,
          keyPointer: 'subjective:orphan.bad',
          reservationOwner: 'o1',
        });
        fx.ledger.abandon({
          personaId: PERSONA_A,
          keyPointer: 'subjective:orphan.bad',
          reservationOwner: 'o1',
        });
        const worker = createKeyLedgerWorker({
          store: fx.store,
          keyProvider: { invalidate: () => badValue as unknown as boolean },
          now: () => fx.clock.value,
          workerId: `w-f0105-${scenario.label}`,
          logger: fx.logger,
        });

        const report = worker.runOnce();

        expect(report).toMatchObject({
          reclaimedOrphans: 1,
          orphanDestroyed: 0,
          contentDestroyed: 0,
          failed: 2,
          lostFencing: 0,
        });
        expect(fx.ledger.getByPointer(PERSONA_A, KEY_A1)).toMatchObject({
          state: 'pending_destroy',
          attemptCount: 1,
          lastErrorCode: scenario.expected,
          claimedBy: null,
        });
        expect(fx.ledger.getByPointer(PERSONA_A, 'subjective:orphan.bad')).toMatchObject({
          state: 'reclaiming',
          attemptCount: 1,
          lastErrorCode: scenario.expected,
        });
        expect(keyResolves(fx, KEY_A1)).toBe(true);
      }
    });
  });

  it('F01-06: async checkpoint hook is rejected and never clears or deletes the durable task', async () => {
    await expectNoUnhandled(() => {
      const scenarios: readonly { readonly label: string; readonly make: () => unknown }[] = [
        { label: 'pending', make: () => new Promise(() => undefined) },
        {
          label: 'rejected',
          make: () => Promise.reject(new Error('late checkpoint rejection')),
        },
      ];
      for (const scenario of scenarios) {
        const fx = fixture();
        const value = scenario.make();
        fx.aftercare.enqueue({
          personaId: PERSONA_A,
          eraseEpoch: 2,
          stepsPending: 'checkpoint',
        });
        const worker = createAftercareWorker({
          store: fx.store,
          now: () => fx.clock.value,
          workerId: `ac-f0106-${scenario.label}`,
          logger: fx.logger,
          hooks: { checkpoint: () => value },
        });

        const result = worker.processExact({ personaId: PERSONA_A, eraseEpoch: 2 });

        expect(result).toMatchObject({
          claimed: true,
          outcome: 'failed',
          checkpointResult: null,
          checkpointSettled: false,
          stepsCleared: 0,
          failures: [{ step: 'checkpoint', errorCode: 'async_return_rejected' }],
        });
        expect(result.steps).toEqual([
          {
            step: 'key',
            status: 'not_responsible',
            errorCode: null,
            settled: false,
          },
          {
            step: 'checkpoint',
            status: 'failed',
            errorCode: 'async_return_rejected',
            settled: false,
          },
        ]);
        expect(fx.aftercare.get(PERSONA_A, 2)).toMatchObject({
          stepsPending: 'checkpoint',
          attempts: 1,
          lastErrorCode: 'async_return_rejected',
          claimedBy: null,
        });
      }
    });
  });

  it('F01-06b: async key hook is rejected and checkpoint still runs independently', async () => {
    await expectNoUnhandled(() => {
      const fx = fixture();
      fx.aftercare.enqueue({
        personaId: PERSONA_A,
        eraseEpoch: 2,
        stepsPending: 'checkpoint',
      });
      let checkpointCalls = 0;
      const worker = createAftercareWorker({
        store: fx.store,
        now: () => fx.clock.value,
        workerId: 'ac-f0106b',
        logger: fx.logger,
        hooks: {
          invalidateKeys: () =>
            Promise.reject(new Error('late key hook rejection')) as unknown as void,
          checkpoint: () => {
            checkpointCalls += 1;
            return checkpointOk();
          },
        },
      });

      const result = worker.processExact({ personaId: PERSONA_A, eraseEpoch: 2 });

      expect(checkpointCalls).toBe(1);
      expect(result).toMatchObject({
        outcome: 'failed',
        checkpointResult: checkpointOk(),
        checkpointSettled: false,
        failures: [{ step: 'key', errorCode: 'async_return_rejected' }],
      });
      expect(fx.aftercare.get(PERSONA_A, 2)).toMatchObject({
        stepsPending: 'checkpoint',
        attempts: 1,
        lastErrorCode: 'async_return_rejected',
        claimedBy: null,
      });
    });
  });

  it('F01-07: async derived hook fails independently while checkpoint still settles', async () => {
    await expectNoUnhandled(() => {
      const scenarios: readonly { readonly label: string; readonly make: () => unknown }[] = [
        { label: 'pending', make: () => new Promise(() => undefined) },
        {
          label: 'rejected',
          make: () => Promise.reject(new Error('late derived rejection')),
        },
        {
          label: 'thenable',
          make: () => ({
            then(resolve: (value: boolean) => void): void {
              resolve(true);
            },
          }),
        },
        {
          label: 'throwing-then-getter',
          make: () => ({
            get then(): unknown {
              throw new Error('hostile derived then getter');
            },
          }),
        },
      ];
      for (const scenario of scenarios) {
        const fx = fixture();
        const value = scenario.make();
        fx.aftercare.enqueue({
          personaId: PERSONA_A,
          eraseEpoch: 2,
          stepsPending: 'derived,checkpoint',
        });
        let checkpointCalls = 0;
        const worker = createAftercareWorker({
          store: fx.store,
          now: () => fx.clock.value,
          workerId: `ac-f0107-${scenario.label}`,
          logger: fx.logger,
          hooks: {
            invalidateDerived: () => value as unknown as void,
            checkpoint: () => {
              checkpointCalls += 1;
              return checkpointOk();
            },
          },
        });

        const result = worker.processExact({ personaId: PERSONA_A, eraseEpoch: 2 });

        expect(checkpointCalls).toBe(1);
        expect(result).toMatchObject({
          outcome: 'failed',
          checkpointSettled: true,
          checkpointResult: checkpointOk(),
          failures: [{ step: 'derived', errorCode: 'async_return_rejected' }],
        });
        expect(fx.aftercare.get(PERSONA_A, 2)).toMatchObject({
          stepsPending: 'derived',
          attempts: 1,
          lastErrorCode: 'async_return_rejected',
          claimedBy: null,
        });
      }
    });
  });

  it('F01-08: checkpoint thenable with throwing then getter fails safely', async () => {
    await expectNoUnhandled(() => {
      const fx = fixture();
      fx.aftercare.enqueue({
        personaId: PERSONA_A,
        eraseEpoch: 2,
        stepsPending: 'checkpoint',
      });
      const worker = createAftercareWorker({
        store: fx.store,
        now: () => fx.clock.value,
        workerId: 'ac-f0108',
        logger: fx.logger,
        hooks: {
          checkpoint: () => ({
            get then(): unknown {
              throw new Error('hostile checkpoint then getter');
            },
          }),
        },
      });

      const result = worker.processExact({ personaId: PERSONA_A, eraseEpoch: 2 });

      expect(result).toMatchObject({
        outcome: 'failed',
        checkpointResult: null,
        checkpointSettled: false,
        failures: [{ step: 'checkpoint', errorCode: 'async_return_rejected' }],
      });
      expect(fx.aftercare.get(PERSONA_A, 2)).toMatchObject({
        stepsPending: 'checkpoint',
        attempts: 1,
        lastErrorCode: 'async_return_rejected',
      });
    });
  });

  it('F01-09: async service derived invalidators are rejected while others and checkpoint continue', async () => {
    await expectNoUnhandled(() => {
      const scenarios: readonly { readonly label: string; readonly make: () => unknown }[] = [
        { label: 'pending', make: () => new Promise(() => undefined) },
        {
          label: 'rejected',
          make: () => Promise.reject(new Error('late invalidator rejection')),
        },
        {
          label: 'thenable',
          make: () => ({
            then(resolve: (value: boolean) => void): void {
              resolve(true);
            },
          }),
        },
        {
          label: 'throwing-then-getter',
          make: () => ({
            get then(): unknown {
              throw new Error('hostile invalidator then getter');
            },
          }),
        },
      ];
      for (const scenario of scenarios) {
        const fx = fixture();
        const value = scenario.make();
        seedPersonaA(fx);
        let secondCalls = 0;
        const dynamics = fx.dynamics({
          workerId: `dyn-f0109-${scenario.label}`,
          derivedIndexes: [
            {
              name: 'async-one',
              invalidatePersona: () => value as unknown as void,
            },
            {
              name: 'sync-two',
              invalidatePersona: () => {
                secondCalls += 1;
              },
            },
          ],
        });

        const error = errorOf(() => dynamics.forgetPersona({ personaId: PERSONA_A }));

        expect(error.code).toBe('memory_dynamics_derived_invalidation_failed');
        expect(error.details).toMatchObject({ failedSteps: 'derived' });
        expect(secondCalls).toBe(1);
        expect(fx.aftercare.get(PERSONA_A, 2)).toBeNull();
        for (const pointer of [KEY_A1, KEY_A2, KEY_A3]) {
          expect(fx.ledger.getByPointer(PERSONA_A, pointer)?.state).toBe('destroyed');
        }
        const log = fx.logs.find((entry) => entry.event === 'memory_forget_post_commit');
        expect(log?.fields).toMatchObject({
          keyDestroyed: 3,
          derivedStatus: 'failed',
          derivedOk: 1,
          derivedFailureCount: 1,
          checkpointStatus: 'ok',
          failedSteps: 'derived',
        });
      }
    });
  });

  it('F01-10: synchronous void hooks stay compatible and real WalCheckpointResult is preserved', () => {
    const fx = fixture();
    seedPersonaA(fx);
    fx.aftercare.enqueue({
      personaId: PERSONA_A,
      eraseEpoch: 2,
      stepsPending: 'derived,checkpoint',
    });
    let derivedCalls = 0;
    const worker = createAftercareWorker({
      store: fx.store,
      now: () => fx.clock.value,
      workerId: 'ac-f0110',
      logger: fx.logger,
      hooks: {
        invalidateKeys: () => undefined,
        invalidateDerived: () => {
          derivedCalls += 1;
        },
        checkpoint: () => walCheckpointTruncate(fx.store),
      },
    });

    const result = worker.processExact({ personaId: PERSONA_A, eraseEpoch: 2 });

    expect(result).toMatchObject({
      outcome: 'completed',
      checkpointSettled: true,
      stepsCleared: 2,
      failures: [],
    });
    expect(result.checkpointResult).toEqual({
      logFrames: expect.any(Number),
      checkpointedFrames: expect.any(Number),
    });
    expect(derivedCalls).toBe(1);
    expect(fx.aftercare.get(PERSONA_A, 2)).toBeNull();
  });
});

describe('R1 review fixes — F-02 safe error classification and metadata', () => {
  it('F02-01: provider canary error.code never reaches logs or the key ledger', () => {
    const fx = fixture();
    seedPersonaA(fx);
    const dynamics = fx.dynamics({
      workerId: 'dyn-f0201',
      keyProvider: {
        invalidate: () => throwUnknown({ code: 'private_canary_42' }),
      },
    });

    const error = errorOf(() => dynamics.forgetPersona({ personaId: PERSONA_A }));

    expect(error.code).toBe('memory_dynamics_key_invalidation_failed');
    for (const pointer of [KEY_A1, KEY_A2, KEY_A3]) {
      expect(fx.ledger.getByPointer(PERSONA_A, pointer)).toMatchObject({
        state: 'pending_destroy',
        attemptCount: 1,
        lastErrorCode: 'key_invalidate_failed',
      });
    }
    const serialized = JSON.stringify(fx.logs);
    expect(serialized).not.toContain('private_canary_42');
    expect(serialized).not.toContain(CANARY);
    expect(JSON.stringify(fx.ledger.listByPersona(PERSONA_A, 50))).not.toContain(
      'private_canary_42',
    );
  });

  it('F02-02: global key worker and aftercare worker persist only trusted codes', () => {
    const fx = fixture();
    activateKey(fx, KEY_A1);
    const keyWorker = createKeyLedgerWorker({
      store: fx.store,
      keyProvider: {
        invalidate: () => throwUnknown({ code: 'private_canary_42' }),
      },
      now: () => fx.clock.value,
      workerId: 'w-f0202',
      logger: fx.logger,
    });

    const keyReport = keyWorker.runOnce();

    expect(keyReport.failed).toBe(1);
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_A1)).toMatchObject({
      state: 'pending_destroy',
      lastErrorCode: 'key_invalidate_failed',
    });

    fx.aftercare.enqueue({
      personaId: PERSONA_A,
      eraseEpoch: 2,
      stepsPending: 'derived,checkpoint',
    });
    const aftercareWorker = createAftercareWorker({
      store: fx.store,
      now: () => fx.clock.value,
      workerId: 'ac-f0202',
      logger: fx.logger,
      hooks: {
        invalidateDerived: () => throwUnknown({ code: 'private_canary_43' }),
        checkpoint: () => throwUnknown({ code: 'private_canary_44' }),
      },
    });

    const result = aftercareWorker.processExact({ personaId: PERSONA_A, eraseEpoch: 2 });

    expect(result.outcome).toBe('failed');
    expect(result.failures).toStrictEqual([
      { step: 'derived', errorCode: 'derived_invalidation_failed' },
      { step: 'checkpoint', errorCode: 'checkpoint_failed' },
    ]);
    expect(fx.aftercare.get(PERSONA_A, 2)).toMatchObject({
      stepsPending: 'derived,checkpoint',
      attempts: 1,
      lastErrorCode: 'derived_invalidation_failed',
    });
    const serializedLogs = JSON.stringify(fx.logs);
    expect(serializedLogs).not.toContain('private_canary');
    expect(JSON.stringify(fx.aftercare.listAll())).not.toContain('private_canary');
  });

  it('F02-03: a throwing error.code getter never blocks remaining key targets', () => {
    const fx = fixture();
    seedPersonaA(fx);
    const hostile = {
      get code(): string {
        throw new Error('bad getter');
      },
    };
    const dynamics = fx.dynamics({
      workerId: 'dyn-f0203',
      keyProvider: throwingProvider(fx, KEY_A1, hostile),
    });

    const error = errorOf(() => dynamics.forgetPersona({ personaId: PERSONA_A }));

    expect(error.code).toBe('memory_dynamics_key_invalidation_failed');
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_A1)).toMatchObject({
      state: 'pending_destroy',
      attemptCount: 1,
      lastErrorCode: 'key_invalidate_failed',
    });
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_A2)?.state).toBe('destroyed');
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_A3)?.state).toBe('destroyed');
    expect(keyResolves(fx, KEY_A2)).toBe(false);
    expect(keyResolves(fx, KEY_A3)).toBe(false);
    expect(JSON.stringify(fx.logs)).not.toContain('bad getter');
  });

  it('F02-04: hostile invalidator name/code getters do not block others or checkpoint', () => {
    const fx = fixture();
    seedPersonaA(fx);
    let secondCalls = 0;
    const first = {
      get name(): string {
        throw new Error('name getter canary');
      },
      invalidatePersona: () =>
        throwUnknown({
          get code(): string {
            throw new Error('code getter canary');
          },
        }),
    };
    const second = {
      get name(): string {
        throw new Error('second name canary');
      },
      invalidatePersona: () => {
        secondCalls += 1;
      },
    };
    const dynamics = fx.dynamics({
      workerId: 'dyn-f0204',
      derivedIndexes: [first, second],
    });

    const error = errorOf(() => dynamics.forgetPersona({ personaId: PERSONA_A }));

    expect(error.code).toBe('memory_dynamics_derived_invalidation_failed');
    expect(error.details).toMatchObject({ failedSteps: 'derived' });
    expect(secondCalls).toBe(1);
    expect(fx.aftercare.get(PERSONA_A, 2)).toBeNull();
    const log = fx.logs.find((entry) => entry.event === 'memory_forget_post_commit');
    expect(log?.fields).toMatchObject({
      derivedStatus: 'failed',
      derivedOk: 1,
      derivedFailureCount: 1,
      checkpointStatus: 'ok',
      failedSteps: 'derived',
    });
    const serialized = JSON.stringify(fx.logs);
    expect(serialized).not.toContain('name getter canary');
    expect(serialized).not.toContain('code getter canary');
    expect(serialized).not.toContain('second name canary');
  });

  it('F02-05: non-Error thrown values fall back safely and never block remaining work', () => {
    for (const thrown of ['private_canary_string', null, 42, undefined, Symbol('canary')]) {
      const fx = fixture();
      seedPersonaA(fx);
      const dynamics = fx.dynamics({
        workerId: 'dyn-f0205',
        keyProvider: throwingProvider(fx, KEY_A1, thrown),
      });

      const error = errorOf(() => dynamics.forgetPersona({ personaId: PERSONA_A }));

      expect(error.code).toBe('memory_dynamics_key_invalidation_failed');
      expect(fx.ledger.getByPointer(PERSONA_A, KEY_A1)).toMatchObject({
        state: 'pending_destroy',
        lastErrorCode: 'key_invalidate_failed',
      });
      expect(fx.ledger.getByPointer(PERSONA_A, KEY_A2)?.state).toBe('destroyed');
      expect(fx.ledger.getByPointer(PERSONA_A, KEY_A3)?.state).toBe('destroyed');
      expect(JSON.stringify(fx.logs)).not.toContain('private_canary_string');
    }

    const fx = fixture();
    seedPersonaA(fx);
    let secondCalls = 0;
    const dynamics = fx.dynamics({
      workerId: 'dyn-f0205-derived',
      derivedIndexes: [
        {
          name: 'bad',
          invalidatePersona: () => throwUnknown(null),
        },
        {
          name: 'good',
          invalidatePersona: () => {
            secondCalls += 1;
          },
        },
      ],
    });

    const error = errorOf(() => dynamics.forgetPersona({ personaId: PERSONA_A }));

    expect(error.code).toBe('memory_dynamics_derived_invalidation_failed');
    expect(secondCalls).toBe(1);
    expect(fx.aftercare.get(PERSONA_A, 2)).toBeNull();
    const log = fx.logs.find((entry) => entry.event === 'memory_forget_post_commit');
    expect(log?.fields).toMatchObject({ derivedStatus: 'failed', checkpointStatus: 'ok' });
  });

  it('F02-06: a throwing logger never changes maintenance results', () => {
    const throwingLogger: MemoryMaintenanceLogger = {
      info: () => {
        throw new Error('logger info failed');
      },
      warn: () => {
        throw new Error('logger warn failed');
      },
      error: () => {
        throw new Error('logger error failed');
      },
    };

    const okFx = fixture();
    seedPersonaA(okFx);
    const okDynamics = okFx.dynamics({ workerId: 'dyn-f0206-ok', logger: throwingLogger });
    const okResult = okDynamics.forgetPersona({ personaId: PERSONA_A });
    expect(okResult.invalidatedKeys).toBe(3);
    expect(okFx.aftercare.get(PERSONA_A, 2)).toBeNull();

    const failFx = fixture();
    seedPersonaA(failFx);
    const failDynamics = failFx.dynamics({
      workerId: 'dyn-f0206-fail',
      logger: throwingLogger,
      keyProvider: throwingProvider(failFx, KEY_A1, { code: 'private_canary_42' }),
    });
    const error = errorOf(() => failDynamics.forgetPersona({ personaId: PERSONA_A }));
    expect(error.code).toBe('memory_dynamics_key_invalidation_failed');
    expect(failFx.ledger.getByPointer(PERSONA_A, KEY_A1)).toMatchObject({
      state: 'pending_destroy',
      lastErrorCode: 'key_invalidate_failed',
    });
    expect(failFx.ledger.getByPointer(PERSONA_A, KEY_A2)?.state).toBe('destroyed');
    expect(failFx.aftercare.get(PERSONA_A, 2)).toBeNull();

    const acFx = fixture();
    acFx.aftercare.enqueue({ personaId: PERSONA_A, eraseEpoch: 2, stepsPending: 'checkpoint' });
    const worker = createAftercareWorker({
      store: acFx.store,
      now: () => acFx.clock.value,
      workerId: 'ac-f0206',
      logger: throwingLogger,
      hooks: { checkpoint: () => checkpointOk() },
    });
    const result = worker.processExact({ personaId: PERSONA_A, eraseEpoch: 2 });
    expect(result.outcome).toBe('completed');
    expect(acFx.aftercare.get(PERSONA_A, 2)).toBeNull();
  });

  it('F02-07: trusted internal protocol codes are preserved by classification', () => {
    const fx = fixture();
    seedPersonaA(fx);
    const dynamics = fx.dynamics({
      workerId: 'dyn-f0207',
      keyProvider: throwingProvider(
        fx,
        KEY_A1,
        Object.assign(new Error('key missing'), { code: 'memory_key_not_found' }),
      ),
    });

    const error = errorOf(() => dynamics.forgetPersona({ personaId: PERSONA_A }));

    expect(error.code).toBe('memory_dynamics_key_invalidation_failed');
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_A1)).toMatchObject({
      state: 'pending_destroy',
      lastErrorCode: 'memory_key_not_found',
    });
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_A2)?.state).toBe('destroyed');
  });

  it('F02-08: aftercare last_error_code never persists canary hook codes', () => {
    const fx = fixture();
    fx.aftercare.enqueue({
      personaId: PERSONA_A,
      eraseEpoch: 2,
      stepsPending: 'derived,checkpoint',
    });
    const worker = createAftercareWorker({
      store: fx.store,
      now: () => fx.clock.value,
      workerId: 'ac-f0208',
      logger: fx.logger,
      hooks: {
        invalidateDerived: () => throwUnknown({ code: 'private_canary_42' }),
        checkpoint: () => checkpointOk(),
      },
    });

    const result = worker.processExact({ personaId: PERSONA_A, eraseEpoch: 2 });

    expect(result.outcome).toBe('failed');
    expect(result.checkpointSettled).toBe(true);
    expect(result.failures).toStrictEqual([
      { step: 'derived', errorCode: 'derived_invalidation_failed' },
    ]);
    const row = fx.aftercare.get(PERSONA_A, 2);
    expect(row).toMatchObject({
      stepsPending: 'derived',
      attempts: 1,
      lastErrorCode: 'derived_invalidation_failed',
    });
    expect(JSON.stringify(row)).not.toContain('private_canary_42');
    expect(JSON.stringify(fx.logs)).not.toContain('private_canary_42');
  });
});

describe('R1 review fixes — F-03 settlement failures do not short-circuit D3', () => {
  it('F03-01: a single clearStep failure keeps ownership, continues checkpoint and stays recoverable', () => {
    const fx = fixture();
    seedPersonaA(fx);
    const dynamics = fx.dynamics({ workerId: 'dyn-f0301' });
    const forgetResult = dynamics.forgetPersona({ personaId: PERSONA_A });
    expect(forgetResult.epoch).toBe(2);
    // Historical multi-step task for the same epoch.
    fx.aftercare.enqueue({
      personaId: PERSONA_A,
      eraseEpoch: 2,
      stepsPending: 'derived,checkpoint',
    });
    fx.rawExec(
      `CREATE TRIGGER fail_derived_clear BEFORE UPDATE OF steps_pending ON memory_forget_aftercare
       WHEN NEW.steps_pending = 'checkpoint'
       BEGIN SELECT RAISE(ABORT, 'clear_step_blocked'); END;`,
    );
    fx.rawExec(
      `CREATE TRIGGER forbid_empty_update BEFORE UPDATE ON memory_forget_aftercare
       WHEN NEW.steps_pending = ''
       BEGIN SELECT RAISE(ABORT, 'empty steps update'); END;`,
    );
    const order: string[] = [];
    const worker = createAftercareWorker({
      store: fx.store,
      now: () => fx.clock.value,
      workerId: 'ac-f0301',
      backoffBaseMs: 1000,
      backoffMaxMs: 4000,
      logger: fx.logger,
      hooks: {
        invalidateKeys: () => {
          order.push('key');
        },
        invalidateDerived: () => {
          order.push('derived');
        },
        checkpoint: () => {
          order.push('checkpoint');
          return checkpointOk();
        },
      },
    });

    const result = worker.processExact({ personaId: PERSONA_A, eraseEpoch: 2 });

    expect(order).toEqual(['key', 'derived', 'checkpoint']);
    expect(result).toMatchObject({
      outcome: 'failed',
      checkpointResult: checkpointOk(),
      checkpointSettled: true,
      stepsCleared: 1,
      failures: [{ step: 'derived', errorCode: 'db_error' }],
    });
    expect(result.steps).toEqual([
      { step: 'key', status: 'ok', errorCode: null, settled: false },
      { step: 'derived', status: 'ok', errorCode: null, settled: false },
      { step: 'checkpoint', status: 'ok', errorCode: null, settled: true },
    ]);
    expect(fx.aftercare.get(PERSONA_A, 2)).toMatchObject({
      stepsPending: 'derived',
      attempts: 1,
      lastErrorCode: 'db_error',
      lastFailedAt: CLOCK,
      nextAttemptAt: CLOCK + 1000,
      claimedBy: null,
      claimGeneration: 1,
    });

    const personaBefore = fx.repos.personas.getById(PERSONA_A);
    fx.rawExec('DROP TRIGGER fail_derived_clear');
    fx.clock.value = CLOCK + 1000;
    order.length = 0;

    const retried = worker.processExact({ personaId: PERSONA_A, eraseEpoch: 2 });

    expect(retried).toMatchObject({
      claimed: true,
      claimGeneration: 2,
      outcome: 'completed',
      failures: [],
      stepsCleared: 1,
      checkpointSettled: false,
      checkpointResult: null,
    });
    expect(order).toEqual(['key', 'derived']);
    expect(fx.aftercare.get(PERSONA_A, 2)).toBeNull();
    // No repeated forget and no Persona epoch/version bump.
    expect(fx.repos.personas.getById(PERSONA_A)).toEqual(personaBefore);
  });

  it('F03-02: derived settlement failure combined with checkpoint failure keeps both bits and both errors', () => {
    const fx = fixture();
    fx.aftercare.enqueue({
      personaId: PERSONA_A,
      eraseEpoch: 2,
      stepsPending: 'derived,checkpoint',
    });
    fx.rawExec(
      `CREATE TRIGGER fail_derived_clear BEFORE UPDATE OF steps_pending ON memory_forget_aftercare
       WHEN NEW.steps_pending = 'checkpoint'
       BEGIN SELECT RAISE(ABORT, 'clear_step_blocked'); END;`,
    );
    fx.rawExec(
      `CREATE TRIGGER forbid_empty_update BEFORE UPDATE ON memory_forget_aftercare
       WHEN NEW.steps_pending = ''
       BEGIN SELECT RAISE(ABORT, 'empty steps update'); END;`,
    );
    let derivedCalls = 0;
    let checkpointCalls = 0;
    let failCheckpoint = true;
    const worker = createAftercareWorker({
      store: fx.store,
      now: () => fx.clock.value,
      workerId: 'ac-f0302',
      backoffBaseMs: 1000,
      backoffMaxMs: 4000,
      logger: fx.logger,
      hooks: {
        invalidateDerived: () => {
          derivedCalls += 1;
        },
        checkpoint: () => {
          checkpointCalls += 1;
          if (failCheckpoint) {
            throwUnknown(Object.assign(new Error('busy'), { code: 'wal_checkpoint_busy' }));
          }
          return checkpointOk();
        },
      },
    });

    const result = worker.processExact({ personaId: PERSONA_A, eraseEpoch: 2 });

    expect(derivedCalls).toBe(1);
    expect(checkpointCalls).toBe(1);
    expect(result).toMatchObject({
      outcome: 'failed',
      checkpointResult: null,
      checkpointSettled: false,
      stepsCleared: 0,
      failures: [
        { step: 'checkpoint', errorCode: 'wal_checkpoint_busy' },
        { step: 'derived', errorCode: 'db_error' },
      ],
    });
    expect(fx.aftercare.get(PERSONA_A, 2)).toMatchObject({
      stepsPending: 'derived,checkpoint',
      attempts: 1,
      lastErrorCode: 'db_error',
      lastFailedAt: CLOCK,
      nextAttemptAt: CLOCK + 1000,
      claimedBy: null,
      claimGeneration: 1,
    });

    fx.rawExec('DROP TRIGGER fail_derived_clear');
    fx.clock.value = CLOCK + 1000;
    failCheckpoint = false;

    const retried = worker.processExact({ personaId: PERSONA_A, eraseEpoch: 2 });

    expect(derivedCalls).toBe(2);
    expect(checkpointCalls).toBe(2);
    expect(retried).toMatchObject({
      claimed: true,
      claimGeneration: 2,
      outcome: 'completed',
      failures: [],
      stepsCleared: 2,
      checkpointSettled: true,
    });
    expect(fx.aftercare.get(PERSONA_A, 2)).toBeNull();
  });

  it('F03-03: after clearStep failure, a lost claim stops the old worker before further settlement', () => {
    const fx = fixture();
    fx.aftercare.enqueue({
      personaId: PERSONA_A,
      eraseEpoch: 2,
      stepsPending: 'derived,checkpoint',
    });
    fx.rawExec(
      `CREATE TRIGGER fail_derived_clear BEFORE UPDATE OF steps_pending ON memory_forget_aftercare
       WHEN NEW.steps_pending = 'checkpoint'
       BEGIN SELECT RAISE(ABORT, 'clear_step_blocked'); END;`,
    );
    // Simulates another worker taking over right before the post-failure renew
    // confirmation: the old claim's renew CAS observes changes = 0.
    fx.rawExec(
      `CREATE TRIGGER takeover_on_late_renew BEFORE UPDATE ON memory_forget_aftercare
       WHEN OLD.claimed_by = 'ac-f0303-old'
         AND NEW.steps_pending = OLD.steps_pending
         AND NEW.updated_at >= ${CLOCK + 400}
       BEGIN
         UPDATE memory_forget_aftercare
            SET claimed_by = 'ac-f0303-new',
                claim_generation = claim_generation + 1,
                claimed_at = OLD.claimed_at,
                updated_at = NEW.updated_at
          WHERE persona_id = OLD.persona_id AND erase_epoch = OLD.erase_epoch;
         SELECT RAISE(IGNORE);
       END;`,
    );
    let tick = 0;
    let derivedCalls = 0;
    let checkpointCalls = 0;
    const worker = createAftercareWorker({
      store: fx.store,
      now: () => {
        tick += 1;
        return CLOCK + (tick - 1) * 100;
      },
      workerId: 'ac-f0303-old',
      leaseMs: 1000,
      logger: fx.logger,
      hooks: {
        invalidateDerived: () => {
          derivedCalls += 1;
        },
        checkpoint: () => {
          checkpointCalls += 1;
          return checkpointOk();
        },
      },
    });

    const result = worker.processExact({ personaId: PERSONA_A, eraseEpoch: 2 });

    expect(tick).toBe(5);
    expect(derivedCalls).toBe(1);
    expect(checkpointCalls).toBe(0);
    expect(result).toMatchObject({
      claimed: true,
      outcome: 'lost_fencing',
      stepsCleared: 0,
      checkpointSettled: false,
      checkpointResult: null,
      failures: [{ step: 'derived', errorCode: 'db_error' }],
    });
    expect(fx.aftercare.get(PERSONA_A, 2)).toMatchObject({
      stepsPending: 'derived,checkpoint',
      claimedBy: 'ac-f0303-new',
      claimGeneration: 2,
      attempts: 0,
      lastErrorCode: null,
      nextAttemptAt: null,
    });

    fx.rawExec('DROP TRIGGER fail_derived_clear');
    fx.rawExec('DROP TRIGGER takeover_on_late_renew');
    fx.clock.value = CLOCK + 10_000;
    const newWorker = createAftercareWorker({
      store: fx.store,
      now: () => fx.clock.value,
      workerId: 'ac-f0303-new2',
      leaseMs: 1000,
      logger: fx.logger,
      hooks: {
        invalidateDerived: () => undefined,
        checkpoint: () => checkpointOk(),
      },
    });

    const retried = newWorker.processExact({ personaId: PERSONA_A, eraseEpoch: 2 });

    expect(retried).toMatchObject({
      claimed: true,
      outcome: 'completed',
      stepsCleared: 2,
      checkpointSettled: true,
    });
    expect(fx.aftercare.get(PERSONA_A, 2)).toBeNull();
  });

  it('F03-04: checkpoint success with a failed final DELETE keeps the safe retry protocol', () => {
    const fx = fixture();
    fx.aftercare.enqueue({
      personaId: PERSONA_A,
      eraseEpoch: 2,
      stepsPending: 'checkpoint',
    });
    fx.rawExec(
      `CREATE TRIGGER block_aftercare_delete BEFORE DELETE ON memory_forget_aftercare
       BEGIN SELECT RAISE(ABORT, 'delete_blocked'); END;`,
    );
    fx.rawExec(
      `CREATE TRIGGER forbid_empty_update BEFORE UPDATE ON memory_forget_aftercare
       WHEN NEW.steps_pending = ''
       BEGIN SELECT RAISE(ABORT, 'empty steps update'); END;`,
    );
    let checkpointCalls = 0;
    const worker = createAftercareWorker({
      store: fx.store,
      now: () => fx.clock.value,
      workerId: 'ac-f0304',
      backoffBaseMs: 1000,
      backoffMaxMs: 4000,
      logger: fx.logger,
      hooks: {
        checkpoint: () => {
          checkpointCalls += 1;
          return checkpointOk();
        },
      },
    });

    const first = worker.processExact({ personaId: PERSONA_A, eraseEpoch: 2 });

    expect(checkpointCalls).toBe(1);
    expect(first).toMatchObject({
      outcome: 'failed',
      checkpointResult: checkpointOk(),
      checkpointSettled: false,
      stepsCleared: 0,
      failures: [{ step: 'checkpoint', errorCode: 'db_error' }],
    });
    expect(first.steps).toEqual([
      {
        step: 'key',
        status: 'not_responsible',
        errorCode: null,
        settled: false,
      },
      {
        step: 'checkpoint',
        status: 'ok',
        errorCode: null,
        settled: false,
      },
    ]);
    expect(fx.aftercare.get(PERSONA_A, 2)).toMatchObject({
      stepsPending: 'checkpoint',
      attempts: 1,
      lastErrorCode: 'db_error',
      nextAttemptAt: CLOCK + 1000,
      claimedBy: null,
      claimGeneration: 1,
    });

    fx.rawExec('DROP TRIGGER block_aftercare_delete');
    fx.clock.value = CLOCK + 1000;

    const retried = worker.processExact({ personaId: PERSONA_A, eraseEpoch: 2 });

    expect(checkpointCalls).toBe(2);
    expect(retried).toMatchObject({
      outcome: 'completed',
      checkpointResult: checkpointOk(),
      checkpointSettled: true,
      stepsCleared: 1,
      failures: [],
    });
    expect(fx.aftercare.get(PERSONA_A, 2)).toBeNull();
  });
});

describe('R1 review fixes — N-01 partiallyCleared reporting', () => {
  it('N01-01: derived cleared with checkpoint failed counts as partiallyCleared', () => {
    const fx = fixture();
    fx.aftercare.enqueue({
      personaId: PERSONA_A,
      eraseEpoch: 2,
      stepsPending: 'derived,checkpoint',
    });
    const worker = createAftercareWorker({
      store: fx.store,
      now: () => fx.clock.value,
      workerId: 'ac-n0101',
      logger: fx.logger,
      hooks: {
        invalidateDerived: () => undefined,
        checkpoint: () =>
          throwUnknown(Object.assign(new Error('busy'), { code: 'wal_checkpoint_busy' })),
      },
    });

    const report = worker.runOnce();

    expect(report).toEqual({
      claimed: 1,
      completed: 0,
      failed: 1,
      lostFencing: 0,
      partiallyCleared: 1,
    });
    expect(fx.aftercare.get(PERSONA_A, 2)).toMatchObject({
      stepsPending: 'checkpoint',
      attempts: 1,
      lastErrorCode: 'wal_checkpoint_busy',
      claimedBy: null,
    });
  });

  it('N01-02: derived failed with checkpoint cleared counts as partiallyCleared', () => {
    const fx = fixture();
    fx.aftercare.enqueue({
      personaId: PERSONA_A,
      eraseEpoch: 2,
      stepsPending: 'derived,checkpoint',
    });
    const worker = createAftercareWorker({
      store: fx.store,
      now: () => fx.clock.value,
      workerId: 'ac-n0102',
      logger: fx.logger,
      hooks: {
        invalidateDerived: () => throwUnknown(new Error('derived failed')),
        checkpoint: () => checkpointOk(),
      },
    });

    const report = worker.runOnce();

    expect(report).toEqual({
      claimed: 1,
      completed: 0,
      failed: 1,
      lostFencing: 0,
      partiallyCleared: 1,
    });
    expect(fx.aftercare.get(PERSONA_A, 2)).toMatchObject({
      stepsPending: 'derived',
      attempts: 1,
      lastErrorCode: 'derived_invalidation_failed',
      claimedBy: null,
    });
  });

  it('N01-03: all steps succeeding reports completed without partiallyCleared', () => {
    const fx = fixture();
    fx.aftercare.enqueue({
      personaId: PERSONA_A,
      eraseEpoch: 2,
      stepsPending: 'derived,checkpoint',
    });
    const worker = createAftercareWorker({
      store: fx.store,
      now: () => fx.clock.value,
      workerId: 'ac-n0103',
      logger: fx.logger,
      hooks: {
        invalidateDerived: () => undefined,
        checkpoint: () => checkpointOk(),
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
    expect(fx.aftercare.get(PERSONA_A, 2)).toBeNull();
  });

  it('N01-04: no persisted step cleared reports failed without partiallyCleared', () => {
    const fx = fixture();
    fx.aftercare.enqueue({
      personaId: PERSONA_A,
      eraseEpoch: 2,
      stepsPending: 'derived,checkpoint',
    });
    const worker = createAftercareWorker({
      store: fx.store,
      now: () => fx.clock.value,
      workerId: 'ac-n0104',
      logger: fx.logger,
      hooks: {
        invalidateDerived: () => throwUnknown(new Error('derived failed')),
        checkpoint: () => throwUnknown(new Error('checkpoint failed')),
      },
    });

    const report = worker.runOnce();

    expect(report).toEqual({
      claimed: 1,
      completed: 0,
      failed: 1,
      lostFencing: 0,
      partiallyCleared: 0,
    });
    expect(fx.aftercare.get(PERSONA_A, 2)).toMatchObject({
      stepsPending: 'derived,checkpoint',
      attempts: 1,
      lastErrorCode: 'derived_invalidation_failed',
      claimedBy: null,
    });
  });
});
