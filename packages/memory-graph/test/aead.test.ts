import { randomBytes } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  AEAD_KEY_BYTES,
  AEAD_MIN_BLOB_BYTES,
  AEAD_NONCE_BYTES,
  AEAD_TAG_BYTES,
  AEAD_VERSION,
  MEMORY_GRAPH_ERROR_MESSAGES,
  buildAad,
  decrypt,
  encrypt,
  isMemoryGraphError,
} from '../src/index.js';
import type { AeadContext, MemoryGraphError } from '../src/index.js';
import { NODE_1, NODE_2, PERSONA_A, PERSONA_B } from './helpers/fixture.js';

const KEY = randomBytes(AEAD_KEY_BYTES);
const OTHER_KEY = randomBytes(AEAD_KEY_BYTES);

const CONTEXT: AeadContext = {
  domain: 'subjective',
  personaId: PERSONA_A,
  entity: 'node',
  entityId: NODE_1,
  field: 'payload_enc',
};

function errorOf(run: () => unknown): MemoryGraphError {
  try {
    run();
  } catch (error) {
    expect(isMemoryGraphError(error)).toBe(true);
    return error as MemoryGraphError;
  }
  throw new Error('expected the call to throw');
}

function assertDecryptFailed(run: () => unknown): void {
  const error = errorOf(run);
  expect(error.code).toBe('memory_decrypt_failed');
  expect(error.message).toBe(MEMORY_GRAPH_ERROR_MESSAGES.memory_decrypt_failed);
  expect(error.cause).toBeUndefined();
}

