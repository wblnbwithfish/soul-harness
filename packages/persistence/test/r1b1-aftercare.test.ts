import { afterEach, describe, expect, it } from 'vitest';
import type { PersonaId } from '@soul-harness/contracts';

import { databaseOf } from '../src/db/store.js';
import { PersistenceError } from '../src/errors.js';
import {
  aftercareBackoffMs,
  createMemoryForgetAftercareRepository,
  createRepositories,
  migrate,
  openStore,
  type MemoryForgetAftercareRepository,
  type Repositories,
  type Store,
} from '../src/index.js';
import { dbPathIn, makeTempDir, removeTempDir } from './helpers/temp.js';

const PERSONA_A = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC' as PersonaId;
const PERSONA_B = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABD' as PersonaId;
const T = 1_800_000_000_000;

interface Fixture {
  readonly dir: string;
  readonly file: string;
  store: Store;
  repos: Repositories;
  aftercare: MemoryForgetAftercareRepository;
  clock: { value: number };
  reopen: () => void;
}

const fixtures: Fixture[] = [];

afterEach(() => {
  for (const fx of fixtures.splice(0)) {
    try {
      fx.store.close();
    } catch {
      // already closed
    }
    removeTempDir(fx.dir);
  }
});

function makeFixture(reuse?: { dir: string; file: string }): Fixture {
  const dir = reuse?.dir ?? makeTempDir('sh-aftercare-');
  const file = reuse?.file ?? dbPathIn(dir);
  const store = openStore({ file });
  if (reuse === undefined) migrate(store);
  const clock = { value: T };
  const options = { now: () => clock.value };
  const repos = createRepositories(store, {}, options);
  const aftercare = createMemoryForgetAftercareRepository(store, options);
  if (reuse === undefined) {
    repos.personas.insert({
      id: PERSONA_A,
      displayName: PERSONA_A,
      state: 'RUNNING',
      createdAt: 10,
      updatedAt: 10,
    });
    repos.personas.insert({
      id: PERSONA_B,
      displayName: PERSONA_B,
      state: 'RUNNING',
      createdAt: 10,
      updatedAt: 10,
    });
  }
  const fx: Fixture = {
    dir,
    file,
    store,
    repos,
    aftercare,
    clock,
    reopen: () => {
      fx.store.close();
      const next = makeFixture({ dir, file });
      next.clock.value = fx.clock.value;
      fx.store = next.store;
      fx.repos = next.repos;
      fx.aftercare = next.aftercare;
      fx.clock = next.clock;
    },
  };
  fixtures.push(fx);
  return fx;
}

function errorOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    return error instanceof PersistenceError ? error.code : `unexpected:${String(error)}`;
  }
  return 'no_error';
}

