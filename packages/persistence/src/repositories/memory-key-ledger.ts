/**
 * memory_key_ledger repository (SH-013 E7.R1-B1).
 *
 * The ledger is the K-A key-occupancy authority: a key pointer is permanently
 * consumed once its row exists, in every state, including both `destroyed`
 * terminal branches. There is deliberately no delete entry point.
 *
 * Every state write is a conditional single-row UPDATE (state + identity +
 * fencing generation where required). Staged activation and orphan reclaim
 * follow the R8 strict time order: take the write lock, read the row, finish
 * all non-time eligibility checks, only then sample one synchronous `now`, use
 * that single value for the lease predicate and the CAS.
 */

import { randomUUID } from 'node:crypto';

import type { PersonaId } from '@soul-harness/contracts';
import type { SQLInputValue } from 'node:sqlite';

import { allRows, oneRow, type StatementSource } from '../db/rows.js';
import { readDatabaseOf } from '../db/read.js';
import type { Store } from '../db/store.js';
import { PersistenceError } from '../errors.js';
import { isKeyPointerFor } from '../keys/pointer.js';
import { camelizeRow } from '../mapping.js';
import { withWrite, type Tx } from '../tx/coordinator.js';
import { assertPersonaId, invalidArgument } from './p3-shared.js';
import { assertLimit } from './shared.js';

export const MEMORY_KEY_LEDGER_STATES = [
  'staged',
  'abandoned',
  'reclaiming',
  'active',
  'pending_destroy',
  'destroying',
  'destroyed',
] as const;

export type MemoryKeyLedgerState = (typeof MEMORY_KEY_LEDGER_STATES)[number];
export type MemoryKeyOwnerKind = 'node_payload' | 'fragment';
export type KeyDestructionOrigin = 'content' | 'orphan';

export const DEFAULT_STAGED_RESERVATION_LEASE_MS = 60_000;
export const DEFAULT_KEY_CLAIM_LEASE_MS = 60_000;

export type KeyLedgerTraceEvent = 'read' | 'non_time_checked' | 'sampled' | 'cas';

export interface KeyLedgerTraceInfo {
  readonly personaId?: string;
  readonly keyPointer?: string;
  readonly now?: number;
}

export interface MemoryKeyLedgerOptions {
  /** Synchronous deterministic clock. Sampled inside write transactions. */
  readonly now?: () => number;
  /** Diagnostics/test hook proving the strict R8 sampling order. */
  readonly trace?: (event: KeyLedgerTraceEvent, info?: KeyLedgerTraceInfo) => void;
}

