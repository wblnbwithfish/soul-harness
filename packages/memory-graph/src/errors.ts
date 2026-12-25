/**
 * Package-local error model (SH-013 E3).
 *
 * Codes are a closed set and messages are fixed strings. Nothing derived from
 * plaintext, keys, ciphertext, or underlying crypto/SQLite errors is ever
 * placed in `message` or `details`. There is deliberately no `cause`: wrapped
 * errors can carry values in their own messages.
 */

export const MEMORY_GRAPH_ERROR_CODES = [
  'memory_invalid_argument',
  'memory_storage_failed',
  'memory_invalid_group_token',
  'memory_invalid_causal_root',
  'memory_invalid_edge_endpoint',
  'memory_invalid_ciphertext_pointer_pair',
  'memory_key_pointer_invalid',
  'memory_key_scope_mismatch',
  'memory_key_already_owned',
  'memory_key_not_found',
  'memory_key_invalidated',
  'memory_key_invalid',
  'memory_decrypt_failed',
  'memory_plaintext_consumed',
  'memory_index_budget_exceeded',
  'memory_index_query_too_large',
  'memory_index_session_closed',
] as const;

export type MemoryGraphErrorCode = (typeof MEMORY_GRAPH_ERROR_CODES)[number];

/** Stable, content-free messages. Callers branch on `code`, never on text. */
export const MEMORY_GRAPH_ERROR_MESSAGES: Readonly<Record<MemoryGraphErrorCode, string>> = {
  memory_invalid_argument: 'memory graph argument is invalid',
  memory_storage_failed: 'memory storage operation failed',
  memory_invalid_group_token: 'memory group token is invalid',
  memory_invalid_causal_root: 'memory causal root is invalid',
  memory_invalid_edge_endpoint: 'memory edge endpoint is invalid',
  memory_invalid_ciphertext_pointer_pair: 'memory ciphertext and key pointer must be paired',
  memory_key_pointer_invalid: 'memory key pointer is invalid',
  memory_key_scope_mismatch: 'memory key scope does not match the request',
  memory_key_already_owned: 'memory key pointer is already owned by the key ledger',
  memory_key_not_found: 'memory key was not found',
  memory_key_invalidated: 'memory key has been invalidated',
  memory_key_invalid: 'memory key material is invalid',
  memory_decrypt_failed: 'memory ciphertext could not be decrypted',
  memory_plaintext_consumed: 'memory plaintext handle has already been consumed',
  memory_index_budget_exceeded: 'memory index budget was exceeded',
  memory_index_query_too_large: 'memory index query is too large',
  memory_index_session_closed: 'memory index session is closed',
};

export type MemoryGraphErrorDetails = Readonly<Record<string, string | number>>;

export class MemoryGraphError extends Error {
  readonly code: MemoryGraphErrorCode;
  readonly details?: MemoryGraphErrorDetails;

  constructor(
    code: MemoryGraphErrorCode,
    options?: { readonly details?: MemoryGraphErrorDetails },
  ) {
    super(MEMORY_GRAPH_ERROR_MESSAGES[code]);
    this.name = 'MemoryGraphError';
    this.code = code;
    if (options?.details !== undefined) {
      this.details = options.details;
    }
  }
}

export function isMemoryGraphError(value: unknown): value is MemoryGraphError {
  return value instanceof MemoryGraphError;
}
