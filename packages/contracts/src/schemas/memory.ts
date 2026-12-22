/** Memory wire schemas. Shape only; membership/ownership checks belong to E5. */

import {
  EVENT_ID_PATTERN,
  MEMORY_EDGE_ID_PATTERN,
  MEMORY_FRAGMENT_ID_PATTERN,
  MEMORY_GROUP_ID_PATTERN,
  MEMORY_KIND_PATTERN,
  MEMORY_NODE_ID_PATTERN,
  MEMORY_RELATION_PATTERN,
  MEMORY_TEMP_ID_PATTERN,
  PERSONA_ID_PATTERN,
} from '../ids/patterns.js';
import { SOURCE_IMPRESSIONS, SUBJECTIVE_TIMES, MEMORY_LIFECYCLES } from '../memory/enums.js';
import { emotionValueSchema } from './emotion.js';
import type { JsonSchema } from './types.js';

const nullable = (schema: Record<string, unknown>) => ({ anyOf: [schema, { type: 'null' }] });
const nullableString = (pattern: string) => nullable({ type: 'string', pattern });
const nodeId = { type: 'string', pattern: MEMORY_NODE_ID_PATTERN } as const;
const edgeId = { type: 'string', pattern: MEMORY_EDGE_ID_PATTERN } as const;
const fragmentId = { type: 'string', pattern: MEMORY_FRAGMENT_ID_PATTERN } as const;
const personaId = { type: 'string', pattern: PERSONA_ID_PATTERN } as const;
const kind = { type: 'string', pattern: MEMORY_KIND_PATTERN } as const;
const relation = { type: 'string', pattern: MEMORY_RELATION_PATTERN } as const;
const group = nullableString(MEMORY_GROUP_ID_PATTERN);
const tempId = { type: 'string', pattern: MEMORY_TEMP_ID_PATTERN } as const;

const memoryNodeProperties = {
  nodeId,
  personaId,
  sourceEventId: nullableString(EVENT_ID_PATTERN),
  kind,
  vividness: { type: 'number', minimum: 0, maximum: 1 },
  accessibility: { type: 'number', minimum: 0, maximum: 1 },
  stability: { type: 'number', minimum: 0, maximum: 1 },
  salience: { type: 'number', minimum: 0, maximum: 1 },
  subjectiveConfidence: { type: 'number', minimum: 0, maximum: 1 },
  sourceImpression: nullable({ type: 'string', enum: [...SOURCE_IMPRESSIONS] }),
  sourceGroup: group,
  causalRootId: nullable({ type: 'string', pattern: MEMORY_NODE_ID_PATTERN }),
  emotionJson: nullable(emotionValueSchema),
  subjectiveTime: nullable({ type: 'string', enum: [...SUBJECTIVE_TIMES] }),
  contentEpoch: { type: 'integer', minimum: 1 },
  stateVersion: { type: 'integer', minimum: 0 },
  lifecycle: { type: 'string', enum: [...MEMORY_LIFECYCLES] },
  createdAt: { type: 'integer', minimum: 0 },
  updatedAt: { type: 'integer', minimum: 0 },
} as const;

export const memoryNodeSchema = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  $id: 'soul.memory.node.v1',
  title: 'Memory node v1',
  type: 'object',
  additionalProperties: false,
  required: Object.keys(memoryNodeProperties),
  properties: memoryNodeProperties,
} as const satisfies JsonSchema;

const fragmentProperties = {
  fragmentId,
  personaId,
  nodeId,
  ordinal: { type: 'integer', minimum: 0 },
  text: { ...nullable({ type: 'string' }), 'x-ephemeral': true },
} as const;

export const memoryFragmentSchema = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  $id: 'soul.memory.fragment.v1',
  title: 'Memory fragment v1',
  type: 'object',
  additionalProperties: false,
  required: Object.keys(fragmentProperties),
  properties: fragmentProperties,
} as const satisfies JsonSchema;

const edgeProperties = {
  edgeId,
  personaId,
  srcId: nodeId,
  dstId: nodeId,
  relation,
  weight: { type: 'number', minimum: 0, maximum: 1 },
  gain: { type: 'number', minimum: 0 },
  decay: { type: 'number', minimum: 0, maximum: 1 },
  directional: { type: 'boolean' },
  originGroup: group,
  confidence: { type: 'number', minimum: 0, maximum: 1 },
  lastCoactivatedAt: nullable({ type: 'integer', minimum: 0 }),
  stateVersion: { type: 'integer', minimum: 0 },
} as const;

export const memoryEdgeSchema = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  $id: 'soul.memory.edge.v1',
  title: 'Memory edge v1',
  type: 'object',
  additionalProperties: false,
  required: Object.keys(edgeProperties),
  properties: edgeProperties,
} as const satisfies JsonSchema;

const activeNodeProperties = {
  nodeId,
  kind,
  activation: { type: 'number' },
  sourceImpression: nullable({ type: 'string', enum: [...SOURCE_IMPRESSIONS] }),
  emotionJson: nullable(emotionValueSchema),
  subjectiveTime: nullable({ type: 'string', enum: [...SUBJECTIVE_TIMES] }),
} as const;
const activeNodeSchema = {
  type: 'object',
  additionalProperties: false,
  required: Object.keys(activeNodeProperties),
  properties: activeNodeProperties,
} as const;

