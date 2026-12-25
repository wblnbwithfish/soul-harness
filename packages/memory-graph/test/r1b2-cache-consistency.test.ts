/**
 * SH-013 E7.R1-B2 — OD-13=A combined regression: contentEpoch semantics stay
 * unchanged while payload replacement, lifecycle changes, fragment metadata
 * and persona epoch all keep the volatile vector cache consistent.
 *
 * The cache fingerprint deliberately does NOT include plaintext content (the
 * index embeds fragment text, not node payloads); these tests codify that a
 * payload replacement without an epoch bump correctly does NOT invalidate the
 * fragment index, while every input the fingerprint DOES cover does.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ContentEpoch, PersonaEpoch, StateVersion } from '@soul-harness/contracts';

import {
  createDeterministicEmbeddingProvider,
  createVolatileVectorIndexCache,
} from '../src/index.js';
import {
  FRAG_1,
  FRAG_2,
  FRAG_3,
  FRAG_4,
  KEY_1,
  KEY_2,
  KEY_3,
  NODE_1,
  NODE_2,
  NODE_3,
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
    content: { text: 'Alpha beta beta', keyPointer: KEY_1 },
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

function refresh(
  cache: ReturnType<typeof createVolatileVectorIndexCache>,
  baseEpoch: PersonaEpoch,
) {
  return cache.refresh({
    service: fx.service,
    personaId: PERSONA_A,
    baseEpoch,
    embeddingProvider: createDeterministicEmbeddingProvider({ dimension: 64 }),
  });
}

describe('R1-B2 — OD-13 combined cache consistency regression', () => {
  it('payload replacement without an epoch bump keeps the fragment index and never serves stale plaintext', () => {
    const cache = createVolatileVectorIndexCache();
    const baseEpoch = 1 as PersonaEpoch;
    const first = refresh(cache, baseEpoch);

    // Replace NODE_1's payload: new pointer, no contentEpoch bump (OD-13=A).
    const updated = fx.service.updateNode({
      personaId: PERSONA_A,
      id: NODE_1,
      expectedStateVersion: 0 as StateVersion,
      changes: {
        payload: { text: 'brand new payload text', keyPointer: 'subjective:key-00000004' },
      },
    });
    expect(updated?.contentEpoch).toBe(1 as ContentEpoch);
    expect(updated?.stateVersion).toBe(1 as StateVersion);

    // Fingerprint unchanged (payload text is not fingerprinted) → cache is
    // reused, not rebuilt.
    expect(cache.get(PERSONA_A)).toBe(first);
    expect(refresh(cache, baseEpoch)).toBe(first);

    // Reads never serve stale plaintext.
    expect(fx.service.getNode(PERSONA_A, NODE_1)?.payload?.take()).toBe('brand new payload text');

    // The fragment vectors are unchanged — which is correct, because the node
    // payload is not part of the vector index (only fragments are embedded).
    const provider = createDeterministicEmbeddingProvider({ dimension: 64 });
    const hits = first.search(provider.embed('Alpha'));
    expect(hits.map((hit) => hit.fragmentId)).toContain(FRAG_1);
    first.close();
  });

  it('an explicit contentEpoch bump (E2 CAS rules) rebuilds the index', () => {
    const cache = createVolatileVectorIndexCache();
    const baseEpoch = 1 as PersonaEpoch;
    const first = refresh(cache, baseEpoch);

    fx.service.updateNode({
      personaId: PERSONA_A,
      id: NODE_1,
      expectedStateVersion: 0 as StateVersion,
      expectedContentEpoch: 1 as ContentEpoch,
      changes: { contentEpoch: 2 as ContentEpoch },
    });
    const second = refresh(cache, baseEpoch);
    expect(second).not.toBe(first);
    first.close();
    second.close();
  });

  it('a lifecycle-only metadata update (no epoch change) rebuilds the index via the fingerprint', () => {
    const cache = createVolatileVectorIndexCache();
    const baseEpoch = 1 as PersonaEpoch;
    const first = refresh(cache, baseEpoch);

    fx.service.updateNode({
      personaId: PERSONA_A,
      id: NODE_1,
      expectedStateVersion: 0 as StateVersion,
      changes: { lifecycle: 'FADING' },
    });
    const second = refresh(cache, baseEpoch);
    expect(second).not.toBe(first);
    first.close();
    second.close();
  });

  it('fragment metadata changes rebuild the index and the new fragment becomes searchable', () => {
    const cache = createVolatileVectorIndexCache();
    const baseEpoch = 1 as PersonaEpoch;
    const first = refresh(cache, baseEpoch);

    fx.service.createNode(baseNodeInput({ id: NODE_3 }));
    fx.service.createFragment({
      id: FRAG_4,
      personaId: PERSONA_A,
      nodeId: NODE_3,
      ordinal: 0,
      content: { text: 'Zeta wildcard', keyPointer: 'subjective:key-00000004' },
    });
    const second = refresh(cache, baseEpoch);
    expect(second).not.toBe(first);
    const provider = createDeterministicEmbeddingProvider({ dimension: 64 });
    expect(second.search(provider.embed('Zeta')).map((hit) => hit.fragmentId)).toContain(FRAG_4);
    first.close();
    second.close();
  });

  it('a persona epoch change invalidates the cached session entirely', () => {
    const cache = createVolatileVectorIndexCache();
    const baseEpoch = 1 as PersonaEpoch;
    const first = refresh(cache, baseEpoch);
    expect(cache.get(PERSONA_A)).toBe(first);

    // The read-path caller supplies the persona's current epoch; a bumped
    // epoch must close the previous session instead of serving stale vectors.
    const second = refresh(cache, 2 as PersonaEpoch);
    expect(second).not.toBe(first);
    expect(first.closed).toBe(true);
    second.close();
  });
});
