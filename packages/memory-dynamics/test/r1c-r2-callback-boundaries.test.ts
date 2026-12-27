/**
 * R1-C.2..C.4 R2 callback boundaries, using real SQLite migrations, repositories
 * and workers. Callback observations are paired with durable settlement checks.
 */

import { afterEach, describe, expect, it } from 'vitest';
import {
  AFTERCARE_BACKOFF_BASE_MS,
  forgetPersonaRecordsInTx,
  walCheckpointTruncate,
  withWrite,
  type WalCheckpointResult,
} from '@soul-harness/persistence';

import {
  createAftercareWorker,
  createKeyLedgerWorker,
  isMemoryDynamicsError,
  type AftercareHooks,
  type ExactAftercareResult,
  type MaintenanceLogFields,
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
const target = { personaId: PERSONA_A, eraseEpoch: 2 };

afterEach(() => {
  while (fixtures.length > 0) fixtures.pop()?.close();
});

function fixture(): R1CFixture {
  const fx = makeR1CFixture();
  fixtures.push(fx);
  return fx;
}

function enqueue(fx: R1CFixture): void {
  fx.aftercare.enqueue({ ...target, stepsPending: 'derived,checkpoint' });
}

function worker(fx: R1CFixture, hooks: AftercareHooks, logger = fx.logger) {
  return createAftercareWorker({
    store: fx.store,
    now: () => fx.clock.value,
    workerId: 'r2-aftercare',
    hooks,
    logger,
  });
}

function expectBackoff(fx: R1CFixture, stepsPending: string, lastErrorCode: string): void {
  expect(fx.aftercare.get(PERSONA_A, 2)).toMatchObject({
    stepsPending,
    attempts: 1,
    lastErrorCode,
    lastFailedAt: CLOCK,
    nextAttemptAt: CLOCK + AFTERCARE_BACKOFF_BASE_MS,
    claimedBy: null,
    claimedAt: null,
    claimGeneration: 1,
  });
}

async function expectNoUnhandled(run: () => void): Promise<void> {
  const unhandled: unknown[] = [];
  const handler = (reason: unknown): void => {
    unhandled.push(reason);
  };
  process.on('unhandledRejection', handler);
  try {
    run();
    // Cross an event-loop turn so Node can emit any unobserved rejection.
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(unhandled).toEqual([]);
  } finally {
    process.off('unhandledRejection', handler);
  }
}

describe('R2-F01 hook receivers', () => {
  it('class methods retain this for key, derived and the real checkpoint result', () => {
    const fx = fixture();
    enqueue(fx);
    const receivers: unknown[] = [];
    class Hooks {
      readonly calls: string[] = [];
      checkpointResult: WalCheckpointResult | null = null;

      invalidateKeys(personaId: string): void {
        receivers.push(this);
        this.calls.push(`key:${personaId}`);
      }

      invalidateDerived(personaId: string): void {
        receivers.push(this);
        this.calls.push(`derived:${personaId}`);
      }

      checkpoint(): WalCheckpointResult {
        receivers.push(this);
        this.calls.push('checkpoint');
        this.checkpointResult = walCheckpointTruncate(fx.store);
        return this.checkpointResult;
      }
    }
    const hooks = new Hooks();
    const result = worker(fx, hooks).processExact(target);

    expect(hooks.calls).toEqual([`key:${PERSONA_A}`, `derived:${PERSONA_A}`, 'checkpoint']);
    expect(receivers).toHaveLength(3);
    for (const receiver of receivers) expect(receiver).toBe(hooks);
    expect(result).toMatchObject({
      outcome: 'completed',
      stepsCleared: 2,
      checkpointSettled: true,
      checkpointResult: hooks.checkpointResult,
      failures: [],
    });
    expect(result.checkpointResult).not.toBeNull();
    expect(result.steps).toEqual([
      { step: 'key', status: 'ok', errorCode: null, settled: false },
      { step: 'derived', status: 'ok', errorCode: null, settled: true },
      { step: 'checkpoint', status: 'ok', errorCode: null, settled: true },
    ]);
    expect(fx.aftercare.get(PERSONA_A, 2)).toBeNull();
  });

  it('object checkpoint this?.perform() performs its work before successful deletion', () => {
    const fx = fixture();
    fx.aftercare.enqueue({ ...target, stepsPending: 'checkpoint' });
    const receivers: unknown[] = [];
    let calls = 0;
    const hooks = {
      perform(): void {
        calls += 1;
        walCheckpointTruncate(fx.store);
      },
      checkpoint(): void {
        receivers.push(this);
        this?.perform();
      },
    };

    const result = worker(fx, hooks).processExact(target);

    expect(calls).toBe(1);
    expect(receivers).toHaveLength(1);
    expect(receivers[0]).toBe(hooks);
    expect(result).toMatchObject({
      outcome: 'completed',
      checkpointResult: null,
      checkpointSettled: true,
      stepsCleared: 1,
      failures: [],
    });
    expect(fx.aftercare.get(PERSONA_A, 2)).toBeNull();
  });

  it('arrow functions and synchronous void hooks remain compatible', () => {
    const fx = fixture();
    enqueue(fx);
    const calls: string[] = [];
    const result = worker(fx, {
      invalidateKeys: (id) => {
        calls.push(`key:${id}`);
      },
      invalidateDerived: (id) => {
        calls.push(`derived:${id}`);
      },
      checkpoint: () => {
        calls.push('checkpoint');
      },
    }).processExact(target);

    expect(calls).toEqual([`key:${PERSONA_A}`, `derived:${PERSONA_A}`, 'checkpoint']);
    expect(result).toMatchObject({
      outcome: 'completed',
      stepsCleared: 2,
      checkpointResult: null,
      checkpointSettled: true,
      failures: [],
    });
    expect(fx.aftercare.get(PERSONA_A, 2)).toBeNull();
  });

  it.each([
    ['invalidateKeys', 'key', 'checkpoint'],
    ['invalidateDerived', 'derived', 'derived'],
    ['checkpoint', 'checkpoint', 'checkpoint'],
  ] as const)(
    '%s still rejects async returns with durable recovery',
    async (name, step, pending) => {
      await expectNoUnhandled(() => {
        const fx = fixture();
        enqueue(fx);
        const calls: string[] = [];
        const hooks = {
          invalidateKeys: () => {
            calls.push('key');
          },
          invalidateDerived: () => {
            calls.push('derived');
          },
          checkpoint: () => {
            calls.push('checkpoint');
            return walCheckpointTruncate(fx.store);
          },
        };
        const receivers: unknown[] = [];
        Object.defineProperty(hooks, name, {
          value: function (this: unknown) {
            receivers.push(this);
            calls.push(step);
            return Promise.reject(new Error(CANARY));
          },
        });

        const result = worker(fx, hooks).processExact(target);

        expect(receivers).toHaveLength(1);
        expect(receivers[0]).toBe(hooks);
        expect(calls).toEqual(['key', 'derived', 'checkpoint']);
        expect(result).toMatchObject({
          outcome: 'failed',
          failures: [{ step, errorCode: 'async_return_rejected' }],
        });
        expectBackoff(fx, pending, 'async_return_rejected');
        expect(JSON.stringify(fx.logs)).not.toContain(CANARY);
      });
    },
  );
});

describe('R2-F03 hook property boundaries', () => {
  it.each([
    ['invalidateKeys', 'key', 'checkpoint', 'key_invalidate_failed'],
    ['invalidateDerived', 'derived', 'derived', 'derived_invalidation_failed'],
    ['checkpoint', 'checkpoint', 'checkpoint', 'checkpoint_failed'],
  ] as const)(
    '%s getter failure is classified and other steps run',
    (name, step, pending, code) => {
      const fx = fixture();
      enqueue(fx);
      const calls: string[] = [];
      let reads = 0;
      const hooks: AftercareHooks = {
        invalidateKeys: () => {
          calls.push('key');
        },
        invalidateDerived: () => {
          calls.push('derived');
        },
        checkpoint: () => {
          calls.push('checkpoint');
          return walCheckpointTruncate(fx.store);
        },
      };
      Object.defineProperty(hooks, name, {
        configurable: true,
        get() {
          reads += 1;
          throw { code: CANARY, message: CANARY, stack: CANARY };
        },
      });

      const result = worker(fx, hooks).processExact(target);

      expect(reads).toBe(1);
      expect(calls).toEqual(['key', 'derived', 'checkpoint'].filter((item) => item !== step));
      expect(result).toMatchObject({
        outcome: 'failed',
        stepsCleared: 1,
        failures: [{ step, errorCode: code }],
      });
      expect(result.steps.find((item) => item.step === step)).toMatchObject({
        status: 'failed',
        errorCode: code,
        settled: false,
      });
      expectBackoff(fx, pending, code);
      expect(
        JSON.stringify({ result, logs: fx.logs, row: fx.aftercare.get(PERSONA_A, 2) }),
      ).not.toContain(CANARY);
      expect(worker(fx, hooks).processExact(target).outcome).toBe('not_claimed');
      expect(reads).toBe(1);

      Object.defineProperty(hooks, name, { value: () => undefined });
      fx.clock.value += AFTERCARE_BACKOFF_BASE_MS;
      const retry = worker(fx, hooks).processExact(target);
      expect(retry).toMatchObject({ outcome: 'completed', claimGeneration: 2 });
      expect(fx.aftercare.get(PERSONA_A, 2)).toBeNull();
    },
  );

  it('reads each valid getter once and calls the returned method once with hooks', () => {
    const fx = fixture();
    enqueue(fx);
    const reads = { key: 0, derived: 0, checkpoint: 0 };
    const calls: string[] = [];
    const receivers: unknown[] = [];
    const hooks = {
      get invalidateKeys() {
        reads.key += 1;
        return function (this: unknown, id: string): void {
          receivers.push(this);
          calls.push(`key:${id}`);
        };
      },
      get invalidateDerived() {
        reads.derived += 1;
        return function (this: unknown, id: string): void {
          receivers.push(this);
          calls.push(`derived:${id}`);
        };
      },
      get checkpoint() {
        reads.checkpoint += 1;
        return function (this: unknown): WalCheckpointResult {
          receivers.push(this);
          calls.push('checkpoint');
          return walCheckpointTruncate(fx.store);
        };
      },
    };

    const result = worker(fx, hooks).processExact(target);

    expect(reads).toEqual({ key: 1, derived: 1, checkpoint: 1 });
    expect(calls).toEqual([`key:${PERSONA_A}`, `derived:${PERSONA_A}`, 'checkpoint']);
    expect(receivers).toHaveLength(3);
    for (const receiver of receivers) expect(receiver).toBe(hooks);
    expect(result.outcome).toBe('completed');
    expect(fx.aftercare.get(PERSONA_A, 2)).toBeNull();
  });

  it('a genuinely omitted key hook remains not_responsible', () => {
    const fx = fixture();
    fx.aftercare.enqueue({ ...target, stepsPending: 'checkpoint' });
    const result = worker(fx, { checkpoint: () => walCheckpointTruncate(fx.store) }).processExact(
      target,
    );

    expect(result.steps[0]).toEqual({
      step: 'key',
      status: 'not_responsible',
      errorCode: null,
      settled: false,
    });
    expect(result.outcome).toBe('completed');
    expect(fx.aftercare.get(PERSONA_A, 2)).toBeNull();
  });

  it('key getter failure retains real ledger recovery while checkpoint settles', () => {
    const fx = fixture();
    seedPersonaA(fx);
    const forgotten = withWrite(fx.store, (tx) =>
      forgetPersonaRecordsInTx(tx, { personaId: PERSONA_A, now: CLOCK }),
    );
    expect(forgotten?.eraseEpoch).toBe(2);
    let checkpointCalls = 0;
    const result = worker(fx, {
      get invalidateKeys(): NonNullable<AftercareHooks['invalidateKeys']> {
        throw new Error(CANARY);
      },
      checkpoint: () => {
        checkpointCalls += 1;
        return walCheckpointTruncate(fx.store);
      },
    }).processExact(target);

    expect(result).toMatchObject({
      outcome: 'failed',
      checkpointSettled: true,
      failures: [{ step: 'key', errorCode: 'key_invalidate_failed' }],
    });
    expect(checkpointCalls).toBe(1);
    expect(fx.aftercare.get(PERSONA_A, 2)).toBeNull();
    for (const pointer of [KEY_A1, KEY_A2, KEY_A3]) {
      expect(fx.ledger.getByPointer(PERSONA_A, pointer)?.state).toBe('pending_destroy');
    }
    expect(JSON.stringify(fx.logs)).not.toContain(CANARY);
    const recovered = createKeyLedgerWorker({
      store: fx.store,
      now: () => fx.clock.value,
      keyProvider: fx.keyProvider,
      workerId: 'r2-key-recovery',
    }).runOnce();
    expect(recovered).toMatchObject({ contentDestroyed: 3, failed: 0, lostFencing: 0 });
    for (const pointer of [KEY_A1, KEY_A2, KEY_A3]) {
      expect(fx.ledger.getByPointer(PERSONA_A, pointer)?.state).toBe('destroyed');
      expect(() =>
        fx.keyProvider.resolveKey({
          personaId: PERSONA_A,
          domain: 'subjective',
          keyPointer: pointer,
        }),
      ).toThrow();
    }
    expect(fx.repos.personas.getById(PERSONA_A)?.epoch).toBe(2);
  });

  it('keeps all three failures and both pending bits when every getter throws', () => {
    const fx = fixture();
    enqueue(fx);
    const reads: string[] = [];
    const fail = (step: string): never => {
      reads.push(step);
      throw new Error(CANARY);
    };
    const result = worker(fx, {
      get invalidateKeys(): never {
        return fail('key');
      },
      get invalidateDerived(): never {
        return fail('derived');
      },
      get checkpoint(): never {
        return fail('checkpoint');
      },
    }).processExact(target);

    expect(reads).toEqual(['key', 'derived', 'checkpoint']);
    expect(result).toMatchObject({
      outcome: 'failed',
      stepsCleared: 0,
      failures: [
        { step: 'key', errorCode: 'key_invalidate_failed' },
        { step: 'derived', errorCode: 'derived_invalidation_failed' },
        { step: 'checkpoint', errorCode: 'checkpoint_failed' },
      ],
    });
    expectBackoff(fx, 'derived,checkpoint', 'key_invalidate_failed');
    expect(JSON.stringify({ result, logs: fx.logs })).not.toContain(CANARY);
  });

  it.each([true, false])(
    'ownership lost inside a key getter stops old-generation work (throws=%s)',
    (throws) => {
      const fx = fixture();
      enqueue(fx);
      let laterCalls = 0;
      const later = (): void => {
        laterCalls += 1;
      };
      const hooks: AftercareHooks = {
        get invalidateKeys(): NonNullable<AftercareHooks['invalidateKeys']> {
          fx.clock.value += 60_001;
          fx.aftercare.claimExact({ ...target, workerId: 'new-owner', leaseMs: 60_000 });
          if (throws) throw new Error(CANARY);
          return later;
        },
        invalidateDerived: later,
        checkpoint: later,
      };

      const result = worker(fx, hooks).processExact(target);

      expect(result).toMatchObject({ outcome: 'lost_fencing', stepsCleared: 0 });
      const failure = { step: 'key', errorCode: 'key_invalidate_failed' };
      expect(result.steps).toEqual(
        throws ? [{ ...failure, status: 'failed', settled: false }] : [],
      );
      expect(result.failures).toEqual(throws ? [failure] : []);
      expect(laterCalls).toBe(0);
      expect(fx.aftercare.get(PERSONA_A, 2)).toMatchObject({
        claimedBy: 'new-owner',
        claimGeneration: 2,
        attempts: 0,
        stepsPending: 'derived,checkpoint',
        lastErrorCode: null,
        nextAttemptAt: null,
      });
      expect(JSON.stringify({ result, logs: fx.logs })).not.toContain(CANARY);
    },
  );
});

describe('PR review: ownership and callback results', () => {
  it.each(['invalidateDerived', 'checkpoint'] as const)(
    'does not call %s if its getter transfers the claim',
    (name) => {
      const fx = fixture();
      enqueue(fx);
      const calls: string[] = [];
      const hooks = {
        invalidateDerived: () => {
          calls.push('derived');
        },
        checkpoint: () => {
          calls.push('checkpoint');
        },
      };
      let reads = 0;
      Object.defineProperty(hooks, name, {
        get() {
          reads += 1;
          fx.clock.value += 60_001;
          fx.aftercare.claimExact({ ...target, workerId: 'new-owner', leaseMs: 60_000 });
          return () => {
            calls.push('stale');
          };
        },
      });

      const result = worker(fx, hooks).processExact(target);
      const derivedCleared = name === 'checkpoint';
      expect(reads).toBe(1);
      expect(calls).toEqual(derivedCleared ? ['derived'] : []);
      expect(result).toMatchObject({
        outcome: 'lost_fencing',
        stepsCleared: derivedCleared ? 1 : 0,
        checkpointSettled: false,
      });
      expect(result.steps.map(({ step }) => step)).toEqual(
        derivedCleared ? ['key', 'derived'] : ['key'],
      );
      expect(fx.aftercare.get(PERSONA_A, 2)).toMatchObject({
        claimedBy: 'new-owner',
        claimGeneration: 2,
        attempts: 0,
        stepsPending: derivedCleared ? 'checkpoint' : 'derived,checkpoint',
        lastErrorCode: null,
        nextAttemptAt: null,
      });
    },
  );

  function hiddenPromise(): Promise<never> {
    return Object.defineProperty(Promise.reject(new Error(CANARY)), 'then', { value: undefined });
  }

  it('never deletes the last pending bit for a native Promise with a hidden then', async () => {
    const fx = fixture();
    fx.aftercare.enqueue({ ...target, stepsPending: 'checkpoint' });
    let result: ExactAftercareResult | undefined;
    await expectNoUnhandled(() => {
      result = worker(fx, { checkpoint: hiddenPromise }).processExact(target);
    });
    expect(result).toMatchObject({
      outcome: 'failed',
      checkpointSettled: false,
      failures: [{ step: 'checkpoint', errorCode: 'async_return_rejected' }],
    });
    expectBackoff(fx, 'checkpoint', 'async_return_rejected');
  });

  it('observes hidden native Promises from the provider and index without counting success', async () => {
    const fx = fixture();
    seedPersonaA(fx);
    const service = fx.dynamics({
      keyProvider: {
        invalidate: (input) =>
          input.keyPointer === KEY_A2
            ? (hiddenPromise() as unknown as boolean)
            : fx.keyProvider.invalidate(input),
      },
      derivedIndexes: [{ invalidatePersona: hiddenPromise }],
    });
    let failure: unknown;
    await expectNoUnhandled(() => {
      try {
        service.forgetPersona({ personaId: PERSONA_A });
      } catch (error) {
        failure = error;
      }
    });
    expect(failure).toMatchObject({
      code: 'memory_dynamics_key_invalidation_failed',
      details: { failedSteps: 'key,derived' },
    });
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_A2)).toMatchObject({
      state: 'pending_destroy',
      lastErrorCode: 'async_return_rejected',
      claimedBy: null,
    });
    expect(
      fx.logs.find(({ event }) => event === 'memory_forget_post_commit')?.fields,
    ).toMatchObject({
      keyDestroyed: 2,
      derivedOk: 0,
      derivedFailureCount: 1,
      checkpointStatus: 'ok',
    });
    expect(fx.aftercare.get(PERSONA_A, 2)).toBeNull();
    expect(JSON.stringify(fx.logs)).not.toContain(CANARY);
  });

  it('observes a business thenable using the first getter value and its receiver', async () => {
    const fx = fixture();
    fx.aftercare.enqueue({ ...target, stepsPending: 'checkpoint' });
    let reads = 0;
    let observations = 0;
    const thenable = {
      get then() {
        reads += 1;
        if (reads > 1) throw new Error(CANARY);
        const failure = Promise.reject(new Error(CANARY));
        return function (this: unknown, _resolve: unknown, reject: (error: unknown) => void) {
          if (this === thenable) observations += 1;
          return failure.catch(reject);
        };
      },
    };
    await expectNoUnhandled(() => {
      worker(fx, { checkpoint: () => thenable }).processExact(target);
    });
    expect(reads).toBe(1);
    expect(observations).toBe(1);
    expectBackoff(fx, 'checkpoint', 'async_return_rejected');
  });

  it('also observes a rejecting async then method on a diagnostic thenable', async () => {
    const fx = fixture();
    fx.aftercare.enqueue({ ...target, stepsPending: 'checkpoint' });
    let calls = 0;
    const logger = failingLogger(fx, () => ({
      async then() {
        calls += 1;
        throw new Error(CANARY);
      },
    }));
    await expectNoUnhandled(() => {
      const result = worker(
        fx,
        { checkpoint: () => walCheckpointTruncate(fx.store) },
        logger,
      ).processExact(target);
      expect(result.outcome).toBe('completed');
    });
    expect(calls).toBe(2);
    expect(fx.aftercare.get(PERSONA_A, 2)).toBeNull();
    expect(JSON.stringify(fx.logs)).not.toContain(CANARY);
  });

  it.each(['remove', 'throw'] as const)(
    'keeps registered invalidators if an earlier one mutates the input array (%s)',
    (action) => {
      const fx = fixture();
      seedPersonaA(fx);
      const calls: string[] = [];
      const registered = [
        {
          invalidatePersona() {
            calls.push('first');
            if (action === 'remove') {
              registered.pop();
            } else {
              Object.defineProperty(registered, 1, {
                get() {
                  throw new Error(CANARY);
                },
              });
            }
          },
        },
        {
          invalidatePersona() {
            calls.push('second');
          },
        },
      ];
      const service = fx.dynamics({ derivedIndexes: registered });
      const result = service.forgetPersona({ personaId: PERSONA_A });
      expect(calls).toEqual(['first', 'second']);
      expect(result).toMatchObject({ invalidatedDerivedIndexes: 2, invalidatedKeys: 3, epoch: 2 });
      expect(fx.aftercare.get(PERSONA_A, 2)).toBeNull();
      expect(JSON.stringify(fx.logs)).not.toContain(CANARY);
    },
  );
});

