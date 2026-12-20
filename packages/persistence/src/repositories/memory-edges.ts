/**
 * memory_edges repository (SH-013 E2 D5).
 *
 * Edges carry directional 0/1 booleans through the mechanical mapping and a
 * guarded version CAS on `state_version` (shared with E5/E7). It does not
 * enforce same-persona endpoints; that belongs to the E5 submitter.
 */

import type { SQLInputValue } from 'node:sqlite';
import { isMemoryEdgeId } from '@soul-harness/contracts';
import type {
  MemoryEdgeId,
  MemoryNodeId,
  MemoryRelation,
  PersonaId,
  StateVersion,
} from '@soul-harness/contracts';

import { allRows, oneRow, type StatementSource } from '../db/rows.js';
import { readDatabaseOf } from '../db/read.js';
import type { Store } from '../db/store.js';
import { camelizeRow, fromDbBoolean, toDbBoolean } from '../mapping.js';
import { withWrite } from '../tx/coordinator.js';
import type { MemoryEdgeRow } from '../types/rows.js';
import { assertLimit } from './shared.js';
import {
  assertMemoryEdgeId,
  assertMemoryGroup,
  assertMemoryNodeId,
  assertMemoryRelation,
  assertNonNegativeNumber,
  assertPersonaId,
  assertSafeNonNegativeInt,
  assertUnitInterval,
  invalidArgument,
} from './p3-shared.js';

const COLUMNS =
  'id, persona_id, src_id, dst_id, relation, weight, gain, decay, directional, origin_group, confidence, last_coactivated_at, state_version';

const EDGE_PATCH_COLUMNS = {
  relation: 'relation',
  weight: 'weight',
  gain: 'gain',
  decay: 'decay',
  directional: 'directional',
  originGroup: 'origin_group',
  confidence: 'confidence',
  lastCoactivatedAt: 'last_coactivated_at',
} as const;

export interface InsertMemoryEdgeInput {
  readonly id: MemoryEdgeId;
  readonly personaId: PersonaId;
  readonly srcId: MemoryNodeId;
  readonly dstId: MemoryNodeId;
  readonly relation: MemoryRelation;
  readonly weight: number;
  readonly gain: number;
  readonly decay: number;
  readonly directional?: boolean;
  readonly originGroup?: string | null;
  readonly confidence?: number;
  readonly lastCoactivatedAt?: number | null;
  readonly stateVersion: StateVersion;
}

export interface MemoryEdgePatch {
  readonly relation?: MemoryRelation;
  readonly weight?: number;
  readonly gain?: number;
  readonly decay?: number;
  readonly directional?: boolean;
  readonly originGroup?: string | null;
  readonly confidence?: number;
  readonly lastCoactivatedAt?: number | null;
}

export interface UpdateMemoryEdgeCasInput {
  readonly personaId: PersonaId;
  readonly id: MemoryEdgeId;
  readonly expectedStateVersion: StateVersion;
  readonly changes: MemoryEdgePatch;
}

export interface ListMemoryEdgePageInput {
  readonly personaId: PersonaId;
  readonly afterId?: MemoryEdgeId;
  readonly limit?: number;
}

function assertEdgePatchFields(changes: MemoryEdgePatch): void {
  if (changes.relation !== undefined) {
    assertMemoryRelation(changes.relation, 'relation');
  }
  if (changes.weight !== undefined) {
    assertUnitInterval(changes.weight, 'weight');
  }
  if (changes.gain !== undefined) {
    assertNonNegativeNumber(changes.gain, 'gain');
  }
  if (changes.decay !== undefined) {
    assertUnitInterval(changes.decay, 'decay');
  }
  if (changes.directional !== undefined && typeof changes.directional !== 'boolean') {
    invalidArgument('directional', 'must be a boolean');
  }
  if (changes.originGroup !== undefined && changes.originGroup !== null) {
    assertMemoryGroup(changes.originGroup, 'originGroup');
  }
  if (changes.confidence !== undefined) {
    assertUnitInterval(changes.confidence, 'confidence');
  }
  if (changes.lastCoactivatedAt !== undefined && changes.lastCoactivatedAt !== null) {
    assertSafeNonNegativeInt(changes.lastCoactivatedAt, 'lastCoactivatedAt');
  }
}

function assertInsertInput(input: InsertMemoryEdgeInput): void {
  assertMemoryEdgeId(input.id);
  assertPersonaId(input.personaId);
  assertMemoryNodeId(input.srcId, 'srcId');
  assertMemoryNodeId(input.dstId, 'dstId');
  assertMemoryRelation(input.relation, 'relation');
  assertUnitInterval(input.weight, 'weight');
  assertNonNegativeNumber(input.gain, 'gain');
  assertUnitInterval(input.decay, 'decay');
  if (input.directional !== undefined && typeof input.directional !== 'boolean') {
    invalidArgument('directional', 'must be a boolean');
  }
  if (input.originGroup !== undefined && input.originGroup !== null) {
    assertMemoryGroup(input.originGroup, 'originGroup');
  }
  if (input.confidence !== undefined) {
    assertUnitInterval(input.confidence, 'confidence');
  }
  if (input.lastCoactivatedAt !== undefined && input.lastCoactivatedAt !== null) {
    assertSafeNonNegativeInt(input.lastCoactivatedAt, 'lastCoactivatedAt');
  }
  assertSafeNonNegativeInt(input.stateVersion, 'stateVersion');
}