const activeEdgeProperties = {
  edgeId,
  srcId: nodeId,
  dstId: nodeId,
  relation,
  activation: { type: 'number' },
} as const;
const activeEdgeSchema = {
  type: 'object',
  additionalProperties: false,
  required: Object.keys(activeEdgeProperties),
  properties: activeEdgeProperties,
} as const;

const activeFragmentProperties = {
  fragmentId,
  nodeId,
  ordinal: { type: 'integer', minimum: 0 },
  text: { ...nullable({ type: 'string' }), 'x-ephemeral': true },
} as const;
const activeFragmentSchema = {
  type: 'object',
  additionalProperties: false,
  required: Object.keys(activeFragmentProperties),
  properties: activeFragmentProperties,
} as const;

export const activeMemorySetValueSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['personaId', 'baseEpoch', 'nodes', 'edges', 'fragments'],
  properties: {
    personaId,
    baseEpoch: { type: 'integer', minimum: 1 },
    nodes: { type: 'array', maxItems: 128, items: activeNodeSchema },
    edges: { type: 'array', maxItems: 128, items: activeEdgeSchema },
    fragments: { type: 'array', maxItems: 256, items: activeFragmentSchema },
  },
} as const;

export const activeMemorySetSchema = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  $id: 'soul.memory.active_set.v1',
  title: 'Active memory set v1',
  ...activeMemorySetValueSchema,
} as const satisfies JsonSchema;

export const memoryReadRequestSchema = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  $id: 'soul.memory.read.request.v1',
  title: 'Memory read request v1',
  type: 'object',
  additionalProperties: false,
  required: ['personaId'],
  properties: {
    personaId,
    limit: { type: 'integer', minimum: 1, maximum: 128 },
    seedNodeIds: {
      type: 'array',
      maxItems: 20,
      uniqueItems: true,
      items: nodeId,
    },
    seedMode: {
      type: 'string',
      enum: ['explicit', 'baseline'],
    },
  },
} as const satisfies JsonSchema;

const memoryReadFragmentBudgetSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['maxFragments', 'maxBytes', 'returnedFragments', 'returnedBytes', 'truncated'],
  properties: {
    maxFragments: { type: 'integer', minimum: 0, maximum: 256 },
    maxBytes: { type: 'integer', minimum: 1 },
    returnedFragments: { type: 'integer', minimum: 0, maximum: 256 },
    returnedBytes: { type: 'integer', minimum: 0 },
    truncated: { type: 'boolean' },
  },
} as const;

export const memoryReadResponseSchema = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  $id: 'soul.memory.read.response.v1',
  title: 'Memory read response v1',
  type: 'object',
  additionalProperties: false,
  required: ['baseVersion', 'activeSet'],
  properties: {
    baseVersion: { type: 'integer', minimum: 0 },
    activeSet: activeMemorySetValueSchema,
    truncated: { type: 'boolean' },
    fragmentBudget: memoryReadFragmentBudgetSchema,
  },
} as const satisfies JsonSchema;

const draftNodeProperties = {
  tempId,
  kind,
  text: { type: 'string', 'x-ephemeral': true },
  sourceImpression: { type: 'string', enum: [...SOURCE_IMPRESSIONS] },
  emotionJson: emotionValueSchema,
  subjectiveTime: { type: 'string', enum: [...SUBJECTIVE_TIMES] },
  vividness: { type: 'number', minimum: 0, maximum: 1 },
  accessibility: { type: 'number', minimum: 0, maximum: 1 },
  stability: { type: 'number', minimum: 0, maximum: 1 },
  salience: { type: 'number', minimum: 0, maximum: 1 },
  subjectiveConfidence: { type: 'number', minimum: 0, maximum: 1 },
} as const;
const draftEdgeProperties = {
  tempId,
  fromTempId: tempId,
  toTempId: tempId,
  relation,
  weight: { type: 'number', minimum: 0, maximum: 1 },
  confidence: { type: 'number', minimum: 0, maximum: 1 },
} as const;

export const memoryEncodeProposalSchema = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  $id: 'soul.memory.encode.proposal.v1',
  title: 'Memory encode proposal v1',
  type: 'object',
  additionalProperties: false,
  required: ['personaId', 'sourceEventId', 'baseVersion', 'baseEpoch', 'nodes', 'edges'],
  properties: {
    personaId,
    sourceEventId: { type: 'string', pattern: EVENT_ID_PATTERN },
    baseVersion: { type: 'integer', minimum: 0 },
    baseEpoch: { type: 'integer', minimum: 1 },
    nodes: {
      type: 'array',
      minItems: 0,
      maxItems: 128,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['tempId', 'kind'],
        properties: draftNodeProperties,
      },
    },
    edges: {
      type: 'array',
      minItems: 0,
      maxItems: 256,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['tempId', 'fromTempId', 'toTempId', 'relation'],
        properties: draftEdgeProperties,
      },
    },
  },
} as const satisfies JsonSchema;

export const renderedMemoryViewSchema = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  $id: 'soul.memory.rendered_view.v1',
  title: 'Rendered memory view v1',
  type: 'object',
  additionalProperties: false,
  required: ['text', 'sourceNodeIds', 'truncated', 'personaId', 'baseEpoch'],
  properties: {
    text: { type: 'string', 'x-ephemeral': true },
    sourceNodeIds: { type: 'array', items: nodeId },
    truncated: { type: 'boolean' },
    personaId,
    baseEpoch: { type: 'integer', minimum: 1 },
    locale: {
      type: 'string',
      maxLength: 35,
      pattern: '^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$',
    },
  },
} as const satisfies JsonSchema;
