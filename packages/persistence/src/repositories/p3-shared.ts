/**
 * Shared validation helpers for the P3 storage repositories (SH-013 E2).
 *
 * Internal only: not re-exported from the package entry point. Every helper
 * rejects before a transaction opens and never includes values in messages.
 */

import {
  MEMORY_GROUP_ID_PATTERN,
  isEventId,
  isFactualRecordId,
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
  EventId,
  FactualRecordId,
  MemoryEdgeId,
  MemoryFragmentId,
  MemoryKind,
  MemoryLifecycle,
  MemoryNodeId,
  MemoryRelation,
  PersonaId,
  SourceImpression,
  SubjectiveTime,
} from '@soul-harness/contracts';

import { PersistenceError } from '../errors.js';

const MEMORY_GROUP_RE = new RegExp(MEMORY_GROUP_ID_PATTERN, 'u');

export function invalidArgument(field: string, rule: string): never {
  throw new PersistenceError('invalid_argument', `${field} ${rule}`, { details: { field } });
}

export function invalidIdentifier(field: string, rule: string): never {
  throw new PersistenceError('invalid_identifier', `${field} ${rule}`, { details: { field } });
}

export function assertPersonaId(value: unknown, field = 'personaId'): asserts value is PersonaId {
  if (!isPersonaId(value)) {
    invalidIdentifier(field, 'must be a valid PersonaId');
  }
}

export function assertMemoryNodeId(value: unknown, field = 'id'): asserts value is MemoryNodeId {
  if (!isMemoryNodeId(value)) {
    invalidIdentifier(field, 'must be a valid MemoryNodeId');
  }
}

export function assertMemoryEdgeId(value: unknown, field = 'id'): asserts value is MemoryEdgeId {
  if (!isMemoryEdgeId(value)) {
    invalidIdentifier(field, 'must be a valid MemoryEdgeId');
  }
}

export function assertMemoryFragmentId(
  value: unknown,
  field = 'id',
): asserts value is MemoryFragmentId {
  if (!isMemoryFragmentId(value)) {
    invalidIdentifier(field, 'must be a valid MemoryFragmentId');
  }
}

export function assertFactualRecordId(
  value: unknown,
  field = 'id',
): asserts value is FactualRecordId {
  if (!isFactualRecordId(value)) {
    invalidIdentifier(field, 'must be a valid FactualRecordId');
  }
}

export function assertEventId(value: unknown, field = 'sourceEventId'): asserts value is EventId {
  if (!isEventId(value)) {
    invalidIdentifier(field, 'must be a valid EventId');
  }
}

export function assertSafeNonNegativeInt(value: unknown, field: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    invalidArgument(field, 'must be a non-negative safe integer');
  }
}

export function assertSafePositiveInt(value: unknown, field: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    invalidArgument(field, 'must be an integer >= 1');
  }
}

export function assertFiniteNumber(value: unknown, field: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    invalidArgument(field, 'must be a finite number');
  }
}

export function assertUnitInterval(value: unknown, field: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    invalidArgument(field, 'must be a finite number between 0 and 1');
  }
}

export function assertNonNegativeNumber(value: unknown, field: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    invalidArgument(field, 'must be a non-negative finite number');
  }
}

export function assertUint8Array(value: unknown, field: string): asserts value is Uint8Array {
  if (!(value instanceof Uint8Array)) {
    invalidArgument(field, 'must be a Uint8Array');
  }
}

export function assertNullableBytes(
  value: unknown,
  field: string,
): asserts value is Uint8Array | null {
  if (value !== null) {
    assertUint8Array(value, field);
  }
}

export function assertMemoryLifecycle(
  value: unknown,
  field: string,
): asserts value is MemoryLifecycle {
  if (!isMemoryLifecycle(value)) {
    invalidArgument(field, 'must be a memory lifecycle');
  }
}

export function assertSourceImpression(
  value: unknown,
  field: string,
): asserts value is SourceImpression {
  if (!isSourceImpression(value)) {
    invalidArgument(field, 'must be a source impression');
  }
}

export function assertSubjectiveTime(
  value: unknown,
  field: string,
): asserts value is SubjectiveTime {
  if (!isSubjectiveTime(value)) {
    invalidArgument(field, 'must be a subjective time');
  }
}

export function assertMemoryKind(value: unknown, field: string): asserts value is MemoryKind {
  if (!isMemoryKind(value)) {
    invalidArgument(field, 'must be a memory kind identifier');
  }
}

export function assertMemoryRelation(
  value: unknown,
  field: string,
): asserts value is MemoryRelation {
  if (!isMemoryRelation(value)) {
    invalidArgument(field, 'must be a memory relation identifier');
  }
}

export function assertMemoryGroup(value: unknown, field: string): asserts value is string {
  if (typeof value !== 'string' || !MEMORY_GROUP_RE.test(value)) {
    invalidArgument(field, 'must be an opaque group identifier');
  }
}

export function assertNonEmptyKeyId(value: unknown, field: string): asserts value is string {
  if (typeof value !== 'string' || value.length === 0) {
    invalidArgument(field, 'must be a non-empty key pointer');
  }
}
