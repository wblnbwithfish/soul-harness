import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inspect } from 'node:util';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ContentEpoch, PersonaEpoch } from '@soul-harness/contracts';

import {
  createDeterministicEmbeddingProvider,
  createInMemoryVectorIndexFactory,
  createVolatileVectorIndexCache,
  embedDeterministicText,
  isMemoryGraphError,
  openVectorIndexSession,
} from '../src/index.js';
import type { EmbeddingProvider, MemoryGraphError } from '../src/index.js';
import {
  FRAG_1,
  FRAG_2,
  FRAG_3,
  KEY_1,
  KEY_2,
  KEY_3,
  NODE_1,
  NODE_2,
  PERSONA_A,
  baseNodeInput,
  createFixture,
} from './helpers/fixture.js';
import type { Fixture } from './helpers/fixture.js';

let fx: Fixture;

beforeEach(() => {
  fx = createFixture();
  fx.service.createNode(baseNodeInput({ id: NODE_1 }));
  fx.service.createNode(baseNodeInput({ id: NODE_2 }));
  fx.service.createFragment({
    id: FRAG_1,
    personaId: PERSONA_A,
    nodeId: NODE_1,
    ordinal: 0,
    content: { text: 'Alpha beta beta CANARYVECTORWORD', keyPointer: KEY_1 },
  });
  fx.service.createFragment({
    id: FRAG_2,
    personaId: PERSONA_A,
    nodeId: NODE_1,
    ordinal: 1,
    content: { text: 'beta Gamma', keyPointer: KEY_2 },
  });
  fx.service.createFragment({
    id: FRAG_3,
    personaId: PERSONA_A,
    nodeId: NODE_2,
    ordinal: 0,
    content: { text: 'delta Epsilon', keyPointer: KEY_3 },
  });
});

afterEach(() => {
  fx.close();
});

function errorOf(run: () => unknown): MemoryGraphError {
  try {
    run();
  } catch (error) {
    expect(isMemoryGraphError(error)).toBe(true);
    return error as MemoryGraphError;
  }
  throw new Error('expected the call to throw');
}

