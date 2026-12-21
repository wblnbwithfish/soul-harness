/**
 * persona_security_mode_audits repository (SH-013 E4).
 *
 * Append-only metadata audit for security_mode switches: persona, from/to
 * mode, timestamp, actor and data disposition. Never content, hashes, keys or
 * ciphertext. E4 does not prune automatically; retention stays append-only.
 */

import { isSecurityMode } from '@soul-harness/contracts';
import type { PersonaId } from '@soul-harness/contracts';

import { allRows, oneRow } from '../db/rows.js';
import { readDatabaseOf } from '../db/read.js';
import type { Store } from '../db/store.js';
import { camelizeRow } from '../mapping.js';
import { withWrite } from '../tx/coordinator.js';
import {
  SECURITY_MODE_SWITCH_DISPOSITIONS,
  type PersonaSecurityModeAuditRow,
  type SecurityModeSwitchDisposition,
} from '../types/rows.js';
import { assertLimit } from './shared.js';
import { assertPersonaId, assertSafeNonNegativeInt, invalidArgument } from './p3-shared.js';

export { SECURITY_MODE_SWITCH_DISPOSITIONS };
export type { PersonaSecurityModeAuditRow, SecurityModeSwitchDisposition };

const COLUMNS = 'id, persona_id, from_mode, to_mode, at, actor, disposition';

function isActorText(value: string): boolean {
  if (value.length < 1 || value.length > 128) return false;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return false;
  }
  return true;
}

export interface AppendSecurityModeAuditInput {
  readonly personaId: PersonaId;
  readonly fromMode: PersonaSecurityModeAuditRow['fromMode'];
  readonly toMode: PersonaSecurityModeAuditRow['toMode'];
  readonly at: number;
  readonly actor: string;
  readonly disposition: SecurityModeSwitchDisposition;
}

export interface ListPersonaSecurityModeAuditPageInput {
  readonly personaId: PersonaId;
  readonly afterId?: number;
  readonly limit?: number;
}

function assertDisposition(
  value: unknown,
  field: string,
): asserts value is SecurityModeSwitchDisposition {
  if (
    typeof value !== 'string' ||
    !(SECURITY_MODE_SWITCH_DISPOSITIONS as readonly string[]).includes(value)
  ) {
    invalidArgument(field, 'must be a security mode switch disposition');
  }
}

function assertSupportedTransition(
  fromMode: PersonaSecurityModeAuditRow['fromMode'],
  toMode: PersonaSecurityModeAuditRow['toMode'],
  disposition: SecurityModeSwitchDisposition,
): void {
  if (fromMode === toMode) {
    invalidArgument('toMode', 'must differ from fromMode');
  }
  if (fromMode === 'complete_record' && toMode === 'subjective_forgetting') {
    if (
      disposition !== 'delete_factual_records' &&
      disposition !== 'retain_ciphertext_without_key'
    ) {
      invalidArgument('disposition', 'must select a complete_record disposal');
    }
    return;
  }
  if (fromMode === 'subjective_forgetting' && toMode === 'complete_record') {
    if (disposition !== 'new_records_only') {
      invalidArgument('disposition', 'must be new_records_only when enabling complete_record');
    }
    return;
  }
  invalidArgument('fromMode', 'must be a supported mode transition');
}

function assertInput(input: AppendSecurityModeAuditInput): string {
  assertPersonaId(input.personaId);
  if (!isSecurityMode(input.fromMode)) {
    invalidArgument('fromMode', 'must be a security mode');
  }
  if (!isSecurityMode(input.toMode)) {
    invalidArgument('toMode', 'must be a security mode');
  }
  assertDisposition(input.disposition, 'disposition');
  assertSupportedTransition(input.fromMode, input.toMode, input.disposition);
  assertSafeNonNegativeInt(input.at, 'at');
  if (typeof input.actor !== 'string') {
    invalidArgument('actor', 'must be a non-empty string');
  }
  const actor = input.actor.trim();
  if (!isActorText(actor)) {
    invalidArgument('actor', 'must be 1..128 non-control characters');
  }
  return actor;
}

function mapRow(raw: Readonly<Record<string, unknown>>): PersonaSecurityModeAuditRow {
  const row = camelizeRow<Record<string, unknown>>(raw);
  return {
    id: Number(row['id']),
    personaId: row['personaId'] as PersonaId,
    fromMode: row['fromMode'] as PersonaSecurityModeAuditRow['fromMode'],
    toMode: row['toMode'] as PersonaSecurityModeAuditRow['toMode'],
    at: Number(row['at']),
    actor: row['actor'] as string,
    disposition: row['disposition'] as SecurityModeSwitchDisposition,
  };
}

export function createPersonaSecurityModeAuditRepository(store: Store) {
  return {
    append(input: AppendSecurityModeAuditInput): PersonaSecurityModeAuditRow {
      const actor = assertInput(input);

      const insertedId = withWrite(store, (tx) => {
        const result = tx
          .prepare(
            `INSERT INTO persona_security_mode_audits
               (persona_id, from_mode, to_mode, at, actor, disposition)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(input.personaId, input.fromMode, input.toMode, input.at, actor, input.disposition);
        return Number(result.lastInsertRowid);
      });

      const raw = oneRow<Record<string, unknown>>(
        readDatabaseOf(store).prepare(
          `SELECT ${COLUMNS} FROM persona_security_mode_audits WHERE id = ?`,
        ),
        insertedId,
      );
      if (raw === undefined) {
        throw new Error('security mode audit insert did not produce a row');
      }
      return mapRow(raw);
    },

    listPageByPersona(
      input: ListPersonaSecurityModeAuditPageInput,
    ): readonly PersonaSecurityModeAuditRow[] {
      assertPersonaId(input.personaId);
      if (input.afterId !== undefined) {
        if (!Number.isSafeInteger(input.afterId) || input.afterId < 0) {
          invalidArgument('afterId', 'must be a non-negative safe integer');
        }
      }
      const limit = assertLimit(input.limit);

      const conditions = ['persona_id = ?'];
      const params: Array<string | number> = [input.personaId];
      if (input.afterId !== undefined) {
        conditions.push('id > ?');
        params.push(input.afterId);
      }
      params.push(limit);

      const rows = allRows<Record<string, unknown>>(
        readDatabaseOf(store).prepare(
          `SELECT ${COLUMNS} FROM persona_security_mode_audits
            WHERE ${conditions.join(' AND ')}
            ORDER BY id ASC LIMIT ?`,
        ),
        ...params,
      );
      return rows.map(mapRow);
    },
  };
}

export type PersonaSecurityModeAuditRepository = ReturnType<
  typeof createPersonaSecurityModeAuditRepository
>;
