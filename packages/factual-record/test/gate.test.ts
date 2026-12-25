import { createHash } from 'node:crypto';
import { inspect } from 'node:util';

import { afterEach, describe, expect, it } from 'vitest';

import { isFactualRecordId, type FactualRecordId } from '@soul-harness/contracts';
import { decrypt, isMemoryGraphError } from '@soul-harness/memory-graph';

import { FACTUAL_RECORD_ERROR_MESSAGES, FactualRecordError } from '../src/index.js';
import type { FactualFixture } from './helpers/fixture.js';
import {
  CALLER,
  CANARY,
  CLOCK,
  KEY_A,
  KEY_A_COPY,
  KEY_B,
  PERSONA_A,
  PERSONA_B,
  createFixture,
} from './helpers/fixture.js';

const fixtures: FactualFixture[] = [];

function setup(): FactualFixture {
  const fixture = createFixture();
  fixtures.push(fixture);
  return fixture;
}

afterEach(() => {
  while (fixtures.length > 0) {
    fixtures.pop()?.close();
  }
});

function errorOf(run: () => unknown): FactualRecordError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(FactualRecordError);
    return error as FactualRecordError;
  }
  throw new Error('expected a FactualRecordError');
}

function expectFixed(error: FactualRecordError, code: keyof typeof FACTUAL_RECORD_ERROR_MESSAGES) {
  expect(error.code).toBe(code);
  expect(error.message).toBe(FACTUAL_RECORD_ERROR_MESSAGES[code]);
  expect((error as { cause?: unknown }).cause).toBeUndefined();
  expect(JSON.stringify(error)).not.toContain(CANARY);
  expect(String(error.stack ?? '')).not.toContain(CANARY);
}

function seedRecord(
  fixture: FactualFixture,
  options: {
    personaId?: typeof PERSONA_A;
    content?: string;
    keyPointer?: string;
    sourceEventId?: string;
  } = {},
) {
  const personaId = options.personaId ?? PERSONA_A;
  fixture.enableMode2(personaId);
  const service = fixture.createService();
  return service.createRecord({
    personaId,
    content: options.content ?? CANARY,
    keyPointer: options.keyPointer ?? KEY_A,
    ...(options.sourceEventId === undefined
      ? {}
      : { sourceEventId: options.sourceEventId as never }),
  });
}

describe('T2 / V1b — mode ① P0 gate guard (key and row deliberately left intact)', () => {
  it('denies only because mode ① holds; removing the mode check would decrypt content', () => {
    const fixture = setup();
    const view = seedRecord(fixture);
    const service = fixture.createService();
    // Control read in mode ② succeeds and consumes the private handle.
    const ok = service.readViaGate({
      personaId: PERSONA_A,
      recordId: view.recordId,
      caller: CALLER,
    });
    expect(ok.content.take()).toBe(CANARY);

    // Force the row back to mode ① directly at the storage layer, leaving the
    // key injected and the row ciphertext intact (simulates a bypassed switch).
    const persona = fixture.repos.personas.getById(PERSONA_A);
    if (persona === null) throw new Error('missing persona');
    expect(
      fixture.repos.personas.compareAndSetSecurityMode({
        id: PERSONA_A,
        expectedMode: 'complete_record',
        expectedVersion: persona.version,
        nextMode: 'subjective_forgetting',
        updatedAt: CLOCK + 5,
      }),
    ).not.toBeNull();

    const denied = errorOf(() =>
      service.readViaGate({ personaId: PERSONA_A, recordId: view.recordId, caller: CALLER }),
    );
    expectFixed(denied, 'factual_gate_denied');

    const audits = fixture.repos.factualGateAudits.listPageByPersona({ personaId: PERSONA_A });
    expect(audits.map((audit) => audit.resultCode)).toStrictEqual(['granted', 'denied']);
    expect(audits[1]).toMatchObject({ recordId: view.recordId, caller: CALLER });
    expect(JSON.stringify(audits)).not.toContain(CANARY);
  });
});

