/**
 * SH-013 E7.R1-B2 — repository-level key retirement (OD-6=A).
 *
 * The repositories are the transaction boundary for content writes. Any write
 * that stops a content row from holding its key (replace, clear, delete,
 * batch-forget) must retire the ledger row (active -> pending_destroy) in the
 * SAME transaction, and any ledger inconsistency must abort the write closed.
 * These tests prove direct repository callers cannot bypass the protocol.
 */

import { afterEach, describe, expect, it } from 'vitest';
import type {
  ContentEpoch,
  MemoryFragmentId,
  MemoryNodeId,
  PersonaId,
  StateVersion,
} from '@soul-harness/contracts';

import { PersistenceError } from '../src/errors.js';
import { allRows } from '../src/db/rows.js';
import {
  createMemoryKeyLedgerRepository,
  createRepositories,
  migrate,
  openStore,
  withRead,
  withWrite,
  type InsertMemoryNodeInput,
  type MemoryKeyLedgerOptions,
} from '../src/index.js';
import { dbPathIn, makeTempDir, removeTempDir } from './helpers/temp.js';

const PERSONA_A = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC' as PersonaId;
const NODE_A = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AB1' as MemoryNodeId;
const NODE_B = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AB2' as MemoryNodeId;
const FRAG_A = 'frg_01JQ8Z3K5M7P9R2T4V6X8Z0AB1' as MemoryFragmentId;
const FRAG_B = 'frg_01JQ8Z3K5M7P9R2T4V6X8Z0AB2' as MemoryFragmentId;
const FRAG_C = 'frg_01JQ8Z3K5M7P9R2T4V6X8Z0AB3' as MemoryFragmentId;
const KEY_1 = 'subjective:key-00000001';
const KEY_2 = 'subjective:key-00000002';
const KEY_3 = 'subjective:key-00000003';
const KEY_4 = 'subjective:key-00000004';
const T = 1_800_000_000_000;

let fixtures: Array<ReturnType<typeof makeFixture>> = [];

function makeFixture() {
  const dir = makeTempDir('sh-r1b2-retire-');
  const store = openStore({ file: dbPathIn(dir) });
  migrate(store);
  const ledgerOptions: MemoryKeyLedgerOptions = { now: () => T };
  const repos = createRepositories(store, {}, ledgerOptions);
  repos.personas.insert({
    id: PERSONA_A,
    displayName: PERSONA_A,
    state: 'RUNNING',
    createdAt: 10,
    updatedAt: 10,
  });
  const ledger = createMemoryKeyLedgerRepository(store, ledgerOptions);
  return { dir, store, repos, ledger };
}

function fixture() {
  const fx = makeFixture();
  fixtures.push(fx);
  return fx;
}

afterEach(() => {
  for (const fx of fixtures) {
    try {
      fx.store.close();
    } catch {
      // already closed
    }
    removeTempDir(fx.dir);
  }
  fixtures = [];
});

function errorCode(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    return error instanceof PersistenceError ? error.code : `unexpected:${String(error)}`;
  }
  return undefined;
}

function nodeInput(overrides: Partial<InsertMemoryNodeInput> = {}): InsertMemoryNodeInput {
  return {
    id: NODE_A,
    personaId: PERSONA_A,
    sourceEventId: null,
    kind: 'EventMemory',
    payloadEnc: new Uint8Array([1, 2, 3]),
    keyId: null,
    vividness: 0.5,
    accessibility: 0.4,
    stability: 0.6,
    salience: 0.7,
    subjectiveConfidence: 0.8,
    sourceImpression: null,
    sourceGroup: null,
    causalRootId: null,
    emotionJson: null,
    subjectiveTime: null,
    contentEpoch: 1 as ContentEpoch,
    stateVersion: 0 as StateVersion,
    lifecycle: 'ACTIVE',
    createdAt: T,
    updatedAt: T,
    ...overrides,
  };
}