export interface MemoryKeyLedgerRow {
  readonly id: string;
  readonly personaId: PersonaId;
  readonly domain: 'subjective';
  readonly keyPointer: string;
  readonly state: MemoryKeyLedgerState;
  readonly destructionOrigin: KeyDestructionOrigin | null;
  readonly ownerKind: MemoryKeyOwnerKind | null;
  readonly ownerId: string | null;
  readonly reservationOwner: string | null;
  readonly reservationExpiresAt: number | null;
  readonly claimedBy: string | null;
  readonly claimedAt: number | null;
  readonly claimGeneration: number;
  readonly attemptCount: number;
  readonly lastErrorCode: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface StageKeyReservationInput {
  readonly personaId: PersonaId;
  readonly keyPointer: string;
  readonly reservationOwner: string;
  readonly leaseMs?: number;
}

export interface AbandonKeyReservationInput {
  readonly personaId: PersonaId;
  readonly keyPointer: string;
  readonly reservationOwner: string;
}

export interface ActivateStagedKeyInput {
  readonly personaId: PersonaId;
  readonly keyPointer: string;
  readonly reservationOwner: string;
  readonly ownerKind: MemoryKeyOwnerKind;
  readonly ownerId: string;
}

export interface MarkPendingDestroyInput {
  readonly personaId: PersonaId;
  readonly keyPointer: string;
  readonly ownerKind?: MemoryKeyOwnerKind;
  readonly ownerId?: string;
}

export interface ClaimKeyWorkInput {
  readonly workerId: string;
  readonly leaseMs?: number;
}

/**
 * Content-key destruction claim input. The optional exact target filter is
 * only supported on the content-key `claimDestroy` path; orphan reclaim uses
 * `ClaimKeyWorkInput` and does not accept target filters. `personaId` and
 * `keyPointer` must be supplied together; when omitted the global pending
 * queue is claimed as before. The claim predicate and CAS are identical.
 */
export interface ClaimDestroyInput extends ClaimKeyWorkInput {
  readonly personaId?: PersonaId;
  readonly keyPointer?: string;
}

export interface AcquireOrphanReclaimInput {
  readonly personaId: PersonaId;
  readonly keyPointer: string;
  readonly workerId: string;
  readonly leaseMs?: number;
}

export interface FencedKeyWriteInput {
  readonly personaId: PersonaId;
  readonly keyPointer: string;
  readonly claimGeneration: number;
  readonly workerId: string;
}

export interface FailKeyWorkInput extends FencedKeyWriteInput {
  readonly errorCode: string;
}

const COLUMNS = [
  'id',
  'persona_id',
  'domain',
  'key_pointer',
  'state',
  'destruction_origin',
  'owner_kind',
  'owner_id',
  'reservation_owner',
  'reservation_expires_at',
  'claimed_by',
  'claimed_at',
  'claim_generation',
  'attempt_count',
  'last_error_code',
  'created_at',
  'updated_at',
].join(', ');

function mapRow(raw: Readonly<Record<string, unknown>>): MemoryKeyLedgerRow {
  const row = camelizeRow<Record<string, unknown>>(raw);
  return {
    id: row['id'] as string,
    personaId: row['personaId'] as PersonaId,
    domain: row['domain'] as 'subjective',
    keyPointer: row['keyPointer'] as string,
    state: row['state'] as MemoryKeyLedgerState,
    destructionOrigin: (row['destructionOrigin'] as KeyDestructionOrigin | null) ?? null,
    ownerKind: (row['ownerKind'] as MemoryKeyOwnerKind | null) ?? null,
    ownerId: (row['ownerId'] as string | null) ?? null,
    reservationOwner: (row['reservationOwner'] as string | null) ?? null,
    reservationExpiresAt:
      row['reservationExpiresAt'] === null || row['reservationExpiresAt'] === undefined
        ? null
        : Number(row['reservationExpiresAt']),
    claimedBy: (row['claimedBy'] as string | null) ?? null,
    claimedAt:
      row['claimedAt'] === null || row['claimedAt'] === undefined ? null : Number(row['claimedAt']),
    claimGeneration: Number(row['claimGeneration']),
    attemptCount: Number(row['attemptCount']),
    lastErrorCode: (row['lastErrorCode'] as string | null) ?? null,
    createdAt: Number(row['createdAt']),
    updatedAt: Number(row['updatedAt']),
  };
}

function assertKeyPointer(value: unknown, field = 'keyPointer'): asserts value is string {
  if (!isKeyPointerFor('subjective', value)) {
    invalidArgument(field, 'must be a subjective key pointer');
  }
}

function assertNonEmptyToken(value: unknown, field: string): asserts value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 256) {
    invalidArgument(field, 'must be a non-empty string up to 256 characters');
  }
}

function assertErrorCode(value: unknown, field = 'errorCode'): asserts value is string {
  if (typeof value !== 'string' || !/^[a-z][a-z0-9_]{1,63}$/u.test(value)) {
    invalidArgument(field, 'must be a lower snake_case internal error code');
  }
}

function assertLeaseMs(value: unknown, field = 'leaseMs'): asserts value is number {
  if (value === undefined) {
    return;
  }
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    invalidArgument(field, 'must be a positive safe integer');
  }
}

function assertGeneration(value: unknown, field = 'claimGeneration'): asserts value is number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    invalidArgument(field, 'must be an integer >= 1');
  }
}

function readClock(clock: () => number): number {
  const value = clock();
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    invalidArgument('now', 'must be a safe non-negative integer');
  }
  return value;
}