describe('T4 — gate success contract and one-shot EphemeralText', () => {
  it('returns metadata + content handle, consumes once, and never serializes plaintext', () => {
    const fixture = setup();
    const view = seedRecord(fixture, { sourceEventId: 'evt_01JQ8Z3K5M7P9R2T4V6X8Z0AB1' });
    const service = fixture.createService();
    const result = service.readViaGate({
      personaId: PERSONA_A,
      recordId: view.recordId,
      caller: CALLER,
    });
    expect(result.response).toEqual({
      personaId: PERSONA_A,
      recordId: view.recordId,
      sourceEventId: 'evt_01JQ8Z3K5M7P9R2T4V6X8Z0AB1',
      createdAt: CLOCK,
    });
    expect(JSON.stringify(result)).not.toContain(CANARY);
    expect(inspect(result, { depth: 5 })).not.toContain(CANARY);
    expect(`${result.content}`).not.toContain(CANARY);
    expect(result.content.consumed).toBe(false);
    expect(result.content.take()).toBe(CANARY);
    expect(result.content.consumed).toBe(true);
    let second: unknown;
    try {
      result.content.take();
    } catch (error) {
      second = error;
    }
    expect(isMemoryGraphError(second)).toBe(true);
    expect((second as { code?: string }).code).toBe('memory_plaintext_consumed');
    expect(JSON.stringify(second)).not.toContain(CANARY);
    expect(String((second as Error).message)).not.toContain(CANARY);
  });

  it('validates gate input shape with fixed errors', () => {
    const fixture = setup();
    const service = fixture.createService();
    const recordId = 'fact_00000000000000000000000000000001' as FactualRecordId;
    expectFixed(
      errorOf(() => service.readViaGate({ personaId: PERSONA_A, recordId, caller: 'bad caller' })),
      'factual_invalid_argument',
    );
    expectFixed(
      errorOf(() =>
        service.readViaGate({
          personaId: PERSONA_A,
          recordId: 'bad id' as FactualRecordId,
          caller: CALLER,
        }),
      ),
      'factual_invalid_argument',
    );
    expectFixed(
      errorOf(() => service.readViaGate({ personaId: 'bad' as never, recordId, caller: CALLER })),
      'factual_invalid_argument',
    );
  });

  it('re-decrypts on every read: deleting the row between reads removes access (no cache)', () => {
    const fixture = setup();
    const view = seedRecord(fixture);
    const service = fixture.createService();
    const first = service.readViaGate({
      personaId: PERSONA_A,
      recordId: view.recordId,
      caller: CALLER,
    });
    expect(first.content.take()).toBe(CANARY);
    expect(fixture.repos.factualRecords.deleteById(PERSONA_A, view.recordId)).toBe(true);
    expectFixed(
      errorOf(() =>
        service.readViaGate({ personaId: PERSONA_A, recordId: view.recordId, caller: CALLER }),
      ),
      'factual_gate_denied',
    );
    const audits = fixture.repos.factualGateAudits.listPageByPersona({ personaId: PERSONA_A });
    expect(audits.map((audit) => audit.resultCode)).toStrictEqual(['granted', 'denied']);
  });
});