describe('R1-B2 — memoryNodes.updateCas retires the previous key', () => {
  it('replacing the key retires the old pointer in the same transaction', () => {
    const fx = fixture();
    fx.repos.memoryNodes.insert(
      nodeInput({
        keyId: KEY_1,
        keyReservationOwner: stageKey(fx, KEY_1),
      }),
    );
    fx.ledger.stage({ personaId: PERSONA_A, keyPointer: KEY_2, reservationOwner: 'r2' });
    const updated = fx.repos.memoryNodes.updateCas({
      personaId: PERSONA_A,
      id: NODE_A,
      expectedStateVersion: 0 as StateVersion,
      changes: { payloadEnc: new Uint8Array([9]), keyId: KEY_2 },
      keyReservationOwner: 'r2',
      updatedAt: T + 1,
    });
    expect(updated?.updated.keyId).toBe(KEY_2);
    expect(updated?.updated.stateVersion).toBe(1 as StateVersion);
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_1)?.state).toBe('pending_destroy');
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_1)?.ownerKind).toBe('node_payload');
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_1)?.ownerId).toBe(NODE_A);
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_2)?.state).toBe('active');
    // R1-B2.R2: the retired pointer is reported from the same transaction.
    expect(updated?.retiredKeyPointer).toBe(KEY_1);
  });

  it('clearing the key retires it; keeping the same pointer does not', () => {
    const fx = fixture();
    fx.repos.memoryNodes.insert(
      nodeInput({
        keyId: KEY_1,
        keyReservationOwner: stageKey(fx, KEY_1),
      }),
    );

    // Same-pointer payload refresh: no retirement.
    const refreshed = fx.repos.memoryNodes.updateCas({
      personaId: PERSONA_A,
      id: NODE_A,
      expectedStateVersion: 0 as StateVersion,
      changes: { payloadEnc: new Uint8Array([8]) },
      updatedAt: T + 1,
    });
    expect(refreshed?.updated.keyId).toBe(KEY_1);
    expect(refreshed?.retiredKeyPointer).toBeNull();
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_1)?.state).toBe('active');

    // Clear: retirement in the same transaction.
    const cleared = fx.repos.memoryNodes.updateCas({
      personaId: PERSONA_A,
      id: NODE_A,
      expectedStateVersion: 1 as StateVersion,
      changes: { payloadEnc: null, keyId: null },
      updatedAt: T + 2,
    });
    expect(cleared?.updated.keyId).toBeNull();
    expect(cleared?.retiredKeyPointer).toBe(KEY_1);
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_1)?.state).toBe('pending_destroy');
  });

  it('metadata-only CAS leaves the ledger untouched', () => {
    const fx = fixture();
    fx.repos.memoryNodes.insert(
      nodeInput({
        keyId: KEY_1,
        keyReservationOwner: stageKey(fx, KEY_1),
      }),
    );
    fx.repos.memoryNodes.updateCas({
      personaId: PERSONA_A,
      id: NODE_A,
      expectedStateVersion: 0 as StateVersion,
      changes: { vividness: 0.9 },
      updatedAt: T + 1,
    });
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_1)?.state).toBe('active');
  });

  it('a missing ledger row aborts the CAS: content and state_version roll back', () => {
    const fx = fixture();
    fx.repos.memoryNodes.insert(
      nodeInput({
        keyId: KEY_1,
        keyReservationOwner: stageKey(fx, KEY_1),
      }),
    );
    fx.ledger.stage({ personaId: PERSONA_A, keyPointer: KEY_2, reservationOwner: 'r2' });
    withWrite(fx.store, (tx) => {
      tx.prepare('DELETE FROM memory_key_ledger WHERE persona_id = ? AND key_pointer = ?').run(
        PERSONA_A,
        KEY_1,
      );
    });
    expect(
      errorCode(() =>
        fx.repos.memoryNodes.updateCas({
          personaId: PERSONA_A,
          id: NODE_A,
          expectedStateVersion: 0 as StateVersion,
          changes: { payloadEnc: new Uint8Array([9]), keyId: KEY_2 },
          keyReservationOwner: 'r2',
          updatedAt: T + 1,
        }),
      ),
    ).toBe('key_ledger_transition_rejected');
    const row = fx.repos.memoryNodes.getById(PERSONA_A, NODE_A);
    expect(row?.keyId).toBe(KEY_1);
    expect(row?.stateVersion).toBe(0 as StateVersion);
    // The new key's activation rolled back with the transaction: still staged.
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_2)?.state).toBe('staged');
  });

  it('a wrong-owner ledger row aborts the CAS (fail-closed, no partial state)', () => {
    const fx = fixture();
    fx.repos.memoryNodes.insert(
      nodeInput({
        id: NODE_B,
        keyId: KEY_1,
        keyReservationOwner: stageKey(fx, KEY_1),
      }),
    );
    withWrite(fx.store, (tx) => {
      tx.prepare(
        'UPDATE memory_key_ledger SET owner_id = ? WHERE persona_id = ? AND key_pointer = ?',
      ).run(NODE_A, PERSONA_A, KEY_1);
    });
    expect(
      errorCode(() =>
        fx.repos.memoryNodes.updateCas({
          personaId: PERSONA_A,
          id: NODE_B,
          expectedStateVersion: 0 as StateVersion,
          changes: { payloadEnc: null, keyId: null },
          updatedAt: T + 1,
        }),
      ),
    ).toBe('key_ledger_transition_rejected');
    expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_B)?.keyId).toBe(KEY_1);
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_1)?.ownerId).toBe(NODE_A);
  });

  it('a CAS miss (stale expectedStateVersion) performs no retirement', () => {
    const fx = fixture();
    fx.repos.memoryNodes.insert(
      nodeInput({
        keyId: KEY_1,
        keyReservationOwner: stageKey(fx, KEY_1),
      }),
    );
    const missed = fx.repos.memoryNodes.updateCas({
      personaId: PERSONA_A,
      id: NODE_A,
      expectedStateVersion: 5 as StateVersion,
      changes: { payloadEnc: null, keyId: null },
      updatedAt: T + 1,
    });
    expect(missed).toBeNull();
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_1)?.state).toBe('active');
  });
});

