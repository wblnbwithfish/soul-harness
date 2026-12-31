/** SH-013 E8. Only fixed IPv4 loopback routes may receive the capability. */
import {
  isPersonaId,
  type FactualGateRequest,
  type FactualGateResponse,
  type MemoryReadRequest,
  type MemoryReadResponse,
  type ResolvedAssociation,
  type PersonaId,
} from '@soul-harness/contracts';

import { associate, type SemanticQuery, type LocalSemanticScorer } from './association.js';
import { AdapterSdkError } from './errors.js';
import {
  badResponse,
  gateRequest,
  parseFact,
  parseRead,
  parseReceipt,
  prepareRequest,
  proposalRequest,
  readRequest,
  type AdapterMemoryProposal,
  type AdapterProposalReceipt,
} from './memory-wire.js';
import {
  sendSubjective,
  type SubjectiveSelection,
  type SubjectiveSink,
  type RedactionCounts,
} from './subjective.js';

const ORIGIN = 'http://127.0.0.1:18700/v1/';
const CAPABILITY = /^soul_apt_[A-Za-z0-9_-]{43}$/u;
const RESPONSE_BYTES = 2 * 1024 * 1024;
type Route = 'memory/associate' | 'memory/read' | 'memory/propose' | 'factual/gate';

export interface AdapterMemoryOptions {
  readonly personaId: PersonaId;
  readonly capability: string;
}

export interface EphemeralRead<T> {
  /** Transfer the only local reference held by the SDK. Never log or persist the result. */
  take(): T;
  dispose(): void;
}

/** Extended client preserves structural compatibility for existing E8 implementations. */
export interface SemanticMemoryClient extends AdapterMemoryClient {
  associate(
    input: SemanticQuery,
    local: LocalSemanticScorer,
  ): Promise<EphemeralRead<ResolvedAssociation>>;
}

export interface AdapterMemoryClient {
  sendSubjective(input: SubjectiveSelection, sink: SubjectiveSink): Promise<RedactionCounts>;
  read(request: MemoryReadRequest): Promise<EphemeralRead<MemoryReadResponse>>;
  propose(proposal: AdapterMemoryProposal): Promise<AdapterProposalReceipt>;
  readFact(request: FactualGateRequest): Promise<EphemeralRead<FactualGateResponse>>;
}

function once<T extends object>(value: T | undefined): EphemeralRead<T> {
  return Object.freeze({
    take() {
      if (!value) throw new AdapterSdkError('ephemeral_consumed', 'read is no longer available');
      const result = value;
      value = undefined;
      return result;
    },
    dispose() {
      value = undefined;
    },
  });
}

async function boundedJson(response: Response): Promise<unknown> {
  const { headers, body } = response;
  if (!body) return badResponse();
  const reader = body.getReader();
  try {
    const cache = headers
      .get('cache-control')
      ?.toLowerCase()
      .split(',')
      .map((part) => part.trim());
    const length = headers.get('content-length');
    if (
      !cache?.includes('no-store') ||
      !/^application\/json(?:\s*;|$)/iu.test(headers.get('content-type') ?? '') ||
      (length !== null && (!/^[0-9]+$/u.test(length) || Number(length) > RESPONSE_BYTES))
    ) {
      return badResponse();
    }

    // Limit the decoded body too. Content-Length may be missing or compressed.
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let bytes = 0;
    let text = '';
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > RESPONSE_BYTES) return badResponse();
      text += decoder.decode(chunk.value, { stream: true });
    }
    return JSON.parse(text + decoder.decode()) as unknown;
  } finally {
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

async function post(route: Route, capability: string, body: string): Promise<unknown> {
  const url = ORIGIN + route;
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      cache: 'no-store',
      credentials: 'omit',
      signal: AbortSignal.timeout(5_000),
      headers: {
        authorization: 'Bearer ' + capability,
        accept: 'application/json',
        'content-type': 'application/json',
      },
      body,
    });
  } catch {
    throw new AdapterSdkError('network', 'memory request failed');
  }
  if (response.status !== 200 || response.redirected || (response.url && response.url !== url)) {
    void response.body?.cancel().catch(() => undefined);
    if (response.status >= 400 && response.status <= 599) {
      throw new AdapterSdkError('http', 'memory request rejected', { status: response.status });
    }
    return badResponse();
  }
  try {
    return await boundedJson(response);
  } catch {
    return badResponse();
  }
}

export function createAdapterMemoryClient(options: AdapterMemoryOptions): SemanticMemoryClient {
  let personaId: PersonaId;
  let capability: string;
  try {
    ({ personaId, capability } = options);
  } catch {
    throw new AdapterSdkError('invalid_memory_request', 'invalid memory options');
  }
  if (!isPersonaId(personaId))
    throw new AdapterSdkError('invalid_memory_request', 'invalid persona');
  if (typeof capability !== 'string' || !CAPABILITY.test(capability)) {
    throw new AdapterSdkError('invalid_capability', 'adapter capability required');
  }

  async function active(input: MemoryReadRequest): Promise<MemoryReadResponse> {
    const { request, body } = prepareRequest(readRequest, input, personaId);
    return parseRead(await post('memory/read', capability, body), request);
  }

  return {
    sendSubjective(input, sink) {
      return sendSubjective(input, sink, personaId, active);
    },
    async associate(input, local) {
      return once(
        await associate(input, local, personaId, (body) =>
          post('memory/associate', capability, body),
        ),
      );
    },
    async read(input) {
      return once(await active(input));
    },
    async propose(input) {
      const { request, body } = prepareRequest(proposalRequest, input, personaId);
      return parseReceipt(await post('memory/propose', capability, body), request);
    },
    async readFact(input) {
      const { request, body } = prepareRequest(gateRequest, input, personaId);
      return once(parseFact(await post('factual/gate', capability, body), request));
    },
  };
}
