/**
 * AEAD primitive (SH-013 E3 D2, plan §2).
 *
 * AES-256-GCM via `node:crypto`. Blob layout:
 *   byte 0        version = 0x01
 *   bytes 1..12   nonce (12 bytes, random per encryption)
 *   bytes 13..    ciphertext
 *   last 16 bytes GCM authentication tag
 *
 * The AAD context binds domain / personaId / entity / entityId / field so a
 * ciphertext moved to another row, persona, entity, or field fails
 * authentication. Subjective entities use the `soul.memory.aead.v1` prefix;
 * the E4 `factual_record` entity uses the independent `soul.factual.aead.v1`
 * prefix (fixed canonical string, see SH-013 E4 plan §4.1). Nonce randomness
 * defaults to `crypto.randomBytes(12)`; an injected `randomBytes` exists only
 * for deterministic tests (legacy E3 seam; not exposed by factual-record).
 */

import { createCipheriv, createDecipheriv, randomBytes as cryptoRandomBytes } from 'node:crypto';

import {
  isFactualRecordId,
  isMemoryFragmentId,
  isMemoryNodeId,
  isPersonaId,
} from '@soul-harness/contracts';

import { MemoryGraphError } from '../errors.js';

export const AEAD_VERSION = 0x01 as const;
export const AEAD_KEY_BYTES = 32 as const;
export const AEAD_NONCE_BYTES = 12 as const;
export const AEAD_TAG_BYTES = 16 as const;
export const AEAD_HEADER_BYTES = 1 + AEAD_NONCE_BYTES;
export const AEAD_MIN_BLOB_BYTES = AEAD_HEADER_BYTES + AEAD_TAG_BYTES;

export type AeadDomain = 'subjective' | 'factual';
export type AeadEntity = 'node' | 'fragment' | 'factual_record';
export type AeadField = 'payload_enc' | 'content_enc';

export interface AeadContext {
  readonly domain: AeadDomain;
  readonly personaId: string;
  readonly entity: AeadEntity;
  readonly entityId: string;
  readonly field: AeadField;
}

export interface AeadOptions {
  /** Test-only deterministic nonce source. Production uses crypto.randomBytes. */
  readonly randomBytes?: (size: number) => Uint8Array;
}

const AAD_PREFIX = 'soul.memory.aead.v1';
const FACTUAL_AAD_PREFIX = 'soul.factual.aead.v1';

function invalidContext(field: string): never {
  throw new MemoryGraphError('memory_invalid_argument', { details: { field } });
}

function assertContext(context: AeadContext): void {
  if (typeof context !== 'object' || context === null) {
    invalidContext('context');
  }
  if (context.domain !== 'subjective' && context.domain !== 'factual') {
    invalidContext('domain');
  }
  if (!isPersonaId(context.personaId)) {
    invalidContext('personaId');
  }
  if (
    context.entity !== 'node' &&
    context.entity !== 'fragment' &&
    context.entity !== 'factual_record'
  ) {
    invalidContext('entity');
  }
  if (context.entity === 'node' && !isMemoryNodeId(context.entityId)) {
    invalidContext('entityId');
  }
  if (context.entity === 'fragment' && !isMemoryFragmentId(context.entityId)) {
    invalidContext('entityId');
  }
  if (context.entity === 'factual_record') {
    if (context.domain !== 'factual') {
      invalidContext('domain');
    }
    if (!isFactualRecordId(context.entityId)) {
      invalidContext('entityId');
    }
  }
  if (
    (context.entity === 'node' && context.field !== 'payload_enc') ||
    (context.entity === 'fragment' && context.field !== 'content_enc') ||
    (context.entity === 'factual_record' && context.field !== 'content_enc')
  ) {
    invalidContext('field');
  }
}

/** Canonical UTF-8 AAD bytes; never stored in the blob. */
export function buildAad(context: AeadContext): Uint8Array {
  assertContext(context);
  const prefix = context.entity === 'factual_record' ? FACTUAL_AAD_PREFIX : AAD_PREFIX;
  const canonical = `${prefix}\n${context.domain}\n${context.personaId}\n${context.entity}\n${context.entityId}\n${context.field}`;
  return Buffer.from(canonical, 'utf8');
}

function assertKey(contentKey: unknown): asserts contentKey is Uint8Array {
  if (!(contentKey instanceof Uint8Array) || contentKey.byteLength !== AEAD_KEY_BYTES) {
    throw new MemoryGraphError('memory_key_invalid');
  }
}

function drawNonce(options: AeadOptions | undefined): Buffer {
  if (options !== undefined && (typeof options !== 'object' || options === null)) {
    invalidContext('options');
  }
  const source = options?.randomBytes ?? cryptoRandomBytes;
  if (typeof source !== 'function') {
    invalidContext('randomBytes');
  }
  const produced = source(AEAD_NONCE_BYTES);
  if (!(produced instanceof Uint8Array) || produced.byteLength !== AEAD_NONCE_BYTES) {
    invalidContext('randomBytes');
  }
  return Buffer.from(produced);
}

