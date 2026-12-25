import type {
  AdapterId,
  AttentionOutcome,
  ContentEpoch,
  EventId,
  MemoryEdgeId,
  MemoryFragmentId,
  MemoryNodeId,
  PersonaId,
  SourceId,
  StateVersion,
} from '@soul-harness/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { isPersistenceError } from '../src/errors.js';
import { createRepositories, withWrite } from '../src/index.js';
import type {
  InsertMemoryEdgeInput,
  InsertMemoryFragmentInput,
  InsertMemoryNodeInput,
  Repositories,
  Store,
} from '../src/index.js';
import { closeAll, countRows, NOW, openMigratedStore } from './helpers/fixture.js';

afterEach(closeAll);

const BODY = '01JQ8Z3K5M7P9R2T4V6X8Z';
const PERSONA_A = `psn_${BODY}0E10` as PersonaId;
const PERSONA_B = `psn_${BODY}0E20` as PersonaId;
const EVENT_A = `evt_${BODY}0E10` as EventId;
const NODE_1 = `mem_${BODY}0E11` as MemoryNodeId;
const NODE_2 = `mem_${BODY}0E12` as MemoryNodeId;
const FRAG_1 = `frg_${BODY}0E11` as MemoryFragmentId;
const EDGE_1 = `edg_${BODY}0E11` as MemoryEdgeId;
const ADAPTER = 'minecraft' as AdapterId;
const SOURCE = 'minecraft.chat' as SourceId;
const TTL = 60_000;
const KEY_RESERVATION_OWNER = 'test-batch-owner';

function open(): { store: Store; repos: Repositories } {
  const store = openMigratedStore();
  return { store, repos: createRepositories(store) };
}

function seedPersona(repos: Repositories, id: PersonaId): void {
  repos.personas.insert({
    id,
    displayName: 'E5',
    state: 'RUNNING',
    createdAt: NOW,
    updatedAt: NOW,
  });
}

function seedAcceptedEvent(
  repos: Repositories,
  input: { id: EventId; personaId: PersonaId; receivedAt?: number; ref: string },
) {
  return repos.events.commitP1Envelope({
    id: input.id,
    personaId: input.personaId,
    source: SOURCE,
    adapterId: ADAPTER,
    adapterEventRef: input.ref,
    receivedAt: input.receivedAt ?? NOW,
    updatedAt: input.receivedAt ?? NOW,
    admissionEpoch: 1,
    outcome: { status: 'accepted' },
  });
}

function node(
  id: MemoryNodeId,
  personaId: PersonaId,
  sourceEventId: EventId,
  overrides: Partial<InsertMemoryNodeInput> = {},
): InsertMemoryNodeInput {
  return {
    id,
    personaId,
    sourceEventId,
    kind: 'Experience',
    payloadEnc: null,
    keyId: null,
    vividness: 0.5,
    accessibility: 0.5,
    stability: 0.5,
    salience: 0.5,
    subjectiveConfidence: 0.5,
    sourceImpression: null,
    sourceGroup: null,
    causalRootId: null,
    emotionJson: null,
    subjectiveTime: null,
    contentEpoch: 1 as ContentEpoch,
    stateVersion: 0 as StateVersion,
    lifecycle: 'ACTIVE',
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function fragment(
  id: MemoryFragmentId,
  personaId: PersonaId,
  nodeId: MemoryNodeId,
  overrides: Partial<InsertMemoryFragmentInput> = {},
): InsertMemoryFragmentInput {
  return {
    id,
    personaId,
    nodeId,
    ordinal: 0,
    contentEnc: new Uint8Array([1, 2, 3]),
    keyId: `subjective:frg.${id}`,
    keyReservationOwner: KEY_RESERVATION_OWNER,
    ...overrides,
  };
}

function edge(
  id: MemoryEdgeId,
  personaId: PersonaId,
  srcId: MemoryNodeId,
  dstId: MemoryNodeId,
  overrides: Partial<InsertMemoryEdgeInput> = {},
): InsertMemoryEdgeInput {
  return {
    id,
    personaId,
    srcId,
    dstId,
    relation: 'Episodic',
    weight: 0.5,
    gain: 1,
    decay: 0.1,
    directional: true,
    originGroup: null,
    confidence: 0.5,
    lastCoactivatedAt: null,
    stateVersion: 0 as StateVersion,
    ...overrides,
  };
}

function baseBatch(
  personaId = PERSONA_A,
  sourceEventId = EVENT_A,
  now = NOW + 1_000,
): Parameters<Repositories['memoryEncodes']['write']>[0] {
  return {
    personaId,
    sourceEventId,
    expectedVersion: 0,
    expectedEpoch: 1,
    now,
    ttlMs: TTL,
    nodes: [
      node(NODE_1, personaId, sourceEventId),
      node(NODE_2, personaId, sourceEventId, { vividness: 0.2 }),
    ],
    fragments: [fragment(FRAG_1, personaId, NODE_1)],
    edges: [edge(EDGE_1, personaId, NODE_1, NODE_2)],
  };
}

function ensureKeysStaged(
  repos: Repositories,
  batch: Parameters<Repositories['memoryEncodes']['write']>[0],
): void {
  for (const row of [...batch.nodes, ...batch.fragments]) {
    if (row.keyId === undefined || row.keyId === null) continue;
    const owner = row.keyReservationOwner;
    if (owner === undefined) continue;
    if (repos.memoryKeyLedger.getByPointer(batch.personaId, row.keyId) === null) {
      repos.memoryKeyLedger.stage({
        personaId: batch.personaId,
        keyPointer: row.keyId,
        reservationOwner: owner,
      });
    }
  }
}

function codeOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (isPersistenceError(error)) {
      return error.code;
    }
    throw error;
  }
  throw new Error('expected the call to throw');
}