function selectByPointer(
  source: StatementSource,
  personaId: PersonaId,
  keyPointer: string,
): MemoryKeyLedgerRow | null {
  const raw = oneRow<Record<string, unknown>>(
    source.prepare(
      `SELECT ${COLUMNS} FROM memory_key_ledger
        WHERE persona_id = ? AND domain = 'subjective' AND key_pointer = ?`,
    ),
    personaId,
    keyPointer,
  );
  return raw === undefined ? null : mapRow(raw);
}

function selectById(source: StatementSource, id: string): MemoryKeyLedgerRow | null {
  const raw = oneRow<Record<string, unknown>>(
    source.prepare(`SELECT ${COLUMNS} FROM memory_key_ledger WHERE id = ?`),
    id,
  );
  return raw === undefined ? null : mapRow(raw);
}

function pointerReferencedByContent(tx: Tx, personaId: PersonaId, keyPointer: string): boolean {
  const node = oneRow<{ present?: number }>(
    tx.prepare('SELECT 1 AS present FROM memory_nodes WHERE persona_id = ? AND key_id = ? LIMIT 1'),
    personaId,
    keyPointer,
  );
  if (node !== undefined) {
    return true;
  }
  const fragment = oneRow<{ present?: number }>(
    tx.prepare(
      'SELECT 1 AS present FROM memory_fragments WHERE persona_id = ? AND key_id = ? LIMIT 1',
    ),
    personaId,
    keyPointer,
  );
  return fragment !== undefined;
}

/**
 * Strict R8 activation inside the caller's content write transaction.
 *
 * Order: read row -> non-time checks -> sample one `now` -> lease predicate ->
 * same-`now` CAS. The trace hook exists only to prove that order in tests.
 */
export function activateStagedKeyInTx(
  tx: Tx,
  input: ActivateStagedKeyInput,
  options: MemoryKeyLedgerOptions = {},
): MemoryKeyLedgerRow {
  assertPersonaId(input.personaId);
  assertKeyPointer(input.keyPointer);
  assertNonEmptyToken(input.reservationOwner, 'reservationOwner');
  if (input.ownerKind !== 'node_payload' && input.ownerKind !== 'fragment') {
    invalidArgument('ownerKind', 'must be node_payload or fragment');
  }
  assertNonEmptyToken(input.ownerId, 'ownerId');
  const clock = options.now ?? Date.now;
  const trace = options.trace;
  const info: KeyLedgerTraceInfo = {
    personaId: input.personaId,
    keyPointer: input.keyPointer,
  };

  // 1. read ledger row inside the write lock.
  const existing = selectByPointer(tx, input.personaId, input.keyPointer);
  trace?.('read', info);

  // 2. all non-time eligibility checks.
  if (existing === null) {
    throw new PersistenceError('key_reservation_not_found', 'key reservation does not exist', {
      details: { personaId: input.personaId },
    });
  }
  if (existing.state !== 'staged') {
    throw new PersistenceError(
      'key_ledger_transition_rejected',
      'key is not staged for activation',
      {
        details: { state: existing.state },
      },
    );
  }
  if (existing.reservationOwner !== input.reservationOwner) {
    throw new PersistenceError(
      'key_reservation_owner_mismatch',
      'key reservation belongs to a different owner',
    );
  }
  if (pointerReferencedByContent(tx, input.personaId, input.keyPointer)) {
    throw new PersistenceError(
      'key_ledger_content_conflict',
      'key pointer is already referenced by content rows',
    );
  }
  trace?.('non_time_checked', info);

  // 3. sample exactly one `now` after the non-time checks.
  const now = readClock(clock);
  trace?.('sampled', { ...info, now });

  // 4. lease predicate uses the sampled value (`>=` boundary allows equality).
  if (existing.reservationExpiresAt === null || existing.reservationExpiresAt < now) {
    throw new PersistenceError('key_reservation_expired', 'key reservation lease has expired', {
      details: { now },
    });
  }

  // 5. CAS with the same `now` (also enforced in the WHERE clause).
  const changes = Number(
    tx
      .prepare(
        `UPDATE memory_key_ledger
          SET state = 'active',
              owner_kind = ?,
              owner_id = ?,
              reservation_owner = NULL,
              reservation_expires_at = NULL,
              updated_at = ?
        WHERE id = ?
          AND state = 'staged'
          AND reservation_owner = ?
          AND reservation_expires_at >= ?`,
      )
      .run(input.ownerKind, input.ownerId, now, existing.id, input.reservationOwner, now).changes,
  );
  if (changes !== 1) {
    throw new PersistenceError(
      'key_ledger_transition_rejected',
      'staged activation conditional update did not match',
    );
  }
  trace?.('cas', { ...info, now });
  const updated = selectById(tx, existing.id);
  if (updated === null) {
    throw new PersistenceError('db_error', 'key ledger activation produced no row');
  }
  return updated;
}