function mapRow(raw: Readonly<Record<string, unknown>>): MemoryEdgeRow {
  const row = camelizeRow<Record<string, unknown>>(raw);
  return {
    id: row['id'] as MemoryEdgeId,
    personaId: row['personaId'] as PersonaId,
    srcId: row['srcId'] as MemoryNodeId,
    dstId: row['dstId'] as MemoryNodeId,
    relation: row['relation'] as string,
    weight: Number(row['weight']),
    gain: Number(row['gain']),
    decay: Number(row['decay']),
    directional: fromDbBoolean('directional', row['directional']),
    originGroup: (row['originGroup'] as string | null) ?? null,
    confidence: Number(row['confidence']),
    lastCoactivatedAt:
      row['lastCoactivatedAt'] === null || row['lastCoactivatedAt'] === undefined
        ? null
        : Number(row['lastCoactivatedAt']),
    stateVersion: Number(row['stateVersion']) as StateVersion,
  };
}

function selectById(
  source: StatementSource,
  personaId: PersonaId,
  id: MemoryEdgeId,
): MemoryEdgeRow | null {
  const raw = oneRow<Record<string, unknown>>(
    source.prepare(`SELECT ${COLUMNS} FROM memory_edges WHERE persona_id = ? AND id = ?`),
    personaId,
    id,
  );
  return raw === undefined ? null : mapRow(raw);
}

export function createMemoryEdgeRepository(store: Store) {
  return {
    insert(input: InsertMemoryEdgeInput): MemoryEdgeRow {
      assertInsertInput(input);

      return withWrite(store, (tx) => {
        tx.prepare(
          `INSERT INTO memory_edges
             (id, persona_id, src_id, dst_id, relation, weight, gain, decay,
              directional, origin_group, confidence, last_coactivated_at, state_version)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          input.id,
          input.personaId,
          input.srcId,
          input.dstId,
          input.relation,
          input.weight,
          input.gain,
          input.decay,
          toDbBoolean(input.directional ?? true),
          input.originGroup ?? null,
          input.confidence ?? 0.5,
          input.lastCoactivatedAt ?? null,
          input.stateVersion,
        );

        const created = selectById(tx, input.personaId, input.id);
        if (created === null) {
          throw new Error('memory edge insert did not produce a row');
        }
        return created;
      });
    },

    getById(personaId: PersonaId, id: MemoryEdgeId): MemoryEdgeRow | null {
      assertPersonaId(personaId);
      assertMemoryEdgeId(id);
      return selectById(readDatabaseOf(store), personaId, id);
    },

    listPageByPersona(input: ListMemoryEdgePageInput): readonly MemoryEdgeRow[] {
      assertPersonaId(input.personaId);
      if (input.afterId !== undefined) {
        if (!isMemoryEdgeId(input.afterId)) {
          invalidArgument('afterId', 'must be a valid MemoryEdgeId');
        }
        assertMemoryEdgeId(input.afterId, 'afterId');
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
          `SELECT ${COLUMNS} FROM memory_edges
            WHERE ${conditions.join(' AND ')}
            ORDER BY id ASC LIMIT ?`,
        ),
        ...params,
      );
      return rows.map(mapRow);
    },

    updateCas(input: UpdateMemoryEdgeCasInput): MemoryEdgeRow | null {
      assertPersonaId(input.personaId);
      assertMemoryEdgeId(input.id);
      assertSafeNonNegativeInt(input.expectedStateVersion, 'expectedStateVersion');

      const keys = Object.keys(input.changes);
      if (keys.length === 0) {
        invalidArgument('changes', 'must contain at least one change');
      }
      assertEdgePatchFields(input.changes);

      const assignments: string[] = [];
      const params: SQLInputValue[] = [];
      for (const key of keys) {
        if (!Object.hasOwn(EDGE_PATCH_COLUMNS, key)) {
          invalidArgument('changes', `contains unsupported key "${key}"`);
        }
        const column = EDGE_PATCH_COLUMNS[key as keyof typeof EDGE_PATCH_COLUMNS];
        const value = (input.changes as Record<string, unknown>)[key];
        if (value === undefined) {
          invalidArgument(`changes.${key}`, 'must not be undefined');
        }
        assignments.push(`${column} = ?`);
        params.push(
          key === 'directional' ? toDbBoolean(value as boolean) : (value as SQLInputValue),
        );
      }

      const sets = ['state_version = state_version + 1', ...assignments];

      return withWrite(store, (tx) => {
        const result = tx
          .prepare(
            `UPDATE memory_edges SET ${sets.join(', ')}
              WHERE persona_id = ? AND id = ? AND state_version = ?`,
          )
          .run(...params, input.personaId, input.id, input.expectedStateVersion);
        if (Number(result.changes) === 0) {
          return null;
        }
        const updated = selectById(tx, input.personaId, input.id);
        if (updated === null) {
          throw new Error('memory edge update did not produce a row');
        }
        return updated;
      });
    },

    deleteById(personaId: PersonaId, id: MemoryEdgeId): boolean {
      assertPersonaId(personaId);
      assertMemoryEdgeId(id);
      return withWrite(store, (tx) => {
        const changes = tx
          .prepare('DELETE FROM memory_edges WHERE persona_id = ? AND id = ?')
          .run(personaId, id).changes;
        return Number(changes) > 0;
      });
    },
  };
}

export type MemoryEdgeRepository = ReturnType<typeof createMemoryEdgeRepository>;
