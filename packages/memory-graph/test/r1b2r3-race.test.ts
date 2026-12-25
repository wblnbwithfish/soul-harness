/**
 * SH-013 E7.R1-B2.R2.R3 — deterministic race coverage for the content
 * replacement invalidation target.
 *
 * These tests prove the exact window R1/R2 fixed: the Service's own pre-read
 * snapshot holds the old key pointer A, another connection then commits a
 * replacement A -> B, and the Service call still succeeds (valid CAS) and
 * retires B. The Provider invalidation MUST target B (the identity the CAS
 * transaction actually retired), never the stale pre-read A.
 *
 * Deterministic interleaving (no sleeps, no timers, no retries): the test
 * supplies a KeyProvider whose `resolveKey` is the seam. Inside updateNode /
 * replaceNodeContent the program order is
 *   pre-read row -> stage new pointer -> encryptPayload -> resolveKey(new) -> updateCas
 * so a hook on `resolveKey(newPointer)` runs strictly AFTER the Service's own
 * pre-read and strictly BEFORE the repository `updateCas`. The hook
 * synchronously commits the concurrent A -> B replacement on an independent
 * SQLite connection, then returns and lets the Service proceed.
 */

import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ContentEpoch, StateVersion } from '@soul-harness/contracts';

import { createRepositories, openStore } from '@soul-harness/persistence';

import { createMemoryGraphService } from '../src/index.js';
import type { MemoryGraphService, MemoryKeyProvider } from '../src/index.js';
import {
  CLOCK,
  KEY_1,
  KEY_2,
  KEY_3,
  NODE_1,
  PERSONA_A,
  baseNodeInput,
  createFixture,
} from './helpers/fixture.js';
import type { Fixture } from './helpers/fixture.js';

let fx: Fixture;

beforeEach(() => {
  fx = createFixture();
});

afterEach(() => {
  fx.close();
});

interface HookState {
  fired: boolean;
  /** Observed when the hook fired (after Service pre-read, before its CAS). */
  rowKeyAtHook: string | null;
  ledgerAStateAtHook: string | null;
  /** Observed after the concurrent A -> B replacement committed. */
  rowKeyAfterConcurrent: string | null;
  ledgerAStateAfterConcurrent: string | null;
  ledgerBStateAfterConcurrent: string | null;
}

interface RacingService {
  readonly service: MemoryGraphService;
  readonly invalidated: string[];
  readonly hook: HookState;
}

function ledgerStateOf(keyPointer: string): string | null {
  return fx.repos.memoryKeyLedger.getByPointer(PERSONA_A as never, keyPointer)?.state ?? null;
}