/** Active -> pending_destroy inside the caller's content transaction. */
export function markKeyPendingDestroyInTx(
  tx: Tx,
  input: MarkPendingDestroyInput,
  options: MemoryKeyLedgerOptions = {},
): boolean {
  assertPersonaId(input.personaId);
  assertKeyPointer(input.keyPointer);
  if (
    input.ownerKind !== undefined &&
    input.ownerKind !== 'node_payload' &&
    input.ownerKind !== 'fragment'
  ) {
    invalidArgument('ownerKind', 'must be node_payload or fragment');
  }
  if (input.ownerId !== undefined) {
    assertNonEmptyToken(input.ownerId, 'ownerId');
  }
  const clock = options.now ?? Date.now;
  const existing = selectByPointer(tx, input.personaId, input.keyPointer);
  if (existing === null || existing.state !== 'active') {
    return false;
  }
  if (input.ownerKind !== undefined && existing.ownerKind !== input.ownerKind) {
    return false;
  }
  if (input.ownerId !== undefined && existing.ownerId !== input.ownerId) {
    return false;
  }
  const now = readClock(clock);
  const changes = Number(
    tx
      .prepare(
        `UPDATE memory_key_ledger
          SET state = 'pending_destroy',
              destruction_origin = 'content',
              reservation_owner = NULL,
              reservation_expires_at = NULL,
              claimed_by = NULL,
              claimed_at = NULL,
              updated_at = ?
        WHERE id = ?
          AND state = 'active'
          AND (? IS NULL OR owner_kind = ?)
          AND (? IS NULL OR owner_id = ?)`,
      )
      .run(
        now,
        existing.id,
        input.ownerKind ?? null,
        input.ownerKind ?? null,
        input.ownerId ?? null,
        input.ownerId ?? null,
      ).changes,
  );
  return changes === 1;
}

/**
 * Fail-closed content lifecycle retirement (SH-013 E7.R1-B2 / OD-6=A).
 *
 * Wraps `markKeyPendingDestroyInTx` for content write paths: the caller has
 * already proven the content row holds `keyPointer`, so `false` (row missing,
 * not `active`, owner/identity mismatch, lost CAS) is a ledger/content
 * inconsistency and must abort the surrounding content transaction, never be
 * downgraded to a warning. Only content rows provably without a key skip this
 * primitive (callers check `key_id IS NOT NULL` first).
 */
export function retireContentKeyInTx(
  tx: Tx,
  input: {
    readonly personaId: PersonaId;
    readonly keyPointer: string;
    readonly ownerKind: MemoryKeyOwnerKind;
    readonly ownerId: string;
  },
  options: MemoryKeyLedgerOptions = {},
): void {
  const retired = markKeyPendingDestroyInTx(
    tx,
    {
      personaId: input.personaId,
      keyPointer: input.keyPointer,
      ownerKind: input.ownerKind,
      ownerId: input.ownerId,
    },
    options,
  );
  if (!retired) {
    throw new PersistenceError(
      'key_ledger_transition_rejected',
      'key ledger row does not match the retiring content row (missing, not active, or owner mismatch)',
      { details: { personaId: input.personaId } },
    );
  }
}

