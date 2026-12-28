/** Closed E5/E6/E4 wire shapes. The daemon still owns all authorization and writes. */
import {
  EPHEMERAL_KEYWORD,
  EVENT_ID_PATTERN,
  MEMORY_EDGE_ID_PATTERN,
  MEMORY_FRAGMENT_ID_PATTERN,
  MEMORY_NODE_ID_PATTERN,
  factualGateRequestSchema,
  factualGateResponseSchema,
  memoryEncodeProposalSchema,
  memoryReadRequestSchema,
  memoryReadResponseSchema,
  type EventId,
  type FactualGateRequest,
  type FactualGateResponse,
  type MemoryEdgeId,
  type MemoryEncodeProposal,
  type MemoryFragmentId,
  type MemoryNodeId,
  type MemoryReadRequest,
  type MemoryReadResponse,
  type PersonaEpoch,
  type PersonaId,
} from '@soul-harness/contracts';
import { Ajv, type ValidateFunction } from 'ajv';

import { AdapterSdkError } from './errors.js';

/** E5 compares the persona generation. Preserve E6's brand at this boundary. */
export type AdapterMemoryProposal = Omit<MemoryEncodeProposal, 'baseEpoch'> & {
  readonly baseEpoch: PersonaEpoch;
};

export interface AdapterProposalReceipt {
  readonly status: 'committed' | 'duplicate' | 'noop_empty';
  readonly sourceEventId: EventId;
  readonly nodeIds: readonly MemoryNodeId[];
  readonly edgeIds: readonly MemoryEdgeId[];
  readonly fragmentIds: readonly MemoryFragmentId[];
}

const ajv = new Ajv({ strict: true, ownProperties: true, allErrors: false });
ajv.addKeyword(EPHEMERAL_KEYWORD);

export const readRequest = ajv.compile<MemoryReadRequest>(memoryReadRequestSchema);
export const proposalRequest = ajv.compile<AdapterMemoryProposal>(memoryEncodeProposalSchema);
export const gateRequest = ajv.compile<FactualGateRequest>(factualGateRequestSchema);
const readResponse = ajv.compile<MemoryReadResponse>(memoryReadResponseSchema);
const gateResponse = ajv.compile<FactualGateResponse>(factualGateResponseSchema);

// The E5 receipt has no standalone contracts schema. Do not accept additional
// response fields, even when the daemon echoes a syntactically valid EventId.
function ids(pattern: string, maxItems: number) {
  return { type: 'array', maxItems, uniqueItems: true, items: { type: 'string', pattern } };
}
const proposalReceipt = ajv.compile<AdapterProposalReceipt>({
  type: 'object',
  additionalProperties: false,
  required: ['status', 'sourceEventId', 'nodeIds', 'edgeIds', 'fragmentIds'],
  properties: {
    status: { enum: ['committed', 'duplicate', 'noop_empty'] },
    sourceEventId: { type: 'string', pattern: EVENT_ID_PATTERN },
    nodeIds: ids(MEMORY_NODE_ID_PATTERN, 128),
    edgeIds: ids(MEMORY_EDGE_ID_PATTERN, 256),
    fragmentIds: ids(MEMORY_FRAGMENT_ID_PATTERN, 128),
  },
});

function matches<T>(schema: ValidateFunction<T>, value: unknown): value is T {
  try {
    return schema(value);
  } finally {
    // A shared validator must not keep a path into the last private document.
    schema.errors = null;
  }
}

export function prepareRequest<T extends { readonly personaId: PersonaId }>(
  schema: ValidateFunction<T>,
  input: T,
  personaId: PersonaId,
): { readonly request: T; readonly body: string } {
  try {
    const request: unknown = structuredClone(input);
    if (
      matches(schema, request) &&
      request.personaId === personaId &&
      (!('baseVersion' in request) || Number.isSafeInteger(request.baseVersion)) &&
      (!('baseEpoch' in request) || Number.isSafeInteger(request.baseEpoch))
    ) {
      const body = JSON.stringify(request);
      if (Buffer.byteLength(body) <= 64 * 1024) {
        // Bind response correlation to the exact JSON sent over the wire.
        const wire: unknown = JSON.parse(body);
        if (matches(schema, wire) && wire.personaId === personaId) return { request: wire, body };
      }
    }
  } catch {
    // Input accessors and JSON errors are untrusted.
  }
  throw new AdapterSdkError('invalid_memory_request', 'invalid memory request');
}

export function badResponse(): never {
  throw new AdapterSdkError('invalid_response', 'invalid memory response');
}

export function parseRead(value: unknown, request: MemoryReadRequest): MemoryReadResponse {
  if (!matches(readResponse, value)) return badResponse();
  const { activeSet, baseVersion, fragmentBudget: budget } = value;
  const { personaId, baseEpoch, nodes, edges, fragments } = activeSet;
  if (
    personaId !== request.personaId ||
    !Number.isSafeInteger(baseEpoch) ||
    !Number.isSafeInteger(baseVersion) ||
    nodes.length > (request.limit ?? 128)
  )
    return badResponse();
  const members = new Set(nodes.map((node) => node.nodeId));
  if (
    members.size !== nodes.length ||
    new Set(edges.map((edge) => edge.edgeId)).size !== edges.length ||
    new Set(fragments.map((fragment) => fragment.fragmentId)).size !== fragments.length ||
    edges.some((edge) => !members.has(edge.srcId) || !members.has(edge.dstId))
  )
    return badResponse();

  let bytes = 0;
  for (const fragment of fragments) {
    if (!members.has(fragment.nodeId) || !Number.isSafeInteger(fragment.ordinal))
      return badResponse();
    if (fragment.text !== null) bytes += Buffer.byteLength(fragment.text);
  }
  if (bytes > 256 * 1024) return badResponse();
  if (
    budget &&
    (!Number.isSafeInteger(budget.maxBytes) ||
      bytes !== budget.returnedBytes ||
      bytes > budget.maxBytes ||
      fragments.length !== budget.returnedFragments ||
      fragments.length > budget.maxFragments ||
      (budget.truncated && !value.truncated))
  )
    return badResponse();
  return value;
}

export function parseReceipt(
  value: unknown,
  request: AdapterMemoryProposal,
): AdapterProposalReceipt {
  if (!matches(proposalReceipt, value) || value.sourceEventId !== request.sourceEventId)
    return badResponse();
  const { status, nodeIds, edgeIds, fragmentIds } = value;
  if (status === 'committed') {
    if (
      !nodeIds.length ||
      nodeIds.length !== request.nodes.length ||
      edgeIds.length !== request.edges.length ||
      fragmentIds.length !== request.nodes.filter((n) => n.text !== undefined).length
    )
      return badResponse();
  } else {
    if (edgeIds.length || fragmentIds.length) return badResponse();
    if (status === 'noop_empty') {
      if (nodeIds.length || request.nodes.length || request.edges.length) return badResponse();
    } else if (!nodeIds.length || !request.nodes.length) return badResponse();
  }
  return value;
}

export function parseFact(value: unknown, request: FactualGateRequest): FactualGateResponse {
  if (
    !matches(gateResponse, value) ||
    value.personaId !== request.personaId ||
    value.recordId !== request.recordId ||
    (value.createdAt !== undefined && !Number.isSafeInteger(value.createdAt))
  )
    return badResponse();
  return value;
}
