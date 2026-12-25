/**
 * memory_nodes repository (SH-013 E2 D5).
 *
 * Storage only: rows carry ciphertext bytes and the key pointer; wire views and
 * encryption/decryption belong to E3/E6. Every by-id access is persona-scoped.
 * The conditional update is a guarded version CAS (`state_version` strictly
 * +1); it does not implement any memory lifecycle policy.
 */

import type { SQLInputValue } from 'node:sqlite';
import { isMemoryNodeId } from '@soul-harness/contracts';
import { isKeyPointerFor } from '../keys/pointer.js';
import { encodeEmotionJson, decodeEmotionJson } from '../memory/emotion-codec.js';
import type {
  ContentEpoch,
  EmotionJson,
  EventId,
  MemoryLifecycle,
  MemoryNodeId,
  PersonaId,
  SourceImpression,
  StateVersion,
  SubjectiveTime,
} from '@soul-harness/contracts';

import { allRows, oneRow, type StatementSource } from '../db/rows.js';
import { readDatabaseOf } from '../db/read.js';
import type { Store } from '../db/store.js';
import { PersistenceError } from '../errors.js';
import { camelizeRow } from '../mapping.js';
import { withWrite } from '../tx/coordinator.js';
import type { MemoryNodeRow } from '../types/rows.js';
import {
  activateStagedKeyInTx,
  retireContentKeyInTx,
  type MemoryKeyLedgerOptions,
} from './memory-key-ledger.js';
import { assertLimit } from './shared.js';
import {
  assertEventId,
  assertMemoryGroup,
  assertMemoryKind,
  assertMemoryLifecycle,
  assertMemoryNodeId,
  assertNullableBytes,
  assertPersonaId,
  assertSafeNonNegativeInt,
  assertSafePositiveInt,
  assertSourceImpression,
  assertSubjectiveTime,
  assertUnitInterval,
  invalidArgument,
} from './p3-shared.js';

const COLUMNS = [
  'id',
  'persona_id',
  'source_event_id',
  'kind',
  'payload_enc',
  'key_id',
  'vividness',
  'accessibility',
  'stability',
  'salience',
  'subjective_confidence',
  'source_impression',
  'source_group',
  'causal_root_id',
  'emotion_json',
  'subjective_time',
  'content_epoch',
  'state_version',
  'lifecycle',
  'created_at',
  'updated_at',
].join(', ');

const NODE_PATCH_COLUMNS = {
  payloadEnc: 'payload_enc',
  keyId: 'key_id',
  vividness: 'vividness',
  accessibility: 'accessibility',
  stability: 'stability',
  salience: 'salience',
  subjectiveConfidence: 'subjective_confidence',
  sourceImpression: 'source_impression',
  sourceGroup: 'source_group',
  causalRootId: 'causal_root_id',
  emotionJson: 'emotion_json',
  subjectiveTime: 'subjective_time',
  lifecycle: 'lifecycle',
  contentEpoch: 'content_epoch',
} as const;

export interface InsertMemoryNodeInput {
  readonly id: MemoryNodeId;
  readonly personaId: PersonaId;
  readonly sourceEventId?: EventId | null;
  readonly kind: string;
  readonly payloadEnc?: Uint8Array | null;
  readonly keyId?: string | null;
  readonly vividness: number;
  readonly accessibility: number;
  readonly stability: number;
  readonly salience: number;
  readonly subjectiveConfidence: number;
  readonly sourceImpression?: SourceImpression | null;
  readonly sourceGroup?: string | null;
  readonly causalRootId?: MemoryNodeId | null;
  readonly emotionJson?: EmotionJson | null;
  readonly subjectiveTime?: SubjectiveTime | null;
  readonly contentEpoch: ContentEpoch;
  readonly stateVersion: StateVersion;
  readonly lifecycle: MemoryLifecycle;
  readonly createdAt: number;
  readonly updatedAt: number;
  /**
   * Required when `keyId` is non-null: the caller-owned staged reservation
   * identity that this insert activates in the same write transaction.
   */
  readonly keyReservationOwner?: string;
}

