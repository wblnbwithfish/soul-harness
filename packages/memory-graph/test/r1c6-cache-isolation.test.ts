/**
 * C-16 applies to the standalone E6 cache API. The daemon still reads the
 * authoritative graph directly and never registers this volatile cache.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PersonaEpoch } from '@soul-harness/contracts';
import { forgetPersonaRecordsInTx, withWrite } from '@soul-harness/persistence';

import {
  createDeterministicEmbeddingProvider,
  createVolatileVectorIndexCache,
  MemoryGraphError,
  openVectorIndexSession,
} from '../src/index.js';
import { createMonitoredVectorIndexCache } from '../src/index/vector-index.js';
import {
  baseNodeInput,
  CLOCK,
  createFixture,
  FRAG_1,
  FRAG_2,
  KEY_1,
  KEY_B1,
  NODE_1,
  NODE_2,
  PERSONA_A,
  PERSONA_B,
  type Fixture,
} from './helpers/fixture.js';

const embedder = createDeterministicEmbeddingProvider();
const query = embedder.embed('C16 private fragment');
let fx: Fixture;
let cache: ReturnType<typeof createVolatileVectorIndexCache>;
let health: ReturnType<typeof createMonitoredVectorIndexCache>['health'];

beforeEach(() => {
  fx = createFixture();
  ({ cache, health } = createMonitoredVectorIndexCache());
  for (const [personaId, nodeId, id, keyPointer] of [
    [PERSONA_A, NODE_1, FRAG_1, KEY_1],
    [PERSONA_B, NODE_2, FRAG_2, KEY_B1],
  ] as const) {
    fx.service.createNode(baseNodeInput({ id: nodeId, personaId }));
    fx.service.createFragment({
      id,
      nodeId,
      personaId,
      ordinal: 0,
      content: { text: 'C16 private fragment', keyPointer },
    });
  }
});

afterEach(() => {
  try {
    cache.close();
  } finally {
    fx.close();
  }
});

function input(personaId = PERSONA_A) {
  const epoch = fx.repos.personas.getById(personaId)!.epoch;
  return { service: fx.service, personaId, baseEpoch: epoch as PersonaEpoch };
}

function forget() {
  const result = withWrite(fx.store, (tx) =>
    forgetPersonaRecordsInTx(tx, {
      personaId: PERSONA_A,
      now: CLOCK + 1,
    }),
  );
  expect(result?.deletedFragments).toBe(1);
}

describe('C-16 standalone volatile cache', () => {
  it('keeps diagnostic counters off the public cache object', () => {
    const instance = createVolatileVectorIndexCache();
    expect(instance).not.toHaveProperty('health');
    expect(instance.refresh(input()).search(query)[0]?.fragmentId).toBe(FRAG_1);
    instance.close();
  });

  it('revokes the retained session before a close callback can read forgotten fragments', () => {
    const old = cache.refresh(input());
    expect(old.search(query)[0]?.fragmentId).toBe(FRAG_1);
    forget();
    let searchError: unknown;
    old.close = () => {
      try {
        old.search(query);
      } catch (error) {
        searchError = error;
      }
      throw new Error('close failed');
    };
    expect(() => cache.invalidatePersona(PERSONA_A)).toThrow();
    expect(searchError).toMatchObject({ code: 'memory_index_session_closed' });
    expect(cache.get(PERSONA_A)).toBeNull();
  });

  it('revokes a retained handle even when close throws after a real forget, then rebuilds from SQLite', () => {
    const old = cache.refresh(input());
    const other = cache.refresh(input(PERSONA_B));
    expect(old.search(query)[0]?.fragmentId).toBe(FRAG_1);
    forget();
    old.close = () => {
      throw new Error('injected close failure');
    };
    expect(() => cache.invalidatePersona(PERSONA_A)).toThrowError(
      expect.objectContaining({ code: 'memory_index_session_closed' }),
    );
    expect(cache.get(PERSONA_A)).toBeNull();
    expect(old.closed).toBe(true);
    expect(() => old.search(query)).toThrowError(
      expect.objectContaining({ code: 'memory_index_session_closed' }),
    );
    expect(health()).toEqual({ isolatedPersonas: 1, failures: 1 });
    expect(cache.get(PERSONA_B)).toBe(other);
    expect(other.search(query)[0]?.fragmentId).toBe(FRAG_2);
    expect(cache.refresh(input()).search(query)).toEqual([]);
    expect(health()).toEqual({ isolatedPersonas: 0, failures: 1 });
  });

  it('drops the prior session on fingerprint failure and refuses incomplete rebuilds', () => {
    const old = cache.refresh(input());
    const list = fx.service.listNodes;
    fx.service.listNodes = () => {
      throw new Error('read failed');
    };
    expect(() => cache.refresh(input())).toThrow();
    fx.service.listNodes = list;
    expect(cache.get(PERSONA_A)).toBeNull();
    expect(old.closed).toBe(true);
    const resolve = fx.keyProvider.resolveKey;
    fx.keyProvider.resolveKey = () => {
      throw new MemoryGraphError('memory_key_not_found');
    };
    expect(() => cache.refresh(input())).toThrow();
    expect(cache.get(PERSONA_A)).toBeNull();
    // Standalone, non-cached sessions still skip unavailable fragments.
    const transient = openVectorIndexSession(fx.service, { personaId: PERSONA_A });
    expect(transient.search(query)).toEqual([]);
    transient.close();
    fx.keyProvider.resolveKey = resolve;
    expect(() =>
      cache.refresh({
        ...input(),
        embeddingProvider: {
          ...embedder,
          embed(text) {
            throw new Error(text);
          },
        },
      }),
    ).toThrowError(new MemoryGraphError('memory_storage_failed'));
    expect(cache.get(PERSONA_A)).toBeNull();
    expect(health()).toEqual({ isolatedPersonas: 1, failures: 3 });
    const replacement = cache.refresh(input());
    expect(replacement).not.toBe(old);
    expect(replacement.search(query)[0]?.fragmentId).toBe(FRAG_1);
    expect(health()).toEqual({ isolatedPersonas: 0, failures: 3 });
  });

  it.each(['invalidate', 'forget'])(
    'cannot publish a build overtaken by %s during embedding',
    (action) => {
      expect(() =>
        cache.refresh({
          ...input(),
          embeddingProvider: {
            ...embedder,
            embed(text) {
              if (action === 'invalidate') cache.invalidatePersona(PERSONA_A);
              else forget();
              return embedder.embed(text);
            },
          },
        }),
      ).toThrow();
      expect(cache.get(PERSONA_A)).toBeNull();
      expect(health()).toEqual({ isolatedPersonas: 1, failures: 1 });
      expect(
        cache
          .refresh(input())
          .search(query)
          .map((hit) => hit.fragmentId),
      ).toEqual(action === 'forget' ? [] : [FRAG_1]);
    },
  );

  it('closes all personas after one failure and never reuses an externally closed handle', () => {
    const first = cache.refresh(input());
    first.close();
    expect(cache.get(PERSONA_A)).toBeNull();
    const next = cache.refresh(input());
    expect(next).not.toBe(first);
    const other = cache.refresh(input(PERSONA_B));
    next.close = () => {
      throw new Error('close failed');
    };
    expect(() => cache.close()).toThrow();
    expect(next.closed).toBe(true);
    expect(other.closed).toBe(true);
    expect(cache.get(PERSONA_B)).toBeNull();
    expect(cache.get(PERSONA_A)).toBeNull();
  });
});
