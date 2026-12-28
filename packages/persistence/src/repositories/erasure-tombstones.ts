/**
 * erasure_tombstones repository + transaction-scoped persona erase primitive
 * (SH-013 E7).
 *
 * The primitive only uses the guarded write transaction handle. It atomically
 * deletes the graph, writes tombstones, retires subjective content keys in the
 * B1 ledger, enqueues the checkpoint aftercare task and advances persona
 * epoch/version. Actual key destruction, checkpoint execution and cache
 * invalidation remain post-commit orchestration in memory-dynamics. No
 * content/ciphertext/key material is read or returned here.
 */

import type { MemoryNodeId, PersonaId } from '@soul-harness/contracts';

import { allRows, oneRow } from '../db/rows.js';
import { readDatabaseOf } from '../db/read.js';
import type { Store } from '../db/store.js';
import { PersistenceError } from '../errors.js';
import { isKeyPointerFor } from '../keys/pointer.js';
import { camelizeRow } from '../mapping.js';
import { withWrite, type Tx } from '../tx/coordinator.js';
import { enqueueAftercareInTx } from './memory-forget-aftercare.js';
import { retireContentKeyInTx } from './memory-key-ledger.js';
import { assertLimit } from './shared.js';
import { assertMemoryNodeId, assertPersonaId, assertSafeNonNegativeInt } from './p3-shared.js';

const COLUMNS = 'persona_id, node_id, erase_epoch, erased_at, reason_code';

export interface ErasureTombstoneRow {
  readonly personaId: PersonaId;
  readonly nodeId: MemoryNodeId;
  readonly eraseEpoch: number;
  readonly erasedAt: number;
  readonly reasonCode: string | null;
}

export interface InsertErasureTombstoneInput {
  readonly personaId: PersonaId;
  readonly nodeId: MemoryNodeId;
  readonly eraseEpoch: number;
  readonly erasedAt: number;
  readonly reasonCode?: string | null;
}

export interface ListErasureTombstonePageInput {
  readonly personaId: PersonaId;
  readonly afterNodeId?: MemoryNodeId;
  readonly limit?: number;
}

function mapRow(raw: Readonly<Record<string, unknown>>): ErasureTombstoneRow {
  const row = camelizeRow<Record<string, unknown>>(raw);
  return {
    personaId: row['personaId'] as PersonaId,
    nodeId: row['nodeId'] as MemoryNodeId,
    eraseEpoch: Number(row['eraseEpoch']),
    erasedAt: Number(row['erasedAt']),
    reasonCode: (row['reasonCode'] as string | null) ?? null,
  };
}

function assertReasonCode(value: unknown): asserts value is string | null | undefined {
  if (value !== undefined && value !== null && typeof value !== 'string') {
    throw new PersistenceError('invalid_argument', 'reasonCode must be a string or null', {
      details: { field: 'reasonCode' },
    });
  }
}

