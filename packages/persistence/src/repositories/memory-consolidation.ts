/**
 * Numeric snapshots and atomic settlement for one observed subjective window.
 * Never select payloads, key pointers, fragments, provenance, or factual data.
 */
import type { MemoryNodeId, PersonaId } from '@soul-harness/contracts';

import { allRows, oneRow, type StatementSource } from '../db/rows.js';
import type { Store } from '../db/store.js';
import { PersistenceError } from '../errors.js';
import { withRead, withWrite } from '../tx/coordinator.js';
import {
  assertMemoryNodeId,
  assertPersonaId,
  assertSafeNonNegativeInt,
  assertSafePositiveInt,
  assertUnitInterval,
  invalidArgument,
} from './p3-shared.js';

export const MAX_CONSOLIDATION_NODES = 5_000;

/** The same shape carries snapshot metrics and their proposed replacements. */
export interface ConsolidationNode {
  readonly nodeId: MemoryNodeId;
  readonly createdAt: number;
  readonly contentEpoch: number;
  readonly stateVersion: number;
  readonly accessibility: number;
  readonly stability: number;
  readonly lifecycle: 'ACTIVE' | 'FADING';
}

export type ConsolidationSnapshot =
  | { readonly status: 'not_running' | 'over_limit' }
  | {
      readonly status: 'ready';
      readonly personaId: PersonaId;
      readonly epoch: number;
      readonly version: number;
      readonly throughMs: number | null;
      readonly nodes: readonly ConsolidationNode[];
    };

export interface ConsolidationCommit {
  readonly personaId: PersonaId;
  readonly expectedEpoch: number;
  readonly expectedVersion: number;
  readonly startMs: number;
  readonly endMs: number;
  readonly changes: readonly ConsolidationNode[];
}

export type ConsolidationCommitResult =
  | { readonly status: 'stale' | 'overlap' }
  | { readonly status: 'committed'; readonly updated: number; readonly skipped: number };

const ELIGIBLE_NODE = `persona_id = ? AND id = ? AND created_at = ?
  AND content_epoch = ? AND state_version = ?
  AND lifecycle IN ('ACTIVE', 'FADING') AND updated_at <= ?`;

interface Guard {
  readonly epoch: number;
  readonly version: number;
  readonly cursorEpoch: number | null;
  readonly throughMs: number | null;
}

function readGuard(source: StatementSource, personaId: PersonaId): Guard | undefined {
  const row = oneRow<Guard>(
    source.prepare(
      `SELECT p.epoch, p.version, w.epoch AS cursorEpoch, w.through_ms AS throughMs
         FROM personas p LEFT JOIN memory_consolidation_watermarks w ON w.persona_id = p.id
        WHERE p.id = ? AND p.state = 'RUNNING'`,
    ),
    personaId,
  );
  if (row !== undefined) {
    assertSafeNonNegativeInt(row.epoch, 'epoch');
    assertSafeNonNegativeInt(row.version, 'version');
    if (row.throughMs !== null) {
      assertSafePositiveInt(row.throughMs, 'throughMs');
      if (row.cursorEpoch !== row.epoch) {
        throw new PersistenceError('db_error', 'inconsistent consolidation epoch');
      }
    }
  }
  return row;
}

function copyNode(node: ConsolidationNode): ConsolidationNode {
  if (typeof node !== 'object' || node === null) invalidArgument('node', 'must be an object');
  const { nodeId, createdAt, contentEpoch, stateVersion, accessibility, stability, lifecycle } =
    node;
  assertMemoryNodeId(nodeId);
  assertSafeNonNegativeInt(createdAt, 'createdAt');
  assertSafePositiveInt(contentEpoch, 'contentEpoch');
  assertSafeNonNegativeInt(stateVersion, 'stateVersion');
  assertUnitInterval(accessibility, 'accessibility');
  assertUnitInterval(stability, 'stability');
  if (lifecycle !== 'ACTIVE' && lifecycle !== 'FADING') {
    invalidArgument('lifecycle', 'must be eligible for consolidation');
  }
  return { nodeId, createdAt, contentEpoch, stateVersion, accessibility, stability, lifecycle };
}

