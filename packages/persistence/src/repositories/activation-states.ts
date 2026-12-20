/**
 * activation_states repository (SH-013 E2 D5, plan §6.5).
 *
 * Snapshot primitives only: paged read, atomic per-persona replacement and
 * per-persona clear. High-frequency activation iteration and read APIs are E6.
 */

import { isMemoryNodeId } from '@soul-harness/contracts';
import type { MemoryNodeId, PersonaId } from '@soul-harness/contracts';

import { allRows } from '../db/rows.js';
import { readDatabaseOf } from '../db/read.js';
import type { Store } from '../db/store.js';
import { camelizeRow } from '../mapping.js';
import { withWrite } from '../tx/coordinator.js';
import type { ActivationStateRow } from '../types/rows.js';
import { MAX_LIST_LIMIT, assertLimit } from './shared.js';
import {
  assertFiniteNumber,
  assertMemoryNodeId,
  assertPersonaId,
  assertSafeNonNegativeInt,
  invalidArgument,
} from './p3-shared.js';

export const MAX_ACTIVATION_SNAPSHOT_ENTRIES = MAX_LIST_LIMIT;

const COLUMNS = 'persona_id, node_id, activation, updated_tick';

export interface ActivationStateEntry {
  readonly nodeId: MemoryNodeId;
  readonly activation: number;
  readonly updatedTick: number;
}

export interface ListActivationStatePageInput {
  readonly personaId: PersonaId;
  readonly afterNodeId?: MemoryNodeId;
  readonly limit?: number;
}

function mapRow(raw: Readonly<Record<string, unknown>>): ActivationStateRow {
  const row = camelizeRow<Record<string, unknown>>(raw);
  return {
    personaId: row['personaId'] as PersonaId,
    nodeId: row['nodeId'] as MemoryNodeId,
    activation: Number(row['activation']),
    updatedTick: Number(row['updatedTick']),
  };
}

function assertEntries(entries: readonly ActivationStateEntry[]): void {
  if (!Array.isArray(entries)) {
    invalidArgument('entries', 'must be an array');
  }
  if (entries.length > MAX_ACTIVATION_SNAPSHOT_ENTRIES) {
    invalidArgument('entries', `must contain at most ${MAX_ACTIVATION_SNAPSHOT_ENTRIES} entries`);
  }
  const seen = new Set<string>();
  for (const entry of entries) {
    if (typeof entry !== 'object' || entry === null) {
      invalidArgument('entries', 'must contain entry objects');
    }
    assertMemoryNodeId(entry.nodeId, 'nodeId');
    if (seen.has(entry.nodeId)) {
      invalidArgument('nodeId', 'must not appear more than once in entries');
    }
    seen.add(entry.nodeId);
    assertFiniteNumber(entry.activation, 'activation');
    assertSafeNonNegativeInt(entry.updatedTick, 'updatedTick');
  }
}

export function createActivationStateRepository(store: Store) {
  return {
    listPageByPersona(input: ListActivationStatePageInput): readonly ActivationStateRow[] {
      assertPersonaId(input.personaId);
      if (input.afterNodeId !== undefined) {
        if (!isMemoryNodeId(input.afterNodeId)) {
          invalidArgument('afterNodeId', 'must be a valid MemoryNodeId');
        }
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
          `SELECT ${COLUMNS} FROM activation_states
            WHERE ${conditions.join(' AND ')}
            ORDER BY node_id ASC LIMIT ?`,
        ),
        ...params,
      );
      return rows.map(mapRow);
    },

    replaceForPersona(personaId: PersonaId, entries: readonly ActivationStateEntry[]): number {
      assertPersonaId(personaId);
      assertEntries(entries);

      return withWrite(store, (tx) => {
        tx.prepare('DELETE FROM activation_states WHERE persona_id = ?').run(personaId);
        const insert = tx.prepare(
          `INSERT INTO activation_states (persona_id, node_id, activation, updated_tick)
           VALUES (?, ?, ?, ?)`,
        );
        for (const entry of entries) {
          insert.run(personaId, entry.nodeId, entry.activation, entry.updatedTick);
        }
        return entries.length;
      });
    },

    clear(personaId: PersonaId): number {
      assertPersonaId(personaId);
      return withWrite(store, (tx) => {
        const result = tx
          .prepare('DELETE FROM activation_states WHERE persona_id = ?')
          .run(personaId);
        return Number(result.changes);
      });
    },
  };
}

export type ActivationStateRepository = ReturnType<typeof createActivationStateRepository>;
