/** SH-015. No text, model address, free-form options or vector on the request side. */
import {
  PERSONA_ID_PATTERN,
  MEMORY_FRAGMENT_ID_PATTERN,
  MEMORY_NODE_ID_PATTERN,
} from '../ids/patterns.js';
import { SEMANTIC_WINDOW as limits } from '../memory/association.js';
import { emotionValueSchema } from './emotion.js';
import type { JsonSchema } from './types.js';

const personaId = { type: 'string', pattern: PERSONA_ID_PATTERN } as const;
const nodeId = { type: 'string', pattern: MEMORY_NODE_ID_PATTERN } as const;
const receipt = {
  type: 'string',
  pattern: '^[0-9a-f]{32}$',
  maxLength: 32,
  'x-ephemeral': true,
} as const;
const selection = {
  oneOf: [
    {
      type: 'object',
      additionalProperties: false,
      required: ['seedMode'],
      properties: { seedMode: { const: 'baseline' } },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['seedMode', 'seedNodeIds'],
      properties: {
        seedMode: { const: 'explicit' },
        seedNodeIds: {
          type: 'array',
          minItems: 1,
          maxItems: limits.nodes,
          uniqueItems: true,
          items: nodeId,
        },
      },
    },
  ],
} as const;
const score = { type: 'number', minimum: 0, maximum: 1 } as const;
export const associationReadRequestSchema = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  $id: 'soul.memory.association.request.v1',
  title: 'Local semantic association request v1',
  oneOf: [
    {
      type: 'object',
      additionalProperties: false,
      required: ['phase', 'personaId', 'selection'],
      properties: {
        phase: { const: 'prepare' },
        personaId,
        selection,
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['phase', 'personaId', 'selection', 'receipt', 'scores'],
      properties: {
        phase: { const: 'resolve' },
        personaId,
        selection,
        receipt,
        scores: { type: 'array', items: score, maxItems: limits.fragments, 'x-ephemeral': true },
        emotion: { ...emotionValueSchema.properties.vector, 'x-ephemeral': true },
      },
    },
  ],
} as const satisfies JsonSchema;

const view = {
  personaId,
  receipt,
  baseVersion: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
  baseEpoch: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
  truncated: { type: 'boolean' },
} as const;
const fragment = {
  nodeId,
  fragmentId: { type: 'string', pattern: MEMORY_FRAGMENT_ID_PATTERN },
  text: { type: 'string', minLength: 1, maxLength: limits.fragmentBytes, 'x-ephemeral': true },
} as const;
const hit = {
  ...fragment,
  activation: { ...score, exclusiveMinimum: 0 },
  semantic: { type: 'boolean' },
  emotion: { type: 'boolean' },
} as const;
export const associationReadResponseSchema = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  $id: 'soul.memory.association.response.v1',
  title: 'Local semantic association response v1',
  oneOf: [
    {
      type: 'object',
      additionalProperties: false,
      required: ['phase', ...Object.keys(view), 'candidates'],
      properties: {
        phase: { const: 'prepared' },
        ...view,
        candidates: {
          type: 'array',
          maxItems: limits.fragments,
          items: {
            type: 'object',
            additionalProperties: false,
            required: Object.keys(fragment),
            properties: fragment,
          },
        },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['phase', ...Object.keys(view), 'hits'],
      properties: {
        phase: { const: 'resolved' },
        ...view,
        hits: {
          type: 'array',
          maxItems: limits.hits,
          items: {
            type: 'object',
            additionalProperties: false,
            required: Object.keys(hit),
            properties: hit,
          },
        },
      },
    },
  ],
} as const satisfies JsonSchema;
