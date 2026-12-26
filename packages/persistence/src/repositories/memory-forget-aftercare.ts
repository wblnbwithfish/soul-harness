/**
 * memory_forget_aftercare repository (SH-013 E7.R1-B1).
 *
 * Every write entry carries claim_generation + claimed_by fencing. `now` is
 * sampled inside the write transaction (after BEGIN IMMEDIATE). The unified
 * claim predicate is shared by the runtime worker and startup reconciliation:
 *
 *   (claimed_by IS NULL OR claimed_at < now - lease_duration)
 *   AND (next_attempt_at IS NULL OR next_attempt_at <= now)
 *
 * The last step never updates steps_pending to an empty set: completing it
 * issues a direct fenced DELETE in the same transaction.
 */

import type { PersonaId } from '@soul-harness/contracts';

import { allRows, oneRow, type StatementSource } from '../db/rows.js';
import { readDatabaseOf } from '../db/read.js';
import type { Store } from '../db/store.js';
import { PersistenceError } from '../errors.js';
import { camelizeRow } from '../mapping.js';
import { withWrite, type Tx } from '../tx/coordinator.js';
import { assertLimit } from './shared.js';
import { assertPersonaId, assertSafePositiveInt, invalidArgument } from './p3-shared.js';

export const AFTERCARE_DEFAULT_LEASE_MS = 60_000;
export const AFTERCARE_BACKOFF_BASE_MS = 30_000;
export const AFTERCARE_BACKOFF_MAX_MS = 300_000;

export const AFTERCARE_STEP_ORDER = ['derived', 'checkpoint'] as const;
export type AftercareStep = (typeof AFTERCARE_STEP_ORDER)[number];
export type AftercareStepsPending = 'derived' | 'checkpoint' | 'derived,checkpoint';

const STEPS_PENDING_VALUES: readonly AftercareStepsPending[] = [
  'derived',
  'checkpoint',
  'derived,checkpoint',
];

export interface AftercareRow {
  readonly personaId: PersonaId;
  readonly eraseEpoch: number;
  readonly stepsPending: AftercareStepsPending;
  readonly claimedBy: string | null;
  readonly claimedAt: number | null;
  readonly claimGeneration: number;
  readonly attempts: number;
  readonly nextAttemptAt: number | null;
  readonly lastErrorCode: string | null;
  readonly lastFailedAt: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface AftercareOptions {
  readonly now?: () => number;
}

export interface EnqueueAftercareInput {
  readonly personaId: PersonaId;
  readonly eraseEpoch: number;
  readonly stepsPending?: AftercareStepsPending;
}

export interface ClaimAftercareInput {
  readonly workerId: string;
  readonly leaseMs?: number;
}

/** Exact claim for one already-enqueued `(personaId, eraseEpoch)` task. */
export interface ClaimAftercareExactInput extends ClaimAftercareInput {
  readonly personaId: PersonaId;
  readonly eraseEpoch: number;
}

export interface RenewAftercareInput {
  readonly personaId: PersonaId;
  readonly eraseEpoch: number;
  readonly claimGeneration: number;
  readonly workerId: string;
}

export interface ClearAftercareStepInput extends RenewAftercareInput {
  readonly remainingSteps: AftercareStepsPending;
}

export interface FailAftercareInput extends RenewAftercareInput {
  readonly errorCode: string;
  readonly backoffBaseMs?: number;
  readonly backoffMaxMs?: number;
}

const COLUMNS = [
  'persona_id',
  'erase_epoch',
  'steps_pending',
  'claimed_by',
  'claimed_at',
  'claim_generation',
  'attempts',
  'next_attempt_at',
  'last_error_code',
  'last_failed_at',
  'created_at',
  'updated_at',
].join(', ');

function mapRow(raw: Readonly<Record<string, unknown>>): AftercareRow {
  const row = camelizeRow<Record<string, unknown>>(raw);
  return {
    personaId: row['personaId'] as PersonaId,
    eraseEpoch: Number(row['eraseEpoch']),
    stepsPending: row['stepsPending'] as AftercareStepsPending,
    claimedBy: (row['claimedBy'] as string | null) ?? null,
    claimedAt:
      row['claimedAt'] === null || row['claimedAt'] === undefined ? null : Number(row['claimedAt']),
    claimGeneration: Number(row['claimGeneration']),
    attempts: Number(row['attempts']),
    nextAttemptAt:
      row['nextAttemptAt'] === null || row['nextAttemptAt'] === undefined
        ? null
        : Number(row['nextAttemptAt']),
    lastErrorCode: (row['lastErrorCode'] as string | null) ?? null,
    lastFailedAt:
      row['lastFailedAt'] === null || row['lastFailedAt'] === undefined
        ? null
        : Number(row['lastFailedAt']),
    createdAt: Number(row['createdAt']),
    updatedAt: Number(row['updatedAt']),
  };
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

function assertPositiveLease(value: unknown, field = 'leaseMs'): asserts value is number {
  if (value === undefined) {
    return;
  }
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    invalidArgument(field, 'must be a positive safe integer');
  }
}

function assertBackoff(value: unknown, field: string, fallback: number): number {
  if (value === undefined) {
    return fallback;
  }
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    invalidArgument(field, 'must be a positive safe integer');
  }
  return value;
}