export interface MemoryNodePatch {
  readonly payloadEnc?: Uint8Array | null;
  readonly keyId?: string | null;
  readonly vividness?: number;
  readonly accessibility?: number;
  readonly stability?: number;
  readonly salience?: number;
  readonly subjectiveConfidence?: number;
  readonly sourceImpression?: SourceImpression | null;
  readonly sourceGroup?: string | null;
  readonly causalRootId?: MemoryNodeId | null;
  readonly emotionJson?: EmotionJson | null;
  readonly subjectiveTime?: SubjectiveTime | null;
  readonly lifecycle?: MemoryLifecycle;
  readonly contentEpoch?: ContentEpoch;
}

export interface UpdateMemoryNodeCasInput {
  readonly personaId: PersonaId;
  readonly id: MemoryNodeId;
  readonly expectedStateVersion: StateVersion;
  readonly expectedContentEpoch?: ContentEpoch;
  readonly changes: MemoryNodePatch;
  readonly updatedAt: number;
  /** Required when a new non-null keyId replaces a different existing key. */
  readonly keyReservationOwner?: string;
}

export interface ListMemoryNodePageInput {
  readonly personaId: PersonaId;
  readonly lifecycle?: MemoryLifecycle;
  readonly afterId?: MemoryNodeId;
  readonly limit?: number;
}

function assertKeyId(value: unknown, field: string): asserts value is string | null {
  if (value === null) {
    return;
  }
  if (!isKeyPointerFor('subjective', value)) {
    invalidArgument(field, 'must be a subjective key pointer or null');
  }
}

function assertEmotionJsonValue(
  value: unknown,
  _field: string,
): asserts value is EmotionJson | null {
  // The codec owns shape validation; encoding here surfaces its exact error.
  encodeEmotionJson(value as EmotionJson | null);
}

function assertNodeFields(input: {
  readonly payloadEnc?: Uint8Array | null;
  readonly keyId?: string | null;
  readonly vividness?: number;
  readonly accessibility?: number;
  readonly stability?: number;
  readonly salience?: number;
  readonly subjectiveConfidence?: number;
  readonly sourceImpression?: SourceImpression | null;
  readonly sourceGroup?: string | null;
  readonly causalRootId?: MemoryNodeId | null;
  readonly emotionJson?: EmotionJson | null;
  readonly subjectiveTime?: SubjectiveTime | null;
  readonly lifecycle?: MemoryLifecycle;
  readonly contentEpoch?: ContentEpoch;
  readonly stateVersion?: StateVersion;
}): void {
  if (input.payloadEnc !== undefined && input.payloadEnc !== null) {
    assertNullableBytes(input.payloadEnc, 'payloadEnc');
  }
  if (input.keyId !== undefined) {
    assertKeyId(input.keyId, 'keyId');
  }
  if (input.vividness !== undefined) {
    assertUnitInterval(input.vividness, 'vividness');
  }
  if (input.accessibility !== undefined) {
    assertUnitInterval(input.accessibility, 'accessibility');
  }
  if (input.stability !== undefined) {
    assertUnitInterval(input.stability, 'stability');
  }
  if (input.salience !== undefined) {
    assertUnitInterval(input.salience, 'salience');
  }
  if (input.subjectiveConfidence !== undefined) {
    assertUnitInterval(input.subjectiveConfidence, 'subjectiveConfidence');
  }
  if (input.sourceImpression !== undefined && input.sourceImpression !== null) {
    assertSourceImpression(input.sourceImpression, 'sourceImpression');
  }
  if (input.sourceGroup !== undefined && input.sourceGroup !== null) {
    assertMemoryGroup(input.sourceGroup, 'sourceGroup');
  }
  if (input.causalRootId !== undefined && input.causalRootId !== null) {
    assertMemoryNodeId(input.causalRootId, 'causalRootId');
  }
  if (input.emotionJson !== undefined) {
    assertEmotionJsonValue(input.emotionJson, 'emotionJson');
  }
  if (input.subjectiveTime !== undefined && input.subjectiveTime !== null) {
    assertSubjectiveTime(input.subjectiveTime, 'subjectiveTime');
  }
  if (input.lifecycle !== undefined) {
    assertMemoryLifecycle(input.lifecycle, 'lifecycle');
  }
  if (input.contentEpoch !== undefined) {
    assertSafePositiveInt(input.contentEpoch, 'contentEpoch');
  }
  if (input.stateVersion !== undefined) {
    assertSafeNonNegativeInt(input.stateVersion, 'stateVersion');
  }
}