describe('R1-B2 — memoryNodes.deleteById retires the payload key', () => {
  it('deleting a keyed node retires its key; FK rejection (fragments) keeps everything', () => {
    const fx = fixture();
    fx.repos.memoryNodes.insert(
      nodeInput({
        keyId: KEY_1,
        keyReservationOwner: stageKey(fx, KEY_1),
      }),
    );
    expect(fx.repos.memoryNodes.deleteById(PERSONA_A, NODE_A)).toEqual({
      deleted: true,
      retiredKeyPointer: KEY_1,
    });
    expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_A)).toBeNull();
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_1)?.state).toBe('pending_destroy');

    // FK rejection path: fragments referencing the node block the delete
    // before any ledger transition happens.
    const fx2 = fixture();
    fx2.repos.memoryNodes.insert(
      nodeInput({ keyId: KEY_2, keyReservationOwner: stageKey(fx2, KEY_2) }),
    );
    fx2.repos.memoryFragments.insert({
      id: FRAG_A,
      personaId: PERSONA_A,
      nodeId: NODE_A,
      ordinal: 0,
      contentEnc: new Uint8Array([1]),
      keyId: KEY_3,
      keyReservationOwner: stageKey(fx2, KEY_3),
    });
    expect(errorCode(() => fx2.repos.memoryNodes.deleteById(PERSONA_A, NODE_A))).toBe(
      'foreign_key_violation',
    );
    expect(fx2.repos.memoryNodes.getById(PERSONA_A, NODE_A)?.keyId).toBe(KEY_2);
    expect(fx2.ledger.getByPointer(PERSONA_A, KEY_2)?.state).toBe('active');
    expect(fx2.ledger.getByPointer(PERSONA_A, KEY_3)?.state).toBe('active');
  });
});

