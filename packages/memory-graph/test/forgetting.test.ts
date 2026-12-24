import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MemoryNodeId } from '@soul-harness/contracts';

import { isMemoryGraphError } from '../src/index.js';
import type { MemoryGraphError } from '../src/index.js';
import {
  FRAG_1,
  FRAG_2,
  FRAG_3,
  FRAG_4,
  KEY_1,
  KEY_2,
  KEY_3,
  KEY_4,
  KEY_B1,
  NODE_1,
  NODE_2,
  NODE_3,
  PERSONA_A,
  PERSONA_B,
  baseNodeInput,
  createFixture,
} from './helpers/fixture.js';
import type { Fixture } from './helpers/fixture.js';

let fx: Fixture;

beforeEach(() => {
  fx = createFixture();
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

function take(
  result: {
    readonly payload?: { take(): string } | null;
    readonly text?: { take(): string } | null;
  } | null,
): string | null {
  if (result === null) return null;
  const handle = result.payload ?? result.text ?? null;
  return handle === null ? null : handle.take();
}

describe('fragment-level forgetting primitives', () => {
  it('forgetFragment deletes the row, invalidates its key, and leaves other fragments and nodes intact', () => {
    fx.service.createNode(
      baseNodeInput({ id: NODE_1, payload: { text: 'node-body', keyPointer: KEY_3 } }),
    );
    fx.service.createFragment({
      id: FRAG_1,
      personaId: PERSONA_A,
      nodeId: NODE_1,
      ordinal: 0,
      content: { text: 'fragment-one', keyPointer: KEY_1 },
    });
    fx.service.createFragment({
      id: FRAG_2,
      personaId: PERSONA_A,
      nodeId: NODE_1,
      ordinal: 1,
      content: { text: 'fragment-two', keyPointer: KEY_2 },
    });

    expect(fx.service.getFragment(PERSONA_A, FRAG_1)?.text?.take()).toBe('fragment-one');
    const result = fx.service.forgetFragment(PERSONA_A, FRAG_1);
    expect(result.deleted).toBe(true);
    expect(result.invalidatedKeyPointers).toEqual([KEY_1]);

    expect(fx.repos.memoryFragments.getById(PERSONA_A, FRAG_1)).toBeNull();
    expect(fx.service.getFragment(PERSONA_A, FRAG_1)).toBeNull();
    expect(
      errorOf(() =>
        fx.keyProvider.resolveKey({
          personaId: PERSONA_A,
          domain: 'subjective',
          keyPointer: KEY_1,
        }),
      ).code,
    ).toBe('memory_key_invalidated');

    // Other fragment and node payload are unaffected.
    expect(fx.service.getFragment(PERSONA_A, FRAG_2)?.text?.take()).toBe('fragment-two');
    expect(take(fx.service.getNode(PERSONA_A, NODE_1))).toBe('node-body');
    expect(fx.service.forgetFragment(PERSONA_A, FRAG_1).deleted).toBe(false);
    expect(fx.service.forgetFragment(PERSONA_A, FRAG_1).invalidatedKeyPointers).toEqual([]);
  });

  it('forgetFragment is persona-scoped and cannot touch another persona key or row', () => {
    fx.service.createNode(
      baseNodeInput({
        id: NODE_3,
        personaId: PERSONA_B,
        payload: { text: 'b-node', keyPointer: KEY_1 },
      }),
    );
    const fragB = FRAG_4;
    fx.service.createFragment({
      id: fragB,
      personaId: PERSONA_B,
      nodeId: NODE_3,
      ordinal: 0,
      content: { text: 'b-fragment', keyPointer: KEY_B1 },
    });

    const result = fx.service.forgetFragment(PERSONA_A, fragB);
    expect(result).toEqual({ deleted: false, invalidatedKeyPointers: [] });

    expect(fx.repos.memoryFragments.getById(PERSONA_B, fragB)).not.toBeNull();
    expect(fx.service.getFragment(PERSONA_B, fragB)?.text?.take()).toBe('b-fragment');
    expect(
      Buffer.from(
        fx.keyProvider.resolveKey({
          personaId: PERSONA_B,
          domain: 'subjective',
          keyPointer: KEY_1,
        }),
      ).length,
    ).toBe(32);
  });

  it('forgetFragment handles contentless fragments without invalidating unrelated keys', () => {
    fx.service.createNode(baseNodeInput({ id: NODE_1 }));
    fx.service.createFragment({
      id: FRAG_1,
      personaId: PERSONA_A,
      nodeId: NODE_1,
      ordinal: 0,
    });
    const result = fx.service.forgetFragment(PERSONA_A, FRAG_1);
    expect(result).toEqual({ deleted: true, invalidatedKeyPointers: [] });
    expect(fx.service.getFragment(PERSONA_A, FRAG_1)).toBeNull();
  });

  it('forgetNodeFragments clears every fragment, dedupes pointers, and keeps node payload and other nodes', () => {
    fx.service.createNode(
      baseNodeInput({ id: NODE_1, payload: { text: 'node1-body', keyPointer: KEY_3 } }),
    );
    fx.service.createNode(baseNodeInput({ id: NODE_2 }));
    fx.service.createFragment({
      id: FRAG_1,
      personaId: PERSONA_A,
      nodeId: NODE_1,
      ordinal: 0,
      content: { text: 'one', keyPointer: KEY_1 },
    });
    fx.service.createFragment({
      id: FRAG_2,
      personaId: PERSONA_A,
      nodeId: NODE_1,
      ordinal: 1,
      content: { text: 'two', keyPointer: KEY_2 },
    });
    fx.service.createFragment({
      id: FRAG_3,
      personaId: PERSONA_A,
      nodeId: NODE_2,
      ordinal: 0,
      content: { text: 'other-node', keyPointer: KEY_4 },
    });

    const result = fx.service.forgetNodeFragments(PERSONA_A, NODE_1);
    expect(result.deletedFragments).toBe(2);
    expect([...result.invalidatedKeyPointers].sort()).toEqual([KEY_1, KEY_2].sort());

    expect(fx.service.listFragmentsByNode(PERSONA_A, NODE_1)).toEqual([]);
    expect(fx.repos.memoryFragments.getById(PERSONA_A, FRAG_1)).toBeNull();
    expect(fx.repos.memoryFragments.getById(PERSONA_A, FRAG_2)).toBeNull();
    for (const pointer of [KEY_1, KEY_2]) {
      expect(
        errorOf(() =>
          fx.keyProvider.resolveKey({
            personaId: PERSONA_A,
            domain: 'subjective',
            keyPointer: pointer,
          }),
        ).code,
      ).toBe('memory_key_invalidated');
    }

    // Node payload key and a different node's fragment are untouched.
    expect(take(fx.service.getNode(PERSONA_A, NODE_1))).toBe('node1-body');
    expect(fx.service.getFragment(PERSONA_A, FRAG_3)?.text?.take()).toBe('other-node');

    // Repeating on an empty node is a no-op.
    expect(fx.service.forgetNodeFragments(PERSONA_A, NODE_1)).toEqual({
      deletedFragments: 0,
      invalidatedKeyPointers: [],
    });
  });

  it('rejects reusing a key pointer for a second fragment (ledger ownership)', () => {
    fx.service.createNode(baseNodeInput({ id: NODE_1 }));
    fx.service.createFragment({
      id: FRAG_1,
      personaId: PERSONA_A,
      nodeId: NODE_1,
      ordinal: 0,
      content: { text: 'first', keyPointer: KEY_1 },
    });
    expect(
      errorOf(() =>
        fx.service.createFragment({
          id: FRAG_2,
          personaId: PERSONA_A,
          nodeId: NODE_1,
          ordinal: 1,
          content: { text: 'second', keyPointer: KEY_1 },
        }),
      ).code,
    ).toBe('memory_key_already_owned');
    expect(fx.service.getFragment(PERSONA_A, FRAG_1)?.text?.take()).toBe('first');
    const result = fx.service.forgetNodeFragments(PERSONA_A, NODE_1);
    expect(result.deletedFragments).toBe(1);
    expect(result.invalidatedKeyPointers).toEqual([KEY_1]);
  });

  it('forgetNodeFragments on a missing or foreign node deletes nothing', () => {
    fx.service.createNode(baseNodeInput({ id: NODE_3, personaId: PERSONA_B }));
    fx.service.createFragment({
      id: FRAG_1,
      personaId: PERSONA_B,
      nodeId: NODE_3,
      ordinal: 0,
      content: { text: 'b-only', keyPointer: KEY_B1 },
    });

    expect(
      fx.service.forgetNodeFragments(PERSONA_A, 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AB9' as MemoryNodeId),
    ).toEqual({
      deletedFragments: 0,
      invalidatedKeyPointers: [],
    });
    expect(fx.service.forgetNodeFragments(PERSONA_A, NODE_3)).toEqual({
      deletedFragments: 0,
      invalidatedKeyPointers: [],
    });
    expect(fx.service.getFragment(PERSONA_B, FRAG_1)?.text?.take()).toBe('b-only');
  });
});
