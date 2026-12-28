import {
  type AdapterEventRef,
  type AdapterId,
  type EventId,
  type FactualRecordId,
  type MemoryEdgeId,
  type MemoryFragmentId,
  type MemoryNodeId,
  type MemoryReadResponse,
  type PersonaEpoch,
  type PersonaId,
  type SourceId,
} from '@soul-harness/contracts';
import { vi } from 'vitest';

import {
  createAdapterMemoryClient,
  createDelivery,
  type AdapterMemoryProposal,
} from '../../src/index.js';

const SUFFIX = '01JQ8Z3K5M7P9R2T4V6X8Z0ABC';
export const PERSONA = ('psn_' + SUFFIX) as PersonaId;
export const OTHER = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABZ' as PersonaId;
export const EVENT = ('evt_' + SUFFIX) as EventId;
export const RECORD = 'factual.e8-test' as FactualRecordId;
export const NODE = ('mem_' + SUFFIX) as MemoryNodeId;
export const MISSING = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0ABZ' as MemoryNodeId;
export const EDGE = ('edg_' + SUFFIX) as MemoryEdgeId;
export const CAP = 'soul_apt_' + 'A'.repeat(43);
export const CANARY = 'E8-私密-不可记录';
export const READ = { personaId: PERSONA, seedNodeIds: [NODE] };
export const FACT = { personaId: PERSONA, recordId: RECORD };
export const PROPOSAL: AdapterMemoryProposal = {
  personaId: PERSONA,
  sourceEventId: EVENT,
  baseVersion: 3,
  baseEpoch: 2 as PersonaEpoch,
  nodes: [{ tempId: 'n1', kind: 'Experience', text: CANARY }],
  edges: [],
};

export function fragment(index: number): MemoryFragmentId {
  return ('frg_' + SUFFIX.slice(0, 24) + String(index).padStart(2, '0')) as MemoryFragmentId;
}

export function active(...texts: (string | null)[]): MemoryReadResponse {
  const bytes = texts.reduce<number>((sum, text) => sum + Buffer.byteLength(text ?? ''), 0);
  return {
    baseVersion: 3,
    activeSet: {
      personaId: PERSONA,
      baseEpoch: 2 as PersonaEpoch,
      nodes: [
        {
          nodeId: NODE,
          kind: 'Experience',
          activation: 1,
          sourceImpression: null,
          emotionJson: null,
          subjectiveTime: null,
        },
      ],
      edges: [],
      fragments: texts.map((text, ordinal) => ({
        fragmentId: fragment(ordinal),
        nodeId: NODE,
        ordinal,
        text,
      })),
    },
    truncated: false,
    fragmentBudget: {
      maxFragments: 256,
      maxBytes: 262144,
      returnedFragments: texts.length,
      returnedBytes: bytes,
      truncated: false,
    },
  };
}

export function stimulus(text: string) {
  return createDelivery({
    personaId: PERSONA,
    adapterId: 'cli' as AdapterId,
    adapterEventRef: 'e8-test' as AdapterEventRef,
    source: 'cli.chat' as SourceId,
    payload: { kind: 'text.plain', version: 1, text, history: CANARY },
  }).stimulus;
}

export const HEADERS = {
  'cache-control': 'no-store',
  'content-type': 'application/json; charset=utf-8',
};
export function json(data: unknown): Response {
  return new Response(JSON.stringify(data), { headers: HEADERS });
}

export function fixture() {
  const transport = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', transport);
  return { transport, client: createAdapterMemoryClient({ personaId: PERSONA, capability: CAP }) };
}