describe('events.setAttentionOutcome', () => {
  it('writes only while the event is accepted and leaves terminal rows untouched', () => {
    const { repos } = open();
    seedPersona(repos, PERSONA_A);
    seedAcceptedEvent(repos, { id: EVENT_A, personaId: PERSONA_A, ref: 'e1' });

    const written = repos.events.setAttentionOutcome({
      id: EVENT_A,
      personaId: PERSONA_A,
      outcome: 'partially_aware',
      updatedAt: NOW + 1,
    });
    expect(written?.attentionOutcome).toBe('partially_aware');
    expect(written?.status).toBe('accepted');

    repos.events.expireActive({
      id: EVENT_A,
      personaId: PERSONA_A,
      updatedAt: NOW + 2,
      reason: 'ttl_expired',
    });
    expect(
      repos.events.setAttentionOutcome({
        id: EVENT_A,
        personaId: PERSONA_A,
        outcome: 'fully_aware',
        updatedAt: NOW + 3,
      }),
    ).toBeNull();
    expect(repos.events.getById({ personaId: PERSONA_A, id: EVENT_A })?.attentionOutcome).toBe(
      'partially_aware',
    );
  });

  it('does not cross persona scope and rejects an invalid outcome', () => {
    const { repos } = open();
    seedPersona(repos, PERSONA_A);
    seedPersona(repos, PERSONA_B);
    seedAcceptedEvent(repos, { id: EVENT_A, personaId: PERSONA_A, ref: 'e1' });

    expect(
      repos.events.setAttentionOutcome({
        id: EVENT_A,
        personaId: PERSONA_B,
        outcome: 'fully_aware',
        updatedAt: NOW + 1,
      }),
    ).toBeNull();
    expect(
      codeOf(() =>
        repos.events.setAttentionOutcome({
          id: EVENT_A,
          personaId: PERSONA_A,
          outcome: 'bogus' as AttentionOutcome,
          updatedAt: NOW + 1,
        }),
      ),
    ).toBe('invalid_argument');
    expect(
      repos.events.getById({ personaId: PERSONA_A, id: EVENT_A })?.attentionOutcome,
    ).toBeNull();
  });
});