describe('R1-B2 — memoryFragments retirement and atomic batch forget', () => {
  it('deleteById retires the fragment key in the same transaction', () => {
    const fx = fixture();
    fx.repos.memoryNodes.insert(nodeInput());
    fx.repos.memoryFragments.insert({
      id: FRAG_A,
      personaId: PERSONA_A,
      nodeId: NODE_A,
      ordinal: 0,
      contentEnc: new Uint8Array([1]),
      keyId: KEY_1,
      keyReservationOwner: stageKey(fx, KEY_1),
    });
    expect(fx.repos.memoryFragments.deleteById(PERSONA_A, FRAG_A)).toBe(true);
    expect(fx.repos.memoryFragments.getById(PERSONA_A, FRAG_A)).toBeNull();
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_1)?.state).toBe('pending_destroy');
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_1)?.ownerKind).toBe('fragment');
  });

  it('forgetByNodeId deletes every fragment and retires every key atomically', () => {
    const fx = fixture();
    fx.repos.memoryNodes.insert(
      nodeInput({ keyId: KEY_4, keyReservationOwner: stageKey(fx, KEY_4) }),
    );
    fx.repos.memoryFragments.insert({
      id: FRAG_A,
      personaId: PERSONA_A,
      nodeId: NODE_A,
      ordinal: 0,
      contentEnc: new Uint8Array([1]),
      keyId: KEY_1,
      keyReservationOwner: stageKey(fx, KEY_1),
    });
    fx.repos.memoryFragments.insert({
      id: FRAG_B,
      personaId: PERSONA_A,
      nodeId: NODE_A,
      ordinal: 1,
      contentEnc: new Uint8Array([2]),
      keyId: KEY_2,
      keyReservationOwner: stageKey(fx, KEY_2),
    });
    fx.repos.memoryFragments.insert({
      id: FRAG_C,
      personaId: PERSONA_A,
      nodeId: NODE_A,
      ordinal: 2,
    });
    const result = fx.repos.memoryFragments.forgetByNodeId(PERSONA_A, NODE_A);
    expect(result.deletedFragments).toBe(3);
    expect([...result.retiredKeyPointers].sort()).toEqual([KEY_1, KEY_2].sort());
    expect(fx.repos.memoryFragments.getById(PERSONA_A, FRAG_A)).toBeNull();
    expect(fx.repos.memoryFragments.getById(PERSONA_A, FRAG_B)).toBeNull();
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_1)?.state).toBe('pending_destroy');
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_2)?.state).toBe('pending_destroy');
    // The node payload key is untouched.
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_4)?.state).toBe('active');
  });

  it('one missing ledger row rolls the entire batch back: no partial deletion, no partial retirement', () => {
    const fx = fixture();
    fx.repos.memoryNodes.insert(nodeInput());
    fx.repos.memoryFragments.insert({
      id: FRAG_A,
      personaId: PERSONA_A,
      nodeId: NODE_A,
      ordinal: 0,
      contentEnc: new Uint8Array([1]),
      keyId: KEY_1,
      keyReservationOwner: stageKey(fx, KEY_1),
    });
    fx.repos.memoryFragments.insert({
      id: FRAG_B,
      personaId: PERSONA_A,
      nodeId: NODE_A,
      ordinal: 1,
      contentEnc: new Uint8Array([2]),
      keyId: KEY_2,
      keyReservationOwner: stageKey(fx, KEY_2),
    });
    withWrite(fx.store, (tx) => {
      tx.prepare('DELETE FROM memory_key_ledger WHERE persona_id = ? AND key_pointer = ?').run(
        PERSONA_A,
        KEY_2,
      );
    });
    expect(errorCode(() => fx.repos.memoryFragments.forgetByNodeId(PERSONA_A, NODE_A))).toBe(
      'key_ledger_transition_rejected',
    );
    expect(fx.repos.memoryFragments.getById(PERSONA_A, FRAG_A)).not.toBeNull();
    expect(fx.repos.memoryFragments.getById(PERSONA_A, FRAG_B)).not.toBeNull();
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_1)?.state).toBe('active');
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_2)).toBeNull();
  });
});

