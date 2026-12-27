/**
 * SH-013 E7.R1-C.2/C.3 — exact claim primitives.
 *
 * Proves that the target-filtered key ledger claim and the exact aftercare
 * claim share the B1 eligibility predicate, lease/backoff checks and generation
 * CAS with the global queue claims.
 */

import { afterEach, describe, expect, it } from 'vitest';
import type { PersonaId } from '@soul-harness/contracts';

import { PersistenceError } from '../src/errors.js';
import {
  activateStagedKeyInTx,
  createMemoryForgetAftercareRepository,
  createMemoryKeyLedgerRepository,
  createRepositories,
  migrate,
  openStore,
  withWrite,
  type MemoryForgetAftercareRepository,
  type MemoryKeyLedgerRepository,
  type Store,
} from '../src/index.js';
import type { ClaimDestroyInput } from '../src/index.js';
import { dbPathIn, makeTempDir, removeTempDir } from './helpers/temp.js';

const PERSONA_A = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC' as PersonaId;
const PERSONA_B = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABD' as PersonaId;
const KEY_A = 'subjective:key-00000001';
const KEY_B = 'subjective:key-00000001';
const CLOCK = 1_731_700_000_000;

interface Fixture {
  readonly dir: string;
  readonly store: Store;
  readonly ledger: MemoryKeyLedgerRepository;
  readonly aftercare: MemoryForgetAftercareRepository;
  readonly clock: { value: number };
  readonly close: () => void;
}

const fixtures: Fixture[] = [];

afterEach(() => {
  while (fixtures.length > 0) {
    fixtures.pop()?.close();
  }
});

function fixture(): Fixture {
  const dir = makeTempDir('r1c-exact-');
  const store = openStore({ file: dbPathIn(dir) });
  migrate(store);
  const repos = createRepositories(store);
  for (const id of [PERSONA_A, PERSONA_B]) {
    repos.personas.insert({
      id,
      displayName: id,
      state: 'RUNNING',
      createdAt: CLOCK,
      updatedAt: CLOCK,
    });
  }
  const clock = { value: CLOCK };
  const ledger = createMemoryKeyLedgerRepository(store, { now: () => clock.value });
  const aftercare = createMemoryForgetAftercareRepository(store, { now: () => clock.value });
  const fx: Fixture = {
    dir,
    store,
    ledger,
    aftercare,
    clock,
    close: () => {
      try {
        store.close();
      } catch {
        // already closed
      }
      removeTempDir(dir);
    },
  };
  fixtures.push(fx);
  return fx;
}

function retireKey(fx: Fixture, personaId: PersonaId, keyPointer: string): void {
  fx.ledger.stage({
    personaId,
    keyPointer,
    reservationOwner: 'owner',
    leaseMs: 60_000,
  });
  withWrite(fx.store, (tx) => {
    activateStagedKeyInTx(
      tx,
      {
        personaId,
        keyPointer,
        reservationOwner: 'owner',
        ownerKind: 'node_payload',
        ownerId: `owner-${keyPointer}`,
      },
      { now: () => fx.clock.value },
    );
  });
  expect(fx.ledger.markPendingDestroy({ personaId, keyPointer })).toBe(true);
}

function persistenceCode(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(PersistenceError);
    return (error as PersistenceError).code;
  }
  throw new Error('expected PersistenceError');
}

