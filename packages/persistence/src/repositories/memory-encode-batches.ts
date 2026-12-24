/**
 * SH-013 E5 additive batch write entry (Owner S1 = P-B).
 *
 * One short `withWrite` transaction validates the persona/event guards, checks
 * the logical idempotency key `(persona_id, source_event_id)`, and inserts the
 * whole proposal (nodes → fragments → edges) or nothing. It does not generate
 * IDs, keys, or ciphertext, and it never opens IO or calls a model.
 *
 * Existing repositories are untouched; this is the only multi-table write
 * entry for the E5 submitter. No migration or index is introduced (DP3 = A).
 */

import type {
  EventId,
  MemoryEdgeId,
  MemoryFragmentId,
  MemoryNodeId,
  PersonaId,
} from '@soul-harness/contracts';

import { allRows, oneRow, type StatementSource } from '../db/rows.js';
import type { Store } from '../db/store.js';
import { encodeEmotionJson } from '../memory/emotion-codec.js';
import { isKeyPointerFor } from '../keys/pointer.js';
import { toDbBoolean } from '../mapping.js';
import { withWrite } from '../tx/coordinator.js';
import { invalidArgument } from './p3-shared.js';
import type { InsertMemoryEdgeInput } from './memory-edges.js';
import type { InsertMemoryFragmentInput } from './memory-fragments.js';
import { activateStagedKeyInTx, type MemoryKeyLedgerOptions } from './memory-key-ledger.js';
import type { InsertMemoryNodeInput } from './memory-nodes.js';
import {
  assertEventId,
  assertMemoryEdgeId,
  assertMemoryFragmentId,
  assertMemoryKind,
  assertMemoryLifecycle,
  assertMemoryNodeId,
  assertMemoryRelation,
  assertNonNegativeNumber,
  assertNullableBytes,
  assertPersonaId,
  assertSafeNonNegativeInt,
  assertSafePositiveInt,
  assertSourceImpression,
  assertSubjectiveTime,
  assertUnitInterval,
} from './p3-shared.js';

const ATTENTION_ENCODE_OUTCOMES = ['partially_aware', 'fully_aware', 'forced_control'] as const;

export interface MemoryEncodeBatchInput {
  readonly personaId: PersonaId;
  readonly sourceEventId: EventId;
  readonly expectedVersion: number;
  readonly expectedEpoch: number;
  readonly now: number;
  readonly ttlMs: number;
  readonly nodes: readonly InsertMemoryNodeInput[];
  readonly fragments: readonly InsertMemoryFragmentInput[];
  readonly edges: readonly InsertMemoryEdgeInput[];
}

export type MemoryEncodeStaleReason =
  | 'persona_not_running'
  | 'persona_version_mismatch'
  | 'persona_epoch_mismatch'
  | 'event_not_found'
  | 'event_not_accepted'
  | 'event_epoch_mismatch'
  | 'event_attention_ineligible'
  | 'event_ttl_expired'
  | 'event_archive_state';

export interface MemoryEncodeCommittedResult {
  readonly status: 'committed';
  readonly nodeIds: readonly MemoryNodeId[];
  readonly fragmentIds: readonly MemoryFragmentId[];
  readonly edgeIds: readonly MemoryEdgeId[];
}

export interface MemoryEncodeDuplicateResult {
  readonly status: 'duplicate';
  readonly existingNodeIds: readonly MemoryNodeId[];
}

export interface MemoryEncodeStaleResult {
  readonly status: 'stale';
  readonly reason: MemoryEncodeStaleReason;
}

export type MemoryEncodeBatchResult =
  MemoryEncodeCommittedResult | MemoryEncodeDuplicateResult | MemoryEncodeStaleResult;

function assertKeyPointer(value: string | null | undefined, field: string): void {
  if (value === undefined || value === null) {
    return;
  }
  if (!isKeyPointerFor('subjective', value)) {
    invalidArgument(field, 'must be a subjective key pointer or null');
  }
}

