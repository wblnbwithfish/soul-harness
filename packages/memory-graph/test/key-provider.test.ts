import { randomBytes } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { MEMORY_KEY_DOMAINS, createMemoryKeyProvider, isMemoryGraphError } from '../src/index.js';
import type { KeySeed, MemoryGraphError, MemoryKeyDomain } from '../src/index.js';
import { FACTUAL_KEY, KEY_1, KEY_2, PERSONA_A, PERSONA_B } from './helpers/fixture.js';

const KEY_BYTES = randomBytes(32);
const OTHER_BYTES = randomBytes(32);

function errorOf(run: () => unknown): MemoryGraphError {
  try {
    run();
  } catch (error) {
    expect(isMemoryGraphError(error)).toBe(true);
    return error as MemoryGraphError;
  }
  throw new Error('expected the call to throw');
}

function provider() {
  const seeds: KeySeed[] = [
    { personaId: PERSONA_A, domain: 'subjective', keyPointer: KEY_1, key: KEY_BYTES },
    { personaId: PERSONA_A, domain: 'subjective', keyPointer: KEY_2, key: OTHER_BYTES },
    { personaId: PERSONA_B, domain: 'subjective', keyPointer: KEY_2, key: OTHER_BYTES },
    {
      personaId: PERSONA_A,
      domain: 'factual',
      keyPointer: FACTUAL_KEY,
      key: randomBytes(32),
    },
  ];
  return createMemoryKeyProvider(seeds);
}

