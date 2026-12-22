/**
 * Closed error model for @soul-harness/factual-record (SH-013 E4).
 *
 * Every public failure uses one of the fixed codes below with a fixed English
 * message. Errors never carry a `cause`, stack details from the driver,
 * plaintext, keys, ciphertext, capability tokens or user content.
 */

export const FACTUAL_RECORD_ERROR_CODES = [
  'factual_invalid_argument',
  'factual_not_found',
  'factual_write_denied',
  'factual_gate_denied',
  'factual_mode_transition_invalid',
  'factual_mode_conflict',
  'factual_notice_ack_required',
  'factual_id_collision',
  'factual_storage_failed',
  'factual_key_unavailable',
] as const;

export type FactualRecordErrorCode = (typeof FACTUAL_RECORD_ERROR_CODES)[number];

export const FACTUAL_RECORD_ERROR_MESSAGES: Readonly<Record<FactualRecordErrorCode, string>> =
  Object.freeze({
    factual_invalid_argument: 'invalid factual record argument',
    factual_not_found: 'factual record resource not found',
    factual_write_denied: 'factual write denied',
    factual_gate_denied: 'factual gate denied',
    factual_mode_transition_invalid: 'invalid security mode transition',
    factual_mode_conflict: 'security mode changed concurrently',
    factual_notice_ack_required: 'complete record notice acknowledgement required',
    factual_id_collision: 'factual record identifier collision',
    factual_storage_failed: 'factual storage operation failed',
    factual_key_unavailable: 'factual key unavailable',
  });

export class FactualRecordError extends Error {
  readonly code: FactualRecordErrorCode;

  constructor(code: FactualRecordErrorCode) {
    super(FACTUAL_RECORD_ERROR_MESSAGES[code]);
    this.name = 'FactualRecordError';
    this.code = code;
  }
}

export function isFactualRecordError(value: unknown): value is FactualRecordError {
  return value instanceof FactualRecordError;
}
