export const ACTIVATION_ERROR_CODES = [
  'activation_invalid_input',
  'activation_state_closed',
] as const;

export type ActivationErrorCode = (typeof ACTIVATION_ERROR_CODES)[number];

export interface ActivationErrorDetails {
  readonly field?: string;
}

export class ActivationError extends Error {
  readonly code: ActivationErrorCode;
  readonly details: ActivationErrorDetails | undefined;

  constructor(code: ActivationErrorCode, details: ActivationErrorDetails = {}) {
    super(
      code === 'activation_state_closed'
        ? 'activation engine is closed'
        : 'activation input is invalid',
    );
    this.name = 'ActivationError';
    this.code = code;
    this.details = Object.keys(details).length === 0 ? undefined : details;
  }
}
