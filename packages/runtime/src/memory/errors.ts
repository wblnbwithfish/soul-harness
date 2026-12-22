/**
 * SH-013 E5 memory-submitter error model.
 *
 * Codes are the contracts transport codes the Daemon route can map without
 * parsing text. Messages are fixed and never include proposal content.
 */

import { ERROR_MESSAGES } from '@soul-harness/contracts';
import type { ErrorCode } from '@soul-harness/contracts';

export const MEMORY_SUBMIT_ERROR_CODES = [
  'schema_invalid',
  'untrusted_source',
  'memory_kind_unregistered',
  'memory_relation_unregistered',
  'memory_proposal_stale',
  'internal_error',
] as const;

export type MemorySubmitErrorCode = (typeof MEMORY_SUBMIT_ERROR_CODES)[number];

export class MemorySubmitError extends Error {
  readonly code: MemorySubmitErrorCode;

  constructor(code: MemorySubmitErrorCode, options?: { readonly cause?: unknown }) {
    super(
      ERROR_MESSAGES[code as ErrorCode],
      options?.cause === undefined ? undefined : { cause: options.cause },
    );
    this.name = 'MemorySubmitError';
    this.code = code;
  }
}

export function isMemorySubmitError(value: unknown): value is MemorySubmitError {
  return value instanceof MemorySubmitError;
}
