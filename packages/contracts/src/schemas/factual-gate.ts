/** Factual gate schemas. Content is ephemeral; no Archive/cipher/key fields. */

import {
  EVENT_ID_PATTERN,
  FACTUAL_RECORD_ID_PATTERN,
  PERSONA_ID_PATTERN,
} from '../ids/patterns.js';
import type { JsonSchema } from './types.js';

const personaId = { type: 'string', pattern: PERSONA_ID_PATTERN } as const;
const recordId = { type: 'string', pattern: FACTUAL_RECORD_ID_PATTERN } as const;

export const factualGateRequestSchema = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  $id: 'soul.factual.gate.request.v1',
  title: 'Factual gate request v1',
  type: 'object',
  additionalProperties: false,
  required: ['personaId', 'recordId'],
  properties: { personaId, recordId },
} as const satisfies JsonSchema;

export const factualGateResponseSchema = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  $id: 'soul.factual.gate.response.v1',
  title: 'Factual gate response v1',
  type: 'object',
  additionalProperties: false,
  required: ['personaId', 'recordId', 'content'],
  properties: {
    personaId,
    recordId,
    content: { type: 'string', 'x-ephemeral': true },
    sourceEventId: { type: 'string', pattern: EVENT_ID_PATTERN },
    createdAt: { type: 'integer', minimum: 0 },
  },
} as const satisfies JsonSchema;