function copyChanges(changes: readonly ConsolidationNode[]): ConsolidationNode[] {
  if (!Array.isArray(changes)) invalidArgument('changes', 'must be an array');
  const count = changes.length;
  if (!Number.isSafeInteger(count) || count < 0 || count > MAX_CONSOLIDATION_NODES) {
    invalidArgument('changes', 'must be a bounded array');
  }
  const seen = new Set<MemoryNodeId>();
  const result: ConsolidationNode[] = [];
  for (let i = 0; i < count; i++) {
    const node = copyNode(changes[i] as ConsolidationNode);
    if (seen.has(node.nodeId)) invalidArgument('changes', 'must have unique nodes');
    if (node.stateVersion === Number.MAX_SAFE_INTEGER) {
      invalidArgument('stateVersion', 'cannot be incremented safely');
    }
    seen.add(node.nodeId);
    result.push(node);
  }
  return result;
}

export function createMemoryConsolidationRepository(store: Store) {
  return {
    snapshot(personaId: PersonaId): ConsolidationSnapshot {
      assertPersonaId(personaId);
      return withRead(store, (tx): ConsolidationSnapshot => {
        const guard = readGuard(tx, personaId);
        if (!guard) return { status: 'not_running' };
        const rows = allRows<ConsolidationNode>(
          tx.prepare(
            `SELECT id AS nodeId, created_at AS createdAt, content_epoch AS contentEpoch,
                    state_version AS stateVersion, accessibility, stability, lifecycle
               FROM memory_nodes
              WHERE persona_id = ? AND lifecycle IN ('ACTIVE', 'FADING') LIMIT ?`,
          ),
          personaId,
          MAX_CONSOLIDATION_NODES + 1,
        );
        if (rows.length > MAX_CONSOLIDATION_NODES) return { status: 'over_limit' };
        return {
          status: 'ready',
          personaId,
          epoch: guard.epoch,
          version: guard.version,
          throughMs: guard.throughMs,
          nodes: rows.map(copyNode),
        };
      });
    },

    commit(input: ConsolidationCommit): ConsolidationCommitResult {
      if (typeof input !== 'object' || input === null)
        invalidArgument('input', 'must be an object');
      const { personaId, expectedEpoch, expectedVersion, startMs, endMs } = input;
      assertPersonaId(personaId);
      assertSafeNonNegativeInt(expectedEpoch, 'expectedEpoch');
      assertSafeNonNegativeInt(expectedVersion, 'expectedVersion');
      assertSafeNonNegativeInt(startMs, 'startMs');
      assertSafePositiveInt(endMs, 'endMs');
      if (endMs <= startMs) invalidArgument('endMs', 'must be later than startMs');
      // Materialize caller-owned values exactly once before taking the write lock.
      const changes = copyChanges(input.changes);
      return withWrite(store, (tx): ConsolidationCommitResult => {
        const guard = readGuard(tx, personaId);
        if (!guard || guard.epoch !== expectedEpoch || guard.version !== expectedVersion) {
          return { status: 'stale' };
        }
        if (guard.throughMs !== null && startMs < guard.throughMs) return { status: 'overlap' };

        const update = tx.prepare(
          `UPDATE memory_nodes
              SET accessibility = ?, stability = ?, lifecycle = ?,
                  state_version = state_version + 1, updated_at = ?
            WHERE ${ELIGIBLE_NODE}`,
        );
        const eligible = tx.prepare(
          `SELECT 1 FROM memory_nodes
            WHERE ${ELIGIBLE_NODE}`,
        );
        let updated = 0;
        for (const node of changes) {
          if (node.createdAt > startMs) continue;
          const key = [
            personaId,
            node.nodeId,
            node.createdAt,
            node.contentEpoch,
            node.stateVersion,
            startMs,
          ] as const;
          const result = update.run(
            node.accessibility,
            node.stability,
            node.lifecycle,
            endMs,
            ...key,
          );
          if (Number(result.changes) === 1) {
            updated++;
          } else if (eligible.get(...key) !== undefined) {
            // An ignored write must not become a successful, advanced cursor.
            throw new PersistenceError('db_error', 'consolidation update did not apply');
          }
        }
        const advance = tx
          .prepare(
            `INSERT INTO memory_consolidation_watermarks (persona_id, epoch, through_ms)
           VALUES (?, ?, ?)
           ON CONFLICT(persona_id) DO UPDATE SET through_ms = excluded.through_ms
           WHERE epoch = excluded.epoch AND through_ms <= ?`,
          )
          .run(personaId, expectedEpoch, endMs, startMs);
        if (Number(advance.changes) !== 1) {
          throw new PersistenceError('db_error', 'consolidation progress did not advance');
        }
        return { status: 'committed', updated, skipped: changes.length - updated };
      });
    },
  };
}

export type MemoryConsolidationRepository = ReturnType<typeof createMemoryConsolidationRepository>;