function assertSteps(
  value: unknown,
  field = 'stepsPending',
): asserts value is AftercareStepsPending {
  if (!(STEPS_PENDING_VALUES as readonly string[]).includes(value as string)) {
    invalidArgument(field, 'must be derived, checkpoint, or derived,checkpoint');
  }
}

function assertGeneration(value: unknown): asserts value is number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    invalidArgument('claimGeneration', 'must be an integer >= 1');
  }
}

function readClock(clock: () => number): number {
  const value = clock();
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    invalidArgument('now', 'must be a safe non-negative integer');
  }
  return value;
}

function selectAftercare(
  source: StatementSource,
  personaId: PersonaId,
  eraseEpoch: number,
): AftercareRow | null {
  const raw = oneRow<Record<string, unknown>>(
    source.prepare(
      `SELECT ${COLUMNS} FROM memory_forget_aftercare
        WHERE persona_id = ? AND erase_epoch = ?`,
    ),
    personaId,
    eraseEpoch,
  );
  return raw === undefined ? null : mapRow(raw);
}

export function aftercareBackoffMs(
  attempts: number,
  baseBackoffMs: number = AFTERCARE_BACKOFF_BASE_MS,
  maxBackoffMs: number = AFTERCARE_BACKOFF_MAX_MS,
): number {
  if (!Number.isSafeInteger(attempts) || attempts < 1) {
    invalidArgument('attempts', 'must be an integer >= 1');
  }
  const exponent = Math.min(Math.max(attempts - 1, 0), 30);
  const raw = baseBackoffMs * 2 ** exponent;
  return Math.min(Number.isSafeInteger(raw) ? raw : maxBackoffMs, maxBackoffMs);
}

/** Inserts an aftercare task inside the caller's forgetting transaction. */
export function enqueueAftercareInTx(
  tx: Tx,
  input: EnqueueAftercareInput,
  options: AftercareOptions = {},
): AftercareRow {
  assertPersonaId(input.personaId);
  assertSafePositiveInt(input.eraseEpoch, 'eraseEpoch');
  const steps = input.stepsPending ?? 'derived,checkpoint';
  assertSteps(steps);
  const clock = options.now ?? Date.now;
  const now = readClock(clock);
  tx.prepare(
    `INSERT INTO memory_forget_aftercare
       (persona_id, erase_epoch, steps_pending, claimed_by, claimed_at,
        claim_generation, attempts, next_attempt_at, last_error_code, last_failed_at,
        created_at, updated_at)
     VALUES (?, ?, ?, NULL, NULL, 0, 0, NULL, NULL, NULL, ?, ?)`,
  ).run(input.personaId, input.eraseEpoch, steps, now, now);
  const created = selectAftercare(tx, input.personaId, input.eraseEpoch);
  if (created === null) {
    throw new PersistenceError('db_error', 'aftercare enqueue produced no row');
  }
  return created;
}

