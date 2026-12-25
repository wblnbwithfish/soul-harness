/**
 * Service-boundary validators (SH-013 E3 D6, plan §6).
 *
 * Internal only. Every rejection throws a content-free MemoryGraphError with a
 * stable code; input values never appear in messages or details.
 */

import {
  MEMORY_GROUP_ID_PATTERN,
  isMemoryEdgeId,
  isMemoryFragmentId,
  isMemoryKind,
  isMemoryLifecycle,
  isMemoryNodeId,
  isMemoryRelation,
  isPersonaId,
  isSourceImpression,
  isSubjectiveTime,
} from '@soul-harness/contracts';
import type {
  MemoryEdgeId,
  MemoryFragmentId,
  MemoryNodeId,
  PersonaId,
} from '@soul-harness/contracts';
import { isKeyPointerFor } from '@soul-harness/persistence';
import { isPersistenceError } from '@soul-harness/persistence';

import { MemoryGraphError } from '../errors.js';

const MEMORY_GROUP_RE = new RegExp(MEMORY_GROUP_ID_PATTERN, 'u');

export function invalidArgument(field: string): never {
  throw new MemoryGraphError('memory_invalid_argument', { details: { field } });
}

export function assertPersonaId(value: unknown, field = 'personaId'): asserts value is PersonaId {
  if (!isPersonaId(value)) {
    invalidArgument(field);
  }
}

export function assertMemoryNodeId(value: unknown, field = 'id'): asserts value is MemoryNodeId {
  if (!isMemoryNodeId(value)) {
    invalidArgument(field);
  }
}

export function assertMemoryEdgeId(value: unknown, field = 'id'): asserts value is MemoryEdgeId {
  if (!isMemoryEdgeId(value)) {
    invalidArgument(field);
  }
}

export function assertMemoryFragmentId(
  value: unknown,
  field = 'id',
): asserts value is MemoryFragmentId {
  if (!isMemoryFragmentId(value)) {
    invalidArgument(field);
  }
}

export function assertUnitInterval(value: unknown, field: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    invalidArgument(field);
  }
}

export function assertNonNegativeNumber(value: unknown, field: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    invalidArgument(field);
  }
}

export function assertNonNegativeInt(value: unknown, field: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    invalidArgument(field);
  }
}

export function assertPositiveInt(value: unknown, field: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    invalidArgument(field);
  }
}

export function assertBoolean(value: unknown, field: string): asserts value is boolean {
  if (typeof value !== 'boolean') {
    invalidArgument(field);
  }
}

export function assertMemoryKindValue(value: unknown, field: string): void {
  if (!isMemoryKind(value)) {
    invalidArgument(field);
  }
}

export function assertMemoryRelationValue(value: unknown, field: string): void {
  if (!isMemoryRelation(value)) {
    invalidArgument(field);
  }
}

export function assertMemoryLifecycleValue(value: unknown, field: string): void {
  if (!isMemoryLifecycle(value)) {
    invalidArgument(field);
  }
}

export function assertSourceImpressionValue(value: unknown, field: string): void {
  if (!isSourceImpression(value)) {
    invalidArgument(field);
  }
}

export function assertSubjectiveTimeValue(value: unknown, field: string): void {
  if (!isSubjectiveTime(value)) {
    invalidArgument(field);
  }
}

/** Opaque group token: null/undefined stay null; else MEMORY_GROUP_ID_PATTERN. */
export function validateGroupToken(value: unknown, field: string): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'string' || !MEMORY_GROUP_RE.test(value)) {
    throw new MemoryGraphError('memory_invalid_group_token', { details: { field } });
  }
  return value;
}

export function assertCausalRootFormat(value: unknown): asserts value is MemoryNodeId {
  if (!isMemoryNodeId(value)) {
    throw new MemoryGraphError('memory_invalid_causal_root', {
      details: { field: 'causalRootId' },
    });
  }
}

export function assertSubjectiveKeyPointer(value: unknown, field = 'keyPointer'): string {
  if (!isKeyPointerFor('subjective', value)) {
    throw new MemoryGraphError('memory_key_pointer_invalid', { details: { field } });
  }
  return value;
}

export function assertPlainObject(
  value: unknown,
  field: string,
): asserts value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    invalidArgument(field);
  }
}

/**
 * Maps persistence/SQLite failures to a fixed structured error without echoing
 * raw messages or values. Existing MemoryGraphErrors pass through untouched.
 */
const ARGUMENT_PERSISTENCE_CODES: ReadonlySet<string> = new Set([
  'invalid_identifier',
  'invalid_argument',
  'invalid_field_name',
  'invalid_column_value',
  'invalid_json_column',
  'unique_conflict',
  'foreign_key_violation',
  'check_violation',
  'not_null_violation',
]);

/**
 * B2 (OD-6=A): key-ledger lifecycle inconsistency is a scope mismatch between
 * the content row and the ledger, not a generic storage failure. Missing row,
 * wrong owner, wrong persona/domain, non-`active` state, or a lost conditional
 * transition must abort the content operation (fail-closed) and surface as the
 * existing closed code `memory_key_scope_mismatch` — never be ignored.
 */
const KEY_LEDGER_PERSISTENCE_CODES: ReadonlySet<string> = new Set([
  'key_pointer_occupied',
  'key_reservation_required',
  'key_reservation_not_found',
  'key_reservation_owner_mismatch',
  'key_reservation_expired',
  'key_ledger_transition_rejected',
  'key_ledger_content_conflict',
  'key_not_registered',
]);

export function translatePersistenceFailure<T>(operation: () => T): T {
  try {
    return operation();
  } catch (error) {
    if (error instanceof MemoryGraphError) {
      throw error;
    }
    if (isPersistenceError(error)) {
      if (ARGUMENT_PERSISTENCE_CODES.has(error.code)) {
        throw new MemoryGraphError('memory_invalid_argument');
      }
      if (KEY_LEDGER_PERSISTENCE_CODES.has(error.code)) {
        throw new MemoryGraphError('memory_key_scope_mismatch');
      }
      throw new MemoryGraphError('memory_storage_failed');
    }
    // Raw driver failures: constraint violations are argument errors; anything
    // else (I/O, lock, corruption) is a storage failure. The raw message is
    // never copied into the structured error.
    const message = error instanceof Error ? error.message : '';
    if (/constraint failed/iu.test(message)) {
      throw new MemoryGraphError('memory_invalid_argument');
    }
    throw new MemoryGraphError('memory_storage_failed');
  }
}
