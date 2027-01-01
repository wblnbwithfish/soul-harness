/** SDK-local errors. They never carry response bodies, payloads, or tokens. */
export type AdapterSdkErrorCode =
  | 'invalid_endpoint'
  | 'invalid_capability'
  | 'invalid_stimulus'
  | 'invalid_nonce'
  | 'invalid_memory_request'
  | 'semantic_unavailable'
  | 'invalid_egress'
  | 'egress_failed'
  | 'ephemeral_consumed'
  | 'invalid_response'
  | 'network'
  | 'http';

export class AdapterSdkError extends Error {
  readonly code: AdapterSdkErrorCode;
  readonly status: number | undefined;

  constructor(
    code: AdapterSdkErrorCode,
    message: string,
    options?: { readonly cause?: unknown; readonly status?: number },
  ) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'AdapterSdkError';
    this.code = code;
    this.status = options?.status;
  }
}
