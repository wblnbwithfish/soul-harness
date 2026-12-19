/** Versioned emotion JSON. No free-text event narration is representable. */

import { EMOTION_LABELS } from '../memory/enums.js';
import type { JsonSchema } from './types.js';

export const EMOTION_SCHEMA_ID = 'soul.memory.emotion.v1' as const;

/** Inner shape, reusable inside nullable node fields without a nested $id. */
export const emotionValueSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['schema', 'vector', 'labels'],
  properties: {
    schema: { const: EMOTION_SCHEMA_ID },
    vector: {
      type: 'array',
      minItems: 3,
      maxItems: 3,
      items: { type: 'number', minimum: -1, maximum: 1 },
    },
    labels: {
      type: 'array',
      minItems: 0,
      maxItems: 4,
      uniqueItems: true,
      items: { type: 'string', enum: [...EMOTION_LABELS] },
    },
  },
} as const satisfies JsonSchema;

export const emotionV1Schema = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  $id: EMOTION_SCHEMA_ID,
  title: 'Memory emotion JSON v1',
  ...emotionValueSchema,
} as const satisfies JsonSchema;