export function createMemoryForgetAftercareRepository(
  store: Store,
  options: AftercareOptions = {},
) {
  const clock = options.now ?? Date.now;

  /**
   * Shared claim CAS for both the global queue scan and the exact target
   * claim. Callers must have already sampled `now` under the write lock and
   * verified the unified predicate:
   *   (claimed_by IS NULL OR claimed_at < now - leaseMs)
   *   AND (next_attempt_at IS NULL OR next_attempt_at <= now)
   */
  function tryClaim(
    tx: Tx,
    candidate: AftercareRow,
    workerId: string,
    now: number,
    leaseCutoff: number,
  ): boolean {
    const changes = Number(
      tx
        .prepare(
          `UPDATE memory_forget_aftercare
            SET claimed_by = ?,
                claimed_at = ?,
                claim_generation = claim_generation + 1,
                next_attempt_at = NULL,
                updated_at = ?
          WHERE persona_id = ?
            AND erase_epoch = ?
            AND claim_generation = ?
            AND (claimed_by IS NULL OR claimed_at < ?)
            AND (next_attempt_at IS NULL OR next_attempt_at <= ?)`,
        )
        .run(
          workerId,
          now,
          now,
          candidate.personaId,
          candidate.eraseEpoch,
          candidate.claimGeneration,
          leaseCutoff,
          now,
        ).changes,
    );
    return changes === 1;
  }

  return {
    get(personaId: PersonaId, eraseEpoch: number): AftercareRow | null {
      assertPersonaId(personaId);
      assertSafePositiveInt(eraseEpoch, 'eraseEpoch');
      return selectAftercare(readDatabaseOf(store), personaId, eraseEpoch);
    },

    listAll(limit?: number): readonly AftercareRow[] {
      const bounded = assertLimit(limit);
      const rows = allRows<Record<string, unknown>>(
        readDatabaseOf(store).prepare(
          `SELECT ${COLUMNS} FROM memory_forget_aftercare
            ORDER BY persona_id ASC, erase_epoch ASC LIMIT ?`,
        ),
        bounded,
      );
      return rows.map(mapRow);
    },

    enqueue(input: EnqueueAftercareInput): AftercareRow {
      assertPersonaId(input.personaId);
      assertSafePositiveInt(input.eraseEpoch, 'eraseEpoch');
      const steps = input.stepsPending ?? 'derived,checkpoint';
      assertSteps(steps);
      return withWrite(store, (tx) =>
        enqueueAftercareInTx(tx, { ...input, stepsPending: steps }, options),
      );
    },

    /**
     * Unified claim predicate shared by runtime processing and startup
     * reconciliation. `now` is sampled after the write lock is acquired.
     */
    claimNext(input: ClaimAftercareInput): AftercareRow | null {
      assertNonEmptyToken(input.workerId, 'workerId');
      assertPositiveLease(input.leaseMs);
      const leaseMs = input.leaseMs ?? AFTERCARE_DEFAULT_LEASE_MS;
      return withWrite(store, (tx) => {
        const now = readClock(clock);
        const leaseCutoff = now - leaseMs;
        const candidates = allRows<Record<string, unknown>>(
          tx.prepare(
            `SELECT ${COLUMNS} FROM memory_forget_aftercare
              WHERE (claimed_by IS NULL OR claimed_at < ?)
                AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
              ORDER BY persona_id ASC, erase_epoch ASC
              LIMIT 20`,
          ),
          leaseCutoff,
          now,
        ).map(mapRow);
        for (const candidate of candidates) {
          if (!tryClaim(tx, candidate, input.workerId, now, leaseCutoff)) {
            continue;
          }
          return selectAftercare(tx, candidate.personaId, candidate.eraseEpoch);
        }
        return null;
      });
    },

    /**
     * Exact claim of one known `(personaId, eraseEpoch)` task. It shares the
     * same eligibility predicate, lock-held `now` sampling, lease/backoff
     * checks and generation CAS as `claimNext`; it only narrows the selection
     * to the target row.
     */
    claimExact(input: ClaimAftercareExactInput): AftercareRow | null {
      assertNonEmptyToken(input.workerId, 'workerId');
      assertPositiveLease(input.leaseMs);
      assertPersonaId(input.personaId);
      assertSafePositiveInt(input.eraseEpoch, 'eraseEpoch');
      const leaseMs = input.leaseMs ?? AFTERCARE_DEFAULT_LEASE_MS;
      return withWrite(store, (tx) => {
        const now = readClock(clock);
        const leaseCutoff = now - leaseMs;
        const candidate = selectAftercare(tx, input.personaId, input.eraseEpoch);
        if (candidate === null) {
          return null;
        }
        const claimable =
          (candidate.claimedBy === null ||
            (candidate.claimedAt !== null && candidate.claimedAt < leaseCutoff)) &&
          (candidate.nextAttemptAt === null || candidate.nextAttemptAt <= now);
        if (!claimable) {
          return null;
        }
        if (!tryClaim(tx, candidate, input.workerId, now, leaseCutoff)) {
          return null;
        }
        return selectAftercare(tx, input.personaId, input.eraseEpoch);
      });
    },

    renew(input: RenewAftercareInput): boolean {
      assertPersonaId(input.personaId);
      assertSafePositiveInt(input.eraseEpoch, 'eraseEpoch');
      assertGeneration(input.claimGeneration);
      assertNonEmptyToken(input.workerId, 'workerId');
      return withWrite(store, (tx) => {
        const now = readClock(clock);
        const changes = Number(
          tx
            .prepare(
              `UPDATE memory_forget_aftercare
                SET claimed_at = ?, updated_at = ?
              WHERE persona_id = ?
                AND erase_epoch = ?
                AND claim_generation = ?
                AND claimed_by = ?`,
            )
            .run(now, now, input.personaId, input.eraseEpoch, input.claimGeneration, input.workerId)
            .changes,
        );
        return changes === 1;
      });
    },

    clearStep(input: ClearAftercareStepInput): boolean {
      assertPersonaId(input.personaId);
      assertSafePositiveInt(input.eraseEpoch, 'eraseEpoch');
      assertGeneration(input.claimGeneration);
      assertNonEmptyToken(input.workerId, 'workerId');
      assertSteps(input.remainingSteps, 'remainingSteps');
      return withWrite(store, (tx) => {
        const now = readClock(clock);
        const changes = Number(
          tx
            .prepare(
              `UPDATE memory_forget_aftercare
                SET steps_pending = ?, updated_at = ?
              WHERE persona_id = ?
                AND erase_epoch = ?
                AND claim_generation = ?
                AND claimed_by = ?`,
            )
            .run(
              input.remainingSteps,
              now,
              input.personaId,
              input.eraseEpoch,
              input.claimGeneration,
              input.workerId,
            ).changes,
        );
        return changes === 1;
      });
    },

    /** Last step: direct fenced DELETE, never an empty-steps UPDATE. */
    complete(input: RenewAftercareInput): boolean {
      assertPersonaId(input.personaId);
      assertSafePositiveInt(input.eraseEpoch, 'eraseEpoch');
      assertGeneration(input.claimGeneration);
      assertNonEmptyToken(input.workerId, 'workerId');
      return withWrite(store, (tx) => {
        const changes = Number(
          tx
            .prepare(
              `DELETE FROM memory_forget_aftercare
              WHERE persona_id = ?
                AND erase_epoch = ?
                AND claim_generation = ?
                AND claimed_by = ?
                AND steps_pending IN ('derived', 'checkpoint')`,
            )
            .run(input.personaId, input.eraseEpoch, input.claimGeneration, input.workerId).changes,
        );
        return changes === 1;
      });
    },

    fail(input: FailAftercareInput): boolean {
      assertPersonaId(input.personaId);
      assertSafePositiveInt(input.eraseEpoch, 'eraseEpoch');
      assertGeneration(input.claimGeneration);
      assertNonEmptyToken(input.workerId, 'workerId');
      assertErrorCode(input.errorCode);
      const base = assertBackoff(input.backoffBaseMs, 'backoffBaseMs', AFTERCARE_BACKOFF_BASE_MS);
      const max = assertBackoff(input.backoffMaxMs, 'backoffMaxMs', AFTERCARE_BACKOFF_MAX_MS);
      return withWrite(store, (tx) => {
        const existing = selectAftercare(tx, input.personaId, input.eraseEpoch);
        if (
          existing === null ||
          existing.claimedBy !== input.workerId ||
          existing.claimGeneration !== input.claimGeneration
        ) {
          return false;
        }
        const now = readClock(clock);
        const nextAttempts = existing.attempts + 1;
        const nextAttemptAt = now + aftercareBackoffMs(nextAttempts, base, max);
        const changes = Number(
          tx
            .prepare(
              `UPDATE memory_forget_aftercare
                SET claimed_by = NULL,
                    claimed_at = NULL,
                    attempts = attempts + 1,
                    last_error_code = ?,
                    last_failed_at = ?,
                    next_attempt_at = ?,
                    updated_at = ?
              WHERE persona_id = ?
                AND erase_epoch = ?
                AND claim_generation = ?
                AND claimed_by = ?`,
            )
            .run(
              input.errorCode,
              now,
              nextAttemptAt,
              now,
              input.personaId,
              input.eraseEpoch,
              input.claimGeneration,
              input.workerId,
            ).changes,
        );
        return changes === 1;
      });
    },
  };
}

export type MemoryForgetAftercareRepository = ReturnType<
  typeof createMemoryForgetAftercareRepository
>;
