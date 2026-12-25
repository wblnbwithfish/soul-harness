/**
 * SH-013 E7.R1-B2 — content lifecycle unified transactions (OD-6=A / OD-9=A).
 *
 * Every content mutation must leave the key ledger consistent in the SAME
 * transaction: a replaced/cleared/deleted/forgotten key leaves `active` and
 * becomes `pending_destroy`; any ledger inconsistency (missing row, wrong
 * owner, non-active state) fails the content operation closed instead of
 * being ignored. Provider invalidation after commit is hygiene only.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ContentEpoch, MemoryNodeId, StateVersion } from '@soul-harness/contracts';

import { createRepositories, openStore, withRead, withWrite } from '@soul-harness/persistence';

import { createMemoryGraphService, isMemoryGraphError } from '../src/index.js';
import type { MemoryGraphError, MemoryKeyProvider } from '../src/index.js';
import {
  CLOCK,
  FRAG_1,
  FRAG_2,
  KEY_1,
  KEY_2,
  KEY_3,
  KEY_4,
  KEY_5,
  NODE_1,
  NODE_2,
  NODE_3,
  PERSONA_A,
  PERSONA_B,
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

function errorOf(run: () => unknown): MemoryGraphError {
  try {
    run();
  } catch (error) {
    expect(isMemoryGraphError(error)).toBe(true);
    return error as MemoryGraphError;
  }
  throw new Error('expected the call to throw');
}

function ledgerState(personaId: string, keyPointer: string): string | null {
  return fx.repos.memoryKeyLedger.getByPointer(personaId as never, keyPointer)?.state ?? null;
}

function ledgerOwner(personaId: string, keyPointer: string): string | null {
  const row = fx.repos.memoryKeyLedger.getByPointer(personaId as never, keyPointer);
  return row === null ? null : `${row.ownerKind ?? 'none'}:${row.ownerId ?? 'none'}`;
}

function keyResolvable(personaId: string, keyPointer: string): boolean {
  try {
    const key = fx.keyProvider.resolveKey({
      personaId: personaId as never,
      domain: 'subjective',
      keyPointer,
    });
    key.fill(0);
    return true;
  } catch {
    return false;
  }
}

function createKeyedNode(
  id: MemoryNodeId,
  keyPointer: string,
  text = 'body',
): ReturnType<Fixture['service']['createNode']> {
  return fx.service.createNode(baseNodeInput({ id, payload: { text, keyPointer } }));
}

describe('R1-B2 — replaceNodeContent unified lifecycle (OD-6=A)', () => {
  it('replace succeeds: new key active, old key pending_destroy in the same transaction, old key invalidated after commit', () => {
    createKeyedNode(NODE_1, KEY_1, 'old body');
    expect(ledgerState(PERSONA_A, KEY_1)).toBe('active');
    expect(ledgerOwner(PERSONA_A, KEY_1)).toBe(`node_payload:${NODE_1}`);

    const replaced = fx.service.replaceNodeContent({
      personaId: PERSONA_A,
      id: NODE_1,
      expectedStateVersion: 0 as StateVersion,
      expectedContentEpoch: 1 as ContentEpoch,
      payload: { text: 'new body', keyPointer: KEY_2 },
    });

    expect(replaced?.contentEpoch).toBe(2 as ContentEpoch);
    expect(replaced?.stateVersion).toBe(1 as StateVersion);
    const row = fx.repos.memoryNodes.getById(PERSONA_A, NODE_1);
    expect(row?.keyId).toBe(KEY_2);
    // Ledger: old key left `active` in the same transaction, new key active.
    expect(ledgerState(PERSONA_A, KEY_1)).toBe('pending_destroy');
    expect(ledgerOwner(PERSONA_A, KEY_1)).toBe(`node_payload:${NODE_1}`);
    expect(ledgerState(PERSONA_A, KEY_2)).toBe('active');
    expect(ledgerOwner(PERSONA_A, KEY_2)).toBe(`node_payload:${NODE_1}`);
    // Provider hygiene: old key cannot decrypt anymore, new key still resolves.
    expect(keyResolvable(PERSONA_A, KEY_1)).toBe(false);
    expect(keyResolvable(PERSONA_A, KEY_2)).toBe(true);
    expect(fx.service.getNode(PERSONA_A, NODE_1)?.payload?.take()).toBe('new body');
  });

  it('rejects reusing the row current pointer for replacement (OD-4/OD-9) without touching ledger', () => {
    createKeyedNode(NODE_1, KEY_1, 'old body');
    const error = errorOf(() =>
      fx.service.replaceNodeContent({
        personaId: PERSONA_A,
        id: NODE_1,
        expectedStateVersion: 0 as StateVersion,
        expectedContentEpoch: 1 as ContentEpoch,
        payload: { text: 'new body', keyPointer: KEY_1 },
      }),
    );
    expect(error.code).toBe('memory_invalid_argument');
    const row = fx.repos.memoryNodes.getById(PERSONA_A, NODE_1);
    expect(row?.keyId).toBe(KEY_1);
    expect(row?.stateVersion).toBe(0 as StateVersion);
    expect(ledgerState(PERSONA_A, KEY_1)).toBe('active');
    expect(keyResolvable(PERSONA_A, KEY_1)).toBe(true);
  });

  it('replace with an occupied new pointer fails before any write (fail-closed, no changes)', () => {
    createKeyedNode(NODE_1, KEY_1, 'node one');
    // KEY_2 is owned by another content row.
    createKeyedNode(NODE_2, KEY_2, 'node two');
    const error = errorOf(() =>
      fx.service.replaceNodeContent({
        personaId: PERSONA_A,
        id: NODE_1,
        expectedStateVersion: 0 as StateVersion,
        expectedContentEpoch: 1 as ContentEpoch,
        payload: { text: 'try to steal', keyPointer: KEY_2 },
      }),
    );
    expect(error.code).toBe('memory_key_already_owned');
    const row = fx.repos.memoryNodes.getById(PERSONA_A, NODE_1);
    expect(row?.keyId).toBe(KEY_1);
    expect(row?.stateVersion).toBe(0 as StateVersion);
    expect(ledgerState(PERSONA_A, KEY_1)).toBe('active');
    expect(ledgerState(PERSONA_A, KEY_2)).toBe('active');
    expect(ledgerOwner(PERSONA_A, KEY_2)).toBe(`node_payload:${NODE_2}`);
  });

  it('missing old-key ledger row aborts the replace and rolls the content write back', () => {
    createKeyedNode(NODE_1, KEY_1, 'old body');
    withWrite(fx.store, (tx) => {
      tx.prepare('DELETE FROM memory_key_ledger WHERE persona_id = ? AND key_pointer = ?').run(
        PERSONA_A,
        KEY_1,
      );
    });
    const error = errorOf(() =>
      fx.service.replaceNodeContent({
        personaId: PERSONA_A,
        id: NODE_1,
        expectedStateVersion: 0 as StateVersion,
        expectedContentEpoch: 1 as ContentEpoch,
        payload: { text: 'new body', keyPointer: KEY_2 },
      }),
    );
    expect(error.code).toBe('memory_key_scope_mismatch');
    // Content write rolled back.
    const row = fx.repos.memoryNodes.getById(PERSONA_A, NODE_1);
    expect(row?.keyId).toBe(KEY_1);
    expect(row?.stateVersion).toBe(0 as StateVersion);
    expect(row?.contentEpoch).toBe(1 as ContentEpoch);
    expect(fx.service.getNode(PERSONA_A, NODE_1)?.payload?.take()).toBe('old body');
    // Old key was NOT marked destroyed by the failed path and stays usable.
    expect(keyResolvable(PERSONA_A, KEY_1)).toBe(true);
    // The staged reservation for the new key was released (abandoned row kept,
    // pointer permanently consumed).
    expect(fx.repos.memoryKeyLedger.getByPointer(PERSONA_A as never, KEY_2)?.state).toBe(
      'abandoned',
    );
  });

  it('non-active old-key ledger row aborts the replace (no false destruction)', () => {
    createKeyedNode(NODE_1, KEY_1, 'old body');
    withWrite(fx.store, (tx) => {
      tx.prepare(
        'UPDATE memory_key_ledger SET state = ? WHERE persona_id = ? AND key_pointer = ?',
      ).run('destroyed', PERSONA_A, KEY_1);
    });
    const error = errorOf(() =>
      fx.service.replaceNodeContent({
        personaId: PERSONA_A,
        id: NODE_1,
        expectedStateVersion: 0 as StateVersion,
        expectedContentEpoch: 1 as ContentEpoch,
        payload: { text: 'new body', keyPointer: KEY_2 },
      }),
    );
    expect(error.code).toBe('memory_key_scope_mismatch');
    const row = fx.repos.memoryNodes.getById(PERSONA_A, NODE_1);
    expect(row?.keyId).toBe(KEY_1);
    expect(row?.stateVersion).toBe(0 as StateVersion);
    // The tampered row is unchanged: the failed path did not write pending_destroy.
    expect(ledgerState(PERSONA_A, KEY_1)).toBe('destroyed');
    expect(keyResolvable(PERSONA_A, KEY_1)).toBe(true);
  });

  it('owner mismatch between ledger row and content row aborts the replace', () => {
    createKeyedNode(NODE_1, KEY_1, 'old body');
    createKeyedNode(NODE_2, KEY_3, 'other node');
    withWrite(fx.store, (tx) => {
      tx.prepare(
        'UPDATE memory_key_ledger SET owner_id = ? WHERE persona_id = ? AND key_pointer = ?',
      ).run(NODE_2, PERSONA_A, KEY_1);
    });
    const error = errorOf(() =>
      fx.service.replaceNodeContent({
        personaId: PERSONA_A,
        id: NODE_1,
        expectedStateVersion: 0 as StateVersion,
        expectedContentEpoch: 1 as ContentEpoch,
        payload: { text: 'new body', keyPointer: KEY_2 },
      }),
    );
    expect(error.code).toBe('memory_key_scope_mismatch');
    expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_1)?.keyId).toBe(KEY_1);
    expect(ledgerState(PERSONA_A, KEY_1)).toBe('active');
    expect(keyResolvable(PERSONA_A, KEY_1)).toBe(true);
  });

  it('a replace that failed on the ledger can be retried once the ledger is consistent', () => {
    createKeyedNode(NODE_1, KEY_1, 'old body');
    // Simulate a crashed staged reservation from another writer occupying KEY_2.
    withWrite(fx.store, (tx) => {
      tx.prepare(
        `INSERT INTO memory_key_ledger
           (id, persona_id, domain, key_pointer, state, destruction_origin,
            owner_kind, owner_id, reservation_owner, reservation_expires_at,
            claimed_by, claimed_at, claim_generation, attempt_count, last_error_code,
            created_at, updated_at)
         VALUES ('kl_stale', ?, 'subjective', ?, 'staged', NULL,
                 NULL, NULL, 'e3:stale-writer', 9223372036854775807,
                 NULL, NULL, 0, 0, NULL, 1, 1)`,
      ).run(PERSONA_A, KEY_2);
    });
    const first = errorOf(() =>
      fx.service.replaceNodeContent({
        personaId: PERSONA_A,
        id: NODE_1,
        expectedStateVersion: 0 as StateVersion,
        expectedContentEpoch: 1 as ContentEpoch,
        payload: { text: 'new body', keyPointer: KEY_2 },
      }),
    );
    expect(first.code).toBe('memory_key_already_owned');
    // Recover: remove the stale staged row, then retry the same request.
    withWrite(fx.store, (tx) => {
      tx.prepare("DELETE FROM memory_key_ledger WHERE id = 'kl_stale'").run();
    });
    const retried = fx.service.replaceNodeContent({
      personaId: PERSONA_A,
      id: NODE_1,
      expectedStateVersion: 0 as StateVersion,
      expectedContentEpoch: 1 as ContentEpoch,
      payload: { text: 'new body', keyPointer: KEY_2 },
    });
    expect(retried?.contentEpoch).toBe(2 as ContentEpoch);
    expect(ledgerState(PERSONA_A, KEY_1)).toBe('pending_destroy');
    expect(ledgerState(PERSONA_A, KEY_2)).toBe('active');
  });

  it('replacing content on a node without payload rotates to a new key without a retirement', () => {
    fx.service.createNode(baseNodeInput({ id: NODE_1 }));
    const replaced = fx.service.replaceNodeContent({
      personaId: PERSONA_A,
      id: NODE_1,
      expectedStateVersion: 0 as StateVersion,
      expectedContentEpoch: 1 as ContentEpoch,
      payload: { text: 'now encrypted', keyPointer: KEY_2 },
    });
    expect(replaced?.contentEpoch).toBe(2 as ContentEpoch);
    expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_1)?.keyId).toBe(KEY_2);
    expect(ledgerState(PERSONA_A, KEY_2)).toBe('active');
  });
});

describe('R1-B2 — updateNode unified lifecycle (OD-6=A / OD-13=A)', () => {
  it('payload replacement retires the old key in-transaction and keeps contentEpoch unchanged', () => {
    createKeyedNode(NODE_1, KEY_1, 'first');
    const updated = fx.service.updateNode({
      personaId: PERSONA_A,
      id: NODE_1,
      expectedStateVersion: 0 as StateVersion,
      changes: { payload: { text: 'second', keyPointer: KEY_2 } },
    });
    expect(updated?.contentEpoch).toBe(1 as ContentEpoch);
    expect(updated?.stateVersion).toBe(1 as StateVersion);
    expect(ledgerState(PERSONA_A, KEY_1)).toBe('pending_destroy');
    expect(ledgerState(PERSONA_A, KEY_2)).toBe('active');
    expect(keyResolvable(PERSONA_A, KEY_1)).toBe(false);
    expect(fx.service.getNode(PERSONA_A, NODE_1)?.payload?.take()).toBe('second');
  });

  it('payload replacement with the row current pointer is rejected (no key destroyed)', () => {
    createKeyedNode(NODE_1, KEY_1, 'first');
    const error = errorOf(() =>
      fx.service.updateNode({
        personaId: PERSONA_A,
        id: NODE_1,
        expectedStateVersion: 0 as StateVersion,
        changes: { payload: { text: 'second', keyPointer: KEY_1 } },
      }),
    );
    expect(error.code).toBe('memory_invalid_argument');
    expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_1)?.stateVersion).toBe(0 as StateVersion);
    expect(ledgerState(PERSONA_A, KEY_1)).toBe('active');
    expect(keyResolvable(PERSONA_A, KEY_1)).toBe(true);
    expect(fx.service.getNode(PERSONA_A, NODE_1)?.payload?.take()).toBe('first');
  });

  it('clearing the payload retires the old key in-transaction; metadata-only update never touches keys', () => {
    createKeyedNode(NODE_1, KEY_1, 'first');
    const cleared = fx.service.updateNode({
      personaId: PERSONA_A,
      id: NODE_1,
      expectedStateVersion: 0 as StateVersion,
      changes: { payload: null },
    });
    expect(cleared?.stateVersion).toBe(1 as StateVersion);
    const row = fx.repos.memoryNodes.getById(PERSONA_A, NODE_1);
    expect(row?.payloadEnc).toBeNull();
    expect(row?.keyId).toBeNull();
    expect(ledgerState(PERSONA_A, KEY_1)).toBe('pending_destroy');
    expect(ledgerOwner(PERSONA_A, KEY_1)).toBe(`node_payload:${NODE_1}`);
    expect(keyResolvable(PERSONA_A, KEY_1)).toBe(false);

    // Metadata-only updates keep the ledger exactly as it is.
    createKeyedNode(NODE_2, KEY_2, 'keep me');
    const metadata = fx.service.updateNode({
      personaId: PERSONA_A,
      id: NODE_2,
      expectedStateVersion: 0 as StateVersion,
      changes: { vividness: 0.9, lifecycle: 'FADING' },
    });
    expect(metadata?.stateVersion).toBe(1 as StateVersion);
    expect(ledgerState(PERSONA_A, KEY_2)).toBe('active');
    expect(keyResolvable(PERSONA_A, KEY_2)).toBe(true);
    expect(fx.service.getNode(PERSONA_A, NODE_2)?.payload?.take()).toBe('keep me');
  });

  it('missing old-key ledger row aborts a payload update and rolls it back', () => {
    createKeyedNode(NODE_1, KEY_1, 'first');
    withWrite(fx.store, (tx) => {
      tx.prepare('DELETE FROM memory_key_ledger WHERE persona_id = ? AND key_pointer = ?').run(
        PERSONA_A,
        KEY_1,
      );
    });
    const error = errorOf(() =>
      fx.service.updateNode({
        personaId: PERSONA_A,
        id: NODE_1,
        expectedStateVersion: 0 as StateVersion,
        changes: { payload: { text: 'second', keyPointer: KEY_2 } },
      }),
    );
    expect(error.code).toBe('memory_key_scope_mismatch');
    const row = fx.repos.memoryNodes.getById(PERSONA_A, NODE_1);
    expect(row?.keyId).toBe(KEY_1);
    expect(row?.stateVersion).toBe(0 as StateVersion);
    expect(keyResolvable(PERSONA_A, KEY_1)).toBe(true);
    expect(fx.repos.memoryKeyLedger.getByPointer(PERSONA_A as never, KEY_2)?.state).toBe(
      'abandoned',
    );
  });

  it('adding a payload to a keyless node stages and activates without retirement', () => {
    fx.service.createNode(baseNodeInput({ id: NODE_1 }));
    fx.service.updateNode({
      personaId: PERSONA_A,
      id: NODE_1,
      expectedStateVersion: 0 as StateVersion,
      changes: { payload: { text: 'encrypted now', keyPointer: KEY_2 } },
    });
    expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_1)?.keyId).toBe(KEY_2);
    expect(ledgerState(PERSONA_A, KEY_2)).toBe('active');
    expect(ledgerOwner(PERSONA_A, KEY_2)).toBe(`node_payload:${NODE_1}`);
  });
});

describe('R1-B2 — deleteNode unified lifecycle (OD-6=A)', () => {
  it('deleting a keyed node retires its payload key in the same transaction', () => {
    createKeyedNode(NODE_1, KEY_1, 'body');
    expect(fx.service.deleteNode(PERSONA_A, NODE_1)).toBe(true);
    expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_1)).toBeNull();
    expect(ledgerState(PERSONA_A, KEY_1)).toBe('pending_destroy');
    expect(ledgerOwner(PERSONA_A, KEY_1)).toBe(`node_payload:${NODE_1}`);
    expect(keyResolvable(PERSONA_A, KEY_1)).toBe(false);
  });

  it('deleting a keyless node performs no ledger transition', () => {
    fx.service.createNode(baseNodeInput({ id: NODE_1 }));
    expect(fx.service.deleteNode(PERSONA_A, NODE_1)).toBe(true);
    expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_1)).toBeNull();
  });

  it('deleting a node with fragments is rejected and leaves rows and ledger untouched', () => {
    createKeyedNode(NODE_1, KEY_1, 'body');
    fx.service.createFragment({
      id: FRAG_1,
      personaId: PERSONA_A,
      nodeId: NODE_1,
      ordinal: 0,
      content: { text: 'fragment', keyPointer: KEY_2 },
    });
    const error = errorOf(() => fx.service.deleteNode(PERSONA_A, NODE_1));
    expect(error.code).toBe('memory_invalid_argument');
    expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_1)?.keyId).toBe(KEY_1);
    expect(fx.repos.memoryFragments.getById(PERSONA_A, FRAG_1)).not.toBeNull();
    expect(ledgerState(PERSONA_A, KEY_1)).toBe('active');
    expect(ledgerState(PERSONA_A, KEY_2)).toBe('active');
    expect(keyResolvable(PERSONA_A, KEY_1)).toBe(true);
    expect(keyResolvable(PERSONA_A, KEY_2)).toBe(true);
  });

  it('deleting a node referenced by an edge is rejected by the existing FK behaviour', () => {
    fx.service.createNode(baseNodeInput({ id: NODE_1 }));
    fx.service.createNode(baseNodeInput({ id: NODE_2 }));
    fx.service.createEdge({
      id: 'edg_01JQ8Z3K5M7P9R2T4V6X8Z0AB1' as never,
      personaId: PERSONA_A,
      srcId: NODE_1,
      dstId: NODE_2,
      relation: 'Causal',
      weight: 0.5,
      gain: 1,
      decay: 0.1,
    });
    const error = errorOf(() => fx.service.deleteNode(PERSONA_A, NODE_1));
    expect(error.code).toBe('memory_invalid_argument');
    expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_1)).not.toBeNull();
  });

  it('a missing old-key ledger row aborts the delete and keeps the node', () => {
    createKeyedNode(NODE_1, KEY_1, 'body');
    withWrite(fx.store, (tx) => {
      tx.prepare('DELETE FROM memory_key_ledger WHERE persona_id = ? AND key_pointer = ?').run(
        PERSONA_A,
        KEY_1,
      );
    });
    const error = errorOf(() => fx.service.deleteNode(PERSONA_A, NODE_1));
    expect(error.code).toBe('memory_key_scope_mismatch');
    expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_1)?.keyId).toBe(KEY_1);
    expect(keyResolvable(PERSONA_A, KEY_1)).toBe(true);
  });
});

describe('R1-B2 — forgetFragment / forgetNodeFragments unified lifecycle (OD-6=A)', () => {
  it('forgetFragment retires the fragment key in-transaction and invalidates after commit', () => {
    fx.service.createNode(baseNodeInput({ id: NODE_1 }));
    fx.service.createFragment({
      id: FRAG_1,
      personaId: PERSONA_A,
      nodeId: NODE_1,
      ordinal: 0,
      content: { text: 'fragment body', keyPointer: KEY_1 },
    });
    const result = fx.service.forgetFragment(PERSONA_A, FRAG_1);
    expect(result).toEqual({ deleted: true, invalidatedKeyPointers: [KEY_1] });
    expect(fx.repos.memoryFragments.getById(PERSONA_A, FRAG_1)).toBeNull();
    expect(ledgerState(PERSONA_A, KEY_1)).toBe('pending_destroy');
    expect(ledgerOwner(PERSONA_A, KEY_1)).toBe(`fragment:${FRAG_1}`);
    expect(keyResolvable(PERSONA_A, KEY_1)).toBe(false);
  });

  it('a missing fragment-key ledger row aborts forgetFragment and keeps the fragment', () => {
    fx.service.createNode(baseNodeInput({ id: NODE_1 }));
    fx.service.createFragment({
      id: FRAG_1,
      personaId: PERSONA_A,
      nodeId: NODE_1,
      ordinal: 0,
      content: { text: 'fragment body', keyPointer: KEY_1 },
    });
    withWrite(fx.store, (tx) => {
      tx.prepare('DELETE FROM memory_key_ledger WHERE persona_id = ? AND key_pointer = ?').run(
        PERSONA_A,
        KEY_1,
      );
    });
    const error = errorOf(() => fx.service.forgetFragment(PERSONA_A, FRAG_1));
    expect(error.code).toBe('memory_key_scope_mismatch');
    expect(fx.repos.memoryFragments.getById(PERSONA_A, FRAG_1)).not.toBeNull();
    expect(keyResolvable(PERSONA_A, KEY_1)).toBe(true);
  });

  it('forgetNodeFragments deletes all fragments and retires all keys in one transaction', () => {
    createKeyedNode(NODE_1, KEY_3, 'node body');
    fx.service.createFragment({
      id: FRAG_1,
      personaId: PERSONA_A,
      nodeId: NODE_1,
      ordinal: 0,
      content: { text: 'one', keyPointer: KEY_1 },
    });
    fx.service.createFragment({
      id: FRAG_2,
      personaId: PERSONA_A,
      nodeId: NODE_1,
      ordinal: 1,
      content: { text: 'two', keyPointer: KEY_2 },
    });
    const result = fx.service.forgetNodeFragments(PERSONA_A, NODE_1);
    expect(result.deletedFragments).toBe(2);
    expect([...result.invalidatedKeyPointers].sort()).toEqual([KEY_1, KEY_2].sort());
    expect(fx.repos.memoryFragments.getById(PERSONA_A, FRAG_1)).toBeNull();
    expect(fx.repos.memoryFragments.getById(PERSONA_A, FRAG_2)).toBeNull();
    expect(ledgerState(PERSONA_A, KEY_1)).toBe('pending_destroy');
    expect(ledgerOwner(PERSONA_A, KEY_1)).toBe(`fragment:${FRAG_1}`);
    expect(ledgerState(PERSONA_A, KEY_2)).toBe('pending_destroy');
    expect(ledgerOwner(PERSONA_A, KEY_2)).toBe(`fragment:${FRAG_2}`);
    expect(keyResolvable(PERSONA_A, KEY_1)).toBe(false);
    expect(keyResolvable(PERSONA_A, KEY_2)).toBe(false);
    // The node payload key is untouched.
    expect(ledgerState(PERSONA_A, KEY_3)).toBe('active');
    expect(fx.service.getNode(PERSONA_A, NODE_1)?.payload?.take()).toBe('node body');
  });

  it('one inconsistent ledger row rolls the whole forgetNodeFragments batch back (no partial delete)', () => {
    fx.service.createNode(baseNodeInput({ id: NODE_1 }));
    fx.service.createFragment({
      id: FRAG_1,
      personaId: PERSONA_A,
      nodeId: NODE_1,
      ordinal: 0,
      content: { text: 'one', keyPointer: KEY_1 },
    });
    fx.service.createFragment({
      id: FRAG_2,
      personaId: PERSONA_A,
      nodeId: NODE_1,
      ordinal: 1,
      content: { text: 'two', keyPointer: KEY_2 },
    });
    // FRAG_2's ledger row is missing: the batch must abort entirely.
    withWrite(fx.store, (tx) => {
      tx.prepare('DELETE FROM memory_key_ledger WHERE persona_id = ? AND key_pointer = ?').run(
        PERSONA_A,
        KEY_2,
      );
    });
    const error = errorOf(() => fx.service.forgetNodeFragments(PERSONA_A, NODE_1));
    expect(error.code).toBe('memory_key_scope_mismatch');
    // No partial deletion: both fragments still exist, both keys still usable,
    // the surviving ledger row is still `active`.
    expect(fx.repos.memoryFragments.getById(PERSONA_A, FRAG_1)).not.toBeNull();
    expect(fx.repos.memoryFragments.getById(PERSONA_A, FRAG_2)).not.toBeNull();
    expect(ledgerState(PERSONA_A, KEY_1)).toBe('active');
    expect(keyResolvable(PERSONA_A, KEY_1)).toBe(true);
    expect(keyResolvable(PERSONA_A, KEY_2)).toBe(true);
  });

  it('forgetNodeFragments on a node with only contentless fragments performs no ledger transition', () => {
    fx.service.createNode(baseNodeInput({ id: NODE_1 }));
    fx.service.createFragment({
      id: FRAG_1,
      personaId: PERSONA_A,
      nodeId: NODE_1,
      ordinal: 0,
    });
    const result = fx.service.forgetNodeFragments(PERSONA_A, NODE_1);
    expect(result).toEqual({ deletedFragments: 1, invalidatedKeyPointers: [] });
  });
});

describe('R1-B2 — pointer exclusivity and non-reuse (OD-9=A)', () => {
  it('a pointer retired by forgetFragment or replacement is permanently non-reusable (B1 no regression)', () => {
    fx.service.createNode(baseNodeInput({ id: NODE_1 }));
    fx.service.createFragment({
      id: FRAG_1,
      personaId: PERSONA_A,
      nodeId: NODE_1,
      ordinal: 0,
      content: { text: 'one', keyPointer: KEY_1 },
    });
    fx.service.forgetFragment(PERSONA_A, FRAG_1);
    // pending_destroy (and any later state) still owns the pointer.
    expect(ledgerState(PERSONA_A, KEY_1)).toBe('pending_destroy');
    const reuse = errorOf(() =>
      fx.service.createFragment({
        id: FRAG_2,
        personaId: PERSONA_A,
        nodeId: NODE_1,
        ordinal: 1,
        content: { text: 'two', keyPointer: KEY_1 },
      }),
    );
    expect(reuse.code).toBe('memory_key_already_owned');

    // Same for node payload replacement.
    createKeyedNode(NODE_2, KEY_3, 'body');
    fx.service.replaceNodeContent({
      personaId: PERSONA_A,
      id: NODE_2,
      expectedStateVersion: 0 as StateVersion,
      expectedContentEpoch: 1 as ContentEpoch,
      payload: { text: 'next', keyPointer: KEY_4 },
    });
    expect(ledgerState(PERSONA_A, KEY_3)).toBe('pending_destroy');
    const nodeReuse = errorOf(() =>
      fx.service.createNode(
        baseNodeInput({ id: NODE_3, payload: { text: 'steal', keyPointer: KEY_3 } }),
      ),
    );
    expect(nodeReuse.code).toBe('memory_key_already_owned');
  });

  it('cross-table sharing is rejected: a node cannot take a fragment pointer and vice versa', () => {
    createKeyedNode(NODE_1, KEY_1, 'body');
    const fragmentAttempt = errorOf(() =>
      fx.service.createFragment({
        id: FRAG_1,
        personaId: PERSONA_A,
        nodeId: NODE_1,
        ordinal: 0,
        content: { text: 'steal node key', keyPointer: KEY_1 },
      }),
    );
    expect(fragmentAttempt.code).toBe('memory_key_already_owned');

    fx.service.createFragment({
      id: FRAG_2,
      personaId: PERSONA_A,
      nodeId: NODE_1,
      ordinal: 0,
      content: { text: 'own key', keyPointer: KEY_2 },
    });
    const nodeAttempt = errorOf(() =>
      fx.service.createNode(
        baseNodeInput({ id: NODE_2, payload: { text: 'steal fragment key', keyPointer: KEY_2 } }),
      ),
    );
    expect(nodeAttempt.code).toBe('memory_key_already_owned');
  });

  it('cross-persona identical pointer strings remain an isolated namespace (OD-17)', () => {
    createKeyedNode(NODE_1, KEY_1, 'persona a body');
    fx.service.createNode(
      baseNodeInput({
        id: NODE_2,
        personaId: PERSONA_B,
        payload: { text: 'persona b body', keyPointer: KEY_1 },
      }),
    );
    expect(fx.repos.memoryNodes.getById(PERSONA_B, NODE_2)?.keyId).toBe(KEY_1);
    expect(ledgerState(PERSONA_A, KEY_1)).toBe('active');
    expect(ledgerState(PERSONA_B, KEY_1)).toBe('active');
  });
});

describe('R1-B2 — concurrency: independent connections race on one pointer', () => {
  it('exactly one connection wins a pointer, the loser fails closed and the ledger stays consistent', () => {
    createKeyedNode(NODE_1, KEY_1, 'anchor');
    // A second independent connection on the SAME SQLite file.
    const storeB = openStore({ file: `${fx.dir}/soul.db` });
    try {
      const reposB = createRepositories(storeB);
      // Connection B stages the pointer first via the raw repository.
      reposB.memoryKeyLedger.stage({
        personaId: PERSONA_A,
        keyPointer: KEY_5,
        reservationOwner: 'conn-b',
      });
      // Connection A (through the service) tries to create content with it.
      const loser = errorOf(() =>
        fx.service.createNode(
          baseNodeInput({ id: NODE_3, payload: { text: 'steal', keyPointer: KEY_5 } }),
        ),
      );
      expect(loser.code).toBe('memory_key_already_owned');
      expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_3)).toBeNull();
      // The staged row still belongs to connection B.
      expect(
        fx.repos.memoryKeyLedger.getByPointer(PERSONA_A as never, KEY_5)?.reservationOwner,
      ).toBe('conn-b');
    } finally {
      storeB.close();
    }
  });
});

describe('R1-B2.R1 fix A — CAS miss leaves no active orphan key (service paths)', () => {
  function activePointers(personaId: string): string[] {
    return withRead(fx.store, (tx) =>
      (
        tx
          .prepare(
            'SELECT key_pointer, state FROM memory_key_ledger WHERE persona_id = ? ORDER BY key_pointer',
          )
          .all(personaId) as Array<{ key_pointer: string; state: string }>
      )
        .filter((row) => row.state === 'active')
        .map((row) => row.key_pointer),
    );
  }

  it('replaceNodeContent with a stale stateVersion returns null; new key abandoned, old key active, no orphan', () => {
    createKeyedNode(NODE_1, KEY_1, 'old body');
    const result = fx.service.replaceNodeContent({
      personaId: PERSONA_A,
      id: NODE_1,
      expectedStateVersion: 4 as StateVersion,
      expectedContentEpoch: 1 as ContentEpoch,
      payload: { text: 'new body', keyPointer: KEY_2 },
    });
    expect(result).toBeNull();
    expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_1)?.keyId).toBe(KEY_1);
    expect(ledgerState(PERSONA_A, KEY_1)).toBe('active');
    // The service abandoned its staged reservation; the key was never activated.
    expect(ledgerState(PERSONA_A, KEY_2)).toBe('abandoned');
    expect(activePointers(PERSONA_A)).toEqual([KEY_1]);
    expect(keyResolvable(PERSONA_A, KEY_1)).toBe(true);
    expect(fx.service.getNode(PERSONA_A, NODE_1)?.payload?.take()).toBe('old body');
  });

  it('updateNode payload replacement with a stale CAS returns null; no active orphan', () => {
    createKeyedNode(NODE_1, KEY_1, 'first');
    const result = fx.service.updateNode({
      personaId: PERSONA_A,
      id: NODE_1,
      expectedStateVersion: 0 as StateVersion,
      expectedContentEpoch: 9 as ContentEpoch,
      changes: { payload: { text: 'second', keyPointer: KEY_2 } },
    });
    expect(result).toBeNull();
    expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_1)?.keyId).toBe(KEY_1);
    expect(ledgerState(PERSONA_A, KEY_1)).toBe('active');
    expect(ledgerState(PERSONA_A, KEY_2)).toBe('abandoned');
    expect(activePointers(PERSONA_A)).toEqual([KEY_1]);
  });
});

describe('R1-B2.R1 fix B — deleteNode invalidates the key the delete transaction actually retired', () => {
  function serviceWithSpy(): {
    service: ReturnType<typeof createMemoryGraphService>;
    invalidated: string[];
  } {
    const invalidated: string[] = [];
    const spyingProvider: MemoryKeyProvider = {
      ...fx.keyProvider,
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
    return { service, invalidated };
  }

  it('B1: a replacement committed by another connection between the snapshot and the delete invalidates the replacement key, not the stale one', () => {
    const { service: serviceA, invalidated } = serviceWithSpy();
    createKeyedNode(NODE_1, KEY_1, 'body');
    // Service-layer style pre-read snapshot referencing the old key A.
    const staleSnapshot = fx.repos.memoryNodes.getById(PERSONA_A, NODE_1);
    expect(staleSnapshot?.keyId).toBe(KEY_1);

    // Another connection replaces the content key A -> B.
    const storeB = openStore({ file: `${fx.dir}/soul.db` });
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
        changes: { payloadEnc: new Uint8Array([9]), keyId: KEY_2 },
        keyReservationOwner: 'conn-b',
        updatedAt: CLOCK + 1,
      });
      expect(replaced?.updated.keyId).toBe(KEY_2);

      // Connection A deletes through its service. The repository reports the
      // key identity its delete transaction actually retired (B), and the
      // Provider invalidation targets exactly that — not the stale snapshot A.
      expect(serviceA.deleteNode(PERSONA_A, NODE_1)).toBe(true);
      expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_1)).toBeNull();
      expect(ledgerState(PERSONA_A, KEY_1)).toBe('pending_destroy');
      expect(ledgerState(PERSONA_A, KEY_2)).toBe('pending_destroy');
      expect(invalidated).toEqual([KEY_2]);
      expect(keyResolvable(PERSONA_A, KEY_2)).toBe(false);
    } finally {
      storeB.close();
    }
  });

  it('B2: a normal delete invalidates exactly the retired key with ledger consistency', () => {
    const { service, invalidated } = serviceWithSpy();
    createKeyedNode(NODE_1, KEY_1, 'body');
    expect(service.deleteNode(PERSONA_A, NODE_1)).toBe(true);
    expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_1)).toBeNull();
    expect(ledgerState(PERSONA_A, KEY_1)).toBe('pending_destroy');
    expect(invalidated).toEqual([KEY_1]);
    expect(keyResolvable(PERSONA_A, KEY_1)).toBe(false);
  });

  it('B3: a missing node or a fragments/edges rejection never invalidates any key', () => {
    const { service, invalidated } = serviceWithSpy();
    expect(service.deleteNode(PERSONA_A, NODE_1)).toBe(false);
    expect(invalidated).toEqual([]);

    createKeyedNode(NODE_1, KEY_1, 'body');
    fx.service.createFragment({
      id: FRAG_1,
      personaId: PERSONA_A,
      nodeId: NODE_1,
      ordinal: 0,
      content: { text: 'fragment', keyPointer: KEY_2 },
    });
    const error = errorOf(() => service.deleteNode(PERSONA_A, NODE_1));
    expect(error.code).toBe('memory_invalid_argument');
    expect(invalidated).toEqual([]);
    expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_1)?.keyId).toBe(KEY_1);
    expect(ledgerState(PERSONA_A, KEY_1)).toBe('active');
    expect(ledgerState(PERSONA_A, KEY_2)).toBe('active');
    expect(keyResolvable(PERSONA_A, KEY_1)).toBe(true);
    expect(keyResolvable(PERSONA_A, KEY_2)).toBe(true);
  });
});

describe('R1-B2.R2 — replacement paths invalidate the key the CAS transaction actually retired', () => {
  function spyService(): {
    service: ReturnType<typeof createMemoryGraphService>;
    invalidated: string[];
  } {
    const invalidated: string[] = [];
    const spyingProvider: MemoryKeyProvider = {
      ...fx.keyProvider,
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
    return { service, invalidated };
  }

  /** Another connection replaces the node content key `from` -> `to`. */
  function concurrentReplace(
    fromVersion: StateVersion,
    fromContentEpoch: ContentEpoch,
    to: string,
  ): void {
    const storeB = openStore({ file: `${fx.dir}/soul.db` });
    try {
      const reposB = createRepositories(storeB, {}, { now: () => CLOCK });
      reposB.memoryKeyLedger.stage({
        personaId: PERSONA_A,
        keyPointer: to,
        reservationOwner: 'conn-b',
      });
      const replaced = reposB.memoryNodes.updateCas({
        personaId: PERSONA_A,
        id: NODE_1,
        expectedStateVersion: fromVersion,
        expectedContentEpoch: fromContentEpoch,
        changes: { payloadEnc: new Uint8Array([9]), keyId: to },
        keyReservationOwner: 'conn-b',
        updatedAt: CLOCK + 1,
      });
      expect(replaced?.updated.keyId).toBe(to);
      expect(replaced?.retiredKeyPointer).not.toBeNull();
    } finally {
      storeB.close();
    }
  }

  it('A: updateNode succeeding on fresh CAS conditions invalidates the concurrent-replacement key, not the old snapshot', () => {
    const { service: serviceA, invalidated } = spyService();
    createKeyedNode(NODE_1, KEY_1, 'body');
    // An earlier snapshot references the old key A.
    const staleSnapshot = fx.repos.memoryNodes.getById(PERSONA_A, NODE_1);
    expect(staleSnapshot?.keyId).toBe(KEY_1);

    // Another connection replaces A -> B and commits.
    concurrentReplace(0 as StateVersion, 1 as ContentEpoch, KEY_2);
    expect(ledgerState(PERSONA_A, KEY_1)).toBe('pending_destroy');
    expect(ledgerState(PERSONA_A, KEY_2)).toBe('active');

    // Connection A's updateNode proceeds with valid, latest CAS conditions and
    // its own new pointer C. The repository transaction retires B — the key
    // the row actually held when the CAS landed.
    const updated = serviceA.updateNode({
      personaId: PERSONA_A,
      id: NODE_1,
      expectedStateVersion: 1 as StateVersion,
      changes: { payload: { text: 'third', keyPointer: KEY_3 } },
    });
    expect(updated?.stateVersion).toBe(2 as StateVersion);
    expect(updated?.contentEpoch).toBe(1 as ContentEpoch);
    expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_1)?.keyId).toBe(KEY_3);
    expect(invalidated).toEqual([KEY_2]);
    expect(ledgerState(PERSONA_A, KEY_2)).toBe('pending_destroy');
    expect(ledgerState(PERSONA_A, KEY_3)).toBe('active');
    expect(keyResolvable(PERSONA_A, KEY_2)).toBe(false);
    expect(keyResolvable(PERSONA_A, KEY_3)).toBe(true);
    expect(fx.service.getNode(PERSONA_A, NODE_1)?.payload?.take()).toBe('third');
  });

  it('B: replaceNodeContent succeeding on fresh CAS conditions retires the concurrent-replacement key with correct contentEpoch', () => {
    const { service: serviceA, invalidated } = spyService();
    createKeyedNode(NODE_1, KEY_1, 'body');
    const staleSnapshot = fx.repos.memoryNodes.getById(PERSONA_A, NODE_1);
    expect(staleSnapshot?.keyId).toBe(KEY_1);

    concurrentReplace(0 as StateVersion, 1 as ContentEpoch, KEY_2);

    const replaced = serviceA.replaceNodeContent({
      personaId: PERSONA_A,
      id: NODE_1,
      expectedStateVersion: 1 as StateVersion,
      expectedContentEpoch: 1 as ContentEpoch,
      payload: { text: 'third body', keyPointer: KEY_3 },
    });
    // OD-4/OD-13: content replacement bumps contentEpoch exactly +1.
    expect(replaced?.contentEpoch).toBe(2 as ContentEpoch);
    expect(replaced?.stateVersion).toBe(2 as StateVersion);
    expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_1)?.keyId).toBe(KEY_3);
    expect(invalidated).toEqual([KEY_2]);
    expect(ledgerState(PERSONA_A, KEY_2)).toBe('pending_destroy');
    expect(ledgerState(PERSONA_A, KEY_3)).toBe('active');
    expect(keyResolvable(PERSONA_A, KEY_2)).toBe(false);
    expect(fx.service.getNode(PERSONA_A, NODE_1)?.payload?.take()).toBe('third body');
  });

  it('C: a CAS miss on either entry abandons the reservation and performs no invalidation', () => {
    const { service, invalidated } = spyService();
    createKeyedNode(NODE_1, KEY_1, 'body');

    const missedUpdate = service.updateNode({
      personaId: PERSONA_A,
      id: NODE_1,
      expectedStateVersion: 5 as StateVersion,
      changes: { payload: { text: 'x', keyPointer: KEY_2 } },
    });
    expect(missedUpdate).toBeNull();
    expect(invalidated).toEqual([]);
    expect(ledgerState(PERSONA_A, KEY_1)).toBe('active');
    expect(ledgerState(PERSONA_A, KEY_2)).toBe('abandoned');
    expect(activePointersFor(PERSONA_A)).toEqual([KEY_1]);

    const missedReplace = service.replaceNodeContent({
      personaId: PERSONA_A,
      id: NODE_1,
      expectedStateVersion: 0 as StateVersion,
      expectedContentEpoch: 9 as ContentEpoch,
      payload: { text: 'y', keyPointer: KEY_3 },
    });
    expect(missedReplace).toBeNull();
    expect(invalidated).toEqual([]);
    expect(ledgerState(PERSONA_A, KEY_1)).toBe('active');
    expect(ledgerState(PERSONA_A, KEY_3)).toBe('abandoned');
    expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_1)?.keyId).toBe(KEY_1);
    expect(keyResolvable(PERSONA_A, KEY_1)).toBe(true);
  });

  it('D: the normal no-race paths invalidate exactly the retired key', () => {
    const { service, invalidated } = spyService();
    createKeyedNode(NODE_1, KEY_1, 'body');

    const updated = service.updateNode({
      personaId: PERSONA_A,
      id: NODE_1,
      expectedStateVersion: 0 as StateVersion,
      changes: { payload: { text: 'second', keyPointer: KEY_2 } },
    });
    expect(updated?.stateVersion).toBe(1 as StateVersion);
    expect(invalidated).toEqual([KEY_1]);
    expect(ledgerState(PERSONA_A, KEY_1)).toBe('pending_destroy');
    expect(ledgerState(PERSONA_A, KEY_2)).toBe('active');

    const replaced = service.replaceNodeContent({
      personaId: PERSONA_A,
      id: NODE_1,
      expectedStateVersion: 1 as StateVersion,
      expectedContentEpoch: 1 as ContentEpoch,
      payload: { text: 'third', keyPointer: KEY_3 },
    });
    expect(replaced?.contentEpoch).toBe(2 as ContentEpoch);
    expect(invalidated).toEqual([KEY_1, KEY_2]);
    expect(ledgerState(PERSONA_A, KEY_2)).toBe('pending_destroy');
    expect(ledgerState(PERSONA_A, KEY_3)).toBe('active');
    expect(keyResolvable(PERSONA_A, KEY_2)).toBe(false);
  });
});

function activePointersFor(personaId: string): string[] {
  return withRead(fx.store, (tx) =>
    (
      tx
        .prepare(
          'SELECT key_pointer, state FROM memory_key_ledger WHERE persona_id = ? ORDER BY key_pointer',
        )
        .all(personaId) as Array<{ key_pointer: string; state: string }>
    )
      .filter((row) => row.state === 'active')
      .map((row) => row.key_pointer),
  );
}
