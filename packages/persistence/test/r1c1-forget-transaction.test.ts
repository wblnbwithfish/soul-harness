/**
 * SH-013 E7.R1-C.1 — atomic persona forget transaction.
 *
 * Proves that content deletion, activation cleanup, tombstones, B1 ledger key
 * retirement (active -> pending_destroy), checkpoint-only aftercare enqueue and
 * persona epoch/version advancement all commit or roll back together. Uses
 * real SQLite files, real migrations and real repositories only.
 */

import { spawnSync } from 'node:child_process';

import { afterEach, describe, expect, it } from 'vitest';
import type {
  ContentEpoch,
  EventId,
  FactualRecordId,
  MemoryEdgeId,
  MemoryFragmentId,
  MemoryNodeId,
  PersonaId,
  StateVersion,
} from '@soul-harness/contracts';

import { databaseOf } from '../src/db/store.js';
import { PersistenceError } from '../src/errors.js';
import {
  createMemoryForgetAftercareRepository,
  createMemoryKeyLedgerRepository,
  createRepositories,
  forgetPersonaRecordsInTx,
  migrate,
  openStore,
  withWrite,
  type MemoryKeyLedgerOptions,
  type Repositories,
  type Store,
} from '../src/index.js';
import { dbPathIn, makeTempDir, removeTempDir } from './helpers/temp.js';

const PERSONA_A = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC' as PersonaId;
const PERSONA_B = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABD' as PersonaId;
const PERSONA_MISSING = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABE' as PersonaId;

const NODE_A1 = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AC1' as MemoryNodeId;
const NODE_A2 = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AC2' as MemoryNodeId;
const NODE_A3 = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AC3' as MemoryNodeId;
const NODE_B1 = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AD1' as MemoryNodeId;
const NODE_B2 = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AD2' as MemoryNodeId;
const NODE_ORPHAN = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AFF' as MemoryNodeId;

const FRAG_A1 = 'frg_01JQ8Z3K5M7P9R2T4V6X8Z0AC1' as MemoryFragmentId;
const FRAG_A2 = 'frg_01JQ8Z3K5M7P9R2T4V6X8Z0AC2' as MemoryFragmentId;
const FRAG_B1 = 'frg_01JQ8Z3K5M7P9R2T4V6X8Z0AD1' as MemoryFragmentId;

const EDGE_A = 'edg_01JQ8Z3K5M7P9R2T4V6X8Z0AC1' as MemoryEdgeId;
const EDGE_B = 'edg_01JQ8Z3K5M7P9R2T4V6X8Z0AD1' as MemoryEdgeId;

const KEY_1 = 'subjective:key-00000001';
const KEY_2 = 'subjective:key-00000002';
const KEY_3 = 'subjective:key-00000003';
const KEY_4 = 'subjective:key-00000004';
const KEY_ORPHAN = 'subjective:key-00000009';
const KEY_STAGED = 'subjective:key-00000007';
const KEY_ABANDONED = 'subjective:key-00000008';
const KEY_B1 = 'subjective:key-00000011';
const KEY_B2 = 'subjective:key-00000012';
const FACTUAL_KEY = 'factual:key-00000001';
const FACTUAL_KEY_B = 'factual:key-00000002';

const RECORD_A = 'fact-record-r1c1-a' as FactualRecordId;
const RECORD_B = 'fact-record-r1c1-b' as FactualRecordId;
const EVENT_A = 'evt_01JQ8Z3K5M7P9R2T4V6X8Z0ABC' as EventId;
const SHA_A = 'a'.repeat(64);

const T = 1_800_000_000_000;
const T2 = T + 777;

interface Fx {
  readonly dir: string;
  readonly file: string;
  store: Store;
  repos: Repositories;
  ledger: ReturnType<typeof createMemoryKeyLedgerRepository>;
  aftercare: ReturnType<typeof createMemoryForgetAftercareRepository>;
  readonly clock: { now: number };
}

let fixtures: Fx[] = [];

function makeFixture(): Fx {
  const dir = makeTempDir('sh-r1c1-forget-');
  const file = dbPathIn(dir);
  const store = openStore({ file });
  migrate(store);
  const clock = { now: T };
  const ledgerOptions: MemoryKeyLedgerOptions = { now: () => clock.now };
  const repos = createRepositories(store, {}, ledgerOptions);
  for (const id of [PERSONA_A, PERSONA_B]) {
    repos.personas.insert({
      id,
      displayName: id,
      state: 'RUNNING',
      createdAt: 10,
      updatedAt: 10,
    });
  }
  const ledger = createMemoryKeyLedgerRepository(store, ledgerOptions);
  const aftercare = createMemoryForgetAftercareRepository(store, ledgerOptions);
  return { dir, file, store, repos, ledger, aftercare, clock };
}

function fixture(): Fx {
  const fx = makeFixture();
  fixtures.push(fx);
  return fx;
}

function reopen(fx: Fx): void {
  try {
    fx.store.close();
  } catch {
    // already closed by the test before a crash simulation
  }
  const ledgerOptions: MemoryKeyLedgerOptions = { now: () => fx.clock.now };
  fx.store = openStore({ file: fx.file });
  fx.repos = createRepositories(fx.store, {}, ledgerOptions);
  fx.ledger = createMemoryKeyLedgerRepository(fx.store, ledgerOptions);
  fx.aftercare = createMemoryForgetAftercareRepository(fx.store, ledgerOptions);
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

function rawDb(fx: Fx) {
  return databaseOf(fx.store);
}

function errorCode(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    return error instanceof PersistenceError ? error.code : `unexpected:${String(error)}`;
  }
  return undefined;
}