function assertBatchInput(input: MemoryEncodeBatchInput): void {
  assertPersonaId(input.personaId);
  assertEventId(input.sourceEventId, 'sourceEventId');
  assertSafeNonNegativeInt(input.expectedVersion, 'expectedVersion');
  assertSafePositiveInt(input.expectedEpoch, 'expectedEpoch');
  assertSafeNonNegativeInt(input.now, 'now');
  assertSafePositiveInt(input.ttlMs, 'ttlMs');

  if (
    !Array.isArray(input.nodes) ||
    !Array.isArray(input.fragments) ||
    !Array.isArray(input.edges)
  ) {
    invalidArgument('input', 'nodes, fragments and edges must be arrays');
  }
  if (input.nodes.length + input.edges.length === 0) {
    invalidArgument('input', 'must contain at least one node or edge');
  }

  const nodeIds = new Set<string>();
  for (const node of input.nodes) {
    assertMemoryNodeId(node.id);
    assertPersonaId(node.personaId);
    if (node.sourceEventId !== input.sourceEventId) {
      invalidArgument('sourceEventId', 'must equal the batch sourceEventId');
    }
    assertMemoryKind(node.kind, 'kind');
    assertNullableBytes(node.payloadEnc ?? null, 'payloadEnc');
    assertKeyPointer(node.keyId, 'keyId');
    if (node.keyId !== undefined && node.keyId !== null) {
      if (typeof node.keyReservationOwner !== 'string' || node.keyReservationOwner.length === 0) {
        invalidArgument('keyReservationOwner', 'is required for a keyed node');
      }
    }
    assertUnitInterval(node.vividness, 'vividness');
    assertUnitInterval(node.accessibility, 'accessibility');
    assertUnitInterval(node.stability, 'stability');
    assertUnitInterval(node.salience, 'salience');
    assertUnitInterval(node.subjectiveConfidence, 'subjectiveConfidence');
    if (node.sourceImpression !== undefined && node.sourceImpression !== null) {
      assertSourceImpression(node.sourceImpression, 'sourceImpression');
    }
    if (node.causalRootId !== undefined && node.causalRootId !== null) {
      assertMemoryNodeId(node.causalRootId, 'causalRootId');
    }
    if (node.subjectiveTime !== undefined && node.subjectiveTime !== null) {
      assertSubjectiveTime(node.subjectiveTime, 'subjectiveTime');
    }
    encodeEmotionJson(node.emotionJson ?? null);
    assertSafePositiveInt(node.contentEpoch, 'contentEpoch');
    assertSafeNonNegativeInt(node.stateVersion, 'stateVersion');
    assertMemoryLifecycle(node.lifecycle, 'lifecycle');
    assertSafeNonNegativeInt(node.createdAt, 'createdAt');
    assertSafeNonNegativeInt(node.updatedAt, 'updatedAt');
    if (nodeIds.has(node.id)) {
      invalidArgument('nodes', 'contains duplicate node ids');
    }
    nodeIds.add(node.id);
  }

  const fragmentIds = new Set<string>();
  const fragmentOrdinals = new Set<string>();
  for (const fragment of input.fragments) {
    assertMemoryFragmentId(fragment.id);
    assertPersonaId(fragment.personaId);
    assertMemoryNodeId(fragment.nodeId, 'nodeId');
    assertSafeNonNegativeInt(fragment.ordinal, 'ordinal');
    assertNullableBytes(fragment.contentEnc ?? null, 'contentEnc');
    assertKeyPointer(fragment.keyId, 'keyId');
    if (fragment.keyId !== undefined && fragment.keyId !== null) {
      if (
        typeof fragment.keyReservationOwner !== 'string' ||
        fragment.keyReservationOwner.length === 0
      ) {
        invalidArgument('keyReservationOwner', 'is required for a keyed fragment');
      }
    }
    if (!nodeIds.has(fragment.nodeId)) {
      invalidArgument('nodeId', 'must reference a node in the same batch');
    }
    if (fragmentIds.has(fragment.id)) {
      invalidArgument('fragments', 'contains duplicate fragment ids');
    }
    fragmentIds.add(fragment.id);
    const ordinalKey = `${fragment.nodeId}\n${fragment.ordinal}`;
    if (fragmentOrdinals.has(ordinalKey)) {
      invalidArgument('fragments', 'contains duplicate node ordinal');
    }
    fragmentOrdinals.add(ordinalKey);
  }

  const edgeIds = new Set<string>();
  for (const edge of input.edges) {
    assertMemoryEdgeId(edge.id);
    assertPersonaId(edge.personaId);
    assertMemoryNodeId(edge.srcId, 'srcId');
    assertMemoryNodeId(edge.dstId, 'dstId');
    assertMemoryRelation(edge.relation, 'relation');
    assertUnitInterval(edge.weight, 'weight');
    assertNonNegativeNumber(edge.gain, 'gain');
    assertUnitInterval(edge.decay, 'decay');
    assertUnitInterval(edge.confidence ?? 0.5, 'confidence');
    if (edge.directional !== undefined && typeof edge.directional !== 'boolean') {
      invalidArgument('directional', 'must be a boolean');
    }
    assertSafeNonNegativeInt(edge.stateVersion, 'stateVersion');
    if (!nodeIds.has(edge.srcId) || !nodeIds.has(edge.dstId)) {
      invalidArgument('srcId/dstId', 'must reference nodes in the same batch');
    }
    if (edgeIds.has(edge.id)) {
      invalidArgument('edges', 'contains duplicate edge ids');
    }
    edgeIds.add(edge.id);
  }
}