describe('SH-013 E7.R1-B1 — memory_forget_aftercare schema and lease protocol', () => {
  it('enforces aftercare DDL CHECK constraints', () => {
    const fx = makeFixture();
    const db = databaseOf(fx.store);
    const bad = (sql: string, ...params: Array<string | number | null>): string =>
      errorOf(() => db.prepare(sql).run(...params));
    const insertSql = `INSERT INTO memory_forget_aftercare
      (persona_id, erase_epoch, steps_pending, claimed_by, claimed_at, claim_generation,
       attempts, next_attempt_at, last_error_code, last_failed_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

    expect(
      bad(insertSql, PERSONA_A, 2, 'invalid', null, null, 0, 0, null, null, null, T, T),
    ).not.toBe('no_error');
    expect(
      bad(insertSql, PERSONA_A, 2, 'derived', 'w', null, 0, 0, null, null, null, T, T),
    ).not.toBe('no_error');
    expect(
      bad(insertSql, PERSONA_A, 2, 'derived', 'w', T, 0, 0, T + 10, null, null, T, T),
    ).not.toBe('no_error');
    expect(
      bad(insertSql, PERSONA_A, 2, 'derived', null, null, 0, 0, T + 10, 'err', null, T, T),
    ).not.toBe('no_error');
    expect(
      bad(insertSql, PERSONA_A, 2, 'derived', null, null, 0, 0, T + 10, 'err', T, T, T),
    ).not.toBe('no_error');
    expect(
      bad(insertSql, PERSONA_A, 2, 'derived', null, null, -1, 0, null, null, null, T, T),
    ).not.toBe('no_error');
    expect(
      bad(insertSql, PERSONA_A, 2, 'derived', null, null, 0, -1, null, null, null, T, T),
    ).not.toBe('no_error');
    expect(
      bad(insertSql, PERSONA_A, 2, 'derived', null, null, 0, 0, -5, null, null, T, T),
    ).not.toBe('no_error');
  });

  it('claims with lease, renews, fences stale workers and completes via direct CAS DELETE', () => {
    const fx = makeFixture();
    const created = fx.aftercare.enqueue({
      personaId: PERSONA_A,
      eraseEpoch: 2,
      stepsPending: 'derived,checkpoint',
    });
    expect(created).toMatchObject({
      claimGeneration: 0,
      attempts: 0,
      claimedBy: null,
      stepsPending: 'derived,checkpoint',
    });

    const w1 = fx.aftercare.claimNext({ workerId: 'w1', leaseMs: 1000 });
    expect(w1).toMatchObject({ claimedBy: 'w1', claimedAt: T, claimGeneration: 1 });
    expect(fx.aftercare.claimNext({ workerId: 'w2', leaseMs: 1000 })).toBeNull();

    fx.clock.value = T + 500;
    expect(
      fx.aftercare.renew({
        personaId: PERSONA_A,
        eraseEpoch: 2,
        claimGeneration: 1,
        workerId: 'w1',
      }),
    ).toBe(true);
    // lease now expires at T + 1500.
    fx.clock.value = T + 1200;
    expect(fx.aftercare.claimNext({ workerId: 'w2', leaseMs: 1000 })).toBeNull();
    fx.clock.value = T + 1501;
    const w2 = fx.aftercare.claimNext({ workerId: 'w2', leaseMs: 1000 });
    expect(w2).toMatchObject({ claimedBy: 'w2', claimedAt: T + 1501, claimGeneration: 2 });

    // First claim on a multi-step row cannot skip step clearing via direct DELETE.
    expect(
      fx.aftercare.complete({
        personaId: PERSONA_A,
        eraseEpoch: 2,
        claimGeneration: 2,
        workerId: 'w2',
      }),
    ).toBe(false);

    // Old worker generation is fenced out of every write entry.
    for (const attempt of [
      () =>
        fx.aftercare.renew({
          personaId: PERSONA_A,
          eraseEpoch: 2,
          claimGeneration: 1,
          workerId: 'w1',
        }),
      () =>
        fx.aftercare.clearStep({
          personaId: PERSONA_A,
          eraseEpoch: 2,
          claimGeneration: 1,
          workerId: 'w1',
          remainingSteps: 'checkpoint',
        }),
      () =>
        fx.aftercare.fail({
          personaId: PERSONA_A,
          eraseEpoch: 2,
          claimGeneration: 1,
          workerId: 'w1',
          errorCode: 'derived_failed',
        }),
      () =>
        fx.aftercare.complete({
          personaId: PERSONA_A,
          eraseEpoch: 2,
          claimGeneration: 1,
          workerId: 'w1',
        }),
    ]) {
      expect(attempt()).toBe(false);
    }
    // Same generation but wrong worker also fenced.
    expect(
      fx.aftercare.clearStep({
        personaId: PERSONA_A,
        eraseEpoch: 2,
        claimGeneration: 2,
        workerId: 'w2',
        remainingSteps: 'checkpoint',
      }),
    ).toBe(true);
    expect(
      fx.aftercare.clearStep({
        personaId: PERSONA_A,
        eraseEpoch: 2,
        claimGeneration: 2,
        workerId: 'other',
        remainingSteps: 'derived',
      }),
    ).toBe(false);
    expect(fx.aftercare.get(PERSONA_A, 2)).toMatchObject({
      stepsPending: 'checkpoint',
      claimGeneration: 2,
      claimedBy: 'w2',
    });

    // A trigger proves last-step completion is a direct DELETE, not UPDATE.
    databaseOf(fx.store).exec(`
      CREATE TRIGGER aftercare_block_update BEFORE UPDATE ON memory_forget_aftercare
      BEGIN SELECT RAISE(ABORT, 'update_blocked'); END;
    `);
    expect(
      fx.aftercare.complete({
        personaId: PERSONA_A,
        eraseEpoch: 2,
        claimGeneration: 2,
        workerId: 'w2',
      }),
    ).toBe(true);
    expect(fx.aftercare.get(PERSONA_A, 2)).toBeNull();
  });

  it('persists attempts, error code, failure time and backoff across reopen without bypassing backoff', () => {
    const fx = makeFixture();
    fx.aftercare.enqueue({
      personaId: PERSONA_A,
      eraseEpoch: 2,
      stepsPending: 'derived,checkpoint',
    });
    expect(fx.aftercare.claimNext({ workerId: 'w1' })).toMatchObject({ claimGeneration: 1 });

    expect(
      fx.aftercare.fail({
        personaId: PERSONA_A,
        eraseEpoch: 2,
        claimGeneration: 1,
        workerId: 'w1',
        errorCode: 'derived_failed',
        backoffBaseMs: 100,
        backoffMaxMs: 500,
      }),
    ).toBe(true);
    expect(fx.aftercare.get(PERSONA_A, 2)).toMatchObject({
      claimedBy: null,
      claimedAt: null,
      attempts: 1,
      lastErrorCode: 'derived_failed',
      lastFailedAt: T,
      nextAttemptAt: T + 100,
      stepsPending: 'derived,checkpoint',
      claimGeneration: 1,
    });

    // Backoff is respected before and after a process restart.
    fx.clock.value = T + 99;
    expect(fx.aftercare.claimNext({ workerId: 'w2' })).toBeNull();
    fx.reopen();
    fx.clock.value = T + 99;
    expect(fx.aftercare.claimNext({ workerId: 'startup' })).toBeNull();
    expect(fx.aftercare.get(PERSONA_A, 2)).toMatchObject({ attempts: 1, nextAttemptAt: T + 100 });

    fx.clock.value = T + 100;
    const w2 = fx.aftercare.claimNext({ workerId: 'w2', leaseMs: 1000 });
    expect(w2).toMatchObject({
      claimedBy: 'w2',
      claimGeneration: 2,
      attempts: 1,
      nextAttemptAt: null,
    });
    expect(
      fx.aftercare.fail({
        personaId: PERSONA_A,
        eraseEpoch: 2,
        claimGeneration: 2,
        workerId: 'w2',
        errorCode: 'checkpoint_failed',
        backoffBaseMs: 100,
        backoffMaxMs: 500,
      }),
    ).toBe(true);
    expect(fx.aftercare.get(PERSONA_A, 2)).toMatchObject({
      attempts: 2,
      lastErrorCode: 'checkpoint_failed',
      lastFailedAt: T + 100,
      nextAttemptAt: T + 300,
      claimGeneration: 2,
    });
    fx.reopen();
    fx.clock.value = T + 299;
    expect(fx.aftercare.claimNext({ workerId: 'startup' })).toBeNull();
    fx.clock.value = T + 300;
    expect(fx.aftercare.claimNext({ workerId: 'startup' })).toMatchObject({
      claimGeneration: 3,
      attempts: 2,
    });
    expect(aftercareBackoffMs(1, 100, 500)).toBe(100);
    expect(aftercareBackoffMs(2, 100, 500)).toBe(200);
    expect(aftercareBackoffMs(10, 100, 500)).toBe(500);
  });

  it('applies the same claim predicate across separate repository instances and isolates personas', () => {
    const fx = makeFixture();
    fx.aftercare.enqueue({ personaId: PERSONA_A, eraseEpoch: 2, stepsPending: 'checkpoint' });
    fx.aftercare.enqueue({ personaId: PERSONA_B, eraseEpoch: 2, stepsPending: 'derived' });
    const runtime = createMemoryForgetAftercareRepository(fx.store, { now: () => fx.clock.value });
    const startup = createMemoryForgetAftercareRepository(fx.store, { now: () => fx.clock.value });

    const first = runtime.claimNext({ workerId: 'runtime', leaseMs: 1000 });
    expect(first).toMatchObject({ personaId: PERSONA_A, eraseEpoch: 2 });
    // Startup sees the leased row as unavailable but can claim the other persona.
    const second = startup.claimNext({ workerId: 'startup', leaseMs: 1000 });
    expect(second).toMatchObject({ personaId: PERSONA_B, eraseEpoch: 2 });
    expect(startup.claimNext({ workerId: 'startup2', leaseMs: 1000 })).toBeNull();
    // Reopen still sees both rows.
    fx.reopen();
    expect(fx.aftercare.listAll()).toHaveLength(2);
  });

  it('supports failure clearing claim fields while preserving pending steps for retry', () => {
    const fx = makeFixture();
    fx.aftercare.enqueue({
      personaId: PERSONA_A,
      eraseEpoch: 2,
      stepsPending: 'derived,checkpoint',
    });
    const claim = fx.aftercare.claimNext({ workerId: 'w1' });
    expect(claim?.claimGeneration).toBe(1);
    expect(
      fx.aftercare.fail({
        personaId: PERSONA_A,
        eraseEpoch: 2,
        claimGeneration: 1,
        workerId: 'w1',
        errorCode: 'derived_failed',
      }),
    ).toBe(true);
    const afterFail = fx.aftercare.get(PERSONA_A, 2);
    expect(afterFail).toMatchObject({
      stepsPending: 'derived,checkpoint',
      claimedBy: null,
      claimedAt: null,
      attempts: 1,
      lastErrorCode: 'derived_failed',
    });
    // Claim again after due time; old worker remains fenced.
    fx.clock.value = (afterFail?.nextAttemptAt ?? 0) + 1;
    const second = fx.aftercare.claimNext({ workerId: 'w2' });
    expect(second?.claimGeneration).toBe(2);
    expect(
      fx.aftercare.fail({
        personaId: PERSONA_A,
        eraseEpoch: 2,
        claimGeneration: 1,
        workerId: 'w1',
        errorCode: 'derived_failed',
      }),
    ).toBe(false);
    expect(fx.aftercare.get(PERSONA_A, 2)?.attempts).toBe(1);
  });
});
