import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  ContentEpoch,
  EmotionJson,
  EventId,
  MemoryEdgeId,
  MemoryFragmentId,
  MemoryNodeId,
  PersonaId,
  StateVersion,
} from '@soul-harness/contracts';

import { databaseOf } from '../src/db/store.js';
import { PersistenceError } from '../src/errors.js';
import {
  createRepositories,
  isKeyPointer,
  isKeyPointerFor,
  MAX_ACTIVATION_SNAPSHOT_ENTRIES,
  migrate,
  openStore,
  withWrite,
} from '../src/index.js';
import type { InsertMemoryNodeInput, MemoryNodePatch, Repositories, Store } from '../src/index.js';
import { P1_TABLE_COLUMNS } from '../src/migrations/expected-schema.js';
import { dbPathIn, makeTempDir, removeTempDir } from './helpers/temp.js';

const PERSONA_A = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC' as PersonaId;
const PERSONA_B = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABD' as PersonaId;
const PERSONA_MISSING = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABE' as PersonaId;

const NODE_A = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0ABC' as MemoryNodeId;
const NODE_B = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0ABD' as MemoryNodeId;
const NODE_C = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0ABE' as MemoryNodeId;
const NODE_MISSING = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0ABF' as MemoryNodeId;

const FRAG_A = 'frg_01JQ8Z3K5M7P9R2T4V6X8Z0ABC' as MemoryFragmentId;
const FRAG_B = 'frg_01JQ8Z3K5M7P9R2T4V6X8Z0ABD' as MemoryFragmentId;
const FRAG_C = 'frg_01JQ8Z3K5M7P9R2T4V6X8Z0ABE' as MemoryFragmentId;

const EDGE_A = 'edg_01JQ8Z3K5M7P9R2T4V6X8Z0ABC' as MemoryEdgeId;
const EDGE_B = 'edg_01JQ8Z3K5M7P9R2T4V6X8Z0ABD' as MemoryEdgeId;
const EDGE_C = 'edg_01JQ8Z3K5M7P9R2T4V6X8Z0ABE' as MemoryEdgeId;

const EVENT_A = 'evt_01JQ8Z3K5M7P9R2T4V6X8Z0ABC' as EventId;

const CIPHERTEXT = new Uint8Array([1, 2, 3, 250, 0, 128]);
const SUBJECTIVE_KEY = 'subjective:key-00000001';
const FACTUAL_KEY = 'factual:key-00000001';
const EMOTION: EmotionJson = {
  schema: 'soul.memory.emotion.v1',
  vector: [0.25, -0.5, 1],
  labels: ['positive', 'mixed'],
};

const dirs: string[] = [];
const stores: Store[] = [];

let store: Store;
let repos: Repositories;

function errorCode(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    return error instanceof PersistenceError ? error.code : 'unexpected';
  }
  return undefined;
}

function seedPersona(id: PersonaId): void {
  repos.personas.insert({
    id,
    displayName: id,
    state: 'RUNNING',
    createdAt: 10,
    updatedAt: 10,
  });
}