export function createMemoryKeyLedgerRepository(
  store: Store,
  options: MemoryKeyLedgerOptions = {},
) {
  const clock = options.now ?? Date.now;
  const trace = options.trace;

  return {
    getByPointer(personaId: PersonaId, keyPointer: string): MemoryKeyLedgerRow | null {
      assertPersonaId(personaId);
      assertKeyPointer(keyPointer);
      return selectByPointer(readDatabaseOf(store), personaId, keyPointer);
    },

    isOccupied(personaId: PersonaId, keyPointer: string): boolean {
      return this.getByPointer(personaId, keyPointer) !== null;
    },

    listByState(state: MemoryKeyLedgerState, limit?: number): readonly MemoryKeyLedgerRow[] {
      if (!(MEMORY_KEY_LEDGER_STATES as readonly string[]).includes(state)) {
        invalidArgument('state', 'must be a valid ledger state');
      }
      const bounded = assertLimit(limit);
      const rows = allRows<Record<string, unknown>>(
        readDatabaseOf(store).prepare(
          `SELECT ${COLUMNS} FROM memory_key_ledger
            WHERE state = ?
            ORDER BY updated_at ASC, id ASC LIMIT ?`,
        ),
        state,
        bounded,
      );
      return rows.map(mapRow);
    },

    listByPersona(personaId: PersonaId, limit?: number): readonly MemoryKeyLedgerRow[] {
      assertPersonaId(personaId);
      const bounded = assertLimit(limit);
      const rows = allRows<Record<string, unknown>>(
        readDatabaseOf(store).prepare(
          `SELECT ${COLUMNS} FROM memory_key_ledger
            WHERE persona_id = ?
            ORDER BY key_pointer ASC, id ASC LIMIT ?`,
        ),
        personaId,
        bounded,
      );
      return rows.map(mapRow);
    },

    countByState(): Readonly<Record<MemoryKeyLedgerState, number>> {
      const counts: Record<MemoryKeyLedgerState, number> = {
        staged: 0,
        abandoned: 0,
        reclaiming: 0,
        active: 0,
        pending_destroy: 0,
        destroying: 0,
        destroyed: 0,
      };
      const rows = allRows<{ state: string; count: number }>(
        readDatabaseOf(store).prepare(
          'SELECT state, COUNT(*) AS count FROM memory_key_ledger GROUP BY state',
        ),
      );
      for (const row of rows) {
        if ((MEMORY_KEY_LEDGER_STATES as readonly string[]).includes(row.state)) {
          counts[row.state as MemoryKeyLedgerState] = Number(row.count);
        }
      }
      return counts;
    },

    stage(input: StageKeyReservationInput): MemoryKeyLedgerRow {
      assertPersonaId(input.personaId);
      assertKeyPointer(input.keyPointer);
      assertNonEmptyToken(input.reservationOwner, 'reservationOwner');
      assertLeaseMs(input.leaseMs);
      const leaseMs = input.leaseMs ?? DEFAULT_STAGED_RESERVATION_LEASE_MS;
      const id = `kl_${randomUUID()}`;
      try {
        return withWrite(store, (tx) => {
          const now = readClock(clock);
          tx.prepare(
            `INSERT INTO memory_key_ledger
               (id, persona_id, domain, key_pointer, state, destruction_origin,
                owner_kind, owner_id, reservation_owner, reservation_expires_at,
                claimed_by, claimed_at, claim_generation, attempt_count, last_error_code,
                created_at, updated_at)
             VALUES (?, ?, 'subjective', ?, 'staged', NULL,
                     NULL, NULL, ?, ?,
                     NULL, NULL, 0, 0, NULL,
                     ?, ?)`,
          ).run(
            id,
            input.personaId,
            input.keyPointer,
            input.reservationOwner,
            now + leaseMs,
            now,
            now,
          );
          const created = selectById(tx, id);
          if (created === null) {
            throw new PersistenceError('db_error', 'key ledger stage produced no row');
          }
          return created;
        });
      } catch (error) {
        if (error instanceof PersistenceError && error.code === 'unique_conflict') {
          throw new PersistenceError(
            'key_pointer_occupied',
            'key pointer is already present in the ledger',
            { details: { personaId: input.personaId } },
          );
        }
        throw error;
      }
    },

    abandon(input: AbandonKeyReservationInput): boolean {
      assertPersonaId(input.personaId);
      assertKeyPointer(input.keyPointer);
      assertNonEmptyToken(input.reservationOwner, 'reservationOwner');
      return withWrite(store, (tx) => {
        const now = readClock(clock);
        const changes = Number(
          tx
            .prepare(
              `UPDATE memory_key_ledger
                SET state = 'abandoned', updated_at = ?
              WHERE persona_id = ?
                AND domain = 'subjective'
                AND key_pointer = ?
                AND state = 'staged'
                AND reservation_owner = ?`,
            )
            .run(now, input.personaId, input.keyPointer, input.reservationOwner).changes,
        );
        return changes === 1;
      });
    },

    markPendingDestroy(input: MarkPendingDestroyInput): boolean {
      return withWrite(store, (tx) => markKeyPendingDestroyInTx(tx, input, options));
    },

    /**
     * Worker claim for content-key destruction. Picks one `pending_destroy`
     * row or one `destroying` row whose lease expired; the claim increments
     * claim_generation so any older worker immediately loses write rights.
     */
    claimDestroy(input: ClaimDestroyInput): MemoryKeyLedgerRow | null {
      assertNonEmptyToken(input.workerId, 'workerId');
      assertLeaseMs(input.leaseMs);
      const hasPersona = input.personaId !== undefined;
      const hasPointer = input.keyPointer !== undefined;
      if (hasPersona !== hasPointer) {
        invalidArgument('personaId', 'must be supplied together with keyPointer');
      }
      if (hasPersona) {
        assertPersonaId(input.personaId);
        assertKeyPointer(input.keyPointer);
      }
      const leaseMs = input.leaseMs ?? DEFAULT_KEY_CLAIM_LEASE_MS;
      const target = hasPersona
        ? { personaId: input.personaId as PersonaId, keyPointer: input.keyPointer as string }
        : null;
      return withWrite(store, (tx) => {
        // Target-filtered claims narrow the candidate set only; the state
        // eligibility, time sampling order, generation CAS and lease predicate
        // are the same as the global claim below.
        const candidates =
          target === null
            ? allRows<Record<string, unknown>>(
                tx.prepare(
                  `SELECT ${COLUMNS} FROM memory_key_ledger
                    WHERE state IN ('pending_destroy', 'destroying')
                    ORDER BY CASE state WHEN 'pending_destroy' THEN 0 ELSE 1 END,
                             updated_at ASC, id ASC
                    LIMIT 20`,
                ),
              ).map(mapRow)
            : allRows<Record<string, unknown>>(
                tx.prepare(
                  `SELECT ${COLUMNS} FROM memory_key_ledger
                    WHERE persona_id = ? AND domain = 'subjective' AND key_pointer = ?
                      AND state IN ('pending_destroy', 'destroying')
                    ORDER BY CASE state WHEN 'pending_destroy' THEN 0 ELSE 1 END,
                             updated_at ASC, id ASC
                    LIMIT 1`,
                ),
                target.personaId,
                target.keyPointer,
              ).map(mapRow);
        if (candidates.length === 0) {
          return null;
        }
        const now = readClock(clock);
        for (const candidate of candidates) {
          if (
            candidate.state === 'destroying' &&
            (candidate.claimedAt === null || candidate.claimedAt >= now - leaseMs)
          ) {
            continue;
          }
          const where =
            candidate.state === 'pending_destroy'
              ? `id = ? AND state = 'pending_destroy' AND claim_generation = ?`
              : `id = ? AND state = 'destroying' AND claim_generation = ? AND claimed_at < ?`;
          const params: SQLInputValue[] =
            candidate.state === 'pending_destroy'
              ? [now, now, candidate.id, candidate.claimGeneration]
              : [now, now, candidate.id, candidate.claimGeneration, now - leaseMs];
          const changes = Number(
            tx
              .prepare(
                `UPDATE memory_key_ledger
                  SET state = 'destroying',
                      claimed_by = ?,
                      claimed_at = ?,
                      claim_generation = claim_generation + 1,
                      updated_at = ?
                WHERE ${where}`,
              )
              .run(input.workerId, ...params).changes,
          );
          if (changes === 1) {
            return selectById(tx, candidate.id);
          }
        }
        return null;
      });
    },

    /** Worker claim for an orphan reclaiming lease that expired or was left behind. */
    claimReclaiming(input: ClaimKeyWorkInput): MemoryKeyLedgerRow | null {
      assertNonEmptyToken(input.workerId, 'workerId');
      assertLeaseMs(input.leaseMs);
      const leaseMs = input.leaseMs ?? DEFAULT_KEY_CLAIM_LEASE_MS;
      return withWrite(store, (tx) => {
        const candidates = allRows<Record<string, unknown>>(
          tx.prepare(
            `SELECT ${COLUMNS} FROM memory_key_ledger
              WHERE state = 'reclaiming'
              ORDER BY updated_at ASC, id ASC
              LIMIT 20`,
          ),
        ).map(mapRow);
        if (candidates.length === 0) {
          return null;
        }
        // The now sample happens after the write lock and the ledger read.
        const now = readClock(clock);
        for (const candidate of candidates) {
          if (candidate.claimedAt === null || candidate.claimedAt >= now - leaseMs) {
            continue;
          }
          const changes = Number(
            tx
              .prepare(
                `UPDATE memory_key_ledger
                  SET claimed_by = ?,
                      claimed_at = ?,
                      claim_generation = claim_generation + 1,
                      updated_at = ?
                WHERE id = ?
                  AND state = 'reclaiming'
                  AND claim_generation = ?
                  AND claimed_at < ?`,
              )
              .run(input.workerId, now, now, candidate.id, candidate.claimGeneration, now - leaseMs)
              .changes,
          );
          if (changes === 1) {
            return selectById(tx, candidate.id);
          }
        }
        return null;
      });
    },

    /**
     * Strict R8 orphan reclaim acquisition: staged (after lease expiry and
     * durable content-reference check) or abandoned -> reclaiming. Mutually
     * exclusive with staged activation because both CAS the same row under the
     * SQLite write lock.
     */
    acquireOrphanReclaim(input: AcquireOrphanReclaimInput): MemoryKeyLedgerRow | null {
      assertPersonaId(input.personaId);
      assertKeyPointer(input.keyPointer);
      assertNonEmptyToken(input.workerId, 'workerId');
      assertLeaseMs(input.leaseMs);
      const info: KeyLedgerTraceInfo = {
        personaId: input.personaId,
        keyPointer: input.keyPointer,
      };
      return withWrite(store, (tx) => {
        // 1. read the row under the write lock.
        const existing = selectByPointer(tx, input.personaId, input.keyPointer);
        trace?.('read', info);
        // 2. non-time eligibility checks.
        if (existing === null) {
          return null;
        }
        if (existing.state !== 'staged' && existing.state !== 'abandoned') {
          return null;
        }
        // Durable fact check: content rows must not reference this pointer.
        if (pointerReferencedByContent(tx, input.personaId, input.keyPointer)) {
          return null;
        }
        trace?.('non_time_checked', info);
        // 3. sample one now.
        const now = readClock(clock);
        trace?.('sampled', { ...info, now });
        // 4. lease predicate for staged only; abandoned needs no wait.
        if (existing.state === 'staged') {
          if (existing.reservationExpiresAt === null || existing.reservationExpiresAt >= now) {
            return null;
          }
        }
        // 5. same-now CAS.
        const where =
          existing.state === 'staged'
            ? `id = ? AND state = 'staged' AND claim_generation = ? AND reservation_expires_at < ?`
            : `id = ? AND state = 'abandoned' AND claim_generation = ?`;
        const params: SQLInputValue[] =
          existing.state === 'staged'
            ? [existing.id, existing.claimGeneration, now]
            : [existing.id, existing.claimGeneration];
        const changes = Number(
          tx
            .prepare(
              `UPDATE memory_key_ledger
                SET state = 'reclaiming',
                    destruction_origin = 'orphan',
                    claimed_by = ?,
                    claimed_at = ?,
                    claim_generation = claim_generation + 1,
                    reservation_expires_at = NULL,
                    updated_at = ?
              WHERE ${where}`,
            )
            .run(input.workerId, now, now, ...params).changes,
        );
        if (changes !== 1) {
          return null;
        }
        trace?.('cas', { ...info, now });
        return selectById(tx, existing.id);
      });
    },

    completeReclaiming(input: FencedKeyWriteInput): boolean {
      assertPersonaId(input.personaId);
      assertKeyPointer(input.keyPointer);
      assertGeneration(input.claimGeneration);
      assertNonEmptyToken(input.workerId, 'workerId');
      return withWrite(store, (tx) => {
        const now = readClock(clock);
        const changes = Number(
          tx
            .prepare(
              `UPDATE memory_key_ledger
                SET state = 'destroyed',
                    claimed_by = NULL,
                    claimed_at = NULL,
                    updated_at = ?
              WHERE persona_id = ?
                AND domain = 'subjective'
                AND key_pointer = ?
                AND state = 'reclaiming'
                AND destruction_origin = 'orphan'
                AND claim_generation = ?
                AND claimed_by = ?`,
            )
            .run(now, input.personaId, input.keyPointer, input.claimGeneration, input.workerId)
            .changes,
        );
        return changes === 1;
      });
    },

    failReclaiming(input: FailKeyWorkInput): boolean {
      assertPersonaId(input.personaId);
      assertKeyPointer(input.keyPointer);
      assertGeneration(input.claimGeneration);
      assertNonEmptyToken(input.workerId, 'workerId');
      assertErrorCode(input.errorCode);
      return withWrite(store, (tx) => {
        const now = readClock(clock);
        const changes = Number(
          tx
            .prepare(
              `UPDATE memory_key_ledger
                SET attempt_count = attempt_count + 1,
                    last_error_code = ?,
                    updated_at = ?
              WHERE persona_id = ?
                AND domain = 'subjective'
                AND key_pointer = ?
                AND state = 'reclaiming'
                AND destruction_origin = 'orphan'
                AND claim_generation = ?
                AND claimed_by = ?`,
            )
            .run(
              input.errorCode,
              now,
              input.personaId,
              input.keyPointer,
              input.claimGeneration,
              input.workerId,
            ).changes,
        );
        return changes === 1;
      });
    },

    completeDestroying(input: FencedKeyWriteInput): boolean {
      assertPersonaId(input.personaId);
      assertKeyPointer(input.keyPointer);
      assertGeneration(input.claimGeneration);
      assertNonEmptyToken(input.workerId, 'workerId');
      return withWrite(store, (tx) => {
        const now = readClock(clock);
        const changes = Number(
          tx
            .prepare(
              `UPDATE memory_key_ledger
                SET state = 'destroyed',
                    claimed_by = NULL,
                    claimed_at = NULL,
                    updated_at = ?
              WHERE persona_id = ?
                AND domain = 'subjective'
                AND key_pointer = ?
                AND state = 'destroying'
                AND destruction_origin = 'content'
                AND claim_generation = ?
                AND claimed_by = ?`,
            )
            .run(now, input.personaId, input.keyPointer, input.claimGeneration, input.workerId)
            .changes,
        );
        return changes === 1;
      });
    },

    failDestroying(input: FailKeyWorkInput): boolean {
      assertPersonaId(input.personaId);
      assertKeyPointer(input.keyPointer);
      assertGeneration(input.claimGeneration);
      assertNonEmptyToken(input.workerId, 'workerId');
      assertErrorCode(input.errorCode);
      return withWrite(store, (tx) => {
        const now = readClock(clock);
        const changes = Number(
          tx
            .prepare(
              `UPDATE memory_key_ledger
                SET state = 'pending_destroy',
                    claimed_by = NULL,
                    claimed_at = NULL,
                    attempt_count = attempt_count + 1,
                    last_error_code = ?,
                    updated_at = ?
              WHERE persona_id = ?
                AND domain = 'subjective'
                AND key_pointer = ?
                AND state = 'destroying'
                AND destruction_origin = 'content'
                AND claim_generation = ?
                AND claimed_by = ?`,
            )
            .run(
              input.errorCode,
              now,
              input.personaId,
              input.keyPointer,
              input.claimGeneration,
              input.workerId,
            ).changes,
        );
        return changes === 1;
      });
    },
  };
}

export type MemoryKeyLedgerRepository = ReturnType<typeof createMemoryKeyLedgerRepository>;

// Exposed for tests and internal callers that need to assert the no-delete rule.
export const MEMORY_KEY_LEDGER_DELETE_ENTRY = null;