function assertInsertInput(input: InsertMemoryNodeInput): void {
  assertMemoryNodeId(input.id);
  assertPersonaId(input.personaId);
  assertMemoryKind(input.kind, 'kind');
  if (input.sourceEventId !== undefined && input.sourceEventId !== null) {
    assertEventId(input.sourceEventId, 'sourceEventId');
  }
  assertNodeFields(input);
  // Required fields are validated for presence by the type system; runtime
  // guards below keep the boundary safe for JS callers.
  assertUnitInterval(input.vividness, 'vividness');
  assertUnitInterval(input.accessibility, 'accessibility');
  assertUnitInterval(input.stability, 'stability');
  assertUnitInterval(input.salience, 'salience');
  assertUnitInterval(input.subjectiveConfidence, 'subjectiveConfidence');
  assertMemoryLifecycle(input.lifecycle, 'lifecycle');
  assertSafePositiveInt(input.contentEpoch, 'contentEpoch');
  assertSafeNonNegativeInt(input.stateVersion, 'stateVersion');
  assertSafeNonNegativeInt(input.createdAt, 'createdAt');
  assertSafeNonNegativeInt(input.updatedAt, 'updatedAt');
}

function mapRow(raw: Readonly<Record<string, unknown>>): MemoryNodeRow {
  const row = camelizeRow<Record<string, unknown>>(raw);
  return {
    id: row['id'] as MemoryNodeId,
    personaId: row['personaId'] as PersonaId,
    sourceEventId: (row['sourceEventId'] as EventId | null) ?? null,
    kind: row['kind'] as string,
    payloadEnc: (row['payloadEnc'] as Uint8Array | null) ?? null,
    keyId: (row['keyId'] as string | null) ?? null,
    vividness: Number(row['vividness']),
    accessibility: Number(row['accessibility']),
    stability: Number(row['stability']),
    salience: Number(row['salience']),
    subjectiveConfidence: Number(row['subjectiveConfidence']),
    sourceImpression: (row['sourceImpression'] as SourceImpression | null) ?? null,
    sourceGroup: (row['sourceGroup'] as string | null) ?? null,
    causalRootId: (row['causalRootId'] as MemoryNodeId | null) ?? null,
    emotionJson: decodeEmotionJson('emotion_json', row['emotionJson']),
    subjectiveTime: (row['subjectiveTime'] as SubjectiveTime | null) ?? null,
    contentEpoch: Number(row['contentEpoch']) as ContentEpoch,
    stateVersion: Number(row['stateVersion']) as StateVersion,
    lifecycle: row['lifecycle'] as MemoryLifecycle,
    createdAt: Number(row['createdAt']),
    updatedAt: Number(row['updatedAt']),
  };
}

function selectById(
  source: StatementSource,
  personaId: PersonaId,
  id: MemoryNodeId,
): MemoryNodeRow | null {
  const raw = oneRow<Record<string, unknown>>(
    source.prepare(`SELECT ${COLUMNS} FROM memory_nodes WHERE persona_id = ? AND id = ?`),
    personaId,
    id,
  );
  return raw === undefined ? null : mapRow(raw);
}