const loggerCases = [
  {
    name: 'sync throw',
    fail: () => {
      throw new Error(CANARY);
    },
  },
  {
    name: 'rejected Promise',
    fail: async () => {
      throw new Error(CANARY);
    },
  },
  ...['then', 'catch'].map((key) => ({
    name: `rejected Promise with throwing ${key} getter`,
    fail: () =>
      Object.defineProperty(Promise.reject(new Error(CANARY)), key, {
        get(): never {
          throw new Error(CANARY);
        },
      }),
  })),
  { name: 'pending Promise', fail: () => new Promise<never>(() => undefined) },
  {
    name: 'rejecting thenable',
    fail: () => ({
      then(_resolve: (value: unknown) => void, reject: (reason: unknown) => void): void {
        reject(new Error(CANARY));
      },
    }),
  },
  {
    name: 'throwing then getter',
    fail: () => ({
      get then(): unknown {
        throw new Error(CANARY);
      },
    }),
  },
  {
    name: 'throwing then method',
    fail: () => ({
      then(): never {
        throw new Error(CANARY);
      },
    }),
  },
] as const;

function failingLogger(fx: R1CFixture, fail: () => unknown): MemoryMaintenanceLogger {
  // Capture the actual metadata before injecting the diagnostic failure.
  const inject =
    (level: keyof MemoryMaintenanceLogger) =>
    (event: string, fields?: MaintenanceLogFields): unknown => {
      fx.logger[level](event, fields);
      return fail();
    };
  return { info: inject('info'), warn: inject('warn'), error: inject('error') };
}