export function createErasureTombstoneRepository(store: Store) {
  return {
    insert(input: InsertErasureTombstoneInput): ErasureTombstoneRow {
      assertPersonaId(input.personaId);
      assertMemoryNodeId(input.nodeId, 'nodeId');
      assertSafeNonNegativeInt(input.eraseEpoch, 'eraseEpoch');
      assertSafeNonNegativeInt(input.erasedAt, 'erasedAt');
      assertReasonCode(input.reasonCode);
      return withWrite(store, (tx) => {
        tx.prepare(
          `INSERT INTO erasure_tombstones (persona_id, node_id, erase_epoch, erased_at, reason_code)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (persona_id, node_id) DO NOTHING`,
        ).run(
          input.personaId,
          input.nodeId,
          input.eraseEpoch,
          input.erasedAt,
          input.reasonCode ?? null,
        );
        const raw = oneRow<Record<string, unknown>>(
          tx.prepare(
            `SELECT ${COLUMNS} FROM erasure_tombstones WHERE persona_id = ? AND node_id = ?`,
          ),
          input.personaId,
          input.nodeId,
        );
        if (raw === undefined) {
          throw new PersistenceError('db_error', 'erasure tombstone insert produced no row');
        }
        return mapRow(raw);
      });
    },

    getById(personaId: PersonaId, nodeId: MemoryNodeId): ErasureTombstoneRow | null {
      assertPersonaId(personaId);
      assertMemoryNodeId(nodeId, 'nodeId');
      const raw = oneRow<Record<string, unknown>>(
        readDatabaseOf(store).prepare(
          `SELECT ${COLUMNS} FROM erasure_tombstones WHERE persona_id = ? AND node_id = ?`,
        ),
        personaId,
        nodeId,
      );
      return raw === undefined ? null : mapRow(raw);
    },

    listPageByPersona(input: ListErasureTombstonePageInput): readonly ErasureTombstoneRow[] {
      assertPersonaId(input.personaId);
      if (input.afterNodeId !== undefined) {
        assertMemoryNodeId(input.afterNodeId, 'afterNodeId');
      }
      const limit = assertLimit(input.limit);
      const conditions = ['persona_id = ?'];
      const params: Array<string | number> = [input.personaId];
      if (input.afterNodeId !== undefined) {
        conditions.push('node_id > ?');
        params.push(input.afterNodeId);
      }
      params.push(limit);
      const rows = allRows<Record<string, unknown>>(
        readDatabaseOf(store).prepare(
          `SELECT ${COLUMNS} FROM erasure_tombstones
            WHERE ${conditions.join(' AND ')}
            ORDER BY node_id ASC LIMIT ?`,
        ),
        ...params,
      );
      return rows.map(mapRow);
    },
  };
}

export type ErasureTombstoneRepository = ReturnType<typeof createErasureTombstoneRepository>;

export interface ForgetPersonaTxInput {
  readonly personaId: PersonaId;
  readonly now: number;
  readonly reasonCode?: string | null;
}

function assertRetirableKeyPointer(value: unknown, personaId: PersonaId): string {
  if (typeof value !== 'string' || !isKeyPointerFor('subjective', value)) {
    throw new PersistenceError(
      'key_ledger_transition_rejected',
      'content key pointer is not a valid subjective pointer',
      { details: { personaId, reason: 'invalid_key_pointer' } },
    );
  }
  return value;
}

type RetirableOwnerKind = 'node_payload' | 'fragment';

interface RetirableContentKey {
  readonly keyPointer: string;
  readonly ownerKind: RetirableOwnerKind;
  readonly ownerId: string;
}

function assertActiveLedgerMatchesContent(
  activeLedgerRows: readonly Readonly<Record<string, unknown>>[],
  expected: readonly RetirableContentKey[],
  personaId: PersonaId,
): void {
  const activeByPointer = new Map<string, Readonly<Record<string, unknown>>>();
  for (const row of activeLedgerRows) {
    const keyPointer = row['key_pointer'];
    if (typeof keyPointer !== 'string') {
      throw new PersistenceError(
        'key_ledger_transition_rejected',
        'active ledger row has an invalid key pointer',
        { details: { personaId, reason: 'invalid_ledger_key_pointer' } },
      );
    }
    activeByPointer.set(keyPointer, row);
  }
  for (const item of expected) {
    const ledger = activeByPointer.get(item.keyPointer);
    if (ledger === undefined) {
      throw new PersistenceError(
        'key_ledger_transition_rejected',
        'content key pointer has no active ledger row',
        { details: { personaId, reason: 'missing_active_ledger' } },
      );
    }
    if (ledger['owner_kind'] !== item.ownerKind || ledger['owner_id'] !== item.ownerId) {
      throw new PersistenceError(
        'key_ledger_transition_rejected',
        'content key ledger owner does not match the content row',
        { details: { personaId, reason: 'owner_mismatch' } },
      );
    }
  }
  if (activeByPointer.size !== expected.length) {
    throw new PersistenceError(
      'key_ledger_transition_rejected',
      'active key ledger row remains without a content row',
      { details: { personaId, reason: 'active_ledger_without_content' } },
    );
  }
}