describe('R1-B2.R1 fix A — CAS miss never activates a key without a content row', () => {
  function assertNoActiveOrphan(fx: ReturnType<typeof makeFixture>, nodeKey: string): void {
    // The only active ledger row must be the one the surviving content row
    // still references.
    const rows = allLedgerRows(fx);
    const active = rows.filter((row) => row.state === 'active');
    expect(active.map((row) => row.key_pointer)).toEqual([nodeKey]);
    const contentRow = fx.repos.memoryNodes.getById(PERSONA_A, NODE_A);
    expect(contentRow?.keyId).toBe(nodeKey);
  }

  it('A1: a stale expectedStateVersion returns null and leaves the new key staged', () => {
    const fx = fixture();
    fx.repos.memoryNodes.insert(
      nodeInput({ keyId: KEY_1, keyReservationOwner: stageKey(fx, KEY_1) }),
    );
    fx.ledger.stage({ personaId: PERSONA_A, keyPointer: KEY_2, reservationOwner: 'r2' });

    const missed = fx.repos.memoryNodes.updateCas({
      personaId: PERSONA_A,
      id: NODE_A,
      expectedStateVersion: 3 as StateVersion,
      changes: { payloadEnc: new Uint8Array([9]), keyId: KEY_2 },
      keyReservationOwner: 'r2',
      updatedAt: T + 1,
    });

    expect(missed).toBeNull();
    const row = fx.repos.memoryNodes.getById(PERSONA_A, NODE_A);
    expect(row?.keyId).toBe(KEY_1);
    expect(row?.stateVersion).toBe(0 as StateVersion);
    expect(row?.payloadEnc).toEqual(new Uint8Array([1, 2, 3]));
    // Old key still active and owned by the surviving row.
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_1)?.state).toBe('active');
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_1)?.ownerId).toBe(NODE_A);
    // The new key was never activated: still exactly as staged.
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_2)?.state).toBe('staged');
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_2)?.ownerId).toBeNull();
    assertNoActiveOrphan(fx, KEY_1);
  });

  it('A2: a stale expectedContentEpoch returns null and leaves the new key staged', () => {
    const fx = fixture();
    fx.repos.memoryNodes.insert(
      nodeInput({ keyId: KEY_1, keyReservationOwner: stageKey(fx, KEY_1) }),
    );
    fx.ledger.stage({ personaId: PERSONA_A, keyPointer: KEY_2, reservationOwner: 'r2' });

    const missed = fx.repos.memoryNodes.updateCas({
      personaId: PERSONA_A,
      id: NODE_A,
      expectedStateVersion: 0 as StateVersion,
      expectedContentEpoch: 5 as ContentEpoch,
      changes: { payloadEnc: new Uint8Array([9]), keyId: KEY_2, contentEpoch: 6 as ContentEpoch },
      keyReservationOwner: 'r2',
      updatedAt: T + 1,
    });

    expect(missed).toBeNull();
    const row = fx.repos.memoryNodes.getById(PERSONA_A, NODE_A);
    expect(row?.keyId).toBe(KEY_1);
    expect(row?.contentEpoch).toBe(1 as ContentEpoch);
    expect(row?.stateVersion).toBe(0 as StateVersion);
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_1)?.state).toBe('active');
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_2)?.state).toBe('staged');
    assertNoActiveOrphan(fx, KEY_1);
  });

  it('A3: a matching CAS activates the new key, updates the row, and retires the old key coherently', () => {
    const fx = fixture();
    fx.repos.memoryNodes.insert(
      nodeInput({ keyId: KEY_1, keyReservationOwner: stageKey(fx, KEY_1) }),
    );
    fx.ledger.stage({ personaId: PERSONA_A, keyPointer: KEY_2, reservationOwner: 'r2' });

    const updated = fx.repos.memoryNodes.updateCas({
      personaId: PERSONA_A,
      id: NODE_A,
      expectedStateVersion: 0 as StateVersion,
      changes: { payloadEnc: new Uint8Array([9]), keyId: KEY_2 },
      keyReservationOwner: 'r2',
      updatedAt: T + 1,
    });

    expect(updated?.updated.keyId).toBe(KEY_2);
    expect(updated?.updated.stateVersion).toBe(1 as StateVersion);
    expect(updated?.retiredKeyPointer).toBe(KEY_1);
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_1)?.state).toBe('pending_destroy');
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_1)?.ownerId).toBe(NODE_A);
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_2)?.state).toBe('active');
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_2)?.ownerKind).toBe('node_payload');
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_2)?.ownerId).toBe(NODE_A);
    // Exactly one active ledger row, and the content row references it.
    const rows = allLedgerRows(fx);
    expect(rows.filter((row) => row.state === 'active').map((row) => row.key_pointer)).toEqual([
      KEY_2,
    ]);
  });

  it('a CAS miss after a concurrent writer committed on another connection leaves no active orphan', () => {
    // Real concurrency: two independent connections on the same SQLite file.
    // Connection B commits a replacement first; connection A then replays its
    // (now stale) CAS — the pre-check inside A's write lock must see B's
    // committed state and abort before activating A's staged key.
    const fx = fixture();
    fx.repos.memoryNodes.insert(
      nodeInput({ keyId: KEY_1, keyReservationOwner: stageKey(fx, KEY_1) }),
    );
    const storeB = openStore({ file: dbPathIn(fx.dir) });
    try {
      const reposB = createRepositories(storeB, {}, { now: () => T });
      reposB.memoryKeyLedger.stage({
        personaId: PERSONA_A,
        keyPointer: KEY_2,
        reservationOwner: 'conn-b',
      });
      const replaced = reposB.memoryNodes.updateCas({
        personaId: PERSONA_A,
        id: NODE_A,
        expectedStateVersion: 0 as StateVersion,
        changes: { payloadEnc: new Uint8Array([7]), keyId: KEY_2 },
        keyReservationOwner: 'conn-b',
        updatedAt: T + 1,
      });
      expect(replaced?.updated.keyId).toBe(KEY_2);

      // Connection A stages its own key and replays the stale CAS.
      fx.ledger.stage({ personaId: PERSONA_A, keyPointer: KEY_3, reservationOwner: 'conn-a' });
      const missed = fx.repos.memoryNodes.updateCas({
        personaId: PERSONA_A,
        id: NODE_A,
        expectedStateVersion: 0 as StateVersion,
        changes: { payloadEnc: new Uint8Array([8]), keyId: KEY_3 },
        keyReservationOwner: 'conn-a',
        updatedAt: T + 2,
      });
      expect(missed).toBeNull();
      // B's committed replacement is intact; A's key was never activated.
      expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_A)?.keyId).toBe(KEY_2);
      expect(fx.ledger.getByPointer(PERSONA_A, KEY_2)?.state).toBe('active');
      expect(fx.ledger.getByPointer(PERSONA_A, KEY_1)?.state).toBe('pending_destroy');
      expect(fx.ledger.getByPointer(PERSONA_A, KEY_3)?.state).toBe('staged');
      const rows = allLedgerRows(fx);
      expect(rows.filter((row) => row.state === 'active').map((row) => row.key_pointer)).toEqual([
        KEY_2,
      ]);
    } finally {
      storeB.close();
    }
  });
});

