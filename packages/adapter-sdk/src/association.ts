/** A bounded, explicitly local scoring step between two authorized reads. */
import {
  EPHEMERAL_KEYWORD,
  SEMANTIC_WINDOW as limits,
  associationReadRequestSchema,
  associationReadResponseSchema,
  type AssociationReadRequest,
  type AssociationReadResponse,
  type EmotionJson,
  type PersonaId,
  type PreparedAssociation,
  type ResolvedAssociation,
  type SemanticSelection,
} from '@soul-harness/contracts';
import { Ajv } from 'ajv';
import { AdapterSdkError } from './errors.js';
import { badResponse, prepareRequest } from './memory-wire.js';

export interface SemanticQuery {
  readonly personaId: PersonaId;
  readonly selection: SemanticSelection;
  /** Prefer an independent event description when the caller also supplies its emotion. */
  readonly text: string;
  /** Only when this emotion describes the same event as the query. */
  readonly emotion?: EmotionJson['vector'];
}

/** Trusted local code only. No third-party egress, logs, persistent caches or retries.
 * Receive only strings. Return one calibrated strength in [0,1] per passage. */
export type LocalSemanticScorer = ((
  query: string,
  passages: readonly string[],
  signal: AbortSignal,
) => Promise<readonly number[]>) & {
  /** Optional trusted, synchronous veto on final text, including unscored neighbours.
   * No network, persistence or inference. Missing on plain scoring callbacks. */
  readonly acceptAssociationHit?: (query: string, passage: string) => boolean;
};

const ajv = new Ajv({ strict: true, ownProperties: true, allErrors: false });
ajv.addKeyword(EPHEMERAL_KEYWORD);
const requestSchema = ajv.compile<AssociationReadRequest>(associationReadRequestSchema);
const responseSchema = ajv.compile<AssociationReadResponse>(associationReadResponseSchema);
const scoresSchema = ajv.compile<number[]>({
  type: 'array',
  maxItems: limits.fragments,
  items: { type: 'number', minimum: 0, maximum: 1 },
});
const querySchema = ajv.compile<SemanticQuery>({
  type: 'object',
  additionalProperties: false,
  required: ['personaId', 'text', 'selection'],
  properties: {
    personaId: { type: 'string' },
    selection: { type: 'object' },
    text: { type: 'string', minLength: 1, maxLength: limits.fragmentBytes },
    emotion: {
      type: 'array',
      minItems: 3,
      maxItems: 3,
      items: { type: 'number', minimum: -1, maximum: 1 },
    },
  },
});

function validateQuery(input: SemanticQuery): SemanticQuery {
  try {
    const query: unknown = structuredClone(input);
    if (
      querySchema(query) &&
      query.text.trim() &&
      Buffer.byteLength(query.text) <= limits.fragmentBytes
    )
      return query;
  } catch {
    // Do not attach caller objects or error messages to a public error.
  } finally {
    querySchema.errors = null;
  }
  throw new AdapterSdkError('invalid_memory_request', 'invalid semantic query');
}

function parse(value: unknown, request: AssociationReadRequest): AssociationReadResponse {
  try {
    if (!responseSchema(value) || value.personaId !== request.personaId) return badResponse();
    const prepared = value.phase === 'prepared';
    if (prepared !== (request.phase === 'prepare')) return badResponse();
    const rows = prepared ? value.candidates : value.hits;
    const nodes = new Set(rows.map((row) => row.nodeId));
    if (
      nodes.size > limits.nodes ||
      new Set(rows.map((row) => row.fragmentId)).size !== rows.length
    )
      return badResponse();
    let total = 0;
    for (const row of rows) {
      const bytes = Buffer.byteLength(row.text);
      if (!row.text.trim() || bytes > limits.fragmentBytes) return badResponse();
      total += bytes;
    }
    if (total > limits.totalBytes) return badResponse();
    if (value.phase === 'resolved' && request.phase === 'resolve') {
      if (value.receipt !== request.receipt || nodes.size !== rows.length) return badResponse();
      for (const [i, row] of value.hits.entries()) {
        if (
          (row.emotion && !request.emotion) ||
          (i > 0 && row.activation > value.hits[i - 1]!.activation)
        )
          return badResponse();
      }
    }
    return value;
  } finally {
    responseSchema.errors = null;
  }
}