function toPlaintextBuffer(plaintext: unknown): {
  readonly buffer: Buffer;
  readonly owned: boolean;
} {
  if (typeof plaintext === 'string') {
    return { buffer: Buffer.from(plaintext, 'utf8'), owned: true };
  }
  if (plaintext instanceof Uint8Array) {
    return {
      buffer: Buffer.from(plaintext.buffer, plaintext.byteOffset, plaintext.byteLength),
      owned: false,
    };
  }
  invalidContext('plaintext');
}

/** Encrypts plaintext (string or bytes) and returns `version || nonce || ciphertext || tag`. */
export function encrypt(
  plaintext: string | Uint8Array,
  contentKey: Uint8Array,
  context: AeadContext,
  options?: AeadOptions,
): Uint8Array {
  assertKey(contentKey);
  const aad = buildAad(context);
  const nonce = drawNonce(options);
  const { buffer: plain, owned } = toPlaintextBuffer(plaintext);
  try {
    const cipher = createCipheriv('aes-256-gcm', contentKey, nonce, {
      authTagLength: AEAD_TAG_BYTES,
    });
    cipher.setAAD(aad);
    const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
    const tag = cipher.getAuthTag();
    if (tag.byteLength !== AEAD_TAG_BYTES) {
      throw new MemoryGraphError('memory_invalid_argument', { details: { field: 'tag' } });
    }
    return Buffer.concat([Buffer.from([AEAD_VERSION]), nonce, encrypted, tag]);
  } catch (error) {
    if (error instanceof MemoryGraphError) {
      throw error;
    }
    throw new MemoryGraphError('memory_invalid_argument', { details: { field: 'cipher' } });
  } finally {
    if (owned) {
      plain.fill(0);
    }
    nonce.fill(0);
  }
}

/**
 * Decrypts a blob. Any malformed input (short blob, wrong version, tampered
 * nonce/ciphertext/tag, wrong key, wrong AAD) maps to `memory_decrypt_failed`.
 */
export function decrypt(
  ciphertextBlob: Uint8Array,
  contentKey: Uint8Array,
  context: AeadContext,
): Uint8Array {
  assertKey(contentKey);
  const aad = buildAad(context);
  if (!(ciphertextBlob instanceof Uint8Array) || ciphertextBlob.byteLength < AEAD_MIN_BLOB_BYTES) {
    throw new MemoryGraphError('memory_decrypt_failed');
  }
  if (ciphertextBlob[0] !== AEAD_VERSION) {
    throw new MemoryGraphError('memory_decrypt_failed');
  }
  const nonceStart = 1;
  const cipherStart = AEAD_HEADER_BYTES;
  const tagStart = ciphertextBlob.byteLength - AEAD_TAG_BYTES;
  // Copy the nonce: a Buffer view over the caller's blob would be mutated by
  // the zeroization below (and a second decrypt of the same blob would fail).
  const nonce = Buffer.from(ciphertextBlob.subarray(nonceStart, nonceStart + AEAD_NONCE_BYTES));
  const ciphertext = Buffer.from(
    ciphertextBlob.buffer,
    ciphertextBlob.byteOffset + cipherStart,
    tagStart - cipherStart,
  );
  const tag = Buffer.from(
    ciphertextBlob.buffer,
    ciphertextBlob.byteOffset + tagStart,
    AEAD_TAG_BYTES,
  );
  const parts: Buffer[] = [];
  try {
    const decipher = createDecipheriv('aes-256-gcm', contentKey, nonce, {
      authTagLength: AEAD_TAG_BYTES,
    });
    decipher.setAAD(aad);
    decipher.setAuthTag(tag);
    const head = decipher.update(ciphertext);
    if (head.byteLength > 0) {
      parts.push(head);
    }
    const tail = decipher.final();
    if (tail.byteLength > 0) {
      parts.push(tail);
    }
    // Copy into a fresh output and zero every intermediate plaintext chunk on
    // the success path too (matches the catch path and A2d discipline).
    const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
    const output = Buffer.alloc(total);
    let offset = 0;
    for (const part of parts) {
      part.copy(output, offset);
      offset += part.byteLength;
      part.fill(0);
    }
    parts.length = 0;
    return output;
  } catch {
    for (const part of parts) {
      part.fill(0);
    }
    parts.length = 0;
    throw new MemoryGraphError('memory_decrypt_failed');
  } finally {
    nonce.fill(0);
    // `ciphertext`/`tag` are views over the caller's blob; never mutate them.
  }
}