function buildPatchAssignments(
  changes: MemoryNodePatch,
  expectedContentEpoch: ContentEpoch | undefined,
): { readonly assignments: readonly string[]; readonly params: SQLInputValue[] } {
  const keys = Object.keys(changes);
  if (keys.length === 0) {
    invalidArgument('changes', 'must contain at least one change');
  }

  assertNodeFields(changes);

  if (Object.hasOwn(changes, 'contentEpoch') && changes.contentEpoch !== undefined) {
    if (expectedContentEpoch === undefined) {
      invalidArgument('expectedContentEpoch', 'is required when contentEpoch changes');
    }
    if (changes.contentEpoch !== expectedContentEpoch + 1) {
      invalidArgument('changes.contentEpoch', 'must equal expectedContentEpoch + 1');
    }
  }

  const assignments: string[] = [];
  const params: SQLInputValue[] = [];

  for (const key of keys) {
    if (!Object.hasOwn(NODE_PATCH_COLUMNS, key)) {
      invalidArgument('changes', `contains unsupported key "${key}"`);
    }
    const column = NODE_PATCH_COLUMNS[key as keyof typeof NODE_PATCH_COLUMNS];
    const value = (changes as Record<string, unknown>)[key];
    if (value === undefined) {
      invalidArgument(`changes.${key}`, 'must not be undefined');
    }
    if (key === 'emotionJson') {
      assignments.push(`${column} = ?`);
      params.push(encodeEmotionJson(value as EmotionJson | null));
    } else if (key === 'payloadEnc') {
      assignments.push(`${column} = ?`);
      params.push(value as Uint8Array | null);
    } else {
      assignments.push(`${column} = ?`);
      params.push(value as SQLInputValue);
    }
  }

  return { assignments, params };
}