interface PersonaGuardRow {
  state: string;
  version: number;
  epoch: number;
}

interface EventGuardRow {
  status: string;
  attention_outcome: string | null;
  archive_state: string;
  received_at: number;
  accepted_epoch: number | null;
}

function selectExistingNodeIds(
  source: StatementSource,
  personaId: PersonaId,
  sourceEventId: EventId,
): readonly MemoryNodeId[] {
  const rows = allRows<{ id: string }>(
    source.prepare(
      `SELECT id FROM memory_nodes
        WHERE persona_id = ? AND source_event_id = ?
        ORDER BY id ASC`,
    ),
    personaId,
    sourceEventId,
  );
  return rows.map((row) => row.id as MemoryNodeId);
}

export function createMemoryEncodeBatchRepository(
  store: Store,
  ledgerOptions: MemoryKeyLedgerOptions = {},
) {
  return {
    write(input: MemoryEncodeBatchInput): MemoryEncodeBatchResult {
      assertBatchInput(input);

      return withWrite(store, (tx) => {
        const persona = oneRow<PersonaGuardRow>(
          tx.prepare('SELECT state, version, epoch FROM personas WHERE id = ?'),
          input.personaId,
        );
        if (persona === undefined || persona.state !== 'RUNNING') {
          return { status: 'stale', reason: 'persona_not_running' };
        }
        if (persona.version !== input.expectedVersion) {
          return { status: 'stale', reason: 'persona_version_mismatch' };
        }
        if (persona.epoch !== input.expectedEpoch) {
          return { status: 'stale', reason: 'persona_epoch_mismatch' };
        }

        const event = oneRow<EventGuardRow>(
          tx.prepare(
            `SELECT status, attention_outcome, archive_state, received_at, accepted_epoch
               FROM events WHERE persona_id = ? AND id = ?`,
          ),
          input.personaId,
          input.sourceEventId,
        );
        if (event === undefined) {
          return { status: 'stale', reason: 'event_not_found' };
        }
        if (event.status !== 'accepted') {
          return { status: 'stale', reason: 'event_not_accepted' };
        }
        if (event.accepted_epoch === null || event.accepted_epoch !== persona.epoch) {
          return { status: 'stale', reason: 'event_epoch_mismatch' };
        }
        if (event.archive_state !== 'none') {
          return { status: 'stale', reason: 'event_archive_state' };
        }
        if (
          event.attention_outcome === null ||
          !(ATTENTION_ENCODE_OUTCOMES as readonly string[]).includes(event.attention_outcome)
        ) {
          return { status: 'stale', reason: 'event_attention_ineligible' };
        }
        if (input.now >= event.received_at + input.ttlMs) {
          return { status: 'stale', reason: 'event_ttl_expired' };
        }

        const existingNodeIds = selectExistingNodeIds(tx, input.personaId, input.sourceEventId);
        if (existingNodeIds.length > 0) {
          return { status: 'duplicate', existingNodeIds };
        }

        // Activate every staged key in this write transaction before inserting
        // any content row.
        for (const node of input.nodes) {
          if (node.keyId !== undefined && node.keyId !== null) {
            activateStagedKeyInTx(
              tx,
              {
                personaId: input.personaId,
                keyPointer: node.keyId,
                reservationOwner: node.keyReservationOwner as string,
                ownerKind: 'node_payload',
                ownerId: node.id,
              },
              ledgerOptions,
            );
          }
        }
        for (const fragment of input.fragments) {
          if (fragment.keyId !== undefined && fragment.keyId !== null) {
            activateStagedKeyInTx(
              tx,
              {
                personaId: input.personaId,
                keyPointer: fragment.keyId,
                reservationOwner: fragment.keyReservationOwner as string,
                ownerKind: 'fragment',
                ownerId: fragment.id,
              },
              ledgerOptions,
            );
          }
        }

        const insertNode = tx.prepare(
          `INSERT INTO memory_nodes
             (id, persona_id, source_event_id, kind, payload_enc, key_id,
              vividness, accessibility, stability, salience, subjective_confidence,
              source_impression, source_group, causal_root_id, emotion_json,
              subjective_time, content_epoch, state_version, lifecycle, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const node of input.nodes) {
          insertNode.run(
            node.id,
            input.personaId,
            input.sourceEventId,
            node.kind,
            node.payloadEnc ?? null,
            node.keyId ?? null,
            node.vividness,
            node.accessibility,
            node.stability,
            node.salience,
            node.subjectiveConfidence,
            node.sourceImpression ?? null,
            node.sourceGroup ?? null,
            node.causalRootId ?? null,
            encodeEmotionJson(node.emotionJson ?? null),
            node.subjectiveTime ?? null,
            node.contentEpoch,
            node.stateVersion,
            node.lifecycle,
            node.createdAt,
            node.updatedAt,
          );
        }

        const insertFragment = tx.prepare(
          `INSERT INTO memory_fragments (id, persona_id, node_id, ordinal, content_enc, key_id)
           VALUES (?, ?, ?, ?, ?, ?)`,
        );
        for (const fragment of input.fragments) {
          insertFragment.run(
            fragment.id,
            input.personaId,
            fragment.nodeId,
            fragment.ordinal,
            fragment.contentEnc ?? null,
            fragment.keyId ?? null,
          );
        }

        const insertEdge = tx.prepare(
          `INSERT INTO memory_edges
             (id, persona_id, src_id, dst_id, relation, weight, gain, decay,
              directional, origin_group, confidence, last_coactivated_at, state_version)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const edge of input.edges) {
          insertEdge.run(
            edge.id,
            input.personaId,
            edge.srcId,
            edge.dstId,
            edge.relation,
            edge.weight,
            edge.gain,
            edge.decay,
            toDbBoolean(edge.directional ?? true),
            edge.originGroup ?? null,
            edge.confidence ?? 0.5,
            edge.lastCoactivatedAt ?? null,
            edge.stateVersion,
          );
        }

        return {
          status: 'committed',
          nodeIds: input.nodes.map((node) => node.id),
          fragmentIds: input.fragments.map((fragment) => fragment.id),
          edgeIds: input.edges.map((edge) => edge.id),
        };
      });
    },
  };
}

export type MemoryEncodeBatchRepository = ReturnType<typeof createMemoryEncodeBatchRepository>;
