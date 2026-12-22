import { randomBytes } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import type { FactualRecordId } from '@soul-harness/contracts';

import {
  AEAD_KEY_BYTES,
  MEMORY_GRAPH_ERROR_MESSAGES,
  buildAad,
  decrypt,
  encrypt,
  isMemoryGraphError,
} from '../src/index.js';
import type { AeadContext, MemoryGraphError } from '../src/index.js';
import { NODE_1, PERSONA_A, PERSONA_B } from './helpers/fixture.js';

const KEY = randomBytes(AEAD_KEY_BYTES);
const RECORD_1 = 'fact_00000000000000000000000000000001' as FactualRecordId;
const RECORD_2 = 'fact_00000000000000000000000000000002' as FactualRecordId;

const FACTUAL_CONTEXT: AeadContext = {
  domain: 'factual',
  personaId: PERSONA_A,
  entity: 'factual_record',
  entityId: RECORD_1,
  field: 'content_enc',
};

const SUBJECTIVE_CONTEXT: AeadContext = {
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

function expectDecryptFailed(run: () => unknown): void {
  const error = errorOf(run);
  expect(error.code).toBe('memory_decrypt_failed');
  expect(error.message).toBe(MEMORY_GRAPH_ERROR_MESSAGES.memory_decrypt_failed);
  expect(error.cause).toBeUndefined();
}

describe('factual AEAD (E4 fixed AAD canonical string)', () => {
  it('builds the fixed canonical AAD with the independent factual prefix', () => {
    const aad = buildAad(FACTUAL_CONTEXT);
    expect(Buffer.from(aad).toString('utf8')).toBe(
      `soul.factual.aead.v1\nfactual\n${PERSONA_A}\nfactual_record\n${RECORD_1}\ncontent_enc`,
    );
  });

  it('round-trips factual plaintext and leaves the blob reusable', () => {
    const blob = encrypt('完整事实 canary', KEY, FACTUAL_CONTEXT);
    const snapshot = Uint8Array.from(blob);
    const first = decrypt(blob, KEY, FACTUAL_CONTEXT);
    expect(Buffer.from(first).toString('utf8')).toBe('完整事实 canary');
    const second = decrypt(blob, KEY, FACTUAL_CONTEXT);
    expect(Buffer.from(second).toString('utf8')).toBe('完整事实 canary');
    expect(Buffer.from(blob).equals(Buffer.from(snapshot))).toBe(true);
  });

  it('rejects cross-persona, cross-row, cross-domain and cross-entity substitution', () => {
    const blob = encrypt('factual secret', KEY, FACTUAL_CONTEXT);
    expectDecryptFailed(() => decrypt(blob, KEY, { ...FACTUAL_CONTEXT, personaId: PERSONA_B }));
    expectDecryptFailed(() => decrypt(blob, KEY, { ...FACTUAL_CONTEXT, entityId: RECORD_2 }));
    // Cross-domain: changing the domain either fails context pairing or the tag.
    const crossDomain = errorOf(() =>
      decrypt(blob, KEY, { ...FACTUAL_CONTEXT, domain: 'subjective' }),
    );
    expect(['memory_invalid_argument', 'memory_decrypt_failed']).toContain(crossDomain.code);
    // Cross-entity: a memory node blob and a factual blob never authenticate interchangeably.
    const memoryBlob = encrypt('memory secret', KEY, SUBJECTIVE_CONTEXT);
    expectDecryptFailed(() => decrypt(memoryBlob, KEY, { ...FACTUAL_CONTEXT, entityId: RECORD_1 }));
    expectDecryptFailed(() => decrypt(blob, KEY, { ...SUBJECTIVE_CONTEXT, entityId: NODE_1 }));
  });

  it('rejects factual context pairing errors deterministically', () => {
    expect(errorOf(() => buildAad({ ...FACTUAL_CONTEXT, field: 'payload_enc' })).code).toBe(
      'memory_invalid_argument',
    );
    expect(errorOf(() => buildAad({ ...FACTUAL_CONTEXT, domain: 'subjective' })).code).toBe(
      'memory_invalid_argument',
    );
    expect(
      errorOf(() =>
        buildAad({
          ...FACTUAL_CONTEXT,
          entityId: 'bad id' as unknown as FactualRecordId,
        }),
      ).code,
    ).toBe('memory_invalid_argument');
  });
});