function unavailable(): never {
  throw new AdapterSdkError('semantic_unavailable', 'local semantic scoring unavailable');
}

// Snapshot an explicit data property before either request. Do not invoke a
// getter or an inherited hook with authorized text, even if the scorer changes.
function hitPredicate(local: LocalSemanticScorer): LocalSemanticScorer['acceptAssociationHit'] {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(local, 'acceptAssociationHit');
    if (!descriptor) return undefined;
    if (typeof descriptor.value === 'function') return descriptor.value;
  } catch {
    // Keep exceptions at the adapter boundary.
  }
  return unavailable();
}

function accepted(
  response: ResolvedAssociation,
  text: string,
  accept: LocalSemanticScorer['acceptAssociationHit'],
): ResolvedAssociation {
  if (!accept) return response;
  try {
    const hits = response.hits.filter((hit) => {
      const keep: unknown = accept(text, hit.text);
      if (typeof keep !== 'boolean') {
        // A broken async hook must not leave an unhandled diagnostic behind.
        void Promise.resolve(keep).catch(() => undefined);
        return unavailable();
      }
      return keep;
    });
    return hits.length === response.hits.length ? response : { ...response, hits, truncated: true };
  } catch {
    return unavailable();
  }
}

async function score(
  local: LocalSemanticScorer,
  query: string,
  prepared: PreparedAssociation,
): Promise<number[]> {
  if (!prepared.candidates.length) return [];
  const passages = Object.freeze(prepared.candidates.map((row) => row.text));
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error());
      }, 45_000);
    });
    const result: unknown = await Promise.race([
      local(query, passages, controller.signal),
      timeout,
    ]);
    if (!Array.isArray(result) || result.length !== passages.length) return unavailable();
    const copy: unknown = structuredClone(result);
    if (!scoresSchema(copy) || copy.length !== passages.length) return unavailable();
    return copy;
  } catch {
    return unavailable();
  } finally {
    clearTimeout(timer);
    scoresSchema.errors = null;
  }
}

export async function associate(
  input: SemanticQuery,
  local: LocalSemanticScorer,
  personaId: PersonaId,
  send: (body: string) => Promise<unknown>,
): Promise<ResolvedAssociation> {
  const query = validateQuery(input);
  if (typeof local !== 'function') return unavailable();
  const accept = hitPredicate(local);
  const { selection, emotion } = query;
  async function call(input: AssociationReadRequest) {
    const { request, body } = prepareRequest<AssociationReadRequest>(
      requestSchema,
      input,
      personaId,
    );
    return parse(await send(body), request);
  }
  const prepared = await call({ phase: 'prepare', personaId: query.personaId, selection });
  if (prepared.phase !== 'prepared') return badResponse();
  const scores = await score(local, query.text, prepared);
  try {
    const result = await call({
      phase: 'resolve',
      personaId,
      selection,
      receipt: prepared.receipt,
      scores,
      ...(emotion ? { emotion } : {}),
    });
    if (
      result.phase !== 'resolved' ||
      result.baseEpoch !== prepared.baseEpoch ||
      result.baseVersion !== prepared.baseVersion ||
      (!result.truncated && prepared.truncated)
    )
      return badResponse();
    if (result.hits.length && !emotion && !scores.some((s) => s >= limits.minimumStrength))
      return badResponse();
    // New neighbours can be reached by propagation. A known fragment must
    // still match, and semantic results must use the first maximum per node.
    for (const hit of result.hits) {
      const index = prepared.candidates.findIndex((r) => r.fragmentId === hit.fragmentId);
      const row = prepared.candidates[index];
      if (row && (row.nodeId !== hit.nodeId || row.text !== hit.text)) return badResponse();
      if (!hit.semantic) continue;
      if (!row || scores[index]! < limits.minimumStrength) return badResponse();
      if (
        prepared.candidates.some(
          (r, i) =>
            r.nodeId === hit.nodeId &&
            (scores[i]! > scores[index]! || (i < index && scores[i] === scores[index])),
        )
      )
        return badResponse();
    }
    // Only validated response text may enter the explicit local veto. It can
    // remove results, never authorize a replacement or change their order.
    return accepted(result, query.text, accept);
  } finally {
    scores.fill(0);
  }
}
