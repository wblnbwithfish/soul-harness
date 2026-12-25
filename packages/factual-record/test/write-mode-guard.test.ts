import { createHash, randomBytes } from 'node:crypto';

import { afterEach, describe, expect, it } from 'vitest';

import { isAuxiliaryId, isCoreId, isFactualRecordId } from '@soul-harness/contracts';

import {
  FACTUAL_RECORD_ERROR_MESSAGES,
  FactualRecordError,
  createFactualRecordService,
} from '../src/index.js';
import type { FactualFixture } from './helpers/fixture.js';
import {
  CANARY,
  KEY_A,
  KEY_A_COPY,
  KEY_A_NEW,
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

describe('T1 / V1a — mode ① P0 write guard (real SQLite, injected key present)', () => {
  it('rejects every write in mode ① even though a valid factual key is injected', () => {
    const fixture = setup();
    const service = fixture.createService();
    const error = errorOf(() =>
      service.createRecord({ personaId: PERSONA_A, content: CANARY, keyPointer: KEY_A }),
    );
    expectFixed(error, 'factual_write_denied');
    expect(fixture.repos.factualRecords.listPageByPersona({ personaId: PERSONA_A })).toHaveLength(
      0,
    );
    expect(
      fixture.repos.factualGateAudits.listPageByPersona({ personaId: PERSONA_A }),
    ).toHaveLength(0);
    expect(fixture.rawBytesContain(CANARY)).toBe(false);
  });

  it('control: the same key writes successfully once the persona is in mode ②', () => {
    const fixture = setup();
    fixture.enableMode2(PERSONA_A);
    const service = fixture.createService();
    const view = service.createRecord({
      personaId: PERSONA_A,
      content: CANARY,
      keyPointer: KEY_A,
    });
    expect(view.personaId).toBe(PERSONA_A);
    expect(isFactualRecordId(view.recordId)).toBe(true);
    const row = fixture.repos.factualRecords.getById(PERSONA_A, view.recordId);
    expect(row).not.toBeNull();
    expect(row?.encKeyId).toBe(KEY_A);
    expect(Buffer.from(row?.contentEnc ?? []).toString('utf8')).not.toContain(CANARY);
    expect(row?.ciphertextSha256).toBe(
      createHash('sha256')
        .update(row?.contentEnc ?? new Uint8Array())
        .digest('hex'),
    );
    expect(fixture.rawBytesContain(CANARY)).toBe(false);
  });

  it('rejects mode ① writes through the public entry as well', () => {
    const fixture = setup();
    const service = fixture.createService({ viaPublicEntry: true });
    expectFixed(
      errorOf(() =>
        service.createRecord({ personaId: PERSONA_A, content: 'x', keyPointer: KEY_A }),
      ),
      'factual_write_denied',
    );
  });

  it('rejects missing persona, bad key pointer, bad sourceEventId and bad content', () => {
    const fixture = setup();
    fixture.enableMode2(PERSONA_A);
    const service = fixture.createService();
    expectFixed(
      errorOf(() =>
        service.createRecord({ personaId: PERSONA_B, content: 'x', keyPointer: KEY_A }),
      ),
      'factual_write_denied',
    );
    expectFixed(
      errorOf(() =>
        service.createRecord({
          personaId: PERSONA_A,
          content: 'x',
          keyPointer: 'subjective:key-00000001',
        }),
      ),
      'factual_invalid_argument',
    );
    expectFixed(
      errorOf(() =>
        service.createRecord({
          personaId: PERSONA_A,
          content: 'x',
          keyPointer: KEY_A,
          sourceEventId: 'bad-event' as never,
        }),
      ),
      'factual_invalid_argument',
    );
    expectFixed(
      errorOf(() =>
        service.createRecord({ personaId: PERSONA_A, content: 123 as never, keyPointer: KEY_A }),
      ),
      'factual_invalid_argument',
    );
    expectFixed(
      errorOf(() =>
        service.createRecord({ personaId: PERSONA_A, content: 'x', keyPointer: KEY_A_NEW }),
      ),
      'factual_key_unavailable',
    );
  });

  it('accepts empty content and Uint8Array content without keeping plaintext on disk', () => {
    const fixture = setup();
    fixture.enableMode2(PERSONA_A);
    const service = fixture.createService();
    const empty = service.createRecord({ personaId: PERSONA_A, content: '', keyPointer: KEY_A });
    expect(empty.recordId).not.toBe('');
    const bytes = Buffer.from(CANARY, 'utf8');
    const fromBytes = service.createRecord({
      personaId: PERSONA_A,
      content: bytes,
      // B2 (OD-9=A): each row owns its pointer; the fixture injects KEY_A_COPY.
      keyPointer: KEY_A_COPY,
    });
    expect(fromBytes.personaId).toBe(PERSONA_A);
    expect(fixture.rawBytesContain(CANARY)).toBe(false);
    expect(bytes.toString('utf8')).toBe(CANARY); // caller buffer is not mutated
  });
});

describe('T17 — factual record ID semantics and collision handling', () => {
  it('generates opaque non-identity tokens with the fact_ convention prefix', () => {
    const fixture = setup();
    fixture.enableMode2(PERSONA_A);
    const service = fixture.createService();
    const a = service.createRecord({ personaId: PERSONA_A, content: 'a', keyPointer: KEY_A });
    // B2 (OD-9=A): the second row owns its own pointer.
    const b = service.createRecord({ personaId: PERSONA_A, content: 'b', keyPointer: KEY_A_COPY });
    for (const id of [a.recordId, b.recordId]) {
      expect(isFactualRecordId(id)).toBe(true);
      expect(id.startsWith('fact_')).toBe(true);
      expect(id).toMatch(/^fact_[0-9a-f]{32}$/u);
      expect(isCoreId(id)).toBe(false);
      expect(isAuxiliaryId(id)).toBe(false);
    }
    expect(a.recordId).not.toBe(b.recordId);
  });

  it('retries a unique_conflict and succeeds when the next generated ID is free', () => {
    const fixture = setup();
    fixture.enableMode2(PERSONA_A);
    const fixed = Buffer.alloc(16, 0);
    const next = Buffer.alloc(16, 1);
    let calls = 0;
    const service = fixture.createService({
      seams: {
        idRandomBytes: () => {
          calls += 1;
          return calls <= 2 ? Buffer.from(fixed) : Buffer.from(next);
        },
      },
    });
    const first = service.createRecord({
      personaId: PERSONA_A,
      content: 'first',
      keyPointer: KEY_A,
    });
    expect(first.recordId).toBe(`fact_${'0'.repeat(32)}`);
    // Second call hits the existing primary key on attempt 1, then succeeds.
    const second = service.createRecord({
      personaId: PERSONA_A,
      content: 'second',
      // B2 (OD-9=A): the second row owns its own pointer.
      keyPointer: KEY_A_COPY,
    });
    expect(calls).toBe(3);
    expect(second.recordId).toBe(`fact_${'01'.repeat(16)}`);
    // Existing row was never overwritten.
    const existing = fixture.repos.factualRecords.getById(PERSONA_A, first.recordId);
    expect(existing).not.toBeNull();
  });

  it('reports factual_id_collision after 3 attempts and never silently overwrites', () => {
    const fixture = setup();
    fixture.enableMode2(PERSONA_A);
    const constant = Buffer.alloc(16, 7);
    let calls = 0;
    const service = fixture.createService({
      seams: {
        idRandomBytes: () => {
          calls += 1;
          return Buffer.copyBytesFrom(constant);
        },
      },
    });
    const first = service.createRecord({
      personaId: PERSONA_A,
      content: 'first',
      keyPointer: KEY_A,
    });
    const rowBefore = fixture.repos.factualRecords.getById(PERSONA_A, first.recordId);
    expect(rowBefore).not.toBeNull();
    calls = 0;
    const error = errorOf(() =>
      // B2 (OD-9=A): the second row owns its own pointer so the exercised path
      // stays the ID-collision retry, not pointer reuse rejection.
      service.createRecord({ personaId: PERSONA_A, content: CANARY, keyPointer: KEY_A_COPY }),
    );
    expectFixed(error, 'factual_id_collision');
    expect(calls).toBe(3);
    const rowAfter = fixture.repos.factualRecords.getById(PERSONA_A, first.recordId);
    expect(rowAfter?.contentEnc).toEqual(rowBefore?.contentEnc);
    expect(fixture.repos.factualRecords.listPageByPersona({ personaId: PERSONA_A })).toHaveLength(
      1,
    );
    expect(fixture.rawBytesContain(CANARY)).toBe(false);
  });

  it('ignores randomBytes-shaped extras on the public entry and randomizes nonces', () => {
    const fixture = setup();
    fixture.enableMode2(PERSONA_A);
    const service = fixture.createService({ viaPublicEntry: true });
    const calls = { n: 0 };
    const injected = () => {
      calls.n += 1;
      return randomBytes(12);
    };
    const a = service.createRecord({
      personaId: PERSONA_A,
      content: 'same',
      keyPointer: KEY_A,
      randomBytes: injected,
    } as never);
    const b = service.createRecord({
      personaId: PERSONA_A,
      content: 'same',
      // B2 (OD-9=A): the second row owns its own pointer.
      keyPointer: KEY_A_COPY,
      randomBytes: injected,
    } as never);
    expect(calls.n).toBe(0);
    const rowA = fixture.repos.factualRecords.getById(PERSONA_A, a.recordId);
    const rowB = fixture.repos.factualRecords.getById(PERSONA_A, b.recordId);
    expect(Buffer.from(rowA?.contentEnc ?? [])).not.toEqual(Buffer.from(rowB?.contentEnc ?? []));
  });
});

describe('write service option validation', () => {
  it('rejects malformed service options with a fixed error', () => {
    const fixture = setup();
    expectFixed(
      errorOf(() =>
        createFactualRecordService({
          store: fixture.store,
          keyProvider: {} as never,
        }),
      ),
      'factual_invalid_argument',
    );
    expectFixed(
      errorOf(() =>
        createFactualRecordService({
          store: fixture.store,
          keyProvider: fixture.keyProvider,
          now: 'bad' as never,
        }),
      ),
      'factual_invalid_argument',
    );
  });

  it('fails closed if the internal ID seam yields a malformed length', () => {
    const fixture = setup();
    fixture.enableMode2(PERSONA_A);
    const service = fixture.createService({
      seams: { idRandomBytes: () => new Uint8Array(3) },
    });
    expectFixed(
      errorOf(() =>
        service.createRecord({ personaId: PERSONA_A, content: 'x', keyPointer: KEY_A }),
      ),
      'factual_storage_failed',
    );
  });
});
