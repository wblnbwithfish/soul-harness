import { randomBytes } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createMemoryKeyProvider, MemoryGraphError } from '../src/index.js';
import {
  KEY_1,
  KEY_2,
  KEY_5,
  KEY_B1,
  NODE_1,
  NODE_2,
  NODE_3,
  PERSONA_A,
  PERSONA_B,
  baseNodeInput,
  createFixture,
  type Fixture,
} from './helpers/fixture.js';

function errorCode(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    return error instanceof MemoryGraphError ? error.code : `unexpected:${String(error)}`;
  }
  return undefined;
}

function takePayload(node: ReturnType<Fixture['service']['getNode']>): string | null {
  if (node?.payload === null || node?.payload === undefined) return null;
  try {
    return node.payload.take();
  } finally {
    node.payload.dispose();
  }
}

describe('SH-013 E7.R1-B1 (OD-17) — KeyProvider Persona isolation', () => {
  let fx: Fixture;

  beforeEach(() => {
    fx = createFixture();
  });

  afterEach(() => {
    fx.close();
  });

  it('treats the same pointer string as isolated namespaces with distinct key material', () => {
    const keyA = randomBytes(32);
    const keyB = randomBytes(32);
    const provider = createMemoryKeyProvider([
      { personaId: PERSONA_A, domain: 'subjective', keyPointer: KEY_1, key: keyA },
      { personaId: PERSONA_B, domain: 'subjective', keyPointer: KEY_1, key: keyB },
    ]);
    try {
      expect(
        Buffer.from(
          provider.resolveKey({ personaId: PERSONA_A, domain: 'subjective', keyPointer: KEY_1 }),
        ).equals(keyA),
      ).toBe(true);
      expect(
        Buffer.from(
          provider.resolveKey({ personaId: PERSONA_B, domain: 'subjective', keyPointer: KEY_1 }),
        ).equals(keyB),
      ).toBe(true);
      // Invalidate A's exact pointer; B's identical pointer string is untouched.
      expect(
        provider.invalidate({ personaId: PERSONA_A, domain: 'subjective', keyPointer: KEY_1 }),
      ).toBe(true);
      expect(
        Buffer.from(
          provider.resolveKey({ personaId: PERSONA_B, domain: 'subjective', keyPointer: KEY_1 }),
        ).equals(keyB),
      ).toBe(true);
      expect(() =>
        provider.resolveKey({ personaId: PERSONA_A, domain: 'subjective', keyPointer: KEY_1 }),
      ).toThrow(MemoryGraphError);
    } finally {
      provider.destroyAll();
    }
  });

  it('keeps B decryptable after A invalidates its pointer; ledger rows are per-persona', () => {
    fx.service.createNode(
      baseNodeInput({
        id: NODE_1,
        personaId: PERSONA_A,
        payload: { text: 'only persona A', keyPointer: KEY_1 },
      }),
    );
    fx.service.createNode(
      baseNodeInput({
        id: NODE_2,
        personaId: PERSONA_B,
        payload: { text: 'only persona B', keyPointer: KEY_1 },
      }),
    );
    expect(takePayload(fx.service.getNode(PERSONA_A, NODE_1))).toBe('only persona A');
    expect(takePayload(fx.service.getNode(PERSONA_B, NODE_2))).toBe('only persona B');

    const rowA = fx.repos.memoryKeyLedger.getByPointer(PERSONA_A, KEY_1);
    const rowB = fx.repos.memoryKeyLedger.getByPointer(PERSONA_B, KEY_1);
    expect(rowA).toMatchObject({ state: 'active', ownerId: NODE_1 });
    expect(rowB).toMatchObject({ state: 'active', ownerId: NODE_2 });
    expect(rowA?.id).not.toBe(rowB?.id);

    expect(
      fx.keyProvider.invalidate({ personaId: PERSONA_A, domain: 'subjective', keyPointer: KEY_1 }),
    ).toBe(true);
    expect(errorCode(() => fx.service.getNode(PERSONA_A, NODE_1))).toBe('memory_key_invalidated');
    // B still decrypts with its own namespace key.
    expect(takePayload(fx.service.getNode(PERSONA_B, NODE_2))).toBe('only persona B');
    expect(fx.repos.memoryKeyLedger.getByPointer(PERSONA_B, KEY_1)?.state).toBe('active');
  });

  it('scopes invalidateDomain to one persona and never affects another persona', () => {
    fx.service.createNode(
      baseNodeInput({
        id: NODE_1,
        personaId: PERSONA_A,
        payload: { text: 'A content', keyPointer: KEY_2 },
      }),
    );
    fx.service.createNode(
      baseNodeInput({
        id: NODE_2,
        personaId: PERSONA_B,
        payload: { text: 'B content key1', keyPointer: KEY_1 },
      }),
    );
    fx.service.createNode(
      baseNodeInput({
        id: NODE_3,
        personaId: PERSONA_B,
        payload: { text: 'B content keyB1', keyPointer: KEY_B1 },
      }),
    );
    fx.keyProvider.invalidateDomain({ personaId: PERSONA_A, domain: 'subjective' });
    expect(errorCode(() => fx.service.getNode(PERSONA_A, NODE_1))).toBe('memory_key_invalidated');
    expect(takePayload(fx.service.getNode(PERSONA_B, NODE_2))).toBe('B content key1');
    expect(takePayload(fx.service.getNode(PERSONA_B, NODE_3))).toBe('B content keyB1');
  });

  it('fails closed when a persona tries to use a pointer owned only by another persona', () => {
    // KEY_5 is seeded only for PERSONA_A.
    expect(
      errorCode(() =>
        fx.service.createNode(
          baseNodeInput({
            id: NODE_2,
            personaId: PERSONA_B,
            payload: { text: 'cross persona probe', keyPointer: KEY_5 },
          }),
        ),
      ),
    ).toBe('memory_key_scope_mismatch');
    expect(fx.repos.memoryNodes.getById(PERSONA_B, NODE_2)).toBeNull();
    // The failed reservation is not left staged: it was explicitly abandoned.
    expect(fx.repos.memoryKeyLedger.getByPointer(PERSONA_B, KEY_5)?.state).toBe('abandoned');

    // Persona A can use its own pointer normally.
    fx.service.createNode(
      baseNodeInput({
        id: NODE_1,
        personaId: PERSONA_A,
        payload: { text: 'A own content', keyPointer: KEY_5 },
      }),
    );
    expect(takePayload(fx.service.getNode(PERSONA_A, NODE_1))).toBe('A own content');
  });
});