function keyResolvable(keyPointer: string): boolean {
  try {
    const key = fx.keyProvider.resolveKey({
      personaId: PERSONA_A as never,
      domain: 'subjective',
      keyPointer,
    });
    key.fill(0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Builds a service whose Provider `resolveKey` fires `raceOnResolve` once when
 * `newPointer` is resolved (after the Service pre-read, before its updateCas).
 */
function createRacingService(newPointer: string, raceOnResolve: () => void): RacingService {
  const invalidated: string[] = [];
  const hook: HookState = {
    fired: false,
    rowKeyAtHook: null,
    ledgerAStateAtHook: null,
    rowKeyAfterConcurrent: null,
    ledgerAStateAfterConcurrent: null,
    ledgerBStateAfterConcurrent: null,
  };
  const spyingProvider: MemoryKeyProvider = {
    ...fx.keyProvider,
    resolveKey(input) {
      if (!hook.fired && input.keyPointer === newPointer) {
        hook.fired = true;
        // At this point the Service's own pre-read already returned A and its
        // CAS has not run: row + ledger still reference KEY_1.
        hook.rowKeyAtHook = fx.repos.memoryNodes.getById(PERSONA_A, NODE_1)?.keyId ?? null;
        hook.ledgerAStateAtHook = ledgerStateOf(KEY_1);

        raceOnResolve();

        hook.rowKeyAfterConcurrent = fx.repos.memoryNodes.getById(PERSONA_A, NODE_1)?.keyId ?? null;
        hook.ledgerAStateAfterConcurrent = ledgerStateOf(KEY_1);
        hook.ledgerBStateAfterConcurrent = ledgerStateOf(KEY_2);
      }
      return fx.keyProvider.resolveKey(input);
    },
    invalidate(input) {
      invalidated.push(input.keyPointer);
      return fx.keyProvider.invalidate(input);
    },
  };
  const service = createMemoryGraphService({
    store: fx.store,
    keyProvider: spyingProvider,
    now: () => CLOCK,
  });
  return { service, invalidated, hook };
}

/** Runs the concurrent A -> B replacement on an independent SQLite connection. */
function concurrentReplaceToB(): void {
  const storeB = openStore({ file: join(fx.dir, 'soul.db') });
  try {
    const reposB = createRepositories(storeB, {}, { now: () => CLOCK });
    reposB.memoryKeyLedger.stage({
      personaId: PERSONA_A,
      keyPointer: KEY_2,
      reservationOwner: 'conn-b',
    });
    const replaced = reposB.memoryNodes.updateCas({
      personaId: PERSONA_A,
      id: NODE_1,
      expectedStateVersion: 0 as StateVersion,
      changes: { payloadEnc: new Uint8Array([9, 9]), keyId: KEY_2 },
      keyReservationOwner: 'conn-b',
      updatedAt: CLOCK + 1,
    });
    expect(replaced?.updated.keyId).toBe(KEY_2);
    expect(replaced?.retiredKeyPointer).toBe(KEY_1);
  } finally {
    storeB.close();
  }
}

function seedNodeKeyedA(): void {
  fx.service.createNode(
    baseNodeInput({ id: NODE_1, payload: { text: 'initial body', keyPointer: KEY_1 } }),
  );
  expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_1)?.keyId).toBe(KEY_1);
  expect(ledgerStateOf(KEY_1)).toBe('active');
}

describe('R1-B2.R2.R3 — deterministic Service-internal race: updateNode', () => {
  it('pre-read A -> concurrent replacement A->B -> service CAS succeeds -> invalidates only B', () => {
    seedNodeKeyedA();
    const racing = createRacingService(KEY_3, concurrentReplaceToB);

    const updated = racing.service.updateNode({
      personaId: PERSONA_A,
      id: NODE_1,
      // Valid, latest CAS conditions: the concurrent replacement bumped the
      // row to stateVersion 1; contentEpoch stays 1 (OD-13).
      expectedStateVersion: 1 as StateVersion,
      changes: { payload: { text: 'service update', keyPointer: KEY_3 } },
    });

    // The hook really interleaved between the Service pre-read and its CAS.
    expect(racing.hook.fired).toBe(true);
    expect(racing.hook.rowKeyAtHook).toBe(KEY_1);
    expect(racing.hook.ledgerAStateAtHook).toBe('active');
    expect(racing.hook.rowKeyAfterConcurrent).toBe(KEY_2);
    expect(racing.hook.ledgerAStateAfterConcurrent).toBe('pending_destroy');
    expect(racing.hook.ledgerBStateAfterConcurrent).toBe('active');

    expect(updated?.stateVersion).toBe(2 as StateVersion);
    expect(updated?.contentEpoch).toBe(1 as ContentEpoch);
    expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_1)?.keyId).toBe(KEY_3);

    // The retired identity is B (KEY_2) — invalidate must target exactly it.
    expect(racing.invalidated).toEqual([KEY_2]);
    expect(racing.invalidated).not.toContain(KEY_1);
    expect(racing.invalidated).not.toContain(KEY_3);
    expect(ledgerStateOf(KEY_1)).toBe('pending_destroy');
    expect(ledgerStateOf(KEY_2)).toBe('pending_destroy');
    expect(ledgerStateOf(KEY_3)).toBe('active');
    expect(keyResolvable(KEY_2)).toBe(false);
    expect(keyResolvable(KEY_3)).toBe(true);
    expect(fx.service.getNode(PERSONA_A, NODE_1)?.payload?.take()).toBe('service update');
  });
});

describe('R1-B2.R2.R3 — deterministic Service-internal race: replaceNodeContent', () => {
  it('pre-read A -> concurrent replacement A->B -> replace CAS succeeds -> invalidates only B', () => {
    seedNodeKeyedA();
    const racing = createRacingService(KEY_3, concurrentReplaceToB);

    const replaced = racing.service.replaceNodeContent({
      personaId: PERSONA_A,
      id: NODE_1,
      expectedStateVersion: 1 as StateVersion,
      expectedContentEpoch: 1 as ContentEpoch,
      payload: { text: 'service replace', keyPointer: KEY_3 },
    });

    expect(racing.hook.fired).toBe(true);
    expect(racing.hook.rowKeyAtHook).toBe(KEY_1);
    expect(racing.hook.ledgerAStateAtHook).toBe('active');
    expect(racing.hook.rowKeyAfterConcurrent).toBe(KEY_2);
    expect(racing.hook.ledgerAStateAfterConcurrent).toBe('pending_destroy');
    expect(racing.hook.ledgerBStateAfterConcurrent).toBe('active');

    // OD-4/OD-13: content replacement bumps contentEpoch exactly +1.
    expect(replaced?.contentEpoch).toBe(2 as ContentEpoch);
    expect(replaced?.stateVersion).toBe(2 as StateVersion);
    expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_1)?.keyId).toBe(KEY_3);

    expect(racing.invalidated).toEqual([KEY_2]);
    expect(racing.invalidated).not.toContain(KEY_1);
    expect(racing.invalidated).not.toContain(KEY_3);
    expect(ledgerStateOf(KEY_1)).toBe('pending_destroy');
    expect(ledgerStateOf(KEY_2)).toBe('pending_destroy');
    expect(ledgerStateOf(KEY_3)).toBe('active');
    expect(keyResolvable(KEY_2)).toBe(false);
    expect(keyResolvable(KEY_3)).toBe(true);
    expect(fx.service.getNode(PERSONA_A, NODE_1)?.payload?.take()).toBe('service replace');
  });
});