function runForget(fx: Fx, personaId: PersonaId, now: number = T2) {
  return withWrite(fx.store, (tx) =>
    forgetPersonaRecordsInTx(tx, { personaId, now, reasonCode: 'user_request' }),
  );
}

function stageKey(fx: Fx, personaId: PersonaId, keyPointer: string): string {
  const reservationOwner = `owner:${keyPointer}`;
  fx.ledger.stage({ personaId, keyPointer, reservationOwner });
  return reservationOwner;
}

function nodeInput(overrides: Record<string, unknown> = {}) {
  return {
    id: NODE_A1,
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

function addKeyedNode(
  fx: Fx,
  id: MemoryNodeId,
  keyPointer: string,
  personaId: PersonaId = PERSONA_A,
): void {
  fx.repos.memoryNodes.insert(
    nodeInput({
      id,
      personaId,
      keyId: keyPointer,
      keyReservationOwner: stageKey(fx, personaId, keyPointer),
    }) as never,
  );
}

function addUnkeyedNode(fx: Fx, id: MemoryNodeId, personaId: PersonaId = PERSONA_A): void {
  fx.repos.memoryNodes.insert(nodeInput({ id, personaId, keyId: null }) as never);
}

function addKeyedFragment(
  fx: Fx,
  id: MemoryFragmentId,
  nodeId: MemoryNodeId,
  keyPointer: string,
  personaId: PersonaId = PERSONA_A,
  ordinal = 1,
): void {
  fx.repos.memoryFragments.insert({
    id,
    personaId,
    nodeId,
    ordinal,
    contentEnc: new Uint8Array([4, 5]),
    keyId: keyPointer,
    keyReservationOwner: stageKey(fx, personaId, keyPointer),
  });
}

function addEdge(
  fx: Fx,
  id: MemoryEdgeId,
  personaId: PersonaId,
  srcId: MemoryNodeId,
  dstId: MemoryNodeId,
): void {
  fx.repos.memoryEdges.insert({
    id,
    personaId,
    srcId,
    dstId,
    relation: 'CausedBy',
    weight: 0.5,
    gain: 0.1,
    decay: 0.2,
    stateVersion: 0 as StateVersion,
  });
}

function addFactual(fx: Fx, id: FactualRecordId, personaId: PersonaId, encKeyId: string): void {
  fx.repos.factualRecords.insert({
    id,
    personaId,
    contentEnc: new Uint8Array([9, 8, 7]),
    encKeyId,
    sourceEventId: EVENT_A,
    ciphertextSha256: SHA_A,
    createdAt: T,
    updatedAt: T,
  } as never);
}

function seedRichPersonaA(fx: Fx): void {
  addKeyedNode(fx, NODE_A1, KEY_1);
  addKeyedNode(fx, NODE_A2, KEY_2);
  addKeyedFragment(fx, FRAG_A1, NODE_A1, KEY_3);
  addKeyedFragment(fx, FRAG_A2, NODE_A2, KEY_4);
  addEdge(fx, EDGE_A, PERSONA_A, NODE_A1, NODE_A2);
  expect(
    fx.repos.activationStates.replaceForPersona(PERSONA_A, [
      { nodeId: NODE_A1, activation: 0.5, updatedTick: 1 },
      { nodeId: NODE_A2, activation: 0.6, updatedTick: 2 },
    ]),
  ).toBe(2);
}

function seedPersonaB(fx: Fx): void {
  addKeyedNode(fx, NODE_B1, KEY_B1, PERSONA_B);
  addKeyedNode(fx, NODE_B2, KEY_2, PERSONA_B);
  addKeyedFragment(fx, FRAG_B1, NODE_B1, KEY_B2, PERSONA_B);
  addEdge(fx, EDGE_B, PERSONA_B, NODE_B1, NODE_B2);
  expect(
    fx.repos.activationStates.replaceForPersona(PERSONA_B, [
      { nodeId: NODE_B1, activation: 0.25, updatedTick: 5 },
    ]),
  ).toBe(1);
  addFactual(fx, RECORD_B, PERSONA_B, FACTUAL_KEY_B);
}

function tombstones(fx: Fx, personaId: PersonaId): Array<Record<string, unknown>> {
  const rows = rawDb(fx)
    .prepare(
      `SELECT node_id, erase_epoch, erased_at, reason_code
         FROM erasure_tombstones WHERE persona_id = ? ORDER BY node_id ASC`,
    )
    .all(personaId) as Array<Record<string, unknown>>;
  return rows.map((row) => ({ ...row }));
}

function aftercareCount(fx: Fx, personaId: PersonaId): number {
  const row = rawDb(fx)
    .prepare('SELECT COUNT(*) AS count FROM memory_forget_aftercare WHERE persona_id = ?')
    .get(personaId) as { count: number };
  return Number(row.count);
}

function personaRow(fx: Fx, personaId: PersonaId): Record<string, unknown> {
  const row = rawDb(fx)
    .prepare('SELECT epoch, version, updated_at FROM personas WHERE id = ?')
    .get(personaId) as Record<string, unknown>;
  return { ...row };
}

function expectLedgerActiveUntouched(
  fx: Fx,
  personaId: PersonaId,
  keyPointer: string,
  ownerKind: 'node_payload' | 'fragment',
  ownerId: string,
): void {
  const row = fx.ledger.getByPointer(personaId, keyPointer);
  expect(row?.state).toBe('active');
  expect(row?.destructionOrigin).toBeNull();
  expect(row?.ownerKind).toBe(ownerKind);
  expect(row?.ownerId).toBe(ownerId);
  expect(row?.updatedAt).toBe(T);
}

function expectPendingDestroy(
  fx: Fx,
  personaId: PersonaId,
  keyPointer: string,
  ownerKind: 'node_payload' | 'fragment',
  ownerId: string,
  updatedAt: number,
): void {
  const row = fx.ledger.getByPointer(personaId, keyPointer);
  expect(row?.state).toBe('pending_destroy');
  expect(row?.destructionOrigin).toBe('content');
  expect(row?.ownerKind).toBe(ownerKind);
  expect(row?.ownerId).toBe(ownerId);
  expect(row?.reservationOwner).toBeNull();
  expect(row?.reservationExpiresAt).toBeNull();
  expect(row?.claimedBy).toBeNull();
  expect(row?.claimedAt).toBeNull();
  expect(row?.attemptCount).toBe(0);
  expect(row?.updatedAt).toBe(updatedAt);
}

describe('R1-C.1 — atomic persona forget transaction', () => {
  it('C-01: commits deletion, tombstones, ledger retirement, aftercare and epoch/version atomically', () => {
    const fx = fixture();
    seedRichPersonaA(fx);

    const result = runForget(fx, PERSONA_A, T2);

    expect(result).toMatchObject({
      personaId: PERSONA_A,
      previousEpoch: 1,
      epoch: 2,
      eraseEpoch: 2,
      version: 1,
      deletedNodes: 2,
      deletedFragments: 2,
      deletedEdges: 1,
      clearedActivationStates: 2,
      tombstonesWritten: 2,
      retiredKeyPointers: [KEY_1, KEY_2, KEY_3, KEY_4],
    });

    expect(fx.repos.memoryNodes.listPageByPersona({ personaId: PERSONA_A })).toStrictEqual([]);
    expect(fx.repos.memoryFragments.listByNode(PERSONA_A, NODE_A1)).toStrictEqual([]);
    expect(fx.repos.memoryEdges.getById(PERSONA_A, EDGE_A)).toBeNull();
    expect(fx.repos.activationStates.listPageByPersona({ personaId: PERSONA_A })).toStrictEqual([]);

    expect(tombstones(fx, PERSONA_A)).toStrictEqual([
      {
        node_id: NODE_A1,
        erase_epoch: 2,
        erased_at: T2,
        reason_code: 'user_request',
      },
      {
        node_id: NODE_A2,
        erase_epoch: 2,
        erased_at: T2,
        reason_code: 'user_request',
      },
    ]);

    expectPendingDestroy(fx, PERSONA_A, KEY_1, 'node_payload', NODE_A1, T2);
    expectPendingDestroy(fx, PERSONA_A, KEY_2, 'node_payload', NODE_A2, T2);
    expectPendingDestroy(fx, PERSONA_A, KEY_3, 'fragment', FRAG_A1, T2);
    expectPendingDestroy(fx, PERSONA_A, KEY_4, 'fragment', FRAG_A2, T2);
    expect(fx.ledger.countByState()['active']).toBe(0);

    const aftercare = fx.aftercare.get(PERSONA_A, 2);
    expect(aftercare?.stepsPending).toBe('checkpoint');
    expect(aftercare?.eraseEpoch).toBe(2);
    expect(aftercare?.claimedBy).toBeNull();
    expect(aftercare?.claimGeneration).toBe(0);
    expect(aftercare?.attempts).toBe(0);
    expect(aftercare?.createdAt).toBe(T2);
    expect(aftercare?.updatedAt).toBe(T2);
    expect(aftercareCount(fx, PERSONA_A)).toBe(1);

    expect(personaRow(fx, PERSONA_A)).toStrictEqual({
      epoch: 2,
      version: 1,
      updated_at: T2,
    });
  });

  it('C-02a: a missing active ledger row rolls back the entire forget transaction', () => {
    const fx = fixture();
    addKeyedNode(fx, NODE_A1, KEY_1);
    addKeyedFragment(fx, FRAG_A1, NODE_A1, KEY_3);
    rawDb(fx)
      .prepare('DELETE FROM memory_key_ledger WHERE persona_id = ? AND key_pointer = ?')
      .run(PERSONA_A, KEY_1);

    expect(errorCode(() => runForget(fx, PERSONA_A, T2))).toBe('key_ledger_transition_rejected');

    expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_A1)?.id).toBe(NODE_A1);
    expect(fx.repos.memoryFragments.getById(PERSONA_A, FRAG_A1)?.id).toBe(FRAG_A1);
    expectLedgerActiveUntouched(fx, PERSONA_A, KEY_3, 'fragment', FRAG_A1);
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_1)).toBeNull();
    expect(tombstones(fx, PERSONA_A)).toStrictEqual([]);
    expect(aftercareCount(fx, PERSONA_A)).toBe(0);
    expect(personaRow(fx, PERSONA_A)).toStrictEqual({
      epoch: 1,
      version: 0,
      updated_at: 10,
    });
  });

  it('C-02a: a missing ledger row for a fragment key also rolls back', () => {
    const fx = fixture();
    addKeyedNode(fx, NODE_A1, KEY_1);
    addKeyedFragment(fx, FRAG_A1, NODE_A1, KEY_3);
    rawDb(fx)
      .prepare('DELETE FROM memory_key_ledger WHERE persona_id = ? AND key_pointer = ?')
      .run(PERSONA_A, KEY_3);

    expect(errorCode(() => runForget(fx, PERSONA_A, T2))).toBe('key_ledger_transition_rejected');

    expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_A1)?.id).toBe(NODE_A1);
    expect(fx.repos.memoryFragments.getById(PERSONA_A, FRAG_A1)?.id).toBe(FRAG_A1);
    expectLedgerActiveUntouched(fx, PERSONA_A, KEY_1, 'node_payload', NODE_A1);
    expect(tombstones(fx, PERSONA_A)).toStrictEqual([]);
    expect(aftercareCount(fx, PERSONA_A)).toBe(0);
    expect(personaRow(fx, PERSONA_A)).toStrictEqual({
      epoch: 1,
      version: 0,
      updated_at: 10,
    });
  });

  it('C-02b: an owner mismatch in the ledger rolls back the entire forget transaction', () => {
    const fx = fixture();
    addKeyedNode(fx, NODE_A1, KEY_1);
    rawDb(fx)
      .prepare(
        `UPDATE memory_key_ledger
            SET owner_kind = 'fragment', owner_id = ?
          WHERE persona_id = ? AND key_pointer = ?`,
      )
      .run(FRAG_A1, PERSONA_A, KEY_1);

    expect(errorCode(() => runForget(fx, PERSONA_A, T2))).toBe('key_ledger_transition_rejected');

    expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_A1)?.id).toBe(NODE_A1);
    const row = fx.ledger.getByPointer(PERSONA_A, KEY_1);
    expect(row?.state).toBe('active');
    expect(row?.ownerKind).toBe('fragment');
    expect(row?.ownerId).toBe(FRAG_A1);
    expect(row?.updatedAt).toBe(T);
    expect(tombstones(fx, PERSONA_A)).toStrictEqual([]);
    expect(aftercareCount(fx, PERSONA_A)).toBe(0);
    expect(personaRow(fx, PERSONA_A)).toStrictEqual({
      epoch: 1,
      version: 0,
      updated_at: 10,
    });
  });

  it('C-02c: a non-active ledger state rolls back the entire forget transaction', () => {
    const fx = fixture();
    addKeyedNode(fx, NODE_A1, KEY_1);
    rawDb(fx)
      .prepare(
        `UPDATE memory_key_ledger
            SET state = 'pending_destroy', destruction_origin = 'content'
          WHERE persona_id = ? AND key_pointer = ?`,
      )
      .run(PERSONA_A, KEY_1);

    expect(errorCode(() => runForget(fx, PERSONA_A, T2))).toBe('key_ledger_transition_rejected');

    expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_A1)?.id).toBe(NODE_A1);
    const row = fx.ledger.getByPointer(PERSONA_A, KEY_1);
    expect(row?.state).toBe('pending_destroy');
    expect(row?.updatedAt).toBe(T);
    expect(tombstones(fx, PERSONA_A)).toStrictEqual([]);
    expect(aftercareCount(fx, PERSONA_A)).toBe(0);
    expect(personaRow(fx, PERSONA_A)).toStrictEqual({
      epoch: 1,
      version: 0,
      updated_at: 10,
    });
  });

  it('C-02d: an active orphan ledger row with no content row rolls back after earlier retirements', () => {
    const fx = fixture();
    addKeyedNode(fx, NODE_A1, KEY_1);
    stageKey(fx, PERSONA_A, KEY_ORPHAN);
    rawDb(fx)
      .prepare(
        `UPDATE memory_key_ledger
            SET state = 'active', owner_kind = 'node_payload', owner_id = ?,
                reservation_owner = NULL, reservation_expires_at = NULL
          WHERE persona_id = ? AND key_pointer = ?`,
      )
      .run(NODE_ORPHAN, PERSONA_A, KEY_ORPHAN);

    expect(errorCode(() => runForget(fx, PERSONA_A, T2))).toBe('key_ledger_transition_rejected');

    // KEY_1 was retired before the check, but the whole transaction rolled back.
    expectLedgerActiveUntouched(fx, PERSONA_A, KEY_1, 'node_payload', NODE_A1);
    const orphan = fx.ledger.getByPointer(PERSONA_A, KEY_ORPHAN);
    expect(orphan?.state).toBe('active');
    expect(orphan?.ownerKind).toBe('node_payload');
    expect(orphan?.ownerId).toBe(NODE_ORPHAN);
    expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_A1)?.id).toBe(NODE_A1);
    expect(tombstones(fx, PERSONA_A)).toStrictEqual([]);
    expect(aftercareCount(fx, PERSONA_A)).toBe(0);
    expect(personaRow(fx, PERSONA_A)).toStrictEqual({
      epoch: 1,
      version: 0,
      updated_at: 10,
    });
  });

  it('C-02e: a malformed content key pointer rolls back fail-closed', () => {
    const fx = fixture();
    addKeyedNode(fx, NODE_A1, KEY_1);
    rawDb(fx)
      .prepare('UPDATE memory_nodes SET key_id = ? WHERE persona_id = ? AND id = ?')
      .run('not-a-key-pointer', PERSONA_A, NODE_A1);

    expect(errorCode(() => runForget(fx, PERSONA_A, T2))).toBe('key_ledger_transition_rejected');

    expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_A1)?.id).toBe(NODE_A1);
    expectLedgerActiveUntouched(fx, PERSONA_A, KEY_1, 'node_payload', NODE_A1);
    expect(tombstones(fx, PERSONA_A)).toStrictEqual([]);
    expect(aftercareCount(fx, PERSONA_A)).toBe(0);
    expect(personaRow(fx, PERSONA_A)).toStrictEqual({
      epoch: 1,
      version: 0,
      updated_at: 10,
    });
  });

  it('C-03: an aftercare enqueue failure rolls back deletion, tombstones and ledger retirement', () => {
    const fx = fixture();
    seedRichPersonaA(fx);
    rawDb(fx).exec(
      `CREATE TRIGGER r1c1_fail_aftercare
         BEFORE INSERT ON memory_forget_aftercare
       BEGIN
         SELECT RAISE(ABORT, 'r1c1_injected_aftercare_failure');
       END`,
    );

    expect(() => runForget(fx, PERSONA_A, T2)).toThrow();
    rawDb(fx).exec('DROP TRIGGER r1c1_fail_aftercare');

    expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_A1)?.id).toBe(NODE_A1);
    expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_A2)?.id).toBe(NODE_A2);
    expect(fx.repos.memoryFragments.getById(PERSONA_A, FRAG_A1)?.id).toBe(FRAG_A1);
    expect(fx.repos.memoryFragments.getById(PERSONA_A, FRAG_A2)?.id).toBe(FRAG_A2);
    expect(fx.repos.memoryEdges.getById(PERSONA_A, EDGE_A)?.id).toBe(EDGE_A);
    expect(
      fx.repos.activationStates.listPageByPersona({ personaId: PERSONA_A }).map((r) => r.nodeId),
    ).toStrictEqual([NODE_A1, NODE_A2]);
    expectLedgerActiveUntouched(fx, PERSONA_A, KEY_1, 'node_payload', NODE_A1);
    expectLedgerActiveUntouched(fx, PERSONA_A, KEY_2, 'node_payload', NODE_A2);
    expectLedgerActiveUntouched(fx, PERSONA_A, KEY_3, 'fragment', FRAG_A1);
    expectLedgerActiveUntouched(fx, PERSONA_A, KEY_4, 'fragment', FRAG_A2);
    expect(tombstones(fx, PERSONA_A)).toStrictEqual([]);
    expect(aftercareCount(fx, PERSONA_A)).toBe(0);
    expect(personaRow(fx, PERSONA_A)).toStrictEqual({
      epoch: 1,
      version: 0,
      updated_at: 10,
    });
  });

  it('C-04: aborting at multiple transaction windows and reopening leaves no half-committed state', () => {
    const windows: Array<{ name: string; triggerSql: string }> = [
      {
        name: 'tombstone insert',
        triggerSql: `CREATE TRIGGER r1c1_abort_window
                       BEFORE INSERT ON erasure_tombstones
                     BEGIN
                       SELECT RAISE(ABORT, 'r1c1_abort_tombstone');
                     END`,
      },
      {
        name: 'ledger retirement',
        triggerSql: `CREATE TRIGGER r1c1_abort_window
                       BEFORE UPDATE OF state ON memory_key_ledger
                       WHEN NEW.state = 'pending_destroy'
                     BEGIN
                       SELECT RAISE(ABORT, 'r1c1_abort_ledger');
                     END`,
      },
      {
        name: 'aftercare enqueue',
        triggerSql: `CREATE TRIGGER r1c1_abort_window
                       BEFORE INSERT ON memory_forget_aftercare
                     BEGIN
                       SELECT RAISE(ABORT, 'r1c1_abort_aftercare');
                     END`,
      },
      {
        name: 'persona update',
        triggerSql: `CREATE TRIGGER r1c1_abort_window
                       BEFORE UPDATE OF epoch ON personas
                       WHEN NEW.epoch = OLD.epoch + 1
                     BEGIN
                       SELECT RAISE(ABORT, 'r1c1_abort_persona');
                     END`,
      },
    ];

    for (const window of windows) {
      const fx = fixture();
      seedRichPersonaA(fx);
      rawDb(fx).exec(window.triggerSql);

      // Whether the coordinator wraps the SQLite ABORT as db_error or surfaces it
      // directly, the execute-and-rollback path must leave no partial state.
      expect(() => runForget(fx, PERSONA_A, T2), window.name).toThrow();
      rawDb(fx).exec('DROP TRIGGER r1c1_abort_window');

      reopen(fx);

      expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_A1)?.id, window.name).toBe(NODE_A1);
      expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_A2)?.id, window.name).toBe(NODE_A2);
      expect(fx.repos.memoryFragments.getById(PERSONA_A, FRAG_A1)?.id, window.name).toBe(FRAG_A1);
      expect(fx.repos.memoryFragments.getById(PERSONA_A, FRAG_A2)?.id, window.name).toBe(FRAG_A2);
      expect(fx.repos.memoryEdges.getById(PERSONA_A, EDGE_A)?.id, window.name).toBe(EDGE_A);
      expect(
        fx.repos.activationStates.listPageByPersona({ personaId: PERSONA_A }).map((r) => r.nodeId),
        window.name,
      ).toStrictEqual([NODE_A1, NODE_A2]);
      expectLedgerActiveUntouched(fx, PERSONA_A, KEY_1, 'node_payload', NODE_A1);
      expectLedgerActiveUntouched(fx, PERSONA_A, KEY_4, 'fragment', FRAG_A2);
      expect(tombstones(fx, PERSONA_A), window.name).toStrictEqual([]);
      expect(aftercareCount(fx, PERSONA_A), window.name).toBe(0);
      expect(personaRow(fx, PERSONA_A), window.name).toStrictEqual({
        epoch: 1,
        version: 0,
        updated_at: 10,
      });
    }
  });

  it('C-04: an abrupt process kill before COMMIT rolls back on reopen (real process crash)', () => {
    const fx = fixture();
    seedRichPersonaA(fx);
    rawDb(fx).exec('CREATE TABLE r1c1_probe (note TEXT)');
    fx.store.close();

    const script = `
      const { DatabaseSync } = require('node:sqlite');
      const db = new DatabaseSync(process.env.R1C1_CRASH_DB);
      db.exec('PRAGMA foreign_keys = ON');
      const personaId = process.env.R1C1_CRASH_PERSONA;
      const now = Number(process.env.R1C1_CRASH_NOW);
      db.exec("INSERT INTO r1c1_probe (note) VALUES ('started')");
      db.exec('BEGIN IMMEDIATE');
      const nodes = db.prepare('SELECT id FROM memory_nodes WHERE persona_id = ? ORDER BY id ASC').all(personaId);
      db.prepare('DELETE FROM memory_edges WHERE persona_id = ?').run(personaId);
      db.prepare('DELETE FROM memory_fragments WHERE persona_id = ?').run(personaId);
      db.prepare('DELETE FROM memory_nodes WHERE persona_id = ?').run(personaId);
      db.prepare('DELETE FROM activation_states WHERE persona_id = ?').run(personaId);
      const ins = db.prepare(
        'INSERT INTO erasure_tombstones (persona_id, node_id, erase_epoch, erased_at, reason_code) VALUES (?, ?, ?, ?, ?) ON CONFLICT (persona_id, node_id) DO NOTHING'
      );
      for (const node of nodes) ins.run(personaId, node.id, 2, now, 'crash_probe');
      db.prepare(
        "UPDATE memory_key_ledger SET state = 'pending_destroy', destruction_origin = 'content', updated_at = ? WHERE persona_id = ? AND domain = 'subjective' AND state = 'active'"
      ).run(now, personaId);
      db.prepare(
        "INSERT INTO memory_forget_aftercare (persona_id, erase_epoch, steps_pending, claimed_by, claimed_at, claim_generation, attempts, next_attempt_at, last_error_code, last_failed_at, created_at, updated_at) VALUES (?, 2, 'checkpoint', NULL, NULL, 0, 0, NULL, NULL, NULL, ?, ?)"
      ).run(personaId, now, now);
      db.prepare('UPDATE personas SET epoch = 2, version = version + 1, updated_at = ? WHERE id = ?').run(now, personaId);
      process.kill(process.pid, 'SIGKILL');
    `;

    const child = spawnSync(process.execPath, ['-e', script], {
      env: {
        ...process.env,
        R1C1_CRASH_DB: fx.file,
        R1C1_CRASH_PERSONA: PERSONA_A,
        R1C1_CRASH_NOW: String(T2),
      },
      encoding: 'utf8',
    });
    expect(child.error).toBeUndefined();
    expect(child.status !== 0 || child.signal !== null).toBe(true);

    reopen(fx);
    const probeRows = rawDb(fx).prepare('SELECT note FROM r1c1_probe').all() as Array<{
      note: string;
    }>;
    expect(probeRows.map((row) => ({ ...row }))).toStrictEqual([{ note: 'started' }]);

    expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_A1)?.id).toBe(NODE_A1);
    expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_A2)?.id).toBe(NODE_A2);
    expect(fx.repos.memoryFragments.getById(PERSONA_A, FRAG_A1)?.id).toBe(FRAG_A1);
    expect(fx.repos.memoryFragments.getById(PERSONA_A, FRAG_A2)?.id).toBe(FRAG_A2);
    expect(fx.repos.memoryEdges.getById(PERSONA_A, EDGE_A)?.id).toBe(EDGE_A);
    expect(
      fx.repos.activationStates.listPageByPersona({ personaId: PERSONA_A }).map((r) => r.nodeId),
    ).toStrictEqual([NODE_A1, NODE_A2]);
    expectLedgerActiveUntouched(fx, PERSONA_A, KEY_1, 'node_payload', NODE_A1);
    expectLedgerActiveUntouched(fx, PERSONA_A, KEY_3, 'fragment', FRAG_A1);
    expect(tombstones(fx, PERSONA_A)).toStrictEqual([]);
    expect(aftercareCount(fx, PERSONA_A)).toBe(0);
    expect(personaRow(fx, PERSONA_A)).toStrictEqual({
      epoch: 1,
      version: 0,
      updated_at: 10,
    });
  });

  it('C-05: a missing persona performs no writes and returns null', () => {
    const fx = fixture();
    seedRichPersonaA(fx);
    const before = rawDb(fx)
      .prepare(
        `SELECT (SELECT COUNT(*) FROM erasure_tombstones) AS tombstones,
                (SELECT COUNT(*) FROM memory_forget_aftercare) AS aftercare,
                (SELECT COUNT(*) FROM memory_key_ledger) AS ledger`,
      )
      .get() as Record<string, number>;

    expect(runForget(fx, PERSONA_MISSING, T2)).toBeNull();

    const after = rawDb(fx)
      .prepare(
        `SELECT (SELECT COUNT(*) FROM erasure_tombstones) AS tombstones,
                (SELECT COUNT(*) FROM memory_forget_aftercare) AS aftercare,
                (SELECT COUNT(*) FROM memory_key_ledger) AS ledger`,
      )
      .get() as Record<string, number>;
    expect(after).toStrictEqual(before);
    expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_A1)?.id).toBe(NODE_A1);
    expectLedgerActiveUntouched(fx, PERSONA_A, KEY_1, 'node_payload', NODE_A1);
    expect(personaRow(fx, PERSONA_A)).toStrictEqual({
      epoch: 1,
      version: 0,
      updated_at: 10,
    });
  });

  it('C-06: repeated forget advances epoch/version each time and keeps old aftercare tasks', () => {
    const fx = fixture();
    addKeyedNode(fx, NODE_A1, KEY_1);
    addKeyedNode(fx, NODE_A2, KEY_2);

    const first = runForget(fx, PERSONA_A, T2);
    expect(first).toMatchObject({
      previousEpoch: 1,
      epoch: 2,
      eraseEpoch: 2,
      version: 1,
      deletedNodes: 2,
      tombstonesWritten: 2,
      retiredKeyPointers: [KEY_1, KEY_2],
    });
    const firstAftercare = fx.aftercare.get(PERSONA_A, 2);
    expect(firstAftercare?.stepsPending).toBe('checkpoint');

    const thirdNow = T2 + 500;
    const second = runForget(fx, PERSONA_A, thirdNow);
    expect(second).toMatchObject({
      previousEpoch: 2,
      epoch: 3,
      eraseEpoch: 3,
      version: 2,
      deletedNodes: 0,
      deletedFragments: 0,
      deletedEdges: 0,
      clearedActivationStates: 0,
      tombstonesWritten: 0,
      retiredKeyPointers: [],
    });

    expect(tombstones(fx, PERSONA_A)).toHaveLength(2);
    expect(tombstones(fx, PERSONA_A).every((row) => row['erase_epoch'] === 2)).toBe(true);
    expect(aftercareCount(fx, PERSONA_A)).toBe(2);
    expect(fx.aftercare.get(PERSONA_A, 2)).toStrictEqual(firstAftercare);
    const secondAftercare = fx.aftercare.get(PERSONA_A, 3);
    expect(secondAftercare?.stepsPending).toBe('checkpoint');
    expect(secondAftercare?.createdAt).toBe(thirdNow);
    expect(secondAftercare?.updatedAt).toBe(thirdNow);
    expectPendingDestroy(fx, PERSONA_A, KEY_1, 'node_payload', NODE_A1, T2);
    expectPendingDestroy(fx, PERSONA_A, KEY_2, 'node_payload', NODE_A2, T2);
    expect(personaRow(fx, PERSONA_A)).toStrictEqual({
      epoch: 3,
      version: 2,
      updated_at: thirdNow,
    });
  });

  it('C-07: staged, abandoned and factual rows keep their original responsibility and data', () => {
    const fx = fixture();
    addKeyedNode(fx, NODE_A1, KEY_1);
    stageKey(fx, PERSONA_A, KEY_STAGED);
    const abandonOwner = stageKey(fx, PERSONA_A, KEY_ABANDONED);
    expect(
      fx.ledger.abandon({
        personaId: PERSONA_A,
        keyPointer: KEY_ABANDONED,
        reservationOwner: abandonOwner,
      }),
    ).toBe(true);
    addFactual(fx, RECORD_A, PERSONA_A, FACTUAL_KEY);
    const stagedBefore = fx.ledger.getByPointer(PERSONA_A, KEY_STAGED);
    const abandonedBefore = fx.ledger.getByPointer(PERSONA_A, KEY_ABANDONED);
    const factualBefore = fx.repos.factualRecords.getById(PERSONA_A, RECORD_A);

    const result = runForget(fx, PERSONA_A, T2);
    expect(result?.retiredKeyPointers).toStrictEqual([KEY_1]);

    expect(fx.ledger.getByPointer(PERSONA_A, KEY_STAGED)).toStrictEqual(stagedBefore);
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_ABANDONED)).toStrictEqual(abandonedBefore);
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_STAGED)?.state).toBe('staged');
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_ABANDONED)?.state).toBe('abandoned');
    expect(fx.repos.factualRecords.getById(PERSONA_A, RECORD_A)).toStrictEqual(factualBefore);
    expectPendingDestroy(fx, PERSONA_A, KEY_1, 'node_payload', NODE_A1, T2);
    expect(fx.aftercare.get(PERSONA_A, 2)?.stepsPending).toBe('checkpoint');
  });

  it('C1-08: unkeyed nodes are deleted and receive tombstones without ledger entries', () => {
    const fx = fixture();
    addUnkeyedNode(fx, NODE_A3);
    addKeyedNode(fx, NODE_A1, KEY_1);

    const result = runForget(fx, PERSONA_A, T2);

    expect(result).toMatchObject({
      deletedNodes: 2,
      tombstonesWritten: 2,
      retiredKeyPointers: [KEY_1],
    });
    expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_A3)).toBeNull();
    expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_A1)).toBeNull();
    expect(tombstones(fx, PERSONA_A)).toStrictEqual([
      { node_id: NODE_A1, erase_epoch: 2, erased_at: T2, reason_code: 'user_request' },
      { node_id: NODE_A3, erase_epoch: 2, erased_at: T2, reason_code: 'user_request' },
    ]);
    expect(fx.ledger.listByPersona(PERSONA_A)).toHaveLength(1);
    expectPendingDestroy(fx, PERSONA_A, KEY_1, 'node_payload', NODE_A1, T2);
  });

  it('C1-09: forgetting one persona does not touch another persona content, ledger, aftercare or factual data', () => {
    const fx = fixture();
    seedRichPersonaA(fx);
    seedPersonaB(fx);
    const bNode1 = fx.repos.memoryNodes.getById(PERSONA_B, NODE_B1);
    const bNode2 = fx.repos.memoryNodes.getById(PERSONA_B, NODE_B2);
    const bFrag = fx.repos.memoryFragments.getById(PERSONA_B, FRAG_B1);
    const bEdge = fx.repos.memoryEdges.getById(PERSONA_B, EDGE_B);
    const bActivation = fx.repos.activationStates.listPageByPersona({ personaId: PERSONA_B });
    const bFactual = fx.repos.factualRecords.getById(PERSONA_B, RECORD_B);
    const bLedger1 = fx.ledger.getByPointer(PERSONA_B, KEY_B1);
    const bLedger2 = fx.ledger.getByPointer(PERSONA_B, KEY_2);
    const bLedger3 = fx.ledger.getByPointer(PERSONA_B, KEY_B2);

    const result = runForget(fx, PERSONA_A, T2);
    expect(result?.retiredKeyPointers).toStrictEqual([KEY_1, KEY_2, KEY_3, KEY_4]);

    expect(fx.repos.memoryNodes.getById(PERSONA_B, NODE_B1)).toStrictEqual(bNode1);
    expect(fx.repos.memoryNodes.getById(PERSONA_B, NODE_B2)).toStrictEqual(bNode2);
    expect(fx.repos.memoryFragments.getById(PERSONA_B, FRAG_B1)).toStrictEqual(bFrag);
    expect(fx.repos.memoryEdges.getById(PERSONA_B, EDGE_B)).toStrictEqual(bEdge);
    expect(fx.repos.activationStates.listPageByPersona({ personaId: PERSONA_B })).toStrictEqual(
      bActivation,
    );
    expect(fx.repos.factualRecords.getById(PERSONA_B, RECORD_B)).toStrictEqual(bFactual);
    expect(fx.ledger.getByPointer(PERSONA_B, KEY_B1)).toStrictEqual(bLedger1);
    expect(fx.ledger.getByPointer(PERSONA_B, KEY_2)).toStrictEqual(bLedger2);
    expect(fx.ledger.getByPointer(PERSONA_B, KEY_B2)).toStrictEqual(bLedger3);
    expect(bLedger1?.state).toBe('active');
    expect(aftercareCount(fx, PERSONA_B)).toBe(0);
    expect(tombstones(fx, PERSONA_B)).toStrictEqual([]);
    expect(personaRow(fx, PERSONA_B)).toStrictEqual({
      epoch: 1,
      version: 0,
      updated_at: 10,
    });
    expect(personaRow(fx, PERSONA_A)).toStrictEqual({
      epoch: 2,
      version: 1,
      updated_at: T2,
    });
  });

  it('C1-10: a persona CAS conflict rolls back all earlier changes', () => {
    const fx = fixture();
    addKeyedNode(fx, NODE_A1, KEY_1);
    addKeyedFragment(fx, FRAG_A1, NODE_A1, KEY_3);
    // Simulate a concurrent version bump observed between the in-tx read and
    // the guarded persona UPDATE without violating the write lock.
    rawDb(fx).exec(
      `CREATE TRIGGER r1c1_bump_version
         AFTER INSERT ON erasure_tombstones
       BEGIN
         UPDATE personas SET version = version + 1 WHERE id = NEW.persona_id;
       END`,
    );

    expect(errorCode(() => runForget(fx, PERSONA_A, T2))).toBe('db_error');
    rawDb(fx).exec('DROP TRIGGER r1c1_bump_version');

    expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_A1)?.id).toBe(NODE_A1);
    expect(fx.repos.memoryFragments.getById(PERSONA_A, FRAG_A1)?.id).toBe(FRAG_A1);
    expectLedgerActiveUntouched(fx, PERSONA_A, KEY_1, 'node_payload', NODE_A1);
    expectLedgerActiveUntouched(fx, PERSONA_A, KEY_3, 'fragment', FRAG_A1);
    expect(tombstones(fx, PERSONA_A)).toStrictEqual([]);
    expect(aftercareCount(fx, PERSONA_A)).toBe(0);
    expect(personaRow(fx, PERSONA_A)).toStrictEqual({
      epoch: 1,
      version: 0,
      updated_at: 10,
    });
  });

  it('C1-11: internal result lists exactly the retired pointers and erase epoch in deterministic order', () => {
    const fx = fixture();
    addUnkeyedNode(fx, NODE_A3);
    addKeyedNode(fx, NODE_A2, KEY_2);
    addKeyedNode(fx, NODE_A1, KEY_1);
    addKeyedFragment(fx, FRAG_A2, NODE_A2, KEY_4);
    addKeyedFragment(fx, FRAG_A1, NODE_A1, KEY_3);
    seedPersonaB(fx);

    const result = runForget(fx, PERSONA_A, T2);

    expect(result?.retiredKeyPointers).toStrictEqual([KEY_1, KEY_2, KEY_3, KEY_4]);
    expect(result?.eraseEpoch).toBe(result?.epoch);
    expect(result?.eraseEpoch).toBe(2);
    expect(result?.tombstonesWritten).toBe(3);
    expect(result?.retiredKeyPointers).not.toContain(KEY_B1);
    expect(result?.retiredKeyPointers).not.toContain(KEY_B2);
    expect(fx.aftercare.get(PERSONA_A, result?.eraseEpoch ?? 0)?.stepsPending).toBe('checkpoint');
  });

  it('C1-12: every transaction write uses the single in-transaction time sample', () => {
    const fx = fixture();
    addKeyedNode(fx, NODE_A1, KEY_1);
    addKeyedFragment(fx, FRAG_A1, NODE_A1, KEY_3);
    stageKey(fx, PERSONA_A, KEY_STAGED);
    const ledgerCreated1 = fx.ledger.getByPointer(PERSONA_A, KEY_1)?.createdAt;
    const ledgerCreated3 = fx.ledger.getByPointer(PERSONA_A, KEY_3)?.createdAt;
    const stagedBefore = fx.ledger.getByPointer(PERSONA_A, KEY_STAGED);

    const sampledNow = T + 123_456;
    runForget(fx, PERSONA_A, sampledNow);

    expect(tombstones(fx, PERSONA_A)).toStrictEqual([
      { node_id: NODE_A1, erase_epoch: 2, erased_at: sampledNow, reason_code: 'user_request' },
    ]);
    const retired1 = fx.ledger.getByPointer(PERSONA_A, KEY_1);
    const retired3 = fx.ledger.getByPointer(PERSONA_A, KEY_3);
    expect(retired1?.updatedAt).toBe(sampledNow);
    expect(retired3?.updatedAt).toBe(sampledNow);
    expect(retired1?.createdAt).toBe(ledgerCreated1);
    expect(retired3?.createdAt).toBe(ledgerCreated3);
    const aftercare = fx.aftercare.get(PERSONA_A, 2);
    expect(aftercare?.createdAt).toBe(sampledNow);
    expect(aftercare?.updatedAt).toBe(sampledNow);
    expect(personaRow(fx, PERSONA_A)).toStrictEqual({
      epoch: 2,
      version: 1,
      updated_at: sampledNow,
    });
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_STAGED)).toStrictEqual(stagedBefore);
  });
});