export function createMemoryNodeRepository(
  store: Store,
  ledgerOptions: MemoryKeyLedgerOptions = {},
) {
  return {
    insert(input: InsertMemoryNodeInput): MemoryNodeRow {
      assertInsertInput(input);

      return withWrite(store, (tx) => {
        if (input.keyId !== undefined && input.keyId !== null) {
          if (
            typeof input.keyReservationOwner !== 'string' ||
            input.keyReservationOwner.length === 0
          ) {
            throw new PersistenceError(
              'key_reservation_required',
              'a staged key reservation owner is required when inserting a keyed node',
            );
          }
          activateStagedKeyInTx(
            tx,
            {
              personaId: input.personaId,
              keyPointer: input.keyId,
              reservationOwner: input.keyReservationOwner,
              ownerKind: 'node_payload',
              ownerId: input.id,
            },
            ledgerOptions,
          );
        }
        tx.prepare(
          `INSERT INTO memory_nodes
             (id, persona_id, source_event_id, kind, payload_enc, key_id,
              vividness, accessibility, stability, salience, subjective_confidence,
              source_impression, source_group, causal_root_id, emotion_json,
              subjective_time, content_epoch, state_version, lifecycle, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          input.id,
          input.personaId,
          input.sourceEventId ?? null,
          input.kind,
          input.payloadEnc ?? null,
          input.keyId ?? null,
          input.vividness,
          input.accessibility,
          input.stability,
          input.salience,
          input.subjectiveConfidence,
          input.sourceImpression ?? null,
          input.sourceGroup ?? null,
          input.causalRootId ?? null,
          encodeEmotionJson(input.emotionJson ?? null),
          input.subjectiveTime ?? null,
          input.contentEpoch,
          input.stateVersion,
          input.lifecycle,
          input.createdAt,
          input.updatedAt,
        );

        const created = selectById(tx, input.personaId, input.id);
        if (created === null) {
          throw new Error('memory node insert did not produce a row');
        }
        return created;
      });
    },

    getById(personaId: PersonaId, id: MemoryNodeId): MemoryNodeRow | null {
      assertPersonaId(personaId);
      assertMemoryNodeId(id);
      return selectById(readDatabaseOf(store), personaId, id);
    },

    listPageByPersona(input: ListMemoryNodePageInput): readonly MemoryNodeRow[] {
      assertPersonaId(input.personaId);
      if (input.lifecycle !== undefined) {
        assertMemoryLifecycle(input.lifecycle, 'lifecycle');
      }
      if (input.afterId !== undefined) {
        if (!isMemoryNodeId(input.afterId)) {
          invalidArgument('afterId', 'must be a valid MemoryNodeId');
        }
        assertMemoryNodeId(input.afterId, 'afterId');
      }
      const limit = assertLimit(input.limit);

      const conditions: string[] = ['persona_id = ?'];
      const params: SQLInputValue[] = [input.personaId];
      if (input.lifecycle !== undefined) {
        conditions.push('lifecycle = ?');
        params.push(input.lifecycle);
      }
      if (input.afterId !== undefined) {
        conditions.push('id > ?');
        params.push(input.afterId);
      }
      params.push(limit);

      const rows = allRows<Record<string, unknown>>(
        readDatabaseOf(store).prepare(
          `SELECT ${COLUMNS} FROM memory_nodes
            WHERE ${conditions.join(' AND ')}
            ORDER BY id ASC LIMIT ?`,
        ),
        ...params,
      );
      return rows.map(mapRow);
    },

    /**
     * R1-B2.R2: on success returns the updated row together with the key
     * pointer actually retired by THIS transaction (`retiredKeyPointer`), so
     * the caller's immediate Provider invalidation targets the key the row
     * held when the CAS landed — never a pre-read snapshot a concurrent
     * replacement may have made stale. `retiredKeyPointer` is `null` when the
     * row was keyless or kept its pointer. A CAS miss (or missing row) still
     * returns `null` with no ledger transition and no retired pointer.
     */
    updateCas(input: UpdateMemoryNodeCasInput): {
      readonly updated: MemoryNodeRow;
      readonly retiredKeyPointer: string | null;
    } | null {
      assertPersonaId(input.personaId);
      assertMemoryNodeId(input.id);
      assertSafeNonNegativeInt(input.expectedStateVersion, 'expectedStateVersion');
      if (input.expectedContentEpoch !== undefined) {
        assertSafePositiveInt(input.expectedContentEpoch, 'expectedContentEpoch');
      }
      assertSafeNonNegativeInt(input.updatedAt, 'updatedAt');
      const { assignments, params } = buildPatchAssignments(
        input.changes,
        input.expectedContentEpoch,
      );

      const sets = [`state_version = state_version + 1`, ...assignments, 'updated_at = ?'];
      params.push(input.updatedAt);

      const where = ['persona_id = ?', 'id = ?', 'state_version = ?'];
      const whereParams: SQLInputValue[] = [input.personaId, input.id, input.expectedStateVersion];
      if (input.expectedContentEpoch !== undefined) {
        where.push('content_epoch = ?');
        whereParams.push(input.expectedContentEpoch);
      }

      return withWrite(store, (tx) => {
        // B2 (OD-6=A): read the current row inside the write lock so the key
        // being retired is the one actually stored when the CAS lands.
        const existing = selectById(tx, input.personaId, input.id);
        if (existing === null) {
          return null;
        }
        // R1-B2.R1 fix A: evaluate the CAS preconditions BEFORE any ledger
        // transition. The write lock (BEGIN IMMEDIATE) guarantees the row read
        // here cannot be modified by another writer before our UPDATE inside
        // this transaction, so a mismatch here is equivalent to the UPDATE
        // matching 0 rows. Returning early on a CAS miss means no staged key
        // is ever activated for a write that will not happen — the previous
        // order could commit an activated key with no content row referencing
        // it (active orphan), and the service-side `abandonKeyReservation`
        // cannot undo an activation.
        if (existing.stateVersion !== input.expectedStateVersion) {
          return null;
        }
        if (
          input.expectedContentEpoch !== undefined &&
          existing.contentEpoch !== input.expectedContentEpoch
        ) {
          return null;
        }
        const oldKeyId = existing.keyId;
        const keyIdChanged =
          Object.hasOwn(input.changes, 'keyId') && input.changes.keyId !== oldKeyId;
        if (input.changes.keyId !== undefined && input.changes.keyId !== null) {
          if (keyIdChanged) {
            if (
              typeof input.keyReservationOwner !== 'string' ||
              input.keyReservationOwner.length === 0
            ) {
              throw new PersistenceError(
                'key_reservation_required',
                'a staged key reservation owner is required when replacing a node key',
              );
            }
            activateStagedKeyInTx(
              tx,
              {
                personaId: input.personaId,
                keyPointer: input.changes.keyId,
                reservationOwner: input.keyReservationOwner,
                ownerKind: 'node_payload',
                ownerId: input.id,
              },
              ledgerOptions,
            );
          }
        }
        const changes = tx
          .prepare(`UPDATE memory_nodes SET ${sets.join(', ')} WHERE ${where.join(' AND ')}`)
          .run(...params, ...whereParams).changes;
        if (Number(changes) === 0) {
          // Unreachable while the CAS preconditions above hold and the write
          // lock is held; kept as a fail-closed invariant guard. Rolling back
          // (instead of returning null) prevents committing an activated key
          // with no content row referencing it.
          throw new PersistenceError(
            'db_error',
            'memory node CAS UPDATE matched 0 rows despite passing preconditions',
          );
        }
        // B2 (OD-6=A): the row stopped holding its previous key (replaced or
        // cleared). The ledger row must leave `active` in this same transaction;
        // a missing/non-active/owner-mismatched ledger row aborts the whole
        // content write (fail-closed), never a warning.
        let retiredKeyPointer: string | null = null;
        if (oldKeyId !== null && keyIdChanged) {
          retireContentKeyInTx(
            tx,
            {
              personaId: input.personaId,
              keyPointer: oldKeyId,
              ownerKind: 'node_payload',
              ownerId: input.id,
            },
            ledgerOptions,
          );
          retiredKeyPointer = oldKeyId;
        }
        const updated = selectById(tx, input.personaId, input.id);
        if (updated === null) {
          throw new Error('memory node update did not produce a row');
        }
        // R1-B2.R2: expose the key identity this transaction actually retired.
        return { updated, retiredKeyPointer };
      });
    },

    /**
     * R1-B2.R1 fix B: returns the key identity actually retired by THIS delete
     * transaction (`retiredKeyPointer`), so the caller's immediate Provider
     * invalidation targets the key the content row held at deletion time —
     * not a pre-read snapshot that a concurrent replacement may have made
     * stale. `deleted=false` when the node does not exist; `retiredKeyPointer`
     * is `null` for keyless rows and failed deletes.
     */
    deleteById(
      personaId: PersonaId,
      id: MemoryNodeId,
    ): { readonly deleted: boolean; readonly retiredKeyPointer: string | null } {
      assertPersonaId(personaId);
      assertMemoryNodeId(id);
      return withWrite(store, (tx) => {
        const existing = selectById(tx, personaId, id);
        if (existing === null) {
          return { deleted: false, retiredKeyPointer: null };
        }
        const changes = tx
          .prepare('DELETE FROM memory_nodes WHERE persona_id = ? AND id = ?')
          .run(personaId, id).changes;
        if (Number(changes) === 0) {
          return { deleted: false, retiredKeyPointer: null };
        }
        // B2 (OD-6=A): deleting a keyed node retires its payload key in the
        // same transaction. A fragments/edges foreign-key violation aborts
        // before any ledger transition is attempted.
        let retiredKeyPointer: string | null = null;
        if (existing.keyId !== null) {
          retireContentKeyInTx(
            tx,
            {
              personaId,
              keyPointer: existing.keyId,
              ownerKind: 'node_payload',
              ownerId: id,
            },
            ledgerOptions,
          );
          retiredKeyPointer = existing.keyId;
        }
        return { deleted: true, retiredKeyPointer };
      });
    },
  };
}

export type MemoryNodeRepository = ReturnType<typeof createMemoryNodeRepository>;