describe('T3 — cross-mode / cross-persona isolation and fixed denial', () => {
  it('denies a foreign persona lookup without distinguishing missing records', () => {
    const fixture = setup();
    const bView = seedRecord(fixture, {
      personaId: PERSONA_B,
      content: 'B SECRET',
      keyPointer: KEY_B,
    });
    fixture.enableMode2(PERSONA_A);
    const service = fixture.createService();
    // A is mode ② as well, but the persona-scoped lookup cannot see B's row.
    const denied = errorOf(() =>
      service.readViaGate({ personaId: PERSONA_A, recordId: bView.recordId, caller: CALLER }),
    );
    expectFixed(denied, 'factual_gate_denied');
    expect(
      fixture.repos.factualGateAudits.listPageByPersona({ personaId: PERSONA_A }),
    ).toHaveLength(1);
    expect(
      fixture.repos.factualGateAudits.listPageByPersona({ personaId: PERSONA_B }),
    ).toHaveLength(0);
    expect(
      JSON.stringify(fixture.repos.factualGateAudits.listPageByPersona({ personaId: PERSONA_A })),
    ).not.toContain('B SECRET');
  });

  it('denies a ciphertext moved to another record row (AAD entityId mismatch)', () => {
    const fixture = setup();
    const view = seedRecord(fixture);
    const original = fixture.repos.factualRecords.getById(PERSONA_A, view.recordId);
    if (original === null) throw new Error('missing seeded row');
    const otherId = 'fact_ffffffffffffffffffffffffffffffff' as FactualRecordId;
    expect(isFactualRecordId(otherId)).toBe(true);
    fixture.repos.factualRecords.insert({
      id: otherId,
      personaId: PERSONA_A,
      contentEnc: original.contentEnc,
      // B2 (OD-9=A): rows own distinct pointers; the denial still comes from
      // the AAD entityId mismatch, not from pointer sharing.
      encKeyId: KEY_A_COPY,
      sourceEventId: null,
      ciphertextSha256: original.ciphertextSha256,
      createdAt: CLOCK,
      updatedAt: CLOCK,
    });
    const service = fixture.createService();
    expectFixed(
      errorOf(() =>
        service.readViaGate({ personaId: PERSONA_A, recordId: otherId, caller: CALLER }),
      ),
      'factual_gate_denied',
    );
  });

  it('denies a ciphertext moved across personas even with matching hash (key/AAD mismatch)', () => {
    const fixture = setup();
    const bView = seedRecord(fixture, {
      personaId: PERSONA_B,
      content: 'B SECRET',
      keyPointer: KEY_B,
    });
    const bRow = fixture.repos.factualRecords.getById(PERSONA_B, bView.recordId);
    if (bRow === null) throw new Error('missing B row');
    fixture.enableMode2(PERSONA_A);
    const copiedId = 'fact_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee' as FactualRecordId;
    fixture.repos.factualRecords.insert({
      id: copiedId,
      personaId: PERSONA_A,
      contentEnc: bRow.contentEnc,
      encKeyId: KEY_A, // A's pointer/key cannot decrypt B's blob.
      sourceEventId: null,
      ciphertextSha256: createHash('sha256').update(bRow.contentEnc).digest('hex'),
      createdAt: CLOCK,
      updatedAt: CLOCK,
    });
    const service = fixture.createService();
    expectFixed(
      errorOf(() =>
        service.readViaGate({ personaId: PERSONA_A, recordId: copiedId, caller: CALLER }),
      ),
      'factual_gate_denied',
    );
  });

  it('denies when ciphertext_sha256 or enc_key_id was tampered, with no oracle', () => {
    const fixture = setup();
    const view = seedRecord(fixture);
    const original = fixture.repos.factualRecords.getById(PERSONA_A, view.recordId);
    if (original === null) throw new Error('missing row');
    const flipped = Uint8Array.from(original.contentEnc);
    const last = flipped.length - 1;
    flipped[last] = (flipped[last] ?? 0) ^ 0xff;
    // Same record id cannot be re-inserted; create a fresh record id with the
    // tampered blob but stale hash, then with a consistent hash (AEAD rejects).
    const staleId = 'fact_dddddddddddddddddddddddddddddddd' as FactualRecordId;
    // The stale-hash row is denied at the integrity check before any key
    // material is touched, so an unregistered (still format-valid) pointer is
    // fine here; each row still owns its own pointer (B2 / OD-9=A).
    const stalePointer = 'factual:key-00000006';
    fixture.repos.factualRecords.insert({
      id: staleId,
      personaId: PERSONA_A,
      contentEnc: original.contentEnc,
      encKeyId: stalePointer,
      sourceEventId: null,
      ciphertextSha256: '0'.repeat(64),
      createdAt: CLOCK,
      updatedAt: CLOCK,
    });
    const service = fixture.createService();
    expectFixed(
      errorOf(() =>
        service.readViaGate({ personaId: PERSONA_A, recordId: staleId, caller: CALLER }),
      ),
      'factual_gate_denied',
    );
    const tamperedId = 'fact_cccccccccccccccccccccccccccccccc' as FactualRecordId;
    fixture.repos.factualRecords.insert({
      id: tamperedId,
      personaId: PERSONA_A,
      contentEnc: flipped,
      encKeyId: KEY_A_COPY,
      sourceEventId: null,
      ciphertextSha256: createHash('sha256').update(flipped).digest('hex'),
      createdAt: CLOCK,
      updatedAt: CLOCK,
    });
    expectFixed(
      errorOf(() =>
        service.readViaGate({ personaId: PERSONA_A, recordId: tamperedId, caller: CALLER }),
      ),
      'factual_gate_denied',
    );
  });
});

describe('T7/T8 — metadata-only audits, canonical AAD binding and canary absence', () => {
  it('stores only metadata in audits and keeps ciphertext/key out of errors and disk plaintext', () => {
    const fixture = setup();
    const view = seedRecord(fixture);
    const service = fixture.createService();
    const result = service.readViaGate({
      personaId: PERSONA_A,
      recordId: view.recordId,
      caller: CALLER,
    });
    expect(result.content.take()).toBe(CANARY);
    const audits = fixture.repos.factualGateAudits.listPageByPersona({ personaId: PERSONA_A });
    expect(audits).toHaveLength(1);
    expect(Object.keys(audits[0] ?? {}).sort()).toStrictEqual([
      'at',
      'caller',
      'id',
      'personaId',
      'recordId',
      'resultCode',
    ]);
    expect(audits[0]).toMatchObject({ resultCode: 'granted', caller: CALLER });
    expect(JSON.stringify(audits)).not.toContain(CANARY);
    expect(JSON.stringify(audits)).not.toContain('contentEnc');
    expect(JSON.stringify(audits)).not.toContain(KEY_A);
    expect(fixture.rawBytesContain(CANARY)).toBe(false);
  });

  it('wrote the blob with the fixed factual AAD canonical string', () => {
    const fixture = setup();
    const view = seedRecord(fixture);
    const row = fixture.repos.factualRecords.getById(PERSONA_A, view.recordId);
    if (row === null) throw new Error('missing row');
    const plaintext = decrypt(row.contentEnc, fixture.keys.keyA, {
      domain: 'factual',
      personaId: PERSONA_A,
      entity: 'factual_record',
      entityId: view.recordId,
      field: 'content_enc',
    });
    expect(Buffer.from(plaintext).toString('utf8')).toBe(CANARY);
  });
});