it('R2-F02 observes each diagnostic thenable once without logging recursively', async () => {
  const fx = fixture();
  fx.aftercare.enqueue({ ...target, stepsPending: 'checkpoint' });
  let reads = 0;
  let observations = 0;
  const logger = failingLogger(fx, () => ({
    get then() {
      reads += 1;
      return (_resolve: unknown, reject: (reason: unknown) => void): void => {
        observations += 1;
        reject(new Error(CANARY));
      };
    },
  }));

  await expectNoUnhandled(() => {
    const result = worker(
      fx,
      { checkpoint: () => walCheckpointTruncate(fx.store) },
      logger,
    ).processExact(target);
    expect(result.outcome).toBe('completed');
    expect(fx.aftercare.get(PERSONA_A, 2)).toBeNull();
  });
  expect(fx.logs.map(({ event }) => event)).toEqual([
    'memory_aftercare_key_step_not_responsible',
    'memory_aftercare_steps',
  ]);
  expect(reads).toBe(fx.logs.length);
  expect(observations).toBe(fx.logs.length);
});

describe.each(loggerCases)('R2-F02 logger $name', ({ fail }) => {
  it.each([false, true])(
    'aftercare outcome and durable state are unchanged (failure=%s)',
    async (bad) => {
      await expectNoUnhandled(() => {
        const run = (brokenLogger: boolean) => {
          const fx = fixture();
          enqueue(fx);
          const calls: string[] = [];
          const report = worker(
            fx,
            {
              invalidateKeys: () => {
                calls.push('key');
                if (bad) throw new Error('key operation failed');
              },
              invalidateDerived: () => {
                calls.push('derived');
              },
              checkpoint: () => {
                calls.push('checkpoint');
                if (bad) throw new Error('checkpoint operation failed');
                return walCheckpointTruncate(fx.store);
              },
            },
            brokenLogger ? failingLogger(fx, fail) : fx.logger,
          ).runOnce();
          expect(calls).toEqual(['key', 'derived', 'checkpoint']);
          expect(report).toMatchObject({
            claimed: 1,
            completed: bad ? 0 : 1,
            failed: bad ? 1 : 0,
            lostFencing: 0,
            partiallyCleared: bad ? 1 : 0,
          });
          if (bad) expectBackoff(fx, 'checkpoint', 'key_invalidate_failed');
          else expect(fx.aftercare.get(PERSONA_A, 2)).toBeNull();
          expect(JSON.stringify(fx.logs)).not.toContain(CANARY);
          return { report, row: fx.aftercare.get(PERSONA_A, 2), logs: fx.logs };
        };
        expect(run(true)).toEqual(run(false));
      });
    },
  );

  it.each([false, true])(
    'service response and ledger state are unchanged (failure=%s)',
    async (bad) => {
      await expectNoUnhandled(() => {
        const run = (brokenLogger: boolean) => {
          const fx = fixture();
          seedPersonaA(fx);
          let derivedCalls = 0;
          const dynamics = fx.dynamics({
            workerId: 'r2-service',
            logger: brokenLogger ? failingLogger(fx, fail) : fx.logger,
            keyProvider: {
              invalidate: (input) => {
                if (bad && input.keyPointer === KEY_A2) throw new Error('key operation failed');
                return fx.keyProvider.invalidate(input);
              },
            },
            derivedIndexes: [
              {
                invalidatePersona: () => {
                  derivedCalls += 1;
                },
              },
            ],
          });
          let response: unknown;
          try {
            response = dynamics.forgetPersona({ personaId: PERSONA_A });
          } catch (error) {
            expect(isMemoryDynamicsError(error)).toBe(true);
            if (!isMemoryDynamicsError(error)) throw error;
            response = { code: error.code, details: error.details };
          }
          if (bad) {
            expect(response).toEqual({
              code: 'memory_dynamics_key_invalidation_failed',
              details: { failedSteps: 'key' },
            });
          } else {
            expect(response).toMatchObject({
              epoch: 2,
              deletedNodes: 2,
              deletedFragments: 1,
              invalidatedKeys: 3,
              invalidatedDerivedIndexes: 1,
              checkpoint: { logFrames: expect.any(Number), checkpointedFrames: expect.any(Number) },
            });
          }
          expect(derivedCalls).toBe(1);
          const ledger = [KEY_A1, KEY_A2, KEY_A3].map((pointer) => {
            const row = fx.ledger.getByPointer(PERSONA_A, pointer);
            expect(row).not.toBeNull();
            if (row === null) throw new Error('missing ledger row');
            // IDs and reservation tokens are allocated independently per fixture.
            const { id: _id, reservationOwner: _reservationOwner, ...state } = row;
            return state;
          });
          expect(ledger.map((row) => row.state)).toEqual([
            'destroyed',
            bad ? 'pending_destroy' : 'destroyed',
            'destroyed',
          ]);
          expect(fx.aftercare.get(PERSONA_A, 2)).toBeNull();
          const log = fx.logs.find((entry) => entry.event === 'memory_forget_post_commit');
          expect(log?.fields).toMatchObject({
            keyDestroyed: bad ? 2 : 3,
            derivedOk: 1,
            checkpointStatus: 'ok',
            failedSteps: bad ? 'key' : '',
          });
          expect(JSON.stringify({ response, logs: fx.logs, ledger })).not.toContain(CANARY);
          return { response, ledger, logs: fx.logs };
        };
        expect(run(true)).toEqual(run(false));
      });
    },
  );
});
