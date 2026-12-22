import { randomBytes } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { createMemoryKeyProvider, isMemoryGraphError } from '../src/index.js';
import type { KeySeed, MemoryGraphError } from '../src/index.js';
import type { PersonaId } from '@soul-harness/contracts';
import { PERSONA_A, PERSONA_B } from './helpers/fixture.js';

const PERSONA_C = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABE' as PersonaId;

const KEY_BYTES = randomBytes(32);
const OTHER_BYTES = randomBytes(32);
const THIRD_BYTES = randomBytes(32);

const SUBJECTIVE_A = 'subjective:key-00000001';
const FACTUAL_A1 = 'factual:key-00000001';
const FACTUAL_A2 = 'factual:key-00000002';
const FACTUAL_A3 = 'factual:key-00000003';
const FACTUAL_B1 = 'factual:key-00000001';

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
    { personaId: PERSONA_A, domain: 'subjective', keyPointer: SUBJECTIVE_A, key: KEY_BYTES },
    { personaId: PERSONA_A, domain: 'factual', keyPointer: FACTUAL_A1, key: KEY_BYTES },
    { personaId: PERSONA_A, domain: 'factual', keyPointer: FACTUAL_A2, key: OTHER_BYTES },
    { personaId: PERSONA_B, domain: 'factual', keyPointer: FACTUAL_B1, key: THIRD_BYTES },
  ];
  return createMemoryKeyProvider(seeds);
}

describe('KeyProvider — E4 invalidateDomain and injectKey (exact composite tombstones)', () => {
  it('destroys every factual key of one persona, zeroes them and returns the count', () => {
    const keyProvider = provider();
    expect(keyProvider.invalidateDomain({ personaId: PERSONA_A, domain: 'factual' })).toBe(2);
    expect(
      errorOf(() =>
        keyProvider.resolveKey({
          personaId: PERSONA_A,
          domain: 'factual',
          keyPointer: FACTUAL_A1,
        }),
      ).code,
    ).toBe('memory_key_invalidated');
    expect(
      errorOf(() =>
        keyProvider.resolveKey({
          personaId: PERSONA_A,
          domain: 'factual',
          keyPointer: FACTUAL_A2,
        }),
      ).code,
    ).toBe('memory_key_invalidated');
    // Subjective keys of the same persona are untouched.
    expect(
      Buffer.from(
        keyProvider.resolveKey({
          personaId: PERSONA_A,
          domain: 'subjective',
          keyPointer: SUBJECTIVE_A,
        }),
      ).equals(KEY_BYTES),
    ).toBe(true);
    // Another persona's factual key with the same pointer token is untouched.
    expect(
      Buffer.from(
        keyProvider.resolveKey({
          personaId: PERSONA_B,
          domain: 'factual',
          keyPointer: FACTUAL_B1,
        }),
      ).equals(THIRD_BYTES),
    ).toBe(true);
    // Second call is idempotent and reports zero.
    expect(keyProvider.invalidateDomain({ personaId: PERSONA_A, domain: 'factual' })).toBe(0);
  });

  it('allows injecting a new pointer after destruction but blocks reuse of a destroyed pointer', () => {
    const keyProvider = provider();
    expect(keyProvider.invalidateDomain({ personaId: PERSONA_A, domain: 'factual' })).toBe(2);
    const freshBytes = randomBytes(32);
    keyProvider.injectKey({
      personaId: PERSONA_A,
      domain: 'factual',
      keyPointer: FACTUAL_A3,
      key: freshBytes,
    });
    expect(
      Buffer.from(
        keyProvider.resolveKey({
          personaId: PERSONA_A,
          domain: 'factual',
          keyPointer: FACTUAL_A3,
        }),
      ).equals(freshBytes),
    ).toBe(true);
    // Old destroyed pointer cannot be re-injected in this provider instance.
    expect(
      errorOf(() =>
        keyProvider.injectKey({
          personaId: PERSONA_A,
          domain: 'factual',
          keyPointer: FACTUAL_A1,
          key: randomBytes(32),
        }),
      ).code,
    ).toBe('memory_key_invalidated');
    // Same pointer token under another persona is a different composite key.
    const otherPersonaBytes = randomBytes(32);
    keyProvider.injectKey({
      personaId: PERSONA_C,
      domain: 'factual',
      keyPointer: FACTUAL_A1,
      key: otherPersonaBytes,
    });
    expect(
      Buffer.from(
        keyProvider.resolveKey({
          personaId: PERSONA_C,
          domain: 'factual',
          keyPointer: FACTUAL_A1,
        }),
      ).equals(otherPersonaBytes),
    ).toBe(true);
  });

  it('rejects duplicate injection and validates input shape like constructor seeds', () => {
    const keyProvider = provider();
    expect(
      errorOf(() =>
        keyProvider.injectKey({
          personaId: PERSONA_A,
          domain: 'factual',
          keyPointer: FACTUAL_A1,
          key: KEY_BYTES,
        }),
      ).code,
    ).toBe('memory_invalid_argument');
    expect(
      errorOf(() =>
        keyProvider.injectKey({
          personaId: PERSONA_A,
          domain: 'factual',
          keyPointer: FACTUAL_A3,
          key: new Uint8Array(31),
        }),
      ).code,
    ).toBe('memory_key_invalid');
    expect(
      errorOf(() =>
        keyProvider.invalidateDomain({
          personaId: 'bad' as typeof PERSONA_A,
          domain: 'factual',
        }),
      ).code,
    ).toBe('memory_invalid_argument');
    expect(
      errorOf(() =>
        keyProvider.invalidateDomain({
          personaId: PERSONA_A,
          domain: 'archive' as unknown as 'factual',
        }),
      ).code,
    ).toBe('memory_key_pointer_invalid');
  });

  it('keeps E3 destroyAll semantics: clears keys and tombstones', () => {
    const keyProvider = provider();
    keyProvider.invalidateDomain({ personaId: PERSONA_A, domain: 'factual' });
    keyProvider.destroyAll();
    // After destroyAll, state is fully cleared so the pointer is unknown, not tombstoned.
    expect(
      errorOf(() =>
        keyProvider.resolveKey({
          personaId: PERSONA_A,
          domain: 'factual',
          keyPointer: FACTUAL_A1,
        }),
      ).code,
    ).toBe('memory_key_not_found');
    keyProvider.injectKey({
      personaId: PERSONA_A,
      domain: 'factual',
      keyPointer: FACTUAL_A1,
      key: randomBytes(32),
    });
  });
});