export interface ForgetPersonaTxResult {
  readonly personaId: PersonaId;
  readonly previousEpoch: number;
  readonly epoch: number;
  readonly eraseEpoch: number;
  readonly version: number;
  readonly deletedNodes: number;
  readonly deletedFragments: number;
  readonly deletedEdges: number;
  readonly clearedActivationStates: number;
  readonly tombstonesWritten: number;
  /** Exact subjective key pointers retired in this transaction, in retire order. */
  readonly retiredKeyPointers: readonly string[];
}

/**
 * Deletes one persona's subjective graph, writes tombstones, clears
 * activation_states, retires every deleted content key in the B1 ledger,
 * enqueues the checkpoint aftercare task and advances persona epoch/version
 * inside the caller's single `withWrite` transaction. Returns null when the
 * persona does not exist.
 *
 * Every step is fail-closed: a missing/non-active/mismatched ledger row, an
 * active ledger row left without content, a failed aftercare enqueue or a lost
 * persona CAS aborts and rolls back the entire transaction.
 */
export function forgetPersonaRecordsInTx(
  tx: Tx,
  input: ForgetPersonaTxInput,
): ForgetPersonaTxResult | null {
  assertPersonaId(input.personaId);
  assertSafeNonNegativeInt(input.now, 'now');
  assertReasonCode(input.reasonCode);

  const personaRaw = oneRow<Record<string, unknown>>(
    tx.prepare('SELECT epoch, version FROM personas WHERE id = ?'),
    input.personaId,
  );
  if (personaRaw === undefined) {
    return null;
  }
  const previousEpoch = Number(personaRaw['epoch']);
  const previousVersion = Number(personaRaw['version']);
  const nextEpoch = previousEpoch + 1;
  const now = input.now;
  const clock = { now: () => now };

  // Collect all node ids (for tombstones, including unkeyed nodes) plus the
  // exact keyed content rows before any delete, inside this write transaction.
  const nodeRows = allRows<Record<string, unknown>>(
    tx.prepare('SELECT id, key_id FROM memory_nodes WHERE persona_id = ? ORDER BY id ASC'),
    input.personaId,
  );
  const nodeIds = nodeRows.map((row) => row['id'] as MemoryNodeId);
  const nodeKeyRows = nodeRows
    .filter((row) => row['key_id'] !== null && row['key_id'] !== undefined)
    .map((row) => ({
      keyPointer: assertRetirableKeyPointer(row['key_id'], input.personaId),
      ownerId: row['id'] as string,
    }));
  const fragmentKeyRows = allRows<Record<string, unknown>>(
    tx.prepare(
      `SELECT id, key_id FROM memory_fragments
        WHERE persona_id = ? AND key_id IS NOT NULL
        ORDER BY id ASC`,
    ),
    input.personaId,
  ).map((row) => ({
    keyPointer: assertRetirableKeyPointer(row['key_id'], input.personaId),
    ownerId: row['id'] as string,
  }));

  // Snapshot the active subjective ledger rows before deleting any content and
  // prove a one-to-one match with the exact rows that will be retired (OD-21).
  const expectedRetirements: RetirableContentKey[] = [
    ...nodeKeyRows.map((row) => ({
      keyPointer: row.keyPointer,
      ownerKind: 'node_payload' as const,
      ownerId: row.ownerId,
    })),
    ...fragmentKeyRows.map((row) => ({
      keyPointer: row.keyPointer,
      ownerKind: 'fragment' as const,
      ownerId: row.ownerId,
    })),
  ];
  const activeLedgerRows = allRows<Record<string, unknown>>(
    tx.prepare(
      `SELECT key_pointer, owner_kind, owner_id FROM memory_key_ledger
        WHERE persona_id = ? AND domain = 'subjective' AND state = 'active'
        ORDER BY key_pointer ASC`,
    ),
    input.personaId,
  );
  assertActiveLedgerMatchesContent(activeLedgerRows, expectedRetirements, input.personaId);

  const deletedEdges = Number(
    tx.prepare('DELETE FROM memory_edges WHERE persona_id = ?').run(input.personaId).changes,
  );
  const deletedFragments = Number(
    tx.prepare('DELETE FROM memory_fragments WHERE persona_id = ?').run(input.personaId).changes,
  );
  const deletedNodes = Number(
    tx.prepare('DELETE FROM memory_nodes WHERE persona_id = ?').run(input.personaId).changes,
  );
  // A new epoch must start with no committed observation history.
  tx.prepare('DELETE FROM memory_consolidation_watermarks WHERE persona_id = ?').run(
    input.personaId,
  );
  const clearedActivationStates = Number(
    tx.prepare('DELETE FROM activation_states WHERE persona_id = ?').run(input.personaId).changes,
  );

  const insertTombstone = tx.prepare(
    `INSERT INTO erasure_tombstones (persona_id, node_id, erase_epoch, erased_at, reason_code)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (persona_id, node_id) DO NOTHING`,
  );
  let tombstonesWritten = 0;
  for (const nodeId of nodeIds) {
    const result = insertTombstone.run(
      input.personaId,
      nodeId,
      nextEpoch,
      now,
      input.reasonCode ?? null,
    );
    tombstonesWritten += Number(result.changes);
  }

  // Retire every deleted content key in the B1 ledger, fail-closed.
  const retiredKeyPointers: string[] = [];
  for (const row of expectedRetirements) {
    retireContentKeyInTx(
      tx,
      {
        personaId: input.personaId,
        keyPointer: row.keyPointer,
        ownerKind: row.ownerKind,
        ownerId: row.ownerId,
      },
      clock,
    );
    retiredKeyPointers.push(row.keyPointer);
  }

  // OD-21(A): no active subjective ledger row may remain for this persona
  // without a content row retired in this transaction.
  const leftoverActive = oneRow<Record<string, unknown>>(
    tx.prepare(
      `SELECT key_pointer FROM memory_key_ledger
        WHERE persona_id = ? AND domain = 'subjective' AND state = 'active'
        ORDER BY key_pointer ASC LIMIT 1`,
    ),
    input.personaId,
  );
  if (leftoverActive !== undefined) {
    throw new PersistenceError(
      'key_ledger_transition_rejected',
      'active key ledger row remains without a retiring content row',
      { details: { personaId: input.personaId, reason: 'active_ledger_without_content' } },
    );
  }

  // OD-18(A)/OD-19(A): explicit checkpoint-only aftercare; key destruction is
  // tracked by the ledger rows above, not by a domain-wide aftercare hook.
  enqueueAftercareInTx(
    tx,
    {
      personaId: input.personaId,
      eraseEpoch: nextEpoch,
      stepsPending: 'checkpoint',
    },
    clock,
  );

  const updated = Number(
    tx
      .prepare(
        `UPDATE personas
          SET epoch = ?, version = version + 1, updated_at = ?
        WHERE id = ? AND epoch = ? AND version = ?`,
      )
      .run(nextEpoch, now, input.personaId, previousEpoch, previousVersion).changes,
  );
  if (updated !== 1) {
    throw new PersistenceError('db_error', 'persona epoch update conflicted');
  }

  return {
    personaId: input.personaId,
    previousEpoch,
    epoch: nextEpoch,
    eraseEpoch: nextEpoch,
    version: previousVersion + 1,
    deletedNodes,
    deletedFragments,
    deletedEdges,
    clearedActivationStates,
    tombstonesWritten,
    retiredKeyPointers,
  };
}
