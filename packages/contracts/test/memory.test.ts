import { Ajv } from 'ajv';
import { describe, expect, it } from 'vitest';

import { CAPABILITY_SCOPES, isCapabilityScope } from '../src/capability/scopes.js';
import { ERROR_HTTP_STATUS, ERROR_MESSAGES, isRetryableErrorCode } from '../src/errors/codes.js';
import { FACTUAL_GATE_AUDIT_RESULTS, FACTUAL_GATE_CALLER_PATTERN } from '../src/factual/types.js';
import { isFactualRecordId, parseFactualRecordId } from '../src/ids/validate.js';
import {
  EMOTION_LABELS,
  MEMORY_LIFECYCLES,
  SECURITY_MODES,
  SOURCE_IMPRESSIONS,
  SUBJECTIVE_TIMES,
  isSecurityMode,
} from '../src/memory/enums.js';
import {
  MEMORY_KIND_SEEDS,
  MEMORY_RELATION_SEEDS,
  isMemoryKind,
  isMemoryRelation,
  isRegisteredMemoryKind,
  isRegisteredMemoryRelation,
} from '../src/memory/registry.js';
import { EPHEMERAL_KEYWORD, SCHEMAS } from '../src/schemas/index.js';
import { errorsFor, isValid } from './helpers/validator.js';

const PERSONA = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC';
const EVENT = 'evt_01JQ8Z7D9R1T3V5X7Z9A1B3DFH';
const NODE = 'mem_01JQ8Z6B7P9R1T3V5X7Z9A2BDF';
const EDGE = 'edg_01JQ8Z6B7P9R1T3V5X7Z9A2BDF';
const FRAGMENT = 'frg_01JQ8Z6B7P9R1T3V5X7Z9A2BDF';

const EMOTION = {
  schema: 'soul.memory.emotion.v1',
  vector: [0.1, -0.2, 0.3],
  labels: ['positive'],
};

const nodeDoc = {
  nodeId: NODE,
  personaId: PERSONA,
  sourceEventId: EVENT,
  kind: 'Experience',
  vividness: 0.5,
  accessibility: 0.5,
  stability: 0.5,
  salience: 0.5,
  subjectiveConfidence: 0.5,
  sourceImpression: 'direct',
  sourceGroup: null,
  causalRootId: null,
  emotionJson: EMOTION,
  subjectiveTime: 'today',
  contentEpoch: 1,
  stateVersion: 0,
  lifecycle: 'ACTIVE',
  createdAt: 1_731_700_000_000,
  updatedAt: 1_731_700_000_001,
};

const fragmentDoc = {
  fragmentId: FRAGMENT,
  personaId: PERSONA,
  nodeId: NODE,
  ordinal: 0,
  text: 'hello',
};

const edgeDoc = {
  edgeId: EDGE,
  personaId: PERSONA,
  srcId: NODE,
  dstId: NODE,
  relation: 'Episodic',
  weight: 0.5,
  gain: 1,
  decay: 0.9,
  directional: true,
  originGroup: null,
  confidence: 0.5,
  lastCoactivatedAt: null,
  stateVersion: 0,
};

const activeSetDoc = {
  personaId: PERSONA,
  baseEpoch: 1,
  nodes: [
    {
      nodeId: NODE,
      kind: 'Experience',
      activation: 0.7,
      sourceImpression: 'direct',
      emotionJson: EMOTION,
      subjectiveTime: 'today',
    },
  ],
  edges: [
    {
      edgeId: EDGE,
      srcId: NODE,
      dstId: NODE,
      relation: 'Episodic',
      activation: 0.3,
    },
  ],
  fragments: [{ fragmentId: FRAGMENT, nodeId: NODE, ordinal: 0, text: 'hello' }],
};

