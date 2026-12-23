/**
 * erasure_tombstones repository + transaction-scoped persona erase primitive
 * (SH-013 E7).
 *
 * The primitive only uses the guarded write transaction handle; all forgetting
 * orchestration (checkpoint, key destruction, cache invalidation) lives in
 * memory-dynamics. No content/ciphertext/key is read or returned here.
 */

import type { MemoryNodeId, PersonaId } from '@soul-harness/contracts';

import { allRows, oneRow } from '../db/rows.js';
import { readDatabaseOf } from '../db/read.js';
import type { Store } from '../db/store.js';
import { PersistenceError } from '../errors.js';
import { camelizeRow } from '../mapping.js';
import { withWrite, type Tx } from '../tx/coordinator.js';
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

export interface ForgetPersonaTxResult {
  readonly personaId: PersonaId;
  readonly previousEpoch: number;
  readonly epoch: number;
  readonly version: number;
  readonly deletedNodes: number;
  readonly deletedFragments: number;
  readonly deletedEdges: number;
  readonly clearedActivationStates: number;
  readonly tombstonesWritten: number;
}

/**
 * Deletes one persona's subjective graph, writes tombstones, clears
 * activation_states and advances persona epoch/version inside the caller's
 * single `withWrite` transaction. Returns null when the persona does not exist.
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

  const nodeRows = allRows<Record<string, unknown>>(
    tx.prepare('SELECT id FROM memory_nodes WHERE persona_id = ? ORDER BY id ASC'),
    input.personaId,
  );
  const nodeIds = nodeRows.map((row) => row['id'] as MemoryNodeId);

  const deletedEdges = Number(
    tx.prepare('DELETE FROM memory_edges WHERE persona_id = ?').run(input.personaId).changes,
  );
  const deletedFragments = Number(
    tx.prepare('DELETE FROM memory_fragments WHERE persona_id = ?').run(input.personaId).changes,
  );
  const deletedNodes = Number(
    tx.prepare('DELETE FROM memory_nodes WHERE persona_id = ?').run(input.personaId).changes,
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
      input.now,
      input.reasonCode ?? null,
    );
    tombstonesWritten += Number(result.changes);
  }

  const updated = Number(
    tx
      .prepare(
        `UPDATE personas
          SET epoch = ?, version = version + 1, updated_at = ?
        WHERE id = ? AND epoch = ? AND version = ?`,
      )
      .run(nextEpoch, input.now, input.personaId, previousEpoch, previousVersion).changes,
  );
  if (updated !== 1) {
    throw new PersistenceError('db_error', 'persona epoch update conflicted');
  }

  return {
    personaId: input.personaId,
    previousEpoch,
    epoch: nextEpoch,
    version: previousVersion + 1,
    deletedNodes,
    deletedFragments,
    deletedEdges,
    clearedActivationStates,
    tombstonesWritten,
  };
}