describe('AEAD primitive', () => {
  it('round-trips UTF-8, Unicode and empty plaintext', () => {
    const samples = ['hello memory', '中文记忆图谱 🌟', ''];
    for (const plain of samples) {
      const blob = encrypt(plain, KEY, CONTEXT);
      const decrypted = decrypt(blob, KEY, CONTEXT);
      expect(Buffer.from(decrypted).toString('utf8')).toBe(plain);
      expect(blob[0]).toBe(AEAD_VERSION);
      expect(blob.byteLength).toBe(
        1 + AEAD_NONCE_BYTES + Buffer.byteLength(plain, 'utf8') + AEAD_TAG_BYTES,
      );
    }
    expect(encrypt('', KEY, CONTEXT).byteLength).toBe(AEAD_MIN_BLOB_BYTES);
  });

  it('accepts byte plaintext without mutating caller input', () => {
    const plain = Uint8Array.from([1, 2, 3, 250]);
    const snapshot = Uint8Array.from(plain);
    const blob = encrypt(plain, KEY, CONTEXT);
    expect(Array.from(plain)).toEqual(Array.from(snapshot));
    expect(Array.from(decrypt(blob, KEY, CONTEXT))).toEqual(Array.from(snapshot));
  });

  it('produces different blobs and nonces for the same plaintext (random nonce)', () => {
    const first = encrypt('same text', KEY, CONTEXT);
    const second = encrypt('same text', KEY, CONTEXT);
    expect(Buffer.from(first).equals(Buffer.from(second))).toBe(false);
    expect(Buffer.from(first.subarray(1, 13)).equals(Buffer.from(second.subarray(1, 13)))).toBe(
      false,
    );
    expect(Buffer.from(decrypt(first, KEY, CONTEXT)).toString('utf8')).toBe('same text');
    expect(Buffer.from(decrypt(second, KEY, CONTEXT)).toString('utf8')).toBe('same text');
  });

  it('uses injected randomBytes only for deterministic test nonces', () => {
    const nonce = Uint8Array.from([7, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    let requested = 0;
    const opts = {
      randomBytes: (size: number): Uint8Array => {
        requested = size;
        return nonce;
      },
    };
    const a = encrypt('fixed', KEY, CONTEXT, opts);
    const b = encrypt('fixed', KEY, CONTEXT, opts);
    expect(requested).toBe(AEAD_NONCE_BYTES);
    expect(Buffer.from(a.subarray(1, 13)).equals(Buffer.from(nonce))).toBe(true);
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
  });

  it('rejects an injected nonce source returning the wrong length', () => {
    const error = errorOf(() =>
      encrypt('x', KEY, CONTEXT, { randomBytes: () => new Uint8Array(11) }),
    );
    expect(error.code).toBe('memory_invalid_argument');
  });

  it('does not mutate the caller blob: decrypting the same blob twice succeeds', () => {
    const blob = encrypt('repeatable decrypt', KEY, CONTEXT);
    const snapshot = Uint8Array.from(blob);
    const first = decrypt(blob, KEY, CONTEXT);
    expect(Buffer.from(blob).equals(Buffer.from(snapshot))).toBe(true);
    expect(Buffer.from(first).toString('utf8')).toBe('repeatable decrypt');
    // Second decrypt of the exact same blob must still authenticate (F1 regression).
    const second = decrypt(blob, KEY, CONTEXT);
    expect(Buffer.from(second).toString('utf8')).toBe('repeatable decrypt');
    expect(Buffer.from(blob).equals(Buffer.from(snapshot))).toBe(true);
    // Large multi-chunk plaintext round-trips and still leaves the blob intact.
    const large = 'L'.repeat(200_000);
    const largeBlob = encrypt(large, KEY, CONTEXT);
    const largeSnapshot = Uint8Array.from(largeBlob);
    expect(Buffer.from(decrypt(largeBlob, KEY, CONTEXT)).toString('utf8')).toBe(large);
    expect(Buffer.from(largeBlob).equals(Buffer.from(largeSnapshot))).toBe(true);
    expect(Buffer.from(decrypt(largeBlob, KEY, CONTEXT)).toString('utf8')).toBe(large);
  });

  it('builds the canonical AAD context string', () => {
    const aad = Buffer.from(
      buildAad({
        domain: 'subjective',
        personaId: PERSONA_A,
        entity: 'node',
        entityId: NODE_1,
        field: 'payload_enc',
      }),
    ).toString('utf8');
    expect(aad).toBe(`soul.memory.aead.v1\nsubjective\n${PERSONA_A}\nnode\n${NODE_1}\npayload_enc`);
  });

  it('fails closed on tampered nonce, ciphertext, tag, version and truncation', () => {
    const blob = encrypt('tamper target', KEY, CONTEXT);
    const mutate = (index: number): Uint8Array => {
      const copy = Uint8Array.from(blob);
      copy[index] = (copy[index] ?? 0) ^ 0x01;
      return copy;
    };
    // version
    assertDecryptFailed(() => decrypt(mutate(0), KEY, CONTEXT));
    // nonce first/last byte
    assertDecryptFailed(() => decrypt(mutate(1), KEY, CONTEXT));
    assertDecryptFailed(() => decrypt(mutate(12), KEY, CONTEXT));
    // first ciphertext byte and last ciphertext byte
    assertDecryptFailed(() => decrypt(mutate(13), KEY, CONTEXT));
    assertDecryptFailed(() => decrypt(mutate(blob.byteLength - AEAD_TAG_BYTES - 1), KEY, CONTEXT));
    // tag first/last byte
    assertDecryptFailed(() => decrypt(mutate(blob.byteLength - AEAD_TAG_BYTES), KEY, CONTEXT));
    assertDecryptFailed(() => decrypt(mutate(blob.byteLength - 1), KEY, CONTEXT));
    // truncations
    assertDecryptFailed(() => decrypt(blob.subarray(0, blob.byteLength - 1), KEY, CONTEXT));
    assertDecryptFailed(() => decrypt(blob.subarray(0, AEAD_MIN_BLOB_BYTES - 1), KEY, CONTEXT));
    assertDecryptFailed(() => decrypt(new Uint8Array(0), KEY, CONTEXT));
    assertDecryptFailed(() => decrypt(new Uint8Array(28), KEY, CONTEXT));
  });

  it('fails closed with the wrong key or a mismatched AAD context', () => {
    const blob = encrypt('context bound', KEY, CONTEXT);
    assertDecryptFailed(() => decrypt(blob, OTHER_KEY, CONTEXT));
    assertDecryptFailed(() => decrypt(blob, KEY, { ...CONTEXT, personaId: PERSONA_B }));
    assertDecryptFailed(() => decrypt(blob, KEY, { ...CONTEXT, entityId: NODE_2 }));
    assertDecryptFailed(() => decrypt(blob, KEY, { ...CONTEXT, domain: 'factual' }));
    assertDecryptFailed(() =>
      decrypt(blob, KEY, {
        domain: 'subjective',
        personaId: PERSONA_A,
        entity: 'fragment',
        entityId: 'frg_01JQ8Z3K5M7P9R2T4V6X8Z0AB1',
        field: 'content_enc',
      }),
    );
  });

  it('rejects invalid key material without echoing key bytes', () => {
    for (const bad of [
      new Uint8Array(31),
      new Uint8Array(33),
      new Uint8Array(0),
      'not-bytes' as unknown as Uint8Array,
    ]) {
      const encryptError = errorOf(() => encrypt('x', bad, CONTEXT));
      expect(encryptError.code).toBe('memory_key_invalid');
      const blob = encrypt('x', KEY, CONTEXT);
      const decryptError = errorOf(() => decrypt(blob, bad, CONTEXT));
      expect(decryptError.code).toBe('memory_key_invalid');
    }
  });

  it('never includes plaintext, key or ciphertext in error messages', () => {
    const canary = 'CANARY_AEAD_7f3a9c1e5b2d';
    const blob = encrypt(canary, KEY, CONTEXT);
    const tampered = Uint8Array.from(blob);
    tampered[14] = (tampered[14] ?? 0) ^ 0xff;
    const error = errorOf(() => decrypt(tampered, OTHER_KEY, CONTEXT));
    const serialized = JSON.stringify(error);
    for (const value of [error.message, serialized, String(error)]) {
      expect(value).not.toContain(canary);
      expect(value).not.toContain(Buffer.from(KEY).toString('hex'));
      expect(value).not.toContain(Buffer.from(blob).toString('base64'));
      expect(value).not.toContain(Buffer.from(blob).toString('hex'));
    }
  });

  it('rejects malformed context and plaintext inputs with structured errors', () => {
    expect(errorOf(() => encrypt(123 as unknown as string, KEY, CONTEXT)).code).toBe(
      'memory_invalid_argument',
    );
    expect(
      errorOf(() =>
        encrypt('x', KEY, { ...CONTEXT, domain: 'archive' as unknown as AeadContext['domain'] }),
      ).code,
    ).toBe('memory_invalid_argument');
    expect(errorOf(() => encrypt('x', KEY, { ...CONTEXT, entityId: 'not-an-id' })).code).toBe(
      'memory_invalid_argument',
    );
    expect(errorOf(() => encrypt('x', KEY, { ...CONTEXT, field: 'content_enc' })).code).toBe(
      'memory_invalid_argument',
    );
    expect(errorOf(() => encrypt('x', KEY, null as unknown as AeadContext)).code).toBe(
      'memory_invalid_argument',
    );
    expect(errorOf(() => decrypt('not-bytes' as unknown as Uint8Array, KEY, CONTEXT)).code).toBe(
      'memory_decrypt_failed',
    );
  });
});