const proposalDoc = {
  personaId: PERSONA,
  sourceEventId: EVENT,
  baseVersion: 0,
  baseEpoch: 1,
  nodes: [
    {
      tempId: 'n1',
      kind: 'Experience',
      text: 'hello',
      sourceImpression: 'direct',
      emotionJson: EMOTION,
      subjectiveTime: 'today',
      vividness: 0.5,
    },
  ],
  edges: [
    {
      tempId: 'e1',
      fromTempId: 'n1',
      toTempId: 'n1',
      relation: 'Episodic',
      weight: 0.5,
      confidence: 0.5,
    },
  ],
};

const renderedDoc = {
  text: 'hello',
  sourceNodeIds: [NODE],
  truncated: false,
  personaId: PERSONA,
  baseEpoch: 1,
};

const gateRequestDoc = { personaId: PERSONA, recordId: 'fact-7f3a9c21' };
const gateResponseDoc = {
  personaId: PERSONA,
  recordId: 'fact-7f3a9c21',
  content: 'complete fact',
  sourceEventId: EVENT,
  createdAt: 1_731_700_000_000,
};

function ephemeralOf(id: string, ...path: string[]): unknown {
  let current: unknown = SCHEMAS[id as keyof typeof SCHEMAS];
  for (const key of path) {
    if (typeof current !== 'object' || current === null) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

describe('x-ephemeral strict-ajv registration (B1)', () => {
  it('registers the annotation keyword and still validates the field type', () => {
    const local = new Ajv({ allErrors: true, strict: true });
    local.addKeyword(EPHEMERAL_KEYWORD);
    const validate = local.compile({
      type: 'object',
      additionalProperties: false,
      properties: { text: { type: 'string', 'x-ephemeral': true } },
    });
    expect(validate({ text: 'x' })).toBe(true);
    expect(validate({ text: 1 })).toBe(false);
    expect(validate.errors?.map((error) => error.keyword)).toContain('type');
  });

  it('annotates every ephemeral field explicitly', () => {
    expect(ephemeralOf('soul.memory.fragment.v1', 'properties', 'text', 'x-ephemeral')).toBe(true);
    expect(
      ephemeralOf(
        'soul.memory.active_set.v1',
        'properties',
        'fragments',
        'items',
        'properties',
        'text',
        'x-ephemeral',
      ),
    ).toBe(true);
    expect(
      ephemeralOf(
        'soul.memory.encode.proposal.v1',
        'properties',
        'nodes',
        'items',
        'properties',
        'text',
        'x-ephemeral',
      ),
    ).toBe(true);
    expect(
      ephemeralOf('soul.factual.gate.response.v1', 'properties', 'content', 'x-ephemeral'),
    ).toBe(true);
    expect(ephemeralOf('soul.memory.rendered_view.v1', 'properties', 'text', 'x-ephemeral')).toBe(
      true,
    );
  });
});

describe('memory enums and open registry', () => {
  it('exposes the sealed enum vocabularies', () => {
    expect(SECURITY_MODES).toStrictEqual(['subjective_forgetting', 'complete_record']);
    expect(MEMORY_LIFECYCLES).toStrictEqual(['ACTIVE', 'FADING', 'ERASURE_PENDING', 'ERASED']);
    expect(SOURCE_IMPRESSIONS).toStrictEqual(['direct', 'heard', 'inferred', 'dream', 'unknown']);
    expect(SUBJECTIVE_TIMES).toStrictEqual(['today', 'recently', 'long_ago']);
    expect(EMOTION_LABELS).toStrictEqual(['positive', 'negative', 'neutral', 'mixed']);
    expect(isSecurityMode('complete_record')).toBe(true);
    expect(isSecurityMode('DRAFT')).toBe(false);
  });

  it('keeps kind/relation format open but membership explicit', () => {
    expect(MEMORY_KIND_SEEDS).toStrictEqual([
      'Experience',
      'Person',
      'Concept',
      'Emotion',
      'Event',
    ]);
    expect(MEMORY_RELATION_SEEDS).toStrictEqual([
      'Episodic',
      'Semantic',
      'Emotional',
      'Causal',
      'Temporal',
      'CoOccurrence',
    ]);
    expect(isMemoryKind('Experience')).toBe(true);
    expect(isMemoryKind('experience')).toBe(false);
    expect(isMemoryRelation('CoOccurrence')).toBe(true);
    expect(isRegisteredMemoryKind('Experience', MEMORY_KIND_SEEDS)).toBe(true);
    expect(isRegisteredMemoryKind('CustomKind', MEMORY_KIND_SEEDS)).toBe(false);
    expect(isRegisteredMemoryKind('CustomKind', ['CustomKind'])).toBe(true);
    expect(isRegisteredMemoryKind('', [''])).toBe(false);
    expect(isRegisteredMemoryRelation('CustomRelation', ['CustomRelation'])).toBe(true);
    expect(isRegisteredMemoryRelation('Episodic', [])).toBe(false);
  });

  it('defines the memory capability scopes', () => {
    expect(CAPABILITY_SCOPES).toStrictEqual(['memory:read', 'memory:propose', 'factual:gate']);
    expect(isCapabilityScope('memory:read')).toBe(true);
    expect(isCapabilityScope('stimulus:write')).toBe(false);
    expect(FACTUAL_GATE_CALLER_PATTERN).toBe('^[A-Za-z0-9._:-]{1,128}$');
    expect(FACTUAL_GATE_AUDIT_RESULTS).toStrictEqual(['granted', 'denied']);
  });
});

describe('memory wire schemas', () => {
  it('accepts complete full views and uses F1 edge names', () => {
    expect(isValid('soul.memory.node.v1', nodeDoc)).toBe(true);
    expect(isValid('soul.memory.fragment.v1', fragmentDoc)).toBe(true);
    expect(isValid('soul.memory.edge.v1', edgeDoc)).toBe(true);
    expect(isValid('soul.memory.emotion.v1', EMOTION)).toBe(true);
    expect(isValid('soul.memory.active_set.v1', activeSetDoc)).toBe(true);
    expect(isValid('soul.memory.read.request.v1', { personaId: PERSONA, limit: 20 })).toBe(true);
    expect(
      isValid('soul.memory.read.response.v1', { baseVersion: 0, activeSet: activeSetDoc }),
    ).toBe(true);
    expect(
      isValid('soul.memory.read.response.v1', {
        baseVersion: 0,
        activeSet: activeSetDoc,
        truncated: false,
        fragmentBudget: {
          maxFragments: 256,
          maxBytes: 262144,
          returnedFragments: 0,
          returnedBytes: 0,
          truncated: false,
        },
      }),
    ).toBe(true);
    expect(
      isValid('soul.memory.read.response.v1', {
        baseVersion: 0,
        activeSet: activeSetDoc,
        fragmentBudget: { maxFragments: 256, maxBytes: 0 },
      }),
    ).toBe(false);
    expect(
      isValid('soul.memory.read.response.v1', {
        baseVersion: 0,
        activeSet: activeSetDoc,
        unknown: true,
      }),
    ).toBe(false);
    expect(isValid('soul.memory.encode.proposal.v1', proposalDoc)).toBe(true);
    expect(isValid('soul.memory.rendered_view.v1', renderedDoc)).toBe(true);
    expect(isValid('soul.factual.gate.request.v1', gateRequestDoc)).toBe(true);
    expect(isValid('soul.factual.gate.response.v1', gateResponseDoc)).toBe(true);
  });

  it('enforces node nullability, contentEpoch >= 1 and group/id constraints', () => {
    expect(isValid('soul.memory.node.v1', { ...nodeDoc, sourceEventId: null })).toBe(true);
    expect(isValid('soul.memory.node.v1', { ...nodeDoc, contentEpoch: 0 })).toBe(false);
    expect(
      isValid('soul.memory.node.v1', { ...nodeDoc, sourceEventId: null, sourceImpression: null }),
    ).toBe(true);
    expect(isValid('soul.memory.node.v1', { ...nodeDoc, sourceGroup: 'bad group' })).toBe(false);
    expect(isValid('soul.memory.node.v1', { ...nodeDoc, causalRootId: PERSONA })).toBe(false);
    const { sourceEventId: _sourceEventId, ...withoutSourceEvent } = nodeDoc;
    void _sourceEventId;
    expect(isValid('soul.memory.node.v1', withoutSourceEvent)).toBe(false);
  });

  it('rejects extra content/key fields on fragments and edges', () => {
    expect(isValid('soul.memory.fragment.v1', { ...fragmentDoc, keyId: 'k' })).toBe(false);
    expect(isValid('soul.memory.fragment.v1', { ...fragmentDoc, text: null })).toBe(true);
    expect(isValid('soul.memory.edge.v1', { ...edgeDoc, fromNodeId: NODE })).toBe(false);
    expect(isValid('soul.memory.edge.v1', { ...edgeDoc, srcId: EDGE })).toBe(false);
  });

  it('accepts minItems=0 proposals and rejects system-side fields', () => {
    const empty = { ...proposalDoc, nodes: [], edges: [] };
    expect(isValid('soul.memory.encode.proposal.v1', empty)).toBe(true);
    expect(isValid('soul.memory.encode.proposal.v1', proposalDoc)).toBe(true);
    expect(
      isValid('soul.memory.encode.proposal.v1', {
        ...proposalDoc,
        nodes: [{ ...proposalDoc.nodes[0]!, lifecycle: 'ACTIVE' }],
      }),
    ).toBe(false);
    expect(
      isValid('soul.memory.encode.proposal.v1', {
        ...proposalDoc,
        nodes: [{ ...proposalDoc.nodes[0]!, nodeId: NODE }],
      }),
    ).toBe(false);
    expect(
      isValid('soul.memory.encode.proposal.v1', {
        ...proposalDoc,
        nodes: [{ ...proposalDoc.nodes[0]!, contentHash: 'deadbeef' }],
      }),
    ).toBe(false);
    expect(
      isValid('soul.memory.encode.proposal.v1', {
        ...proposalDoc,
        nodes: [{ tempId: 'n1', kind: 'Experience' }],
        edges: [],
      }),
    ).toBe(true);
  });

  it('rejects free-text emotion/time and invalid emotion shape', () => {
    expect(isValid('soul.memory.node.v1', { ...nodeDoc, subjectiveTime: 'yesterday' })).toBe(false);
    expect(
      isValid('soul.memory.node.v1', {
        ...nodeDoc,
        emotionJson: { schema: 'soul.memory.emotion.v1', vector: [0, 0, 0], labels: ['joy'] },
      }),
    ).toBe(false);
    expect(
      isValid('soul.memory.emotion.v1', {
        schema: 'soul.memory.emotion.v1',
        vector: [0, 0],
        labels: ['positive'],
      }),
    ).toBe(false);
    expect(
      isValid('soul.memory.emotion.v1', {
        schema: 'soul.memory.emotion.v1',
        vector: [0, 0, 0],
        labels: ['positive', 'positive'],
      }),
    ).toBe(false);
  });

  it('enforces read scope, baseVersion and active-set exposure', () => {
    expect(isValid('soul.memory.read.request.v1', { personaId: PERSONA, extra: true })).toBe(false);
    expect(isValid('soul.memory.read.request.v1', { personaId: PERSONA, limit: 129 })).toBe(false);
    expect(isValid('soul.memory.read.request.v1', { personaId: PERSONA })).toBe(true);
    expect(isValid('soul.memory.read.request.v1', { personaId: PERSONA, limit: 20 })).toBe(true);
    expect(isValid('soul.memory.read.request.v1', { personaId: PERSONA, seedNodeIds: [] })).toBe(
      true,
    );
    expect(
      isValid('soul.memory.read.request.v1', { personaId: PERSONA, seedMode: 'explicit' }),
    ).toBe(true);
    expect(
      isValid('soul.memory.read.request.v1', { personaId: PERSONA, seedMode: 'baseline' }),
    ).toBe(true);
    expect(
      isValid('soul.memory.read.request.v1', {
        personaId: PERSONA,
        seedMode: 'baseline',
        seedNodeIds: [NODE],
      }),
    ).toBe(true);
    expect(isValid('soul.memory.read.request.v1', { personaId: PERSONA, seedMode: 'auto' })).toBe(
      false,
    );
    expect(isValid('soul.memory.read.request.v1', { personaId: PERSONA, seedMode: null })).toBe(
      false,
    );
    expect(
      isValid('soul.memory.read.request.v1', { personaId: PERSONA, seedNodeIds: [NODE] }),
    ).toBe(true);
    const seedIds = Array.from(
      { length: 21 },
      (_, index) => `${NODE.slice(0, -1)}${'0123456789ABCDEFGHJKMNPQRST'[index]}`,
    );
    expect(
      isValid('soul.memory.read.request.v1', {
        personaId: PERSONA,
        seedNodeIds: seedIds.slice(0, 20),
      }),
    ).toBe(true);
    expect(
      isValid('soul.memory.read.request.v1', {
        personaId: PERSONA,
        seedNodeIds: seedIds,
      }),
    ).toBe(false);
    expect(
      isValid('soul.memory.read.request.v1', { personaId: PERSONA, seedNodeIds: [NODE, NODE] }),
    ).toBe(false);
    expect(
      isValid('soul.memory.read.request.v1', { personaId: PERSONA, seedNodeIds: ['psn_bad'] }),
    ).toBe(false);
    expect(
      isValid('soul.memory.read.request.v1', { personaId: PERSONA, seedNodeIds: 'mem_1' }),
    ).toBe(false);
    expect(isValid('soul.memory.read.response.v1', { activeSet: activeSetDoc })).toBe(false);
    const { baseEpoch: _baseEpoch, ...withoutBaseEpoch } = activeSetDoc;
    void _baseEpoch;
    expect(isValid('soul.memory.active_set.v1', withoutBaseEpoch)).toBe(false);
    expect(
      isValid('soul.memory.read.response.v1', { baseVersion: 0, activeSet: withoutBaseEpoch }),
    ).toBe(false);
    const { sourceImpression: _sourceImpression, ...withoutImpression } = activeSetDoc.nodes[0]!;
    void _sourceImpression;
    expect(
      isValid('soul.memory.active_set.v1', { ...activeSetDoc, nodes: [withoutImpression] }),
    ).toBe(false);
  });

  it('keeps gate responses closed and RenderedMemoryView exact', () => {
    expect(isValid('soul.factual.gate.response.v1', { ...gateResponseDoc, archiveRef: 'x' })).toBe(
      false,
    );
    expect(isValid('soul.memory.rendered_view.v1', { ...renderedDoc, extra: true })).toBe(false);
    expect(isValid('soul.memory.rendered_view.v1', { ...renderedDoc, locale: 'zh-CN' })).toBe(true);
    expect(
      isValid('soul.factual.gate.response.v1', { ...gateResponseDoc, content: undefined }),
    ).toBe(false);
  });
});

describe('new error codes', () => {
  it('maps HTTP status and never marks them retryable', () => {
    const expected: Record<string, number> = {
      memory_kind_unregistered: 400,
      memory_relation_unregistered: 400,
      factual_gate_denied: 403,
      memory_proposal_stale: 409,
    };
    for (const [code, status] of Object.entries(expected)) {
      expect(ERROR_HTTP_STATUS[code as keyof typeof ERROR_HTTP_STATUS]).toBe(status);
      expect(isRetryableErrorCode(code)).toBe(false);
      expect(ERROR_MESSAGES[code as keyof typeof ERROR_MESSAGES].length).toBeGreaterThan(0);
    }
    const denied = { error: { code: 'factual_gate_denied', message: 'factual gate denied' } };
    expect(denied.error.message).toBe(ERROR_MESSAGES.factual_gate_denied);
  });
});

describe('schema registry', () => {
  it('registers 34 schemas including two association messages and keeps ids one-to-one', () => {
    expect(Object.keys(SCHEMAS)).toHaveLength(34);
    expect(isValid('soul.memory.node.v1', nodeDoc)).toBe(true);
    expect(errorsFor('soul.memory.node.v1', { ...nodeDoc, contentEpoch: 0 })).toContain(
      'minimum/contentEpoch',
    );
  });
});

describe('SH-015 local semantic association protocol', () => {
  const receipt = 'a'.repeat(32);
  const selection = { seedMode: 'explicit', seedNodeIds: [NODE] };
  const request = { phase: 'prepare', personaId: PERSONA, selection };
  const resolved = { ...request, phase: 'resolve', receipt, scores: [0.92] };
  const accept = (x: unknown) => isValid('soul.memory.association.request.v1', x);
  it('takes only bounded selectors and calibrated scores on a single-use read', () => {
    expect(accept(request)).toBe(true);
    expect(accept({ ...resolved, emotion: [0.1, -0.1, 0] })).toBe(true);
    expect(accept({ ...request, selection: { seedMode: 'baseline' } })).toBe(true);
    for (const bad of [
      { ...request, query: 'private' },
      { ...request, scores: [1] },
      { ...request, selection: { seedMode: 'explicit', seedNodeIds: [] } },
      { ...request, selection: { seedMode: 'baseline', seedNodeIds: [NODE] } },
      { ...request, selection: { seedMode: 'explicit', seedNodeIds: [NODE, NODE] } },
      { ...resolved, receipt: 'abc' },
      { ...resolved, receipt: receipt + '\n' },
      { ...resolved, vector: [0, 1] },
      { ...resolved, scores: [1.1] },
      { ...resolved, scores: [-1] },
      { ...resolved, scores: Array(33).fill(0) },
      { ...resolved, emotion: [0, 2, 0] },
      { ...resolved, emotion: [0, 1] },
      { ...resolved, body: 'private' },
    ])
      expect(accept(bad)).toBe(false);
  });
  it('closes both response envelopes and annotates temporary plaintext', () => {
    const row = { nodeId: NODE, fragmentId: FRAGMENT, text: 'synthetic' };
    const common = { personaId: PERSONA, baseVersion: 0, baseEpoch: 1, receipt, truncated: false };
    const a = { ...common, phase: 'prepared', candidates: [row] };
    const b = {
      ...common,
      phase: 'resolved',
      hits: [{ ...row, activation: 0.8, semantic: true, emotion: false }],
    };
    const valid = (x: unknown) => isValid('soul.memory.association.response.v1', x);
    expect(valid(a)).toBe(true);
    expect(valid(b)).toBe(true);
    for (const bad of [
      { ...a, baseEpoch: 0 },
      { ...a, hits: [] },
      { ...a, candidates: [{ ...row, key: 'bad' }] },
      { ...b, hits: [row] },
      { ...b, hits: Array(4).fill(b.hits[0]) },
      { ...b, candidates: [] },
    ])
      expect(valid(bad)).toBe(false);
    expect(JSON.stringify(SCHEMAS['soul.memory.association.response.v1'])).toContain(
      '"x-ephemeral":true',
    );
  });
});

describe('FactualRecordId option A', () => {
  it('accepts opaque tokens without a new prefix and rejects prose/paths', () => {
    expect(isFactualRecordId('fact-7f3a9c21')).toBe(true);
    expect(isFactualRecordId('archive.2026:0001')).toBe(true);
    expect(parseFactualRecordId('fact-7f3a9c21')).toBe('fact-7f3a9c21');
    expect(parseFactualRecordId('fact 7f3a')).toBeNull();
    expect(isFactualRecordId('')).toBe(false);
    expect(isFactualRecordId('fact/7f3a')).toBe(false);
    expect(isFactualRecordId('x'.repeat(129))).toBe(false);
    expect(isFactualRecordId(42)).toBe(false);
  });
});
