/**
 * memory_fragments repository (SH-013 E2 D5).
 *
 * Fragments belong to a node and keep `(node_id, ordinal)` unique via
 * `ux_fragments_node_ordinal` (Owner R1). Rows carry ciphertext + key pointer;
 * text views are E3/E6 concerns. All by-id access is persona-scoped.
 */

import type { MemoryFragmentId, MemoryNodeId, PersonaId } from '@soul-harness/contracts';

import { allRows, oneRow, type StatementSource } from '../db/rows.js';
import { readDatabaseOf } from '../db/read.js';
import type { Store } from '../db/store.js';
import { isKeyPointerFor } from '../keys/pointer.js';
import { camelizeRow } from '../mapping.js';
import { withWrite } from '../tx/coordinator.js';
import type { MemoryFragmentRow } from '../types/rows.js';
import { assertLimit } from './shared.js';
import {
  assertMemoryFragmentId,
  assertMemoryNodeId,
  assertNullableBytes,
  assertPersonaId,
  assertSafeNonNegativeInt,
  invalidArgument,
} from './p3-shared.js';

const COLUMNS = 'id, persona_id, node_id, ordinal, content_enc, key_id';

export interface InsertMemoryFragmentInput {
  readonly id: MemoryFragmentId;
  readonly personaId: PersonaId;
  readonly nodeId: MemoryNodeId;
  readonly ordinal: number;
  readonly contentEnc?: Uint8Array | null;
  readonly keyId?: string | null;
}

function assertKeyId(value: unknown, field: string): asserts value is string | null {
  if (value === null) {
    return;
  }
  if (!isKeyPointerFor('subjective', value)) {
    invalidArgument(field, 'must be a subjective key pointer or null');
  }
}

function assertInsertInput(input: InsertMemoryFragmentInput): void {
  assertMemoryFragmentId(input.id);
  assertPersonaId(input.personaId);
  assertMemoryNodeId(input.nodeId, 'nodeId');
  assertSafeNonNegativeInt(input.ordinal, 'ordinal');
  if (input.contentEnc !== undefined && input.contentEnc !== null) {
    assertNullableBytes(input.contentEnc, 'contentEnc');
  }
  if (input.keyId !== undefined) {
    assertKeyId(input.keyId, 'keyId');
  }
}

function mapRow(raw: Readonly<Record<string, unknown>>): MemoryFragmentRow {
  const row = camelizeRow<Record<string, unknown>>(raw);
  return {
    id: row['id'] as MemoryFragmentId,
    personaId: row['personaId'] as PersonaId,
    nodeId: row['nodeId'] as MemoryNodeId,
    ordinal: Number(row['ordinal']),
    contentEnc: (row['contentEnc'] as Uint8Array | null) ?? null,
    keyId: (row['keyId'] as string | null) ?? null,
  };
}

function selectById(
  source: StatementSource,
  personaId: PersonaId,
  id: MemoryFragmentId,
): MemoryFragmentRow | null {
  const raw = oneRow<Record<string, unknown>>(
    source.prepare(`SELECT ${COLUMNS} FROM memory_fragments WHERE persona_id = ? AND id = ?`),
    personaId,
    id,
  );
  return raw === undefined ? null : mapRow(raw);
}

export function createMemoryFragmentRepository(store: Store) {
  return {
    insert(input: InsertMemoryFragmentInput): MemoryFragmentRow {
      assertInsertInput(input);

      return withWrite(store, (tx) => {
        tx.prepare(
          `INSERT INTO memory_fragments (id, persona_id, node_id, ordinal, content_enc, key_id)
           VALUES (?, ?, ?, ?, ?, ?)`,
        ).run(
          input.id,
          input.personaId,
          input.nodeId,
          input.ordinal,
          input.contentEnc ?? null,
          input.keyId ?? null,
        );

        const created = selectById(tx, input.personaId, input.id);
        if (created === null) {
          throw new Error('memory fragment insert did not produce a row');
        }
        return created;
      });
    },

    getById(personaId: PersonaId, id: MemoryFragmentId): MemoryFragmentRow | null {
      assertPersonaId(personaId);
      assertMemoryFragmentId(id);
      return selectById(readDatabaseOf(store), personaId, id);
    },

    listByNode(
      personaId: PersonaId,
      nodeId: MemoryNodeId,
      limit?: number,
    ): readonly MemoryFragmentRow[] {
      assertPersonaId(personaId);
      assertMemoryNodeId(nodeId, 'nodeId');
      const boundedLimit = assertLimit(limit);
      const rows = allRows<Record<string, unknown>>(
        readDatabaseOf(store).prepare(
          `SELECT ${COLUMNS} FROM memory_fragments
            WHERE persona_id = ? AND node_id = ?
            ORDER BY ordinal ASC, id ASC LIMIT ?`,
        ),
        personaId,
        nodeId,
        boundedLimit,
      );
      return rows.map(mapRow);
    },

    deleteById(personaId: PersonaId, id: MemoryFragmentId): boolean {
      assertPersonaId(personaId);
      assertMemoryFragmentId(id);
      return withWrite(store, (tx) => {
        const changes = tx
          .prepare('DELETE FROM memory_fragments WHERE persona_id = ? AND id = ?')
          .run(personaId, id).changes;
        return Number(changes) > 0;
      });
    },
  };
}

export type MemoryFragmentRepository = ReturnType<typeof createMemoryFragmentRepository>;
