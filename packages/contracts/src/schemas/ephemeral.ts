/**
 * Annotation-only schema keyword for plaintext that may exist only as a
 * one-shot in-memory object. Consumers must register this keyword with ajv
 * strict:true (see packages/contracts/README.md).
 *
 * This is a plain definition object so the contracts package keeps zero
 * runtime dependencies (ajv itself remains test-only).
 */
export const EPHEMERAL_KEYWORD = {
  keyword: 'x-ephemeral',
  schemaType: 'boolean',
  errors: false,
  validate: () => true,
} as const;
