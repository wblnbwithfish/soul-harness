import { DatabaseSync } from 'node:sqlite';

import { afterEach, describe, expect, it } from 'vitest';
import {
  createMemoryForgetAftercareRepository,
  openStore,
  walCheckpointTruncate,
} from '@soul-harness/persistence';

import { createAftercareWorker, type AftercareHooks } from '../src/index.js';
import { CLOCK, PERSONA_A, PERSONA_B, makeR1CFixture, type R1CFixture } from './r1c-fixture.js';

const fixtures: R1CFixture[] = [];

afterEach(() => {
  while (fixtures.length > 0) {
    fixtures.pop()?.close();
  }
});

function fixture(options: { readonly busyTimeoutMs?: number } = {}): R1CFixture {
  return makeR1CFixture(options);
}

function register(fx: R1CFixture): R1CFixture {
  fixtures.push(fx);
  return fx;
}

function checkpointOk(): { readonly logFrames: number; readonly checkpointedFrames: number } {
  return { logFrames: 5, checkpointedFrames: 5 };
}

describe('R1-C.3 — aftercare exact claim, renew, settlement and fencing (W matrix)', () => {
  it('W-01: claims and processes only the requested eraseEpoch', () => {
    const fx = register(fixture());
    fx.aftercare.enqueue({ personaId: PERSONA_A, eraseEpoch: 2, stepsPending: 'checkpoint' });
    fx.aftercare.enqueue({ personaId: PERSONA_A, eraseEpoch: 3, stepsPending: 'checkpoint' });
    fx.aftercare.enqueue({ personaId: PERSONA_B, eraseEpoch: 2, stepsPending: 'checkpoint' });
    let calls = 0;
    const worker = createAftercareWorker({
      store: fx.store,
      now: () => fx.clock.value,
      workerId: 'ac-w01',
      hooks: {
        checkpoint: () => {
          calls += 1;
          return checkpointOk();
        },
      },
    });

    const result = worker.processExact({ personaId: PERSONA_A, eraseEpoch: 2 });

    expect(result).toMatchObject({
      claimed: true,
      personaId: PERSONA_A,
      eraseEpoch: 2,
      claimGeneration: 1,
      outcome: 'completed',
      checkpointResult: { logFrames: 5, checkpointedFrames: 5 },
      checkpointSettled: true,
      stepsCleared: 1,
    });
    expect(calls).toBe(1);
    expect(fx.aftercare.get(PERSONA_A, 2)).toBeNull();
    expect(fx.aftercare.get(PERSONA_A, 3)).toMatchObject({
      stepsPending: 'checkpoint',
      claimedBy: null,
      claimGeneration: 0,
      attempts: 0,
    });
    expect(fx.aftercare.get(PERSONA_B, 2)).toMatchObject({
      claimedBy: null,
      claimGeneration: 0,
    });
  });

  it('W-02: multiple historical epochs of one persona never overwrite each other', () => {
    const fx = register(fixture());
    fx.aftercare.enqueue({ personaId: PERSONA_A, eraseEpoch: 2, stepsPending: 'checkpoint' });
    fx.aftercare.enqueue({ personaId: PERSONA_A, eraseEpoch: 3, stepsPending: 'checkpoint' });
    let failEpoch2 = true;
    const worker = createAftercareWorker({
      store: fx.store,
      now: () => fx.clock.value,
      workerId: 'ac-w02',
      backoffBaseMs: 1000,
      backoffMaxMs: 4000,
      hooks: {
        checkpoint: () => {
          if (failEpoch2) {
            const error = new Error('checkpoint busy');
            (error as { code?: string }).code = 'wal_checkpoint_busy';
            throw error;
          }
          return checkpointOk();
        },
      },
    });

    const first = worker.processExact({ personaId: PERSONA_A, eraseEpoch: 2 });
    expect(first.outcome).toBe('failed');
    expect(fx.aftercare.get(PERSONA_A, 2)).toMatchObject({
      stepsPending: 'checkpoint',
      attempts: 1,
      lastErrorCode: 'wal_checkpoint_busy',
      nextAttemptAt: CLOCK + 1000,
    });

    // Epoch 3 is independent and must not be blocked by epoch 2's backoff.
    failEpoch2 = false;
    const second = worker.processExact({ personaId: PERSONA_A, eraseEpoch: 3 });
    expect(second).toMatchObject({ claimed: true, outcome: 'completed' });
    expect(fx.aftercare.get(PERSONA_A, 3)).toBeNull();
    expect(fx.aftercare.get(PERSONA_A, 2)).toMatchObject({
      stepsPending: 'checkpoint',
      attempts: 1,
      claimGeneration: 1,
    });
  });

  it('W-03: the worker actually renews its claim before and after external steps', () => {
    const fx = register(fixture());
    fx.aftercare.enqueue({ personaId: PERSONA_A, eraseEpoch: 2, stepsPending: 'checkpoint' });
    const ticks: number[] = [];
    let claimedAtObserved: number | null = null;
    const worker = createAftercareWorker({
      store: fx.store,
      now: () => {
        const value = CLOCK + (ticks.length + 1) * 100;
        ticks.push(value);
        return value;
      },
      workerId: 'ac-w03',
      hooks: {
        checkpoint: () => {
          claimedAtObserved = fx.aftercare.get(PERSONA_A, 2)?.claimedAt ?? null;
          return checkpointOk();
        },
      },
    });

    const result = worker.processExact({ personaId: PERSONA_A, eraseEpoch: 2 });

    expect(result.outcome).toBe('completed');
    // Sample 0 is claimExact, sample 1 is the renew before the checkpoint step.
    expect(ticks.length).toBeGreaterThanOrEqual(3);
    expect(claimedAtObserved).toBe(ticks[1]);
    expect(ticks[1]).toBeGreaterThan(ticks[0] as number);
    expect(fx.aftercare.get(PERSONA_A, 2)).toBeNull();
  });

  it('W-04: a failed renew aborts before the step and a lost ownership never settles the task', () => {
    const fx = register(fixture());
    fx.aftercare.enqueue({ personaId: PERSONA_A, eraseEpoch: 2, stepsPending: 'checkpoint' });

    // Scenario A: renew before the step is rejected by a fault-injected ledger.
    fx.rawExec(
      `CREATE TRIGGER block_renew BEFORE UPDATE ON memory_forget_aftercare
       WHEN OLD.claimed_by = 'ac-w04a'
       BEGIN SELECT RAISE(ABORT, 'renew_blocked'); END;`,
    );
    let hookCalls = 0;
    const workerA = createAftercareWorker({
      store: fx.store,
      now: () => fx.clock.value,
      workerId: 'ac-w04a',
      hooks: {
        checkpoint: () => {
          hookCalls += 1;
          return checkpointOk();
        },
      },
    });
    const lostBefore = workerA.processExact({ personaId: PERSONA_A, eraseEpoch: 2 });
    expect(lostBefore).toMatchObject({ claimed: true, outcome: 'lost_fencing' });
    expect(hookCalls).toBe(0);
    expect(fx.aftercare.get(PERSONA_A, 2)).toMatchObject({
      stepsPending: 'checkpoint',
      claimedBy: 'ac-w04a',
      claimGeneration: 1,
      attempts: 0,
    });
    fx.rawExec('DROP TRIGGER block_renew');

    // Scenario B: another worker takes over while the external hook is running;
    // the post-step renew fails and the old worker must not clear/delete/fail.
    fx.clock.value = CLOCK + 2000;
    const workerB = createAftercareWorker({
      store: fx.store,
      now: () => fx.clock.value,
      workerId: 'ac-w04b',
      leaseMs: 1000,
      hooks: {
        checkpoint: () => {
          // Simulate the hook blocking past the lease while another worker
          // takes over the expired task.
          fx.clock.value = CLOCK + 5000;
          const takeover = fx.aftercare.claimNext({ workerId: 'ac-w04-other', leaseMs: 1000 });
          expect(takeover).not.toBeNull();
          expect(takeover?.claimedBy).toBe('ac-w04-other');
          expect(takeover?.claimGeneration).toBe(3);
          return checkpointOk();
        },
      },
    });
    const lostAfter = workerB.processExact({ personaId: PERSONA_A, eraseEpoch: 2 });
    expect(lostAfter).toMatchObject({ claimed: true, outcome: 'lost_fencing' });
    expect(fx.aftercare.get(PERSONA_A, 2)).toMatchObject({
      stepsPending: 'checkpoint',
      claimedBy: 'ac-w04-other',
      claimGeneration: 3,
      attempts: 0,
    });
  });

  it('W-05: an expired task is taken over and the claim generation advances', () => {
    const fx = register(fixture());
    fx.aftercare.enqueue({ personaId: PERSONA_A, eraseEpoch: 2, stepsPending: 'checkpoint' });
    const first = fx.aftercare.claimExact({
      workerId: 'ac-w05-old',
      leaseMs: 1000,
      personaId: PERSONA_A,
      eraseEpoch: 2,
    });
    expect(first).toMatchObject({ claimedBy: 'ac-w05-old', claimGeneration: 1 });
    fx.clock.value = CLOCK + 1001;
    const worker = createAftercareWorker({
      store: fx.store,
      now: () => fx.clock.value,
      workerId: 'ac-w05-new',
      leaseMs: 1000,
      hooks: { checkpoint: () => checkpointOk() },
    });

    const result = worker.processExact({ personaId: PERSONA_A, eraseEpoch: 2 });

    expect(result).toMatchObject({
      claimed: true,
      claimGeneration: 2,
      outcome: 'completed',
      checkpointSettled: true,
    });
    expect(fx.aftercare.get(PERSONA_A, 2)).toBeNull();
  });

  it('W-06: every write entry of the old generation is rejected after takeover', () => {
    const fx = register(fixture());
    fx.aftercare.enqueue({ personaId: PERSONA_A, eraseEpoch: 2, stepsPending: 'checkpoint' });
    fx.aftercare.claimExact({
      workerId: 'ac-w06-old',
      leaseMs: 1000,
      personaId: PERSONA_A,
      eraseEpoch: 2,
    });
    fx.clock.value = CLOCK + 1001;
    const takeover = fx.aftercare.claimExact({
      workerId: 'ac-w06-new',
      leaseMs: 1000,
      personaId: PERSONA_A,
      eraseEpoch: 2,
    });
    expect(takeover).toMatchObject({ claimedBy: 'ac-w06-new', claimGeneration: 2 });

    const old = { personaId: PERSONA_A, eraseEpoch: 2, claimGeneration: 1, workerId: 'ac-w06-old' };
    expect(fx.aftercare.renew(old)).toBe(false);
    expect(fx.aftercare.clearStep({ ...old, remainingSteps: 'checkpoint' })).toBe(false);
    expect(fx.aftercare.complete(old)).toBe(false);
    expect(fx.aftercare.fail({ ...old, errorCode: 'old_failure' })).toBe(false);
    expect(fx.aftercare.get(PERSONA_A, 2)).toMatchObject({
      stepsPending: 'checkpoint',
      claimedBy: 'ac-w06-new',
      claimGeneration: 2,
      attempts: 0,
      lastErrorCode: null,
      nextAttemptAt: null,
    });
  });

  it('W-07: checkpoint success on the last step settles through a direct CAS DELETE', () => {
    const fx = register(fixture());
    fx.aftercare.enqueue({ personaId: PERSONA_A, eraseEpoch: 2, stepsPending: 'checkpoint' });
    // A BEFORE UPDATE trigger proves no empty-steps UPDATE is attempted.
    fx.rawExec(
      `CREATE TRIGGER forbid_empty_update BEFORE UPDATE ON memory_forget_aftercare
       WHEN NEW.steps_pending = ''
       BEGIN SELECT RAISE(ABORT, 'empty steps update'); END;`,
    );
    const worker = createAftercareWorker({
      store: fx.store,
      now: () => fx.clock.value,
      workerId: 'ac-w07',
      hooks: { checkpoint: () => checkpointOk() },
    });

    const result = worker.processExact({ personaId: PERSONA_A, eraseEpoch: 2 });

    expect(result).toMatchObject({
      outcome: 'completed',
      checkpointSettled: true,
      stepsCleared: 1,
      failures: [],
    });
    expect(fx.aftercare.get(PERSONA_A, 2)).toBeNull();
    expect(fx.aftercare.listAll()).toEqual([]);
  });

  it('W-08: a real SQLite checkpoint busy retains the task with durable backoff and retries after due time', () => {
    const fx = register(fixture({ busyTimeoutMs: 50 }));
    fx.aftercare.enqueue({ personaId: PERSONA_A, eraseEpoch: 2, stepsPending: 'checkpoint' });
    const other = new DatabaseSync(fx.file);
    const worker = createAftercareWorker({
      store: fx.store,
      now: () => fx.clock.value,
      workerId: 'ac-w08',
      backoffBaseMs: 1000,
      backoffMaxMs: 4000,
      hooks: { checkpoint: () => walCheckpointTruncate(fx.store) },
    });
    try {
      other.exec('BEGIN');
      other.prepare('SELECT count(*) FROM personas').get();

      const failed = worker.processExact({ personaId: PERSONA_A, eraseEpoch: 2 });

      expect(failed).toMatchObject({
        claimed: true,
        outcome: 'failed',
        checkpointResult: null,
        checkpointSettled: false,
      });
      expect(failed.failures).toStrictEqual([
        { step: 'checkpoint', errorCode: 'wal_checkpoint_busy' },
      ]);
      expect(fx.aftercare.get(PERSONA_A, 2)).toMatchObject({
        stepsPending: 'checkpoint',
        attempts: 1,
        lastErrorCode: 'wal_checkpoint_busy',
        lastFailedAt: CLOCK,
        nextAttemptAt: CLOCK + 1000,
        claimedBy: null,
        claimGeneration: 1,
      });
    } finally {
      other.exec('ROLLBACK');
      other.close();
    }

    // Before due time exact claim respects the persisted backoff.
    fx.clock.value = CLOCK + 999;
    expect(worker.processExact({ personaId: PERSONA_A, eraseEpoch: 2 })).toMatchObject({
      claimed: false,
      outcome: 'not_claimed',
    });
    expect(fx.aftercare.get(PERSONA_A, 2)?.attempts).toBe(1);

    // At due time the retry completes with the real checkpoint result.
    fx.clock.value = CLOCK + 1000;
    const retried = worker.processExact({ personaId: PERSONA_A, eraseEpoch: 2 });
    expect(retried).toMatchObject({
      claimed: true,
      claimGeneration: 2,
      outcome: 'completed',
      checkpointSettled: true,
    });
    expect(retried.checkpointResult).toEqual({
      logFrames: expect.any(Number),
      checkpointedFrames: expect.any(Number),
    });
    expect(fx.aftercare.get(PERSONA_A, 2)).toBeNull();
  });

  it('W-09: due retry completes without re-running forget or bumping the persona epoch', () => {
    const fx = register(fixture());
    fx.aftercare.enqueue({ personaId: PERSONA_A, eraseEpoch: 2, stepsPending: 'checkpoint' });
    let fail = true;
    const worker = createAftercareWorker({
      store: fx.store,
      now: () => fx.clock.value,
      workerId: 'ac-w09',
      backoffBaseMs: 1000,
      hooks: {
        checkpoint: () => {
          if (fail) {
            const error = new Error('checkpoint busy');
            (error as { code?: string }).code = 'wal_checkpoint_busy';
            throw error;
          }
          return checkpointOk();
        },
      },
    });
    expect(worker.processExact({ personaId: PERSONA_A, eraseEpoch: 2 }).outcome).toBe('failed');
    expect(fx.repos.personas.getById(PERSONA_A)?.epoch).toBe(1);
    fx.clock.value = CLOCK + 999;
    expect(worker.processExact({ personaId: PERSONA_A, eraseEpoch: 2 }).claimed).toBe(false);
    fx.clock.value = CLOCK + 1000;
    fail = false;
    expect(worker.processExact({ personaId: PERSONA_A, eraseEpoch: 2 }).outcome).toBe('completed');
    expect(fx.repos.personas.getById(PERSONA_A)?.epoch).toBe(1);
    expect(fx.repos.personas.getById(PERSONA_A)?.version).toBe(0);
    expect(fx.aftercare.get(PERSONA_A, 2)).toBeNull();
  });

  it('W-10: reopening SQLite preserves attempts, claim generation and backoff', () => {
    const fx = register(fixture());
    fx.aftercare.enqueue({ personaId: PERSONA_A, eraseEpoch: 2, stepsPending: 'checkpoint' });
    const failing = createAftercareWorker({
      store: fx.store,
      now: () => fx.clock.value,
      workerId: 'ac-w10',
      backoffBaseMs: 1000,
      hooks: {
        checkpoint: () => {
          const error = new Error('checkpoint busy');
          (error as { code?: string }).code = 'wal_checkpoint_busy';
          throw error;
        },
      },
    });
    expect(failing.processExact({ personaId: PERSONA_A, eraseEpoch: 2 }).outcome).toBe('failed');
    const beforeClose = fx.aftercare.get(PERSONA_A, 2);
    expect(beforeClose).toMatchObject({
      attempts: 1,
      claimGeneration: 1,
      nextAttemptAt: CLOCK + 1000,
      lastErrorCode: 'wal_checkpoint_busy',
      claimedBy: null,
    });
    fx.store.close();

    const reopenedStore = openStore({ file: fx.file });
    try {
      const reopened = createMemoryForgetAftercareRepository(reopenedStore, {
        now: () => fx.clock.value,
      });
      expect(reopened.get(PERSONA_A, 2)).toMatchObject({
        stepsPending: 'checkpoint',
        attempts: 1,
        claimGeneration: 1,
        nextAttemptAt: CLOCK + 1000,
        lastErrorCode: 'wal_checkpoint_busy',
        lastFailedAt: CLOCK,
        claimedBy: null,
      });
      fx.clock.value = CLOCK + 1000;
      const worker = createAftercareWorker({
        store: reopenedStore,
        now: () => fx.clock.value,
        workerId: 'ac-w10-restart',
        hooks: { checkpoint: () => checkpointOk() },
      });
      const result = worker.processExact({ personaId: PERSONA_A, eraseEpoch: 2 });
      expect(result).toMatchObject({ claimed: true, claimGeneration: 2, outcome: 'completed' });
      expect(reopened.get(PERSONA_A, 2)).toBeNull();
    } finally {
      reopenedStore.close();
    }
  });

  it('W-11: checkpoint success with failed settlement keeps a safe retry path', () => {
    const fx = register(fixture());
    fx.aftercare.enqueue({ personaId: PERSONA_A, eraseEpoch: 2, stepsPending: 'checkpoint' });
    fx.rawExec(
      `CREATE TRIGGER block_aftercare_delete BEFORE DELETE ON memory_forget_aftercare
       BEGIN SELECT RAISE(ABORT, 'delete_blocked'); END;`,
    );
    const worker = createAftercareWorker({
      store: fx.store,
      now: () => fx.clock.value,
      workerId: 'ac-w11',
      backoffBaseMs: 1000,
      hooks: { checkpoint: () => checkpointOk() },
    });

    const failed = worker.processExact({ personaId: PERSONA_A, eraseEpoch: 2 });

    expect(failed).toMatchObject({
      claimed: true,
      outcome: 'failed',
      checkpointResult: { logFrames: 5, checkpointedFrames: 5 },
      checkpointSettled: false,
    });
    expect(failed.failures.some((failure) => failure.step === 'checkpoint')).toBe(true);
    expect(fx.aftercare.get(PERSONA_A, 2)).toMatchObject({
      stepsPending: 'checkpoint',
      attempts: 1,
      claimedBy: null,
      claimGeneration: 1,
      nextAttemptAt: CLOCK + 1000,
    });

    fx.rawExec('DROP TRIGGER block_aftercare_delete');
    fx.clock.value = CLOCK + 1000;
    const retried = worker.processExact({ personaId: PERSONA_A, eraseEpoch: 2 });
    expect(retried).toMatchObject({
      claimed: true,
      claimGeneration: 2,
      outcome: 'completed',
      checkpointSettled: true,
    });
    expect(fx.aftercare.get(PERSONA_A, 2)).toBeNull();
  });

  it('W-12: a legacy derived task without a real invalidator is never reported as success', () => {
    const fx = register(fixture());
    fx.aftercare.enqueue({ personaId: PERSONA_A, eraseEpoch: 2, stepsPending: 'derived' });
    const hooks: AftercareHooks = {};
    const worker = createAftercareWorker({
      store: fx.store,
      now: () => fx.clock.value,
      workerId: 'ac-w12',
      backoffBaseMs: 1000,
      hooks,
    });

    const result = worker.processExact({ personaId: PERSONA_A, eraseEpoch: 2 });

    expect(result).toMatchObject({
      claimed: true,
      outcome: 'failed',
      checkpointSettled: false,
    });
    expect(result.failures).toStrictEqual([
      { step: 'derived', errorCode: 'memory_dynamics_invalid_argument' },
    ]);
    expect(result.steps.find((step) => step.step === 'key')).toMatchObject({
      status: 'not_responsible',
    });
    expect(fx.aftercare.get(PERSONA_A, 2)).toMatchObject({
      stepsPending: 'derived',
      attempts: 1,
      lastErrorCode: 'memory_dynamics_invalid_argument',
      nextAttemptAt: CLOCK + 1000,
      claimedBy: null,
    });
  });
});