function baseNode(overrides: Partial<InsertMemoryNodeInput> = {}): InsertMemoryNodeInput {
  return {
    id: NODE_A,
    personaId: PERSONA_A,
    sourceEventId: EVENT_A,
    kind: 'EventMemory',
    payloadEnc: CIPHERTEXT,
    keyId: null,
    vividness: 0.5,
    accessibility: 0.4,
    stability: 0.6,
    salience: 0.7,
    subjectiveConfidence: 0.8,
    sourceImpression: 'direct',
    sourceGroup: 'group-1',
    causalRootId: null,
    emotionJson: EMOTION,
    subjectiveTime: 'today',
    contentEpoch: 1 as ContentEpoch,
    stateVersion: 0 as StateVersion,
    lifecycle: 'ACTIVE',
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

function insertKeyedNode(
  overrides: Partial<InsertMemoryNodeInput> = {},
): ReturnType<Repositories['memoryNodes']['insert']> {
  const owner = 'test-owner-node';
  const keyId = SUBJECTIVE_KEY;
  repos.memoryKeyLedger.stage({
    personaId: PERSONA_A,
    keyPointer: keyId,
    reservationOwner: owner,
  });
  return repos.memoryNodes.insert(baseNode({ ...overrides, keyId, keyReservationOwner: owner }));
}

function seedTwoNodes(): void {
  repos.memoryNodes.insert(baseNode());
  repos.memoryNodes.insert(
    baseNode({
      id: NODE_B,
      sourceEventId: null,
      payloadEnc: new Uint8Array([9]),
      keyId: null,
      causalRootId: NODE_A,
    }),
  );
}

function columnsOf(table: string): string[] {
  return databaseOf(store)
    .prepare('SELECT name FROM pragma_table_info(?) ORDER BY cid')
    .all(table)
    .map((row) => String((row as { name: unknown }).name));
}

beforeEach(() => {
  const dir = makeTempDir();
  dirs.push(dir);
  store = openStore({ file: dbPathIn(dir) });
  stores.push(store);
  migrate(store);
  repos = createRepositories(store);
  seedPersona(PERSONA_A);
  seedPersona(PERSONA_B);
});

afterEach(() => {
  while (stores.length > 0) {
    (stores.pop() as Store).close();
  }
  while (dirs.length > 0) {
    removeTempDir(dirs.pop() as string);
  }
});

describe('memory_nodes repository', () => {
  it('defaults legacy and new personas to mode 1 and enforces the CHECK', () => {
    const person = repos.personas.getById(PERSONA_A);
    expect(person?.securityMode).toBe('subjective_forgetting');
    expect(
      errorCode(() =>
        withWrite(store, (tx) => {
          tx.prepare('UPDATE personas SET security_mode = ? WHERE id = ?').run('bogus', PERSONA_A);
        }),
      ),
    ).toBe('check_violation');
  });

  it('keeps ciphertext bytes, key pointer and emotion JSON on the storage row', () => {
    const created = insertKeyedNode();

    expect(created.id).toBe(NODE_A);
    expect(created).not.toHaveProperty('nodeId');
    expect(Array.from(created.payloadEnc ?? [])).toStrictEqual([1, 2, 3, 250, 0, 128]);
    expect(created.keyId).toBe(SUBJECTIVE_KEY);
    expect(created.emotionJson).toStrictEqual(EMOTION);
    expect(repos.memoryNodes.getById(PERSONA_A, NODE_A)).toStrictEqual(created);

    const raw = databaseOf(store)
      .prepare('SELECT emotion_json FROM memory_nodes WHERE id = ?')
      .get(NODE_A) as { emotion_json: string };
    expect(JSON.parse(raw.emotion_json)).toMatchObject({ schema: 'soul.memory.emotion.v1' });
  });

  it('stores no key material columns', () => {
    expect(columnsOf('memory_nodes')).toStrictEqual([...P1_TABLE_COLUMNS.memory_nodes]);
    expect(columnsOf('memory_fragments')).toStrictEqual([...P1_TABLE_COLUMNS.memory_fragments]);
    for (const forbidden of ['key_material', 'key_bytes', 'wrapped_key', 'key_path']) {
      expect(columnsOf('memory_nodes')).not.toContain(forbidden);
    }
  });

  it('accepts nullable fields as null', () => {
    const created = repos.memoryNodes.insert(
      baseNode({
        sourceEventId: null,
        payloadEnc: null,
        keyId: null,
        sourceImpression: null,
        sourceGroup: null,
        causalRootId: null,
        emotionJson: null,
        subjectiveTime: null,
      }),
    );
    expect(created.payloadEnc).toBeNull();
    expect(created.keyId).toBeNull();
    expect(created.emotionJson).toBeNull();
    expect(created.sourceEventId).toBeNull();
  });

  it('rejects cross-domain pointers, raw key strings and malformed input', () => {
    expect(isKeyPointer(SUBJECTIVE_KEY)).toBe(true);
    expect(isKeyPointerFor('subjective', SUBJECTIVE_KEY)).toBe(true);
    expect(isKeyPointerFor('factual', SUBJECTIVE_KEY)).toBe(false);

    expect(errorCode(() => repos.memoryNodes.insert(baseNode({ keyId: FACTUAL_KEY })))).toBe(
      'invalid_argument',
    );
    expect(errorCode(() => repos.memoryNodes.insert(baseNode({ keyId: 'raw-secret-key' })))).toBe(
      'invalid_argument',
    );
    expect(errorCode(() => repos.memoryNodes.insert(baseNode({ vividness: 2 })))).toBe(
      'invalid_argument',
    );
    expect(errorCode(() => repos.memoryNodes.insert(baseNode({ id: 'not-an-id' as never })))).toBe(
      'invalid_identifier',
    );
    expect(
      errorCode(() =>
        repos.memoryNodes.insert({
          ...baseNode(),
          emotionJson: { ...EMOTION, schema: 'wrong' } as unknown as EmotionJson,
        }),
      ),
    ).toBe('invalid_json_column');
  });

  it('enforces lifecycle CHECK, persona FK and nullable non-unique source_event_id', () => {
    expect(
      errorCode(() =>
        withWrite(store, (tx) => {
          tx.prepare(
            `INSERT INTO memory_nodes
               (id, persona_id, kind, vividness, accessibility, stability, salience,
                subjective_confidence, content_epoch, state_version, lifecycle, created_at, updated_at)
             VALUES (?, ?, 'EventMemory', 0.5, 0.5, 0.5, 0.5, 0.5, 1, 0, 'BOGUS', 1, 1)`,
          ).run(NODE_A, PERSONA_A);
        }),
      ),
    ).toBe('check_violation');

    expect(
      errorCode(() => repos.memoryNodes.insert(baseNode({ personaId: PERSONA_MISSING }))),
    ).toBe('foreign_key_violation');

    repos.memoryNodes.insert(baseNode({ id: NODE_A, sourceEventId: EVENT_A }));
    // Same source_event_id is allowed more than once; null is allowed too.
    expect(() =>
      repos.memoryNodes.insert(baseNode({ id: NODE_B, sourceEventId: EVENT_A })),
    ).not.toThrow();
    expect(() =>
      repos.memoryNodes.insert(baseNode({ id: NODE_C, sourceEventId: null })),
    ).not.toThrow();
  });

  it('runs guarded version CAS on state_version and content_epoch', () => {
    repos.memoryNodes.insert(baseNode());

    const updated = repos.memoryNodes.updateCas({
      personaId: PERSONA_A,
      id: NODE_A,
      expectedStateVersion: 0 as StateVersion,
      expectedContentEpoch: 1 as ContentEpoch,
      changes: {
        vividness: 0.9,
        lifecycle: 'FADING',
        contentEpoch: 2 as ContentEpoch,
        payloadEnc: new Uint8Array([7, 8]),
        keyId: null,
      },
      updatedAt: 2000,
    });
    expect(updated).not.toBeNull();
    expect(updated?.retiredKeyPointer).toBeNull();
    expect(updated?.updated.stateVersion).toBe(1);
    expect(updated?.updated.contentEpoch).toBe(2);
    expect(updated?.updated.vividness).toBe(0.9);
    expect(updated?.updated.lifecycle).toBe('FADING');
    expect(updated?.updated.keyId).toBeNull();
    expect(Array.from(updated?.updated.payloadEnc ?? [])).toStrictEqual([7, 8]);
    expect(updated?.updated.updatedAt).toBe(2000);

    // Stale state_version: zero changes, row untouched.
    expect(
      repos.memoryNodes.updateCas({
        personaId: PERSONA_A,
        id: NODE_A,
        expectedStateVersion: 0 as StateVersion,
        changes: { vividness: 0.1 },
        updatedAt: 3000,
      }),
    ).toBeNull();
    expect(repos.memoryNodes.getById(PERSONA_A, NODE_A)?.vividness).toBe(0.9);

    // Stale content_epoch fence blocks the write even with the current state_version.
    expect(
      repos.memoryNodes.updateCas({
        personaId: PERSONA_A,
        id: NODE_A,
        expectedStateVersion: 1 as StateVersion,
        expectedContentEpoch: 1 as ContentEpoch,
        changes: { vividness: 0.1 },
        updatedAt: 3000,
      }),
    ).toBeNull();

    // Cross-persona CAS cannot touch A's row.
    expect(
      repos.memoryNodes.updateCas({
        personaId: PERSONA_B,
        id: NODE_A,
        expectedStateVersion: 1 as StateVersion,
        changes: { vividness: 0.1 },
        updatedAt: 3000,
      }),
    ).toBeNull();

    expect(
      errorCode(() =>
        repos.memoryNodes.updateCas({
          personaId: PERSONA_A,
          id: NODE_A,
          expectedStateVersion: 1 as StateVersion,
          changes: { contentEpoch: 3 as ContentEpoch },
          updatedAt: 3000,
        }),
      ),
    ).toBe('invalid_argument');
    expect(
      errorCode(() =>
        repos.memoryNodes.updateCas({
          personaId: PERSONA_A,
          id: NODE_A,
          expectedStateVersion: 1 as StateVersion,
          expectedContentEpoch: 2 as ContentEpoch,
          changes: { contentEpoch: 4 as ContentEpoch },
          updatedAt: 3000,
        }),
      ),
    ).toBe('invalid_argument');
    expect(
      errorCode(() =>
        repos.memoryNodes.updateCas({
          personaId: PERSONA_A,
          id: NODE_A,
          expectedStateVersion: 1 as StateVersion,
          changes: {},
          updatedAt: 3000,
        }),
      ),
    ).toBe('invalid_argument');
    expect(
      errorCode(() =>
        repos.memoryNodes.updateCas({
          personaId: PERSONA_A,
          id: NODE_A,
          expectedStateVersion: 1 as StateVersion,
          changes: { id: NODE_B } as unknown as MemoryNodePatch,
          updatedAt: 3000,
        }),
      ),
    ).toBe('invalid_argument');
  });

  it('pages by id keyset, filters by lifecycle and limits page size', () => {
    repos.memoryNodes.insert(baseNode());
    repos.memoryNodes.insert(baseNode({ id: NODE_B, lifecycle: 'FADING' }));
    repos.memoryNodes.insert(baseNode({ id: NODE_C }));

    expect(
      repos.memoryNodes.listPageByPersona({ personaId: PERSONA_A, limit: 2 }).map((r) => r.id),
    ).toStrictEqual([NODE_A, NODE_B]);
    expect(
      repos.memoryNodes
        .listPageByPersona({ personaId: PERSONA_A, afterId: NODE_B, limit: 2 })
        .map((r) => r.id),
    ).toStrictEqual([NODE_C]);
    expect(
      repos.memoryNodes
        .listPageByPersona({ personaId: PERSONA_A, lifecycle: 'FADING' })
        .map((r) => r.id),
    ).toStrictEqual([NODE_B]);
    expect(repos.memoryNodes.listPageByPersona({ personaId: PERSONA_B })).toStrictEqual([]);
    expect(
      errorCode(() => repos.memoryNodes.listPageByPersona({ personaId: PERSONA_A, limit: 0 })),
    ).toBe('invalid_argument');
    expect(
      errorCode(() => repos.memoryNodes.listPageByPersona({ personaId: PERSONA_A, limit: 501 })),
    ).toBe('invalid_argument');
    expect(
      errorCode(() =>
        repos.memoryNodes.listPageByPersona({ personaId: PERSONA_A, afterId: 'bad' as never }),
      ),
    ).toBe('invalid_argument');
  });

  it('isolates personas on get/delete and preserves transaction guards', () => {
    repos.memoryNodes.insert(baseNode());

    expect(repos.memoryNodes.getById(PERSONA_B, NODE_A)).toBeNull();
    expect(repos.memoryNodes.deleteById(PERSONA_B, NODE_A)).toEqual({
      deleted: false,
      retiredKeyPointer: null,
    });
    expect(repos.memoryNodes.deleteById(PERSONA_A, NODE_A)).toEqual({
      deleted: true,
      retiredKeyPointer: null,
    });
    expect(repos.memoryNodes.getById(PERSONA_A, NODE_A)).toBeNull();

    expect(errorCode(() => repos.memoryNodes.insert(baseNode()))).toBeUndefined();
    expect(
      errorCode(() => withWrite(store, () => repos.memoryNodes.insert(baseNode({ id: NODE_B })))),
    ).toBe('nested_write');
  });

  it('reports store_closed on a closed store', () => {
    const closedDir = makeTempDir();
    dirs.push(closedDir);
    const closed = openStore({ file: dbPathIn(closedDir) });
    migrate(closed);
    const closedRepos = createRepositories(closed);
    closed.close();

    expect(errorCode(() => closedRepos.memoryNodes.getById(PERSONA_A, NODE_A))).toBe(
      'store_closed',
    );
    expect(errorCode(() => closedRepos.memoryNodes.getById(PERSONA_A, NODE_A))).toBe(
      'store_closed',
    );
  });
});

describe('memory_fragments repository', () => {
  it('enforces (node_id, ordinal) uniqueness (Owner R1), FK and ordering', () => {
    repos.memoryNodes.insert(baseNode());
    const fragmentOwner = 'test-owner-fragment';
    repos.memoryKeyLedger.stage({
      personaId: PERSONA_A,
      keyPointer: SUBJECTIVE_KEY,
      reservationOwner: fragmentOwner,
    });

    const first = repos.memoryFragments.insert({
      id: FRAG_A,
      personaId: PERSONA_A,
      nodeId: NODE_A,
      ordinal: 1,
      contentEnc: new Uint8Array([1, 2]),
      keyId: SUBJECTIVE_KEY,
      keyReservationOwner: fragmentOwner,
    });
    expect(Array.from(first.contentEnc ?? [])).toStrictEqual([1, 2]);
    expect(first.keyId).toBe(SUBJECTIVE_KEY);

    repos.memoryFragments.insert({
      id: FRAG_B,
      personaId: PERSONA_A,
      nodeId: NODE_A,
      ordinal: 2,
    });
    expect(
      errorCode(() =>
        repos.memoryFragments.insert({
          id: FRAG_C,
          personaId: PERSONA_A,
          nodeId: NODE_A,
          ordinal: 1,
        }),
      ),
    ).toBe('unique_conflict');

    expect(repos.memoryFragments.listByNode(PERSONA_A, NODE_A).map((r) => r.id)).toStrictEqual([
      FRAG_A,
      FRAG_B,
    ]);
    expect(
      errorCode(() =>
        repos.memoryFragments.insert({
          id: FRAG_C,
          personaId: PERSONA_A,
          nodeId: NODE_MISSING,
          ordinal: 1,
        }),
      ),
    ).toBe('foreign_key_violation');
    expect(
      errorCode(() =>
        repos.memoryFragments.insert({
          id: FRAG_C,
          personaId: PERSONA_A,
          nodeId: NODE_A,
          ordinal: 3,
          keyId: FACTUAL_KEY,
        }),
      ),
    ).toBe('invalid_argument');

    expect(repos.memoryFragments.getById(PERSONA_B, FRAG_A)).toBeNull();
    expect(repos.memoryFragments.deleteById(PERSONA_B, FRAG_A)).toBe(false);
    expect(repos.memoryFragments.deleteById(PERSONA_A, FRAG_A)).toBe(true);
    expect(repos.memoryFragments.getById(PERSONA_A, FRAG_A)).toBeNull();
  });
});

describe('memory_edges repository', () => {
  it('round-trips directional booleans, enforces FKs and runs version CAS', () => {
    seedTwoNodes();

    const defaultDirection = repos.memoryEdges.insert({
      id: EDGE_A,
      personaId: PERSONA_A,
      srcId: NODE_A,
      dstId: NODE_B,
      relation: 'CausedBy',
      weight: 0.5,
      gain: 0.1,
      decay: 0.2,
      stateVersion: 0 as StateVersion,
    });
    expect(defaultDirection.directional).toBe(true);
    expect(defaultDirection.confidence).toBe(0.5);

    repos.memoryEdges.insert({
      id: EDGE_B,
      personaId: PERSONA_A,
      srcId: NODE_B,
      dstId: NODE_A,
      relation: 'SimilarTo',
      weight: 0.4,
      gain: 0,
      decay: 0.3,
      directional: false,
      originGroup: 'group-1',
      confidence: 0.9,
      lastCoactivatedAt: 500,
      stateVersion: 0 as StateVersion,
    });
    const stored = repos.memoryEdges.getById(PERSONA_A, EDGE_B);
    expect(stored?.directional).toBe(false);
    expect(stored?.originGroup).toBe('group-1');
    expect(stored?.lastCoactivatedAt).toBe(500);

    expect(
      errorCode(() =>
        repos.memoryEdges.insert({
          id: EDGE_C,
          personaId: PERSONA_A,
          srcId: NODE_MISSING,
          dstId: NODE_A,
          relation: 'SimilarTo',
          weight: 0.4,
          gain: 0,
          decay: 0.3,
          stateVersion: 0 as StateVersion,
        }),
      ),
    ).toBe('foreign_key_violation');

    const updated = repos.memoryEdges.updateCas({
      personaId: PERSONA_A,
      id: EDGE_A,
      expectedStateVersion: 0 as StateVersion,
      changes: { weight: 0.9, directional: false, lastCoactivatedAt: 900 },
    });
    expect(updated?.stateVersion).toBe(1);
    expect(updated?.weight).toBe(0.9);
    expect(updated?.directional).toBe(false);
    expect(updated?.lastCoactivatedAt).toBe(900);

    expect(
      repos.memoryEdges.updateCas({
        personaId: PERSONA_A,
        id: EDGE_A,
        expectedStateVersion: 0 as StateVersion,
        changes: { weight: 0.1 },
      }),
    ).toBeNull();
    expect(
      repos.memoryEdges.updateCas({
        personaId: PERSONA_B,
        id: EDGE_A,
        expectedStateVersion: 1 as StateVersion,
        changes: { weight: 0.1 },
      }),
    ).toBeNull();
    expect(
      errorCode(() =>
        repos.memoryEdges.updateCas({
          personaId: PERSONA_A,
          id: EDGE_A,
          expectedStateVersion: 1 as StateVersion,
          changes: {},
        }),
      ),
    ).toBe('invalid_argument');
    expect(
      errorCode(() =>
        repos.memoryEdges.updateCas({
          personaId: PERSONA_A,
          id: EDGE_A,
          expectedStateVersion: 1 as StateVersion,
          changes: { srcId: NODE_C } as never,
        }),
      ),
    ).toBe('invalid_argument');

    expect(
      repos.memoryEdges.listPageByPersona({ personaId: PERSONA_A }).map((r) => r.id),
    ).toStrictEqual([EDGE_A, EDGE_B]);
    expect(repos.memoryEdges.getById(PERSONA_B, EDGE_A)).toBeNull();
    expect(repos.memoryEdges.deleteById(PERSONA_B, EDGE_A)).toBe(false);
    expect(repos.memoryEdges.deleteById(PERSONA_A, EDGE_A)).toBe(true);
  });
});

describe('activation_states repository', () => {
  it('replaces and clears per-persona snapshots atomically', () => {
    seedTwoNodes();

    expect(
      repos.activationStates.replaceForPersona(PERSONA_A, [
        { nodeId: NODE_A, activation: 0.5, updatedTick: 1 },
        { nodeId: NODE_B, activation: 0.75, updatedTick: 2 },
      ]),
    ).toBe(2);
    expect(repos.activationStates.listPageByPersona({ personaId: PERSONA_A })).toStrictEqual([
      { personaId: PERSONA_A, nodeId: NODE_A, activation: 0.5, updatedTick: 1 },
      { personaId: PERSONA_A, nodeId: NODE_B, activation: 0.75, updatedTick: 2 },
    ]);
    expect(repos.activationStates.listPageByPersona({ personaId: PERSONA_B })).toStrictEqual([]);
    expect(
      repos.activationStates
        .listPageByPersona({ personaId: PERSONA_A, afterNodeId: NODE_A, limit: 1 })
        .map((r) => r.nodeId),
    ).toStrictEqual([NODE_B]);

    // Replacement drops stale entries for that persona only.
    repos.activationStates.replaceForPersona(PERSONA_B, [
      { nodeId: NODE_A, activation: 0.1, updatedTick: 1 },
    ]);
    expect(
      repos.activationStates.replaceForPersona(PERSONA_A, [
        { nodeId: NODE_B, activation: 0.9, updatedTick: 3 },
      ]),
    ).toBe(1);
    expect(
      repos.activationStates.listPageByPersona({ personaId: PERSONA_A }).map((r) => r.nodeId),
    ).toStrictEqual([NODE_B]);
    expect(repos.activationStates.clear(PERSONA_A)).toBe(1);
    expect(repos.activationStates.clear(PERSONA_A)).toBe(0);
    expect(repos.activationStates.listPageByPersona({ personaId: PERSONA_B })).toHaveLength(1);

    expect(
      errorCode(() =>
        repos.activationStates.replaceForPersona(PERSONA_A, [
          { nodeId: NODE_A, activation: 0.5, updatedTick: 1 },
          { nodeId: NODE_A, activation: 0.6, updatedTick: 2 },
        ]),
      ),
    ).toBe('invalid_argument');
    expect(
      errorCode(() =>
        repos.activationStates.replaceForPersona(
          PERSONA_A,
          Array.from({ length: MAX_ACTIVATION_SNAPSHOT_ENTRIES + 1 }, () => ({
            nodeId: NODE_A,
            activation: 0.5,
            updatedTick: 1,
          })),
        ),
      ),
    ).toBe('invalid_argument');
    expect(
      errorCode(() =>
        repos.activationStates.replaceForPersona(PERSONA_A, [
          { nodeId: NODE_A, activation: Number.NaN, updatedTick: 1 },
        ]),
      ),
    ).toBe('invalid_argument');

    // Composite primary key (persona_id, node_id): duplicate raw insert is rejected.
    expect(
      errorCode(() =>
        withWrite(store, (tx) => {
          tx.prepare(
            `INSERT INTO activation_states (persona_id, node_id, activation, updated_tick)
             VALUES (?, ?, 0.5, 1)`,
          ).run(PERSONA_A, NODE_A);
          tx.prepare(
            `INSERT INTO activation_states (persona_id, node_id, activation, updated_tick)
             VALUES (?, ?, 0.5, 1)`,
          ).run(PERSONA_A, NODE_A);
        }),
      ),
    ).toBe('unique_conflict');
  });
});
