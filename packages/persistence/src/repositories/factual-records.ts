/**
 * factual_records repository (SH-013 E2 D5).
 *
 * Complete-record (mode 2) storage only. Rows hold ciphertext, the `factual:`
 * key pointer and the ciphertext hash; encryption, decryption, mode switching
 * and deletion orchestration belong to E4. All access is persona-scoped.
 */

import type { SQLInputValue } from 'node:sqlite';
import { isFactualRecordId } from '@soul-harness/contracts';
import type { EventId, FactualRecordId, PersonaId } from '@soul-harness/contracts';

import { allRows, oneRow, type StatementSource } from '../db/rows.js';
import { readDatabaseOf } from '../db/read.js';
import type { Store } from '../db/store.js';
import { PersistenceError } from '../errors.js';
import { isKeyPointerFor } from '../keys/pointer.js';
import { camelizeRow } from '../mapping.js';
import { withWrite } from '../tx/coordinator.js';
import type { FactualRecordRow } from '../types/rows.js';
import { assertLimit } from './shared.js';
import {
  assertEventId,
  assertFactualRecordId,
  assertPersonaId,
  assertSafeNonNegativeInt,
  assertUint8Array,
  invalidArgument,
} from './p3-shared.js';

const COLUMNS =
  'id, persona_id, content_enc, enc_key_id, source_event_id, ciphertext_sha256, created_at, updated_at';

const CIPHERTEXT_SHA256_RE = /^[0-9a-f]{64}$/u;

export interface InsertFactualRecordInput {
  readonly id: FactualRecordId;
  readonly personaId: PersonaId;
  readonly contentEnc: Uint8Array;
  readonly encKeyId: string;
  readonly sourceEventId?: EventId | null;
  readonly ciphertextSha256: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface ListFactualRecordPageInput {
  readonly personaId: PersonaId;
  readonly afterId?: FactualRecordId;
  readonly limit?: number;
}

function assertInsertInput(input: InsertFactualRecordInput): void {
  assertFactualRecordId(input.id);
  assertPersonaId(input.personaId);
  assertUint8Array(input.contentEnc, 'contentEnc');
  if (!isKeyPointerFor('factual', input.encKeyId)) {
    invalidArgument('encKeyId', 'must be a factual key pointer');
  }
  if (input.sourceEventId !== undefined && input.sourceEventId !== null) {
    assertEventId(input.sourceEventId, 'sourceEventId');
  }
  if (
    typeof input.ciphertextSha256 !== 'string' ||
    !CIPHERTEXT_SHA256_RE.test(input.ciphertextSha256)
  ) {
    invalidArgument('ciphertextSha256', 'must be 64 lowercase hex characters');
  }
  assertSafeNonNegativeInt(input.createdAt, 'createdAt');
  assertSafeNonNegativeInt(input.updatedAt, 'updatedAt');
}

function mapRow(raw: Readonly<Record<string, unknown>>): FactualRecordRow {
  const row = camelizeRow<Record<string, unknown>>(raw);
  return {
    id: row['id'] as FactualRecordId,
    personaId: row['personaId'] as PersonaId,
    contentEnc: row['contentEnc'] as Uint8Array,
    encKeyId: row['encKeyId'] as string,
    sourceEventId: (row['sourceEventId'] as EventId | null) ?? null,
    ciphertextSha256: row['ciphertextSha256'] as string,
    createdAt: Number(row['createdAt']),
    updatedAt: Number(row['updatedAt']),
  };
}

function selectById(
  source: StatementSource,
  personaId: PersonaId,
  id: FactualRecordId,
): FactualRecordRow | null {
  const raw = oneRow<Record<string, unknown>>(
    source.prepare(`SELECT ${COLUMNS} FROM factual_records WHERE persona_id = ? AND id = ?`),
    personaId,
    id,
  );
  return raw === undefined ? null : mapRow(raw);
}

export function createFactualRecordRepository(store: Store) {
  return {
    insert(input: InsertFactualRecordInput): FactualRecordRow {
      assertInsertInput(input);

      return withWrite(store, (tx) => {
        // B2 (OD-9=A): every encrypted content row exclusively owns its key
        // pointer. The unique index `ux_factual_persona_key` is the hard
        // guarantee; this check rejects a reused pointer with the precise
        // internal error code instead of a generic unique_conflict. The
        // race window is closed by the unique index itself.
        const occupied = oneRow<{ present?: number }>(
          tx.prepare(
            'SELECT 1 AS present FROM factual_records WHERE persona_id = ? AND enc_key_id = ? LIMIT 1',
          ),
          input.personaId,
          input.encKeyId,
        );
        if (occupied !== undefined) {
          throw new PersistenceError(
            'key_pointer_occupied',
            'factual key pointer is already referenced by another record',
            { details: { personaId: input.personaId } },
          );
        }
        tx.prepare(
          `INSERT INTO factual_records
             (id, persona_id, content_enc, enc_key_id, source_event_id, ciphertext_sha256, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          input.id,
          input.personaId,
          input.contentEnc,
          input.encKeyId,
          input.sourceEventId ?? null,
          input.ciphertextSha256,
          input.createdAt,
          input.updatedAt,
        );

        const created = selectById(tx, input.personaId, input.id);
        if (created === null) {
          throw new Error('factual record insert did not produce a row');
        }
        return created;
      });
    },

    getById(personaId: PersonaId, id: FactualRecordId): FactualRecordRow | null {
      assertPersonaId(personaId);
      assertFactualRecordId(id);
      return selectById(readDatabaseOf(store), personaId, id);
    },

    listPageByPersona(input: ListFactualRecordPageInput): readonly FactualRecordRow[] {
      assertPersonaId(input.personaId);
      if (input.afterId !== undefined) {
        if (!isFactualRecordId(input.afterId)) {
          invalidArgument('afterId', 'must be a valid FactualRecordId');
        }
        assertFactualRecordId(input.afterId, 'afterId');
      }
      const limit = assertLimit(input.limit);

      const conditions = ['persona_id = ?'];
      const params: SQLInputValue[] = [input.personaId];
      if (input.afterId !== undefined) {
        conditions.push('id > ?');
        params.push(input.afterId);
      }
      params.push(limit);

      const rows = allRows<Record<string, unknown>>(
        readDatabaseOf(store).prepare(
          `SELECT ${COLUMNS} FROM factual_records
            WHERE ${conditions.join(' AND ')}
            ORDER BY id ASC LIMIT ?`,
        ),
        ...params,
      );
      return rows.map(mapRow);
    },

    deleteById(personaId: PersonaId, id: FactualRecordId): boolean {
      assertPersonaId(personaId);
      assertFactualRecordId(id);
      return withWrite(store, (tx) => {
        const changes = tx
          .prepare('DELETE FROM factual_records WHERE persona_id = ? AND id = ?')
          .run(personaId, id).changes;
        return Number(changes) > 0;
      });
    },
  };
}

export type FactualRecordRepository = ReturnType<typeof createFactualRecordRepository>;