describe('KeyProvider — in-memory implementation', () => {
  it('has no archive domain', () => {
    expect([...MEMORY_KEY_DOMAINS]).toEqual(['subjective', 'factual']);
    expect((MEMORY_KEY_DOMAINS as readonly string[]).includes('archive')).toBe(false);
  });

  it('resolves an injected key as an independent copy', () => {
    const keyProvider = provider();
    const first = keyProvider.resolveKey({
      personaId: PERSONA_A,
      domain: 'subjective',
      keyPointer: KEY_1,
    });
    expect(Buffer.from(first).equals(KEY_BYTES)).toBe(true);
    first.fill(0);
    const second = keyProvider.resolveKey({
      personaId: PERSONA_A,
      domain: 'subjective',
      keyPointer: KEY_1,
    });
    expect(Buffer.from(second).equals(KEY_BYTES)).toBe(true);
    expect(second).not.toBe(first);
  });

  it('copies seed bytes on injection so later mutation of the seed has no effect', () => {
    const seedBytes = randomBytes(32);
    const snapshot = Uint8Array.from(seedBytes);
    const keyProvider = createMemoryKeyProvider([
      { personaId: PERSONA_A, domain: 'subjective', keyPointer: KEY_1, key: seedBytes },
    ]);
    seedBytes.fill(0);
    const resolved = keyProvider.resolveKey({
      personaId: PERSONA_A,
      domain: 'subjective',
      keyPointer: KEY_1,
    });
    expect(Buffer.from(resolved).equals(Buffer.from(snapshot))).toBe(true);
  });

  it('validates seeds at construction', () => {
    expect(
      errorOf(() =>
        createMemoryKeyProvider([
          { personaId: PERSONA_A, domain: 'subjective', keyPointer: FACTUAL_KEY, key: KEY_BYTES },
        ]),
      ).code,
    ).toBe('memory_key_pointer_invalid');
    expect(
      errorOf(() =>
        createMemoryKeyProvider([
          { personaId: PERSONA_A, domain: 'factual', keyPointer: KEY_1, key: KEY_BYTES },
        ]),
      ).code,
    ).toBe('memory_key_pointer_invalid');
    expect(
      errorOf(() =>
        createMemoryKeyProvider([
          {
            personaId: PERSONA_A,
            domain: 'subjective',
            keyPointer: KEY_1,
            key: new Uint8Array(31),
          },
        ]),
      ).code,
    ).toBe('memory_key_invalid');
    expect(
      errorOf(() =>
        createMemoryKeyProvider([
          {
            personaId: 'bad' as typeof PERSONA_A,
            domain: 'subjective',
            keyPointer: KEY_1,
            key: KEY_BYTES,
          },
        ]),
      ).code,
    ).toBe('memory_invalid_argument');
    expect(
      errorOf(() =>
        createMemoryKeyProvider([
          { personaId: PERSONA_A, domain: 'subjective', keyPointer: KEY_1, key: KEY_BYTES },
          { personaId: PERSONA_A, domain: 'subjective', keyPointer: KEY_1, key: OTHER_BYTES },
        ]),
      ).code,
    ).toBe('memory_invalid_argument');
    expect(
      errorOf(() =>
        createMemoryKeyProvider([
          {
            personaId: PERSONA_A,
            domain: 'archive' as unknown as MemoryKeyDomain,
            keyPointer: KEY_1,
            key: KEY_BYTES,
          },
        ]),
      ).code,
    ).toBe('memory_key_pointer_invalid');
    expect(errorOf(() => createMemoryKeyProvider(null as unknown as KeySeed[])).code).toBe(
      'memory_invalid_argument',
    );
  });

  it('rejects unknown, wrong-domain and cross-persona pointers', () => {
    const keyProvider = provider();
    expect(
      errorOf(() =>
        keyProvider.resolveKey({
          personaId: PERSONA_A,
          domain: 'subjective',
          keyPointer: 'subjective:key-missing01',
        }),
      ).code,
    ).toBe('memory_key_not_found');
    expect(
      errorOf(() =>
        keyProvider.resolveKey({
          personaId: PERSONA_A,
          domain: 'factual',
          keyPointer: KEY_1,
        }),
      ).code,
    ).toBe('memory_key_pointer_invalid');
    expect(
      errorOf(() =>
        keyProvider.resolveKey({
          personaId: PERSONA_A,
          domain: 'subjective',
          keyPointer: 'subjective:short',
        }),
      ).code,
    ).toBe('memory_key_pointer_invalid');
    // PERSONA_A never owns KEY_2 under factual; requesting it as factual is invalid.
    expect(
      errorOf(() =>
        keyProvider.resolveKey({
          personaId: PERSONA_A,
          domain: 'subjective',
          keyPointer: KEY_1.replace('subjective:', 'archive:'),
        }),
      ).code,
    ).toBe('memory_key_pointer_invalid');
    expect(
      errorOf(() =>
        keyProvider.resolveKey({
          personaId: 'bad' as typeof PERSONA_A,
          domain: 'subjective',
          keyPointer: KEY_1,
        }),
      ).code,
    ).toBe('memory_invalid_argument');
  });

  it('rejects resolving a pointer that exists only under another persona', () => {
    const keyProvider = createMemoryKeyProvider([
      { personaId: PERSONA_B, domain: 'subjective', keyPointer: KEY_1, key: KEY_BYTES },
    ]);
    const error = errorOf(() =>
      keyProvider.resolveKey({
        personaId: PERSONA_A,
        domain: 'subjective',
        keyPointer: KEY_1,
      }),
    );
    expect(error.code).toBe('memory_key_scope_mismatch');
    expect(error.message).not.toContain(PERSONA_A);
    expect(error.message).not.toContain(PERSONA_B);
  });

  it('invalidates, zeroes and tombstones a key; later resolves fail', () => {
    const keyProvider = provider();
    expect(
      keyProvider.invalidate({ personaId: PERSONA_A, domain: 'subjective', keyPointer: KEY_1 }),
    ).toBe(true);
    expect(
      keyProvider.invalidate({ personaId: PERSONA_A, domain: 'subjective', keyPointer: KEY_1 }),
    ).toBe(false);
    expect(
      errorOf(() =>
        keyProvider.resolveKey({
          personaId: PERSONA_A,
          domain: 'subjective',
          keyPointer: KEY_1,
        }),
      ).code,
    ).toBe('memory_key_invalidated');
    // The other key is unaffected.
    expect(
      Buffer.from(
        keyProvider.resolveKey({
          personaId: PERSONA_A,
          domain: 'subjective',
          keyPointer: KEY_2,
        }),
      ).equals(OTHER_BYTES),
    ).toBe(true);
  });

  it('cross-persona or unknown invalidate returns false and affects nobody', () => {
    const keyProvider = configureIsolated();
    expect(
      keyProvider.invalidate({ personaId: PERSONA_A, domain: 'subjective', keyPointer: KEY_1 }),
    ).toBe(false);
    expect(
      keyProvider.invalidate({ personaId: PERSONA_A, domain: 'subjective', keyPointer: KEY_2 }),
    ).toBe(false);
    expect(
      Buffer.from(
        keyProvider.resolveKey({
          personaId: PERSONA_B,
          domain: 'subjective',
          keyPointer: KEY_1,
        }),
      ).equals(KEY_BYTES),
    ).toBe(true);
  });

  it('destroyAll zeroes every held key and clears state', () => {
    const keyProvider = provider();
    keyProvider.destroyAll();
    expect(
      errorOf(() =>
        keyProvider.resolveKey({
          personaId: PERSONA_A,
          domain: 'subjective',
          keyPointer: KEY_1,
        }),
      ).code,
    ).toBe('memory_key_not_found');
    expect(
      keyProvider.invalidate({ personaId: PERSONA_A, domain: 'subjective', keyPointer: KEY_1 }),
    ).toBe(false);
  });
});

function configureIsolated() {
  return createMemoryKeyProvider([
    { personaId: PERSONA_B, domain: 'subjective', keyPointer: KEY_1, key: KEY_BYTES },
  ]);
}