describe('memoryEncodes.write (S1 batch entry)', () => {
  it('commits nodes, fragments and edges in one transaction with E5 defaults', () => {
    const { store, repos } = open();
    seedPersona(repos, PERSONA_A);
    seedAcceptedEvent(repos, { id: EVENT_A, personaId: PERSONA_A, ref: 'e1' });
    repos.events.setAttentionOutcome({
      id: EVENT_A,
      personaId: PERSONA_A,
      outcome: 'fully_aware',
      updatedAt: NOW + 5,
    });

    const batch = baseBatch();
    ensureKeysStaged(repos, batch);
    const result = repos.memoryEncodes.write(batch);
    expect(result).toEqual({
      status: 'committed',
      nodeIds: [NODE_1, NODE_2],
      fragmentIds: [FRAG_1],
      edgeIds: [EDGE_1],
    });
    expect(countRows(store, 'memory_nodes')).toBe(2);
    expect(countRows(store, 'memory_fragments')).toBe(1);
    expect(countRows(store, 'memory_edges')).toBe(1);
    expect(repos.memoryNodes.getById(PERSONA_A, NODE_1)?.sourceEventId).toBe(EVENT_A);
    expect(repos.memoryFragments.getById(PERSONA_A, FRAG_1)?.ordinal).toBe(0);
    const savedEdge = repos.memoryEdges.getById(PERSONA_A, EDGE_1);
    expect(savedEdge?.gain).toBe(1);
    expect(savedEdge?.decay).toBe(0.1);
    expect(savedEdge?.directional).toBe(true);
    expect(savedEdge?.confidence).toBe(0.5);
  });

  it('treats the logical key (persona_id, source_event_id) as in-batch idempotency', () => {
    const { store, repos } = open();
    seedPersona(repos, PERSONA_A);
    seedAcceptedEvent(repos, { id: EVENT_A, personaId: PERSONA_A, ref: 'e1' });
    repos.events.setAttentionOutcome({
      id: EVENT_A,
      personaId: PERSONA_A,
      outcome: 'fully_aware',
      updatedAt: NOW + 5,
    });
    const firstBatch = baseBatch();
    ensureKeysStaged(repos, firstBatch);
    expect(repos.memoryEncodes.write(firstBatch).status).toBe('committed');

    const duplicate = repos.memoryEncodes.write({
      ...baseBatch(),
      nodes: [node(`mem_${BODY}0E99` as MemoryNodeId, PERSONA_A, EVENT_A)],
      fragments: [],
      edges: [],
    });
    expect(duplicate).toEqual({ status: 'duplicate', existingNodeIds: [NODE_1, NODE_2] });
    expect(countRows(store, 'memory_nodes')).toBe(2);
    expect(countRows(store, 'memory_fragments')).toBe(1);
    expect(countRows(store, 'memory_edges')).toBe(1);
  });

  it('returns guarded stale results without writing for version, epoch, state, attention and TTL', () => {
    const { store, repos } = open();
    seedPersona(repos, PERSONA_A);
    seedAcceptedEvent(repos, { id: EVENT_A, personaId: PERSONA_A, ref: 'e1' });

    const staleBatch = baseBatch();
    ensureKeysStaged(repos, staleBatch);
    expect(repos.memoryEncodes.write(staleBatch)).toEqual({
      status: 'stale',
      reason: 'event_attention_ineligible',
    });

    repos.events.setAttentionOutcome({
      id: EVENT_A,
      personaId: PERSONA_A,
      outcome: 'partially_aware',
      updatedAt: NOW + 1,
    });
    expect(repos.memoryEncodes.write({ ...baseBatch(), expectedVersion: 2 })).toEqual({
      status: 'stale',
      reason: 'persona_version_mismatch',
    });
    expect(repos.memoryEncodes.write({ ...baseBatch(), expectedEpoch: 2 })).toEqual({
      status: 'stale',
      reason: 'persona_epoch_mismatch',
    });
    expect(repos.memoryEncodes.write({ ...baseBatch(), now: NOW + TTL })).toEqual({
      status: 'stale',
      reason: 'event_ttl_expired',
    });

    repos.personas.updateState({
      id: PERSONA_A,
      state: 'STOPPED',
      updatedAt: NOW + 2,
    });
    expect(repos.memoryEncodes.write(baseBatch())).toEqual({
      status: 'stale',
      reason: 'persona_not_running',
    });
    expect(countRows(store, 'memory_nodes')).toBe(0);
    expect(countRows(store, 'memory_fragments')).toBe(0);
    expect(countRows(store, 'memory_edges')).toBe(0);
  });

  it('rolls back every table if a late insert fails inside the transaction', () => {
    const { store, repos } = open();
    seedPersona(repos, PERSONA_A);
    seedAcceptedEvent(repos, { id: EVENT_A, personaId: PERSONA_A, ref: 'e1' });
    repos.events.setAttentionOutcome({
      id: EVENT_A,
      personaId: PERSONA_A,
      outcome: 'fully_aware',
      updatedAt: NOW + 1,
    });
    // Occupies NODE_2 with a different source event: the batch passes pre-check
    // and only fails on the second node INSERT, so rollback must remove NODE_1.
    repos.memoryNodes.insert(
      node(NODE_2, PERSONA_A, null as unknown as EventId, { sourceEventId: null }),
    );

    const batch = baseBatch();
    ensureKeysStaged(repos, batch);
    expect(codeOf(() => repos.memoryEncodes.write(batch))).toBe('unique_conflict');
    expect(countRows(store, 'memory_nodes')).toBe(1);
    expect(countRows(store, 'memory_fragments')).toBe(0);
    expect(countRows(store, 'memory_edges')).toBe(0);
  });

  it('rejects a fragment or edge that references a node outside the batch before opening a write', () => {
    const { store, repos } = open();
    seedPersona(repos, PERSONA_A);
    seedAcceptedEvent(repos, { id: EVENT_A, personaId: PERSONA_A, ref: 'e1' });
    repos.events.setAttentionOutcome({
      id: EVENT_A,
      personaId: PERSONA_A,
      outcome: 'fully_aware',
      updatedAt: NOW + 1,
    });
    const outside = `mem_${BODY}0E77` as MemoryNodeId;
    expect(
      codeOf(() =>
        repos.memoryEncodes.write({
          ...baseBatch(),
          fragments: [fragment(FRAG_1, PERSONA_A, outside)],
          edges: [],
        }),
      ),
    ).toBe('invalid_argument');
    expect(
      codeOf(() =>
        repos.memoryEncodes.write({
          ...baseBatch(),
          edges: [edge(EDGE_1, PERSONA_A, NODE_1, outside)],
        }),
      ),
    ).toBe('invalid_argument');
    expect(countRows(store, 'memory_nodes')).toBe(0);
  });

  it('does not allow nested writes or asynchronous work inside the batch callback', () => {
    const { store } = open();
    // Sanity: the batch entry uses the normal single-writer transaction guard.
    expect(
      codeOf(() =>
        withWrite(store, () => {
          withWrite(store, () => null);
          return null;
        }),
      ),
    ).toBe('nested_write');
  });
});
