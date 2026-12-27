export const MEMORY_DYNAMICS_ERROR_CODES = [
  'memory_dynamics_invalid_argument',
  'memory_dynamics_persona_not_found',
  'memory_dynamics_checkpoint_failed',
  'memory_dynamics_key_invalidation_failed',
  'memory_dynamics_derived_invalidation_failed',
  'memory_dynamics_transaction_failed',
] as const;

export type MemoryDynamicsErrorCode = (typeof MEMORY_DYNAMICS_ERROR_CODES)[number];

export interface MemoryDynamicsErrorDetails {
  readonly field?: string;
  readonly causeCode?: string;
  /** Stable internal failure-set summary (never sent over HTTP). */
  readonly failedSteps?: string;
}

/**
 * Fixed error surface. Details never carry content, keys, ciphertext, paths or
 * stack traces.
 */
export class MemoryDynamicsError extends Error {
  readonly code: MemoryDynamicsErrorCode;
  readonly details?: MemoryDynamicsErrorDetails;

  constructor(
    code: MemoryDynamicsErrorCode,
    message?: string,
    options?: { cause?: unknown; details?: MemoryDynamicsErrorDetails },
  ) {
    super(message ?? code, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'MemoryDynamicsError';
    this.code = code;
    if (options?.details !== undefined) {
      this.details = options.details;
    }
  }
}

export function isMemoryDynamicsError(value: unknown): value is MemoryDynamicsError {
  return value instanceof MemoryDynamicsError;
}
