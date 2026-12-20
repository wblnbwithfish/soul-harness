/**
 * factual_gate_audits repository (SH-013 E2 D5, plan §6.2).
 *
 * Append-only metadata audit for complete-record gate access: persona, record
 * id, timestamp, caller and result code; never content, hashes or key material.
 * Retention pruning is E4's decision; E2 never prunes automatically.
 */

import type { FactualGateAuditResult, FactualRecordId, PersonaId } from '@soul-harness/contracts';
import { FACTUAL_GATE_AUDIT_RESULTS, FACTUAL_GATE_CALLER_PATTERN } from '@soul-harness/contracts';

import { allRows, oneRow } from '../db/rows.js';
import { readDatabaseOf } from '../db/read.js';
import type { Store } from '../db/store.js';
import { camelizeRow } from '../mapping.js';
import { withWrite } from '../tx/coordinator.js';
import type { FactualGateAuditRow } from '../types/rows.js';
import { assertLimit } from './shared.js';
import {
  assertFactualRecordId,
  assertPersonaId,
  assertSafeNonNegativeInt,
  invalidArgument,
} from './p3-shared.js';

const COLUMNS = 'id, persona_id, record_id, at, caller, result_code';
const CALLER_RE = new RegExp(FACTUAL_GATE_CALLER_PATTERN, 'u');

export interface AppendFactualGateAuditInput {
  readonly personaId: PersonaId;
  readonly recordId: FactualRecordId;
  readonly at: number;
  readonly caller: string;
  readonly resultCode: FactualGateAuditResult;
}

export interface ListFactualGateAuditPageInput {
  readonly personaId: PersonaId;
  readonly afterId?: number;
  readonly limit?: number;
}

function assertInput(input: AppendFactualGateAuditInput): void {
  assertPersonaId(input.personaId);
  assertFactualRecordId(input.recordId, 'recordId');
  assertSafeNonNegativeInt(input.at, 'at');
  if (typeof input.caller !== 'string' || !CALLER_RE.test(input.caller)) {
    invalidArgument('caller', 'must match the gate caller pattern');
  }
  if (!(FACTUAL_GATE_AUDIT_RESULTS as readonly string[]).includes(input.resultCode)) {
    invalidArgument('resultCode', 'must be a gate audit result code');
  }
}

function mapRow(raw: Readonly<Record<string, unknown>>): FactualGateAuditRow {
  const row = camelizeRow<Record<string, unknown>>(raw);
  return {
    id: Number(row['id']),
    personaId: row['personaId'] as PersonaId,
    recordId: row['recordId'] as FactualRecordId,
    at: Number(row['at']),
    caller: row['caller'] as string,
    resultCode: row['resultCode'] as FactualGateAuditResult,
  };
}

export function createFactualGateAuditRepository(store: Store) {
  return {
    append(input: AppendFactualGateAuditInput): FactualGateAuditRow {
      assertInput(input);

      const insertedId = withWrite(store, (tx) => {
        const result = tx
          .prepare(
            `INSERT INTO factual_gate_audits (persona_id, record_id, at, caller, result_code)
             VALUES (?, ?, ?, ?, ?)`,
          )
          .run(input.personaId, input.recordId, input.at, input.caller, input.resultCode);
        return Number(result.lastInsertRowid);
      });

      const raw = oneRow<Record<string, unknown>>(
        readDatabaseOf(store).prepare(`SELECT ${COLUMNS} FROM factual_gate_audits WHERE id = ?`),
        insertedId,
      );
      if (raw === undefined) {
        throw new Error('factual gate audit insert did not produce a row');
      }
      return mapRow(raw);
    },

    listPageByPersona(input: ListFactualGateAuditPageInput): readonly FactualGateAuditRow[] {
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
          `SELECT ${COLUMNS} FROM factual_gate_audits
            WHERE ${conditions.join(' AND ')}
            ORDER BY id ASC LIMIT ?`,
        ),
        ...params,
      );
      return rows.map(mapRow);
    },
  };
}

export type FactualGateAuditRepository = ReturnType<typeof createFactualGateAuditRepository>;
