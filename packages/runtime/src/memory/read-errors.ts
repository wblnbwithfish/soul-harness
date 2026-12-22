/**
 * SH-013 E6 read-only memory API error model.
 *
 * Only contracts transport codes are used; messages are fixed strings and never
 * include request bodies, memory content, keys, vector values or stack traces.
 */

import { ERROR_MESSAGES } from '@soul-harness/contracts';
import type { ErrorCode } from '@soul-harness/contracts';

export const MEMORY_READ_ERROR_CODES = [
  'schema_invalid',
  'untrusted_source',
  'internal_error',
] as const;

export type MemoryReadErrorCode = (typeof MEMORY_READ_ERROR_CODES)[number];

export class MemoryReadError extends Error {
  readonly code: MemoryReadErrorCode;

  constructor(code: MemoryReadErrorCode, options?: { readonly cause?: unknown }) {
    super(
      ERROR_MESSAGES[code as ErrorCode],
      options?.cause === undefined ? undefined : { cause: options.cause },
    );
    this.name = 'MemoryReadError';
    this.code = code;
  }
}

export function isMemoryReadError(value: unknown): value is MemoryReadError {
  return value instanceof MemoryReadError;
}