describe('R1-B2.R1 fix B — deleteById reports the key identity it actually retired', () => {
  it('a keyless delete returns a null retired pointer; a missing node reports deleted=false', () => {
    const fx = fixture();
    fx.repos.memoryNodes.insert(nodeInput());
    expect(fx.repos.memoryNodes.deleteById(PERSONA_A, NODE_A)).toEqual({
      deleted: true,
      retiredKeyPointer: null,
    });
    expect(fx.repos.memoryNodes.deleteById(PERSONA_A, NODE_A)).toEqual({
      deleted: false,
      retiredKeyPointer: null,
    });
  });
});

function allLedgerRows(fx: ReturnType<typeof makeFixture>): Array<{
  key_pointer: string;
  state: string;
}> {
  return withRead(fx.store, (tx) =>
    allRows<{ key_pointer: string; state: string }>(
      tx.prepare('SELECT key_pointer, state FROM memory_key_ledger ORDER BY key_pointer'),
    ),
  );
}

/** Stages the pointer and returns the reservation owner for the repo to activate. */
function stageKey(fx: ReturnType<typeof makeFixture>, keyPointer: string): string {
  const owner = `fixture:${keyPointer}`;
  fx.ledger.stage({ personaId: PERSONA_A, keyPointer, reservationOwner: owner });
  return owner;
}