describe('SH-013 E6 in-memory vector index + deterministic baseline (DP3-A)', () => {
  it('deterministic embedder is stable, normalized and content-free of storage', () => {
    const provider = createDeterministicEmbeddingProvider({ dimension: 32 });
    expect(provider.id).toBe('deterministic-hash-v1');
    expect(provider.dimension).toBe(32);
    const first = provider.embed('Alpha beta CANARYEMBED');
    const second = embedDeterministicText('Alpha beta CANARYEMBED', 32);
    expect(first).toEqual(second);
    expect(first).not.toBe(second);
    let norm = 0;
    for (const value of first) norm += value * value;
    expect(norm).toBeCloseTo(1, 5);
    expect(provider.embed('')).toEqual(new Float32Array(32));
    expect(provider.embed('Alpha Beta').some((value) => value !== 0)).toBe(true);
    expect(JSON.stringify(provider)).not.toContain('CANARYEMBED');
    expect(inspect(provider)).not.toContain('CANARYEMBED');
    expect(Object.keys(provider).sort()).toEqual(['dimension', 'embed', 'id']);
  });

  it('session upsert/search/remove/close and budget semantics', () => {
    const factory = createInMemoryVectorIndexFactory();
    const session = factory.open({
      personaId: PERSONA_A,
      dimension: 2,
      budget: { maxEntries: 2 },
    });
    session.upsert({ fragmentId: FRAG_1, vector: new Float32Array([1, 0]) });
    session.upsert({ fragmentId: FRAG_2, vector: new Float32Array([0, 1]) });
    expect(session.search(new Float32Array([1, 0])).map((hit) => hit.fragmentId)).toEqual([
      FRAG_1,
      FRAG_2,
    ]);
    expect(session.search(new Float32Array([1, 0]))[0]?.score).toBeCloseTo(1, 6);
    expect(
      errorOf(() => session.upsert({ fragmentId: FRAG_3, vector: new Float32Array([1, 0]) })).code,
    ).toBe('memory_index_budget_exceeded');
    expect(session.search(new Float32Array([0, 0]))).toEqual([]);
    expect(session.search(new Float32Array([1, 0]), { limit: 1 })).toHaveLength(1);
    expect(session.remove(FRAG_1)).toBe(true);
    expect(session.remove(FRAG_1)).toBe(false);
    expect(session.search(new Float32Array([1, 0])).map((hit) => hit.fragmentId)).toEqual([FRAG_2]);
    session.close();
    session.close();
    expect(session.closed).toBe(true);
    expect(errorOf(() => session.search(new Float32Array([1, 0]))).code).toBe(
      'memory_index_session_closed',
    );
    expect(errorOf(() => session.remove(FRAG_2)).code).toBe('memory_index_session_closed');
  });

  it('builds real-SQLite vector session via deterministic baseline without retaining plaintext', () => {
    const provider = createDeterministicEmbeddingProvider({ dimension: 64 });
    const session = openVectorIndexSession(fx.service, {
      personaId: PERSONA_A,
      embeddingProvider: provider,
    });
    const hits = session.search(provider.embed('CANARYVECTORWORD Alpha'));
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]?.fragmentId).toBe(FRAG_1);
    expect(JSON.stringify(hits)).not.toContain('CANARYVECTORWORD');
    expect(JSON.stringify(session)).not.toContain('CANARYVECTORWORD');
    expect(inspect(session, { showHidden: false })).not.toContain('CANARYVECTORWORD');
    expect(JSON.stringify(session)).not.toContain('Alpha');
    expect(readFileSync(join(fx.dir, 'soul.db')).includes(Buffer.from('CANARYVECTORWORD'))).toBe(
      false,
    );

    expect(session.remove(FRAG_1)).toBe(true);
    expect(
      session.search(provider.embed('CANARYVECTORWORD Alpha')).map((hit) => hit.fragmentId),
    ).not.toContain(FRAG_1);
    session.close();
    expect(session.closed).toBe(true);
  });

  it('supports injected embedding providers and build budgets', () => {
    const provider: EmbeddingProvider = {
      id: 'test-provider',
      dimension: 3,
      embed(text: string): Float32Array {
        if (text.includes('Alpha')) return new Float32Array([1, 0, 0]);
        if (text.includes('Gamma')) return new Float32Array([0, 1, 0]);
        return new Float32Array([0, 0, 1]);
      },
    };
    const session = openVectorIndexSession(fx.service, {
      personaId: PERSONA_A,
      embeddingProvider: provider,
    });
    expect(session.search(new Float32Array([0, 1, 0])).map((hit) => hit.fragmentId)).toEqual([
      FRAG_2,
      FRAG_1,
      FRAG_3,
    ]);
    session.close();

    const tooSmall = errorOf(() =>
      openVectorIndexSession(fx.service, { personaId: PERSONA_A, budget: { maxFragments: 1 } }),
    );
    expect(tooSmall.code).toBe('memory_index_budget_exceeded');
    expect(
      errorOf(() =>
        openVectorIndexSession(fx.service, {
          personaId: PERSONA_A,
          embeddingProvider: provider,
          dimension: 64,
        }),
      ).code,
    ).toBe('memory_invalid_argument');
    expect(
      errorOf(() => createInMemoryVectorIndexFactory().open({ personaId: PERSONA_A, dimension: 0 }))
        .code,
    ).toBe('memory_invalid_argument');
  });

  it('volatile cache invalidates on contentEpoch bump, fragment forget and persona epoch change', () => {
    const cache = createVolatileVectorIndexCache();
    const provider = createDeterministicEmbeddingProvider({ dimension: 64 });
    const baseEpoch = 1 as PersonaEpoch;
    const first = cache.refresh({
      service: fx.service,
      personaId: PERSONA_A,
      baseEpoch,
      embeddingProvider: provider,
    });
    expect(cache.get(PERSONA_A)).toBe(first);
    expect(
      cache.refresh({
        service: fx.service,
        personaId: PERSONA_A,
        baseEpoch,
        embeddingProvider: provider,
      }),
    ).toBe(first);

    // Explicit contentEpoch bump (E7-style replacement contract): old cache closes and rebuilds.
    const bumped = fx.service.updateNode({
      personaId: PERSONA_A,
      id: NODE_1,
      expectedStateVersion: 0 as never,
      expectedContentEpoch: 1 as ContentEpoch,
      changes: { contentEpoch: 2 as ContentEpoch },
    });
    expect(bumped?.contentEpoch).toBe(2);
    const second = cache.refresh({
      service: fx.service,
      personaId: PERSONA_A,
      baseEpoch,
      embeddingProvider: provider,
    });
    expect(second).not.toBe(first);
    expect(first.closed).toBe(true);

    // Epoch change closes all volatile vector state for the persona.
    const third = cache.refresh({
      service: fx.service,
      personaId: PERSONA_A,
      baseEpoch: 2 as PersonaEpoch,
      embeddingProvider: provider,
    });
    expect(third).not.toBe(second);
    expect(second.closed).toBe(true);

    // Forgetting removes the fragment and the refresh drops it from search.
    fx.service.forgetFragment(PERSONA_A, FRAG_1);
    cache.invalidateFragment(PERSONA_A, FRAG_1);
    expect(cache.get(PERSONA_A)).toBeNull();
    const fourth = cache.refresh({
      service: fx.service,
      personaId: PERSONA_A,
      baseEpoch: 2 as PersonaEpoch,
      embeddingProvider: provider,
    });
    expect(fourth).not.toBe(third);
    expect(third.closed).toBe(true);
    expect(
      fourth.search(provider.embed('CANARYVECTORWORD Alpha')).map((hit) => hit.fragmentId),
    ).not.toContain(FRAG_1);

    cache.invalidateNode(PERSONA_A, NODE_1);
    expect(cache.get(PERSONA_A)).toBeNull();
    const fifth = cache.refresh({
      service: fx.service,
      personaId: PERSONA_A,
      baseEpoch: 2 as PersonaEpoch,
      embeddingProvider: provider,
    });
    cache.invalidatePersona(PERSONA_A);
    expect(fifth.closed).toBe(true);
    cache.close();
    expect(cache.get(PERSONA_A)).toBeNull();
  });
});