describe('R1-C exact claim primitives', () => {
  it('claimDestroy target filter narrows selection without changing the predicate', () => {
    const fx = fixture();
    // 25 older pending rows for persona B; a global claim only sees 20 of them.
    for (let index = 1; index <= 25; index += 1) {
      retireKey(fx, PERSONA_B, `subjective:backlog-${String(index).padStart(4, '0')}`);
    }
    retireKey(fx, PERSONA_A, KEY_A);

    const claimed = fx.ledger.claimDestroy({
      workerId: 'w-target',
      leaseMs: 1000,
      personaId: PERSONA_A,
      keyPointer: KEY_A,
    });

    expect(claimed).toMatchObject({
      personaId: PERSONA_A,
      keyPointer: KEY_A,
      state: 'destroying',
      claimedBy: 'w-target',
      claimGeneration: 1,
    });
    expect(fx.ledger.countByState()).toMatchObject({
      pending_destroy: 25,
      destroying: 1,
    });
    // A valid lease blocks a second target claim until expiry.
    expect(
      fx.ledger.claimDestroy({
        workerId: 'w-other',
        leaseMs: 1000,
        personaId: PERSONA_A,
        keyPointer: KEY_A,
      }),
    ).toBeNull();
    fx.clock.value = CLOCK + 1001;
    const takenOver = fx.ledger.claimDestroy({
      workerId: 'w-other',
      leaseMs: 1000,
      personaId: PERSONA_A,
      keyPointer: KEY_A,
    });
    expect(takenOver).toMatchObject({
      claimedBy: 'w-other',
      claimGeneration: 2,
    });
    // The old generation is fenced from completion and failure writes.
    expect(
      fx.ledger.completeDestroying({
        personaId: PERSONA_A,
        keyPointer: KEY_A,
        claimGeneration: 1,
        workerId: 'w-target',
      }),
    ).toBe(false);
    expect(
      fx.ledger.failDestroying({
        personaId: PERSONA_A,
        keyPointer: KEY_A,
        claimGeneration: 1,
        workerId: 'w-target',
        errorCode: 'old_failure',
      }),
    ).toBe(false);
  });

  it('claimDestroy target filter requires personaId and keyPointer together', () => {
    const fx = fixture();
    expect(
      persistenceCode(() => fx.ledger.claimDestroy({ workerId: 'w', personaId: PERSONA_A })),
    ).toBe('invalid_argument');
    expect(
      persistenceCode(() => fx.ledger.claimDestroy({ workerId: 'w', keyPointer: KEY_A })),
    ).toBe('invalid_argument');
  });

  it('claimExact shares lease, backoff, generation CAS and reset semantics with claimNext', () => {
    const fx = fixture();
    fx.aftercare.enqueue({ personaId: PERSONA_A, eraseEpoch: 2, stepsPending: 'checkpoint' });

    const first = fx.aftercare.claimExact({
      workerId: 'w1',
      leaseMs: 1000,
      personaId: PERSONA_A,
      eraseEpoch: 2,
    });
    expect(first).toMatchObject({
      claimedBy: 'w1',
      claimedAt: CLOCK,
      claimGeneration: 1,
      attempts: 0,
      nextAttemptAt: null,
    });
    // A valid lease blocks both the exact and the global claim.
    expect(
      fx.aftercare.claimExact({
        workerId: 'w2',
        leaseMs: 1000,
        personaId: PERSONA_A,
        eraseEpoch: 2,
      }),
    ).toBeNull();
    expect(fx.aftercare.claimNext({ workerId: 'w2', leaseMs: 1000 })).toBeNull();

    // Fail-release records attempts and a durable backoff that exact claim respects.
    expect(
      fx.aftercare.fail({
        personaId: PERSONA_A,
        eraseEpoch: 2,
        claimGeneration: 1,
        workerId: 'w1',
        errorCode: 'wal_checkpoint_busy',
      }),
    ).toBe(true);
    const failedRow = fx.aftercare.get(PERSONA_A, 2);
    expect(failedRow).toMatchObject({
      attempts: 1,
      lastErrorCode: 'wal_checkpoint_busy',
      claimedBy: null,
      claimGeneration: 1,
    });
    const nextAttemptAt = failedRow?.nextAttemptAt ?? 0;
    expect(nextAttemptAt).toBeGreaterThan(CLOCK);
    expect(
      fx.aftercare.claimExact({
        workerId: 'w2',
        leaseMs: 1000,
        personaId: PERSONA_A,
        eraseEpoch: 2,
      }),
    ).toBeNull();

    // At due time exact claim succeeds, clears next_attempt_at and bumps generation.
    fx.clock.value = nextAttemptAt;
    const retried = fx.aftercare.claimExact({
      workerId: 'w2',
      leaseMs: 1000,
      personaId: PERSONA_A,
      eraseEpoch: 2,
    });
    expect(retried).toMatchObject({
      claimedBy: 'w2',
      claimedAt: nextAttemptAt,
      claimGeneration: 2,
      attempts: 1,
      nextAttemptAt: null,
    });

    // Expired lease takeover advances the generation again.
    fx.clock.value = nextAttemptAt + 1001;
    const takenOver = fx.aftercare.claimExact({
      workerId: 'w3',
      leaseMs: 1000,
      personaId: PERSONA_A,
      eraseEpoch: 2,
    });
    expect(takenOver).toMatchObject({ claimedBy: 'w3', claimGeneration: 3 });

    // Other epochs and personas are untouched by the exact claim.
    expect(fx.aftercare.get(PERSONA_A, 3)).toBeNull();
    expect(fx.aftercare.get(PERSONA_B, 2)).toBeNull();
    expect(
      fx.aftercare.claimExact({
        workerId: 'w3',
        leaseMs: 1000,
        personaId: PERSONA_A,
        eraseEpoch: 99,
      }),
    ).toBeNull();
  });

  it('N-02: only claimDestroy advertises exact target filters; orphan reclaim input stays global', () => {
    const fx = fixture();
    // Type-level contract: exact target filters are rejected by claimReclaiming.
    const reclaimInput: Parameters<MemoryKeyLedgerRepository['claimReclaiming']>[0] = {
      workerId: 'w-reclaim',
      leaseMs: 1000,
      // @ts-expect-error orphan reclaim does not support exact target filters
      personaId: PERSONA_A,
    };
    expect(reclaimInput.workerId).toBe('w-reclaim');
    const destroyInput: ClaimDestroyInput = {
      workerId: 'w-destroy',
      leaseMs: 1000,
      personaId: PERSONA_A,
      keyPointer: KEY_A,
    };
    expect(destroyInput.personaId).toBe(PERSONA_A);
    expect(destroyInput.keyPointer).toBe(KEY_A);

    // Runtime B1 orphan reclaim eligibility is unchanged: abandoned rows are
    // reclaimed through acquireOrphanReclaim and expired reclaiming leases are
    // taken over by the global claimReclaiming path.
    fx.ledger.stage({
      personaId: PERSONA_A,
      keyPointer: KEY_A,
      reservationOwner: 'owner',
    });
    fx.ledger.abandon({
      personaId: PERSONA_A,
      keyPointer: KEY_A,
      reservationOwner: 'owner',
    });
    const claimed = fx.ledger.acquireOrphanReclaim({
      personaId: PERSONA_A,
      keyPointer: KEY_A,
      workerId: 'w-orphan-1',
      leaseMs: 1000,
    });
    expect(claimed).toMatchObject({
      state: 'reclaiming',
      destructionOrigin: 'orphan',
      claimedBy: 'w-orphan-1',
      claimGeneration: 1,
    });
    expect(fx.ledger.claimReclaiming({ workerId: 'w-orphan-2', leaseMs: 1000 })).toBeNull();
    fx.clock.value = CLOCK + 1001;
    expect(fx.ledger.claimReclaiming({ workerId: 'w-orphan-2', leaseMs: 1000 })).toMatchObject({
      personaId: PERSONA_A,
      keyPointer: KEY_A,
      state: 'reclaiming',
      claimedBy: 'w-orphan-2',
      claimGeneration: 2,
    });
  });

  it('claimExact rejects invalid input and never claims a row with an unrelated pointer', () => {
    const fx = fixture();
    retireKey(fx, PERSONA_A, KEY_A);
    retireKey(fx, PERSONA_B, KEY_B);
    expect(
      persistenceCode(() =>
        fx.aftercare.claimExact({
          workerId: 'w',
          personaId: PERSONA_A,
          eraseEpoch: 0,
        }),
      ),
    ).toBe('invalid_argument');
    fx.aftercare.enqueue({ personaId: PERSONA_A, eraseEpoch: 2, stepsPending: 'checkpoint' });
    fx.aftercare.enqueue({ personaId: PERSONA_B, eraseEpoch: 2, stepsPending: 'checkpoint' });
    const exactA = fx.aftercare.claimExact({
      workerId: 'w-a',
      leaseMs: 1000,
      personaId: PERSONA_A,
      eraseEpoch: 2,
    });
    expect(exactA?.personaId).toBe(PERSONA_A);
    expect(fx.aftercare.get(PERSONA_B, 2)).toMatchObject({
      claimedBy: null,
      claimGeneration: 0,
    });
  });
});
