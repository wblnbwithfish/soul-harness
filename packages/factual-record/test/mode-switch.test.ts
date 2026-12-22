import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

import { afterEach, describe, expect, it } from 'vitest';

import { isMemoryGraphError } from '@soul-harness/memory-graph';
import type { PersonaId } from '@soul-harness/contracts';

import {
  COMPLETE_RECORD_NOTICE,
  COMPLETE_RECORD_NOTICE_VERSION,
  FACTUAL_RECORD_ERROR_MESSAGES,
  FactualRecordError,
} from '../src/index.js';
import type { FactualFixture } from './helpers/fixture.js';
import {
  CALLER,
  CANARY,
  CLOCK,
  KEY_A,
  KEY_A2,
  KEY_A_NEW,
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
}

function rawQuery(fixture: FactualFixture, sql: string, ...params: Array<string | number>) {
  const db = new DatabaseSync(fixture.dbFile);
  try {
    db.exec('PRAGMA busy_timeout = 5000;');
    return db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
  } finally {
    db.close();
  }
}

function rawExec(fixture: FactualFixture, sql: string) {
  const db = new DatabaseSync(fixture.dbFile);
  try {
    db.exec('PRAGMA busy_timeout = 5000;');
    db.exec(sql);
  } finally {
    db.close();
  }
}

describe('T9 — ②→① delete_factual_records disposal', () => {
  it('destroys keys, deletes rows, records metadata-only audit and is idempotent', () => {
    const fixture = setup();
    fixture.enableMode2(PERSONA_A);
    fixture.keyProvider.injectKey({
      personaId: PERSONA_A,
      domain: 'factual',
      keyPointer: KEY_A2,
      key: createHash('sha256').update('second-key').digest(),
    });
    const service = fixture.createService();
    const r1 = service.createRecord({ personaId: PERSONA_A, content: CANARY, keyPointer: KEY_A });
    const r2 = service.createRecord({
      personaId: PERSONA_A,
      content: 'second secret',
      keyPointer: KEY_A2,
    });
    expect(fixture.repos.factualRecords.listPageByPersona({ personaId: PERSONA_A })).toHaveLength(
      2,
    );

    const result = service.switchMode({
      personaId: PERSONA_A,
      targetMode: 'subjective_forgetting',
      actor: 'owner',
      disposition: 'delete_factual_records',
    });
    expect(result).toMatchObject({
      personaId: PERSONA_A,
      securityMode: 'subjective_forgetting',
      changed: true,
      disposition: 'delete_factual_records',
      auditRecorded: true,
    });
    expect(result.completeRecordNotice).toBe(COMPLETE_RECORD_NOTICE);
    expect(fixture.repos.factualRecords.listPageByPersona({ personaId: PERSONA_A })).toHaveLength(
      0,
    );
    expect(fixture.repos.personas.getById(PERSONA_A)).toMatchObject({
      securityMode: 'subjective_forgetting',
      state: 'RUNNING',
    });

    for (const pointer of [KEY_A, KEY_A2]) {
      let caught: unknown;
      try {
        fixture.keyProvider.resolveKey({
          personaId: PERSONA_A,
          domain: 'factual',
          keyPointer: pointer,
        });
      } catch (error) {
        caught = error;
      }
      expect(isMemoryGraphError(caught)).toBe(true);
      expect((caught as { code?: string }).code).toBe('memory_key_invalidated');
    }
    for (const recordId of [r1.recordId, r2.recordId]) {
      expectFixed(
        errorOf(() => service.readViaGate({ personaId: PERSONA_A, recordId, caller: CALLER })),
        'factual_gate_denied',
      );
    }

    const audits = fixture.repos.securityModeAudits.listPageByPersona({ personaId: PERSONA_A });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      personaId: PERSONA_A,
      fromMode: 'complete_record',
      toMode: 'subjective_forgetting',
      actor: 'owner',
      disposition: 'delete_factual_records',
    });
    expect(Object.keys(audits[0] ?? {}).sort()).toStrictEqual([
      'actor',
      'at',
      'disposition',
      'fromMode',
      'id',
      'personaId',
      'toMode',
    ]);
    expect(JSON.stringify(audits)).not.toContain(CANARY);
    expect(fixture.rawBytesContain(CANARY)).toBe(false);

    // Same-mode request is an idempotent view: no new audit, no side effect.
    const again = service.switchMode({
      personaId: PERSONA_A,
      targetMode: 'subjective_forgetting',
      actor: 'owner',
      disposition: 'delete_factual_records',
    });
    expect(again).toMatchObject({
      securityMode: 'subjective_forgetting',
      changed: false,
      auditRecorded: false,
    });
    expect(
      fixture.repos.securityModeAudits.listPageByPersona({ personaId: PERSONA_A }),
    ).toHaveLength(1);
  });
});

describe('T10/T19 — ②→① retain, exact tombstones, new pointer and ①→② notice', () => {
  it('retains ciphertext rows byte-identically, destroys keys, blocks old pointers, accepts a new pointer', () => {
    const fixture = setup();
    fixture.enableMode2(PERSONA_A);
    const secondKey = createHash('sha256').update('second-key').digest();
    fixture.keyProvider.injectKey({
      personaId: PERSONA_A,
      domain: 'factual',
      keyPointer: KEY_A2,
      key: secondKey,
    });
    const service = fixture.createService();
    const r1 = service.createRecord({ personaId: PERSONA_A, content: CANARY, keyPointer: KEY_A });
    const r2 = service.createRecord({
      personaId: PERSONA_A,
      content: 'second secret',
      keyPointer: KEY_A2,
    });
    const before1 = fixture.repos.factualRecords.getById(PERSONA_A, r1.recordId);
    const before2 = fixture.repos.factualRecords.getById(PERSONA_A, r2.recordId);
    if (before1 === null || before2 === null) throw new Error('missing rows');

    const result = service.switchMode({
      personaId: PERSONA_A,
      targetMode: 'subjective_forgetting',
      actor: 'owner',
      disposition: 'retain_ciphertext_without_key',
    });
    expect(result).toMatchObject({
      securityMode: 'subjective_forgetting',
      changed: true,
      disposition: 'retain_ciphertext_without_key',
      auditRecorded: true,
    });
    const after1 = fixture.repos.factualRecords.getById(PERSONA_A, r1.recordId);
    const after2 = fixture.repos.factualRecords.getById(PERSONA_A, r2.recordId);
    expect(after1?.contentEnc).toEqual(before1.contentEnc);
    expect(after2?.contentEnc).toEqual(before2.contentEnc);
    expect(after1?.ciphertextSha256).toBe(before1.ciphertextSha256);

    // Old pointers are tombstoned and cannot be re-injected (exact composite).
    for (const pointer of [KEY_A, KEY_A2]) {
      let caught: unknown;
      try {
        fixture.keyProvider.injectKey({
          personaId: PERSONA_A,
          domain: 'factual',
          keyPointer: pointer,
          key: createHash('sha256').update('reuse').digest(),
        });
      } catch (error) {
        caught = error;
      }
      expect(isMemoryGraphError(caught)).toBe(true);
      expect((caught as { code?: string }).code).toBe('memory_key_invalidated');
    }
    // Another persona's key is untouched (domain invalidation is persona-scoped).
    expect(
      Buffer.from(
        fixture.keyProvider.resolveKey({
          personaId: PERSONA_B,
          domain: 'factual',
          keyPointer: KEY_B,
        }),
      ).equals(fixture.keys.keyB),
    ).toBe(true);

    // ①→② requires the notice version and only allows new_records_only.
    expectFixed(
      errorOf(() =>
        service.switchMode({
          personaId: PERSONA_A,
          targetMode: 'complete_record',
          actor: 'owner',
          disposition: 'new_records_only',
        }),
      ),
      'factual_notice_ack_required',
    );
    expectFixed(
      errorOf(() =>
        service.switchMode({
          personaId: PERSONA_A,
          targetMode: 'complete_record',
          actor: 'owner',
          disposition: 'delete_factual_records',
          noticeVersion: COMPLETE_RECORD_NOTICE_VERSION,
        }),
      ),
      'factual_mode_transition_invalid',
    );
    const enabled = service.switchMode({
      personaId: PERSONA_A,
      targetMode: 'complete_record',
      actor: 'owner',
      disposition: 'new_records_only',
      noticeVersion: COMPLETE_RECORD_NOTICE_VERSION,
    });
    expect(enabled).toMatchObject({
      securityMode: 'complete_record',
      changed: true,
      disposition: 'new_records_only',
      auditRecorded: true,
    });
    expect(enabled.completeRecordNotice).toBe(COMPLETE_RECORD_NOTICE);
    expect(enabled.completeRecordNotice.statements).toHaveLength(3);
    expect(enabled.completeRecordNotice.statements.join('')).toContain('不再保证真实遗忘');

    // New pointer injection is allowed after destruction and writes new records.
    const newKey = createHash('sha256').update('new-key').digest();
    fixture.keyProvider.injectKey({
      personaId: PERSONA_A,
      domain: 'factual',
      keyPointer: KEY_A_NEW,
      key: newKey,
    });
    const r3 = service.createRecord({
      personaId: PERSONA_A,
      content: 'fresh fact',
      keyPointer: KEY_A_NEW,
    });
    const read3 = service.readViaGate({
      personaId: PERSONA_A,
      recordId: r3.recordId,
      caller: CALLER,
    });
    expect(read3.content.take()).toBe('fresh fact');
    // Old retained rows still reference destroyed pointers and stay unreadable.
    expectFixed(
      errorOf(() =>
        service.readViaGate({ personaId: PERSONA_A, recordId: r1.recordId, caller: CALLER }),
      ),
      'factual_gate_denied',
    );
    const audits = fixture.repos.securityModeAudits.listPageByPersona({ personaId: PERSONA_A });
    expect(audits.map((audit) => audit.disposition)).toStrictEqual([
      'retain_ciphertext_without_key',
      'new_records_only',
    ]);
    expect(JSON.stringify(audits)).not.toContain(CANARY);
  });

  it('returns the three-statement notice from getMode and rejects invalid switch input', () => {
    const fixture = setup();
    const service = fixture.createService();
    const mode = service.getMode(PERSONA_A);
    expect(mode).toMatchObject({
      personaId: PERSONA_A,
      securityMode: 'subjective_forgetting',
      completeRecordNotice: COMPLETE_RECORD_NOTICE,
    });
    expect(mode.completeRecordNotice.statements).toHaveLength(3);
    expect(service.getCompleteRecordNotice()).toBe(COMPLETE_RECORD_NOTICE);
    expectFixed(
      errorOf(() => service.getMode('bad' as PersonaId)),
      'factual_invalid_argument',
    );
    expectFixed(
      errorOf(() =>
        service.switchMode({
          personaId: 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABF' as PersonaId,
          targetMode: 'complete_record',
          actor: 'owner',
          noticeVersion: COMPLETE_RECORD_NOTICE_VERSION,
        }),
      ),
      'factual_not_found',
    );
    expectFixed(
      errorOf(() =>
        service.switchMode({
          personaId: PERSONA_A,
          targetMode: 'complete_record',
          actor: '   ',
          noticeVersion: COMPLETE_RECORD_NOTICE_VERSION,
        }),
      ),
      'factual_invalid_argument',
    );
    expectFixed(
      errorOf(() =>
        service.switchMode({
          personaId: PERSONA_A,
          targetMode: 'complete_record',
          actor: 'owner',
          disposition: 'delete_factual_records',
        }),
      ),
      'factual_mode_transition_invalid',
    );
    fixture.enableMode2(PERSONA_A);
    expectFixed(
      errorOf(() =>
        service.switchMode({
          personaId: PERSONA_A,
          targetMode: 'subjective_forgetting',
          actor: 'owner',
        }),
      ),
      'factual_mode_transition_invalid',
    );
  });
});

describe('T18 — shared personas.version OCC conflict (fail-closed) and retry', () => {
  it('②→① loses to a concurrent lifecycle write after key destruction, then a retry completes', () => {
    const fixture = setup();
    fixture.enableMode2(PERSONA_A);
    const service = fixture.createService({
      seams: {
        beforeModeCompareAndSet: (personaId) => {
          const current = fixture.repos.personas.getById(personaId);
          if (current === null) throw new Error('missing persona');
          const changed = fixture.repos.personas.compareAndSetState({
            id: personaId,
            expectedState: current.state,
            expectedVersion: current.version,
            nextState: 'SUSPENDED',
            updatedAt: CLOCK + 10,
          });
          if (changed === null) throw new Error('concurrent lifecycle write failed');
        },
      },
    });
    const record = service.createRecord({
      personaId: PERSONA_A,
      content: CANARY,
      keyPointer: KEY_A,
    });

    expectFixed(
      errorOf(() =>
        service.switchMode({
          personaId: PERSONA_A,
          targetMode: 'subjective_forgetting',
          actor: 'owner',
          disposition: 'retain_ciphertext_without_key',
        }),
      ),
      'factual_mode_conflict',
    );
    // Mode/state untouched by the switch itself; lifecycle write won version.
    const afterConflict = fixture.repos.personas.getById(PERSONA_A);
    expect(afterConflict).toMatchObject({
      state: 'SUSPENDED',
      securityMode: 'complete_record',
      version: 2,
    });
    expect(
      fixture.repos.securityModeAudits.listPageByPersona({ personaId: PERSONA_A }),
    ).toHaveLength(0);
    // Key destruction already happened before CAS: gate is fail-closed.
    expectFixed(
      errorOf(() =>
        service.readViaGate({ personaId: PERSONA_A, recordId: record.recordId, caller: CALLER }),
      ),
      'factual_gate_denied',
    );
    expect(fixture.repos.factualRecords.getById(PERSONA_A, record.recordId)).not.toBeNull();

    // Caller re-reads state and retries with a fresh service (no seam).
    const retryService = fixture.createService();
    const retried = retryService.switchMode({
      personaId: PERSONA_A,
      targetMode: 'subjective_forgetting',
      actor: 'owner',
      disposition: 'retain_ciphertext_without_key',
    });
    expect(retried).toMatchObject({
      securityMode: 'subjective_forgetting',
      changed: true,
      auditRecorded: true,
    });
    expect(fixture.repos.personas.getById(PERSONA_A)).toMatchObject({
      state: 'SUSPENDED',
      securityMode: 'subjective_forgetting',
      version: 3,
    });
    expect(
      fixture.repos.securityModeAudits.listPageByPersona({ personaId: PERSONA_A }),
    ).toHaveLength(1);
  });

  it('①→② returns factual_mode_conflict on a version race without side effects', () => {
    const fixture = setup();
    const service = fixture.createService({
      seams: {
        beforeModeCompareAndSet: (personaId) => {
          const current = fixture.repos.personas.getById(personaId);
          if (current === null) throw new Error('missing persona');
          fixture.repos.personas.compareAndSetState({
            id: personaId,
            expectedState: current.state,
            expectedVersion: current.version,
            nextState: 'SUSPENDED',
            updatedAt: CLOCK + 10,
          });
        },
      },
    });
    expectFixed(
      errorOf(() =>
        service.switchMode({
          personaId: PERSONA_A,
          targetMode: 'complete_record',
          actor: 'owner',
          disposition: 'new_records_only',
          noticeVersion: COMPLETE_RECORD_NOTICE_VERSION,
        }),
      ),
      'factual_mode_conflict',
    );
    expect(fixture.repos.personas.getById(PERSONA_A)).toMatchObject({
      state: 'SUSPENDED',
      securityMode: 'subjective_forgetting',
      version: 1,
    });
    expect(
      fixture.repos.securityModeAudits.listPageByPersona({ personaId: PERSONA_A }),
    ).toHaveLength(0);
    const retry = fixture.createService().switchMode({
      personaId: PERSONA_A,
      targetMode: 'complete_record',
      actor: 'owner',
      disposition: 'new_records_only',
      noticeVersion: COMPLETE_RECORD_NOTICE_VERSION,
    });
    expect(retry).toMatchObject({
      securityMode: 'complete_record',
      changed: true,
      auditRecorded: true,
    });
  });

  it('keeps the lifecycle state machine and runtime_state untouched when switching mode', () => {
    const fixture = setup();
    const service = fixture.createService();
    service.switchMode({
      personaId: PERSONA_A,
      targetMode: 'complete_record',
      actor: 'owner',
      disposition: 'new_records_only',
      noticeVersion: COMPLETE_RECORD_NOTICE_VERSION,
    });
    expect(fixture.repos.personas.getById(PERSONA_A)).toMatchObject({
      state: 'RUNNING',
      securityMode: 'complete_record',
      version: 1,
    });
    const rows = rawQuery(
      fixture,
      'SELECT COUNT(*) AS n FROM runtime_state WHERE persona_id = ?',
      PERSONA_A,
    );
    expect(Number(rows[0]?.['n'])).toBe(0);
  });
});

describe('T11 — switch audit failure is recorded as an audit gap after bounded retries', () => {
  it('reports success with auditRecorded=false, logs metadata-only gap, and does not fail closed', () => {
    const fixture = setup();
    rawExec(
      fixture,
      `CREATE TRIGGER fail_switch_audit BEFORE INSERT ON persona_security_mode_audits
       BEGIN SELECT RAISE(ABORT, 'audit block'); END;`,
    );
    const events: Array<{ event: string; fields: Record<string, string | number | boolean> }> = [];
    const service = fixture.createService({
      logger: {
        warn: (event, fields) => {
          events.push({ event, fields: { ...fields } });
        },
      },
    });
    const result = service.switchMode({
      personaId: PERSONA_A,
      targetMode: 'complete_record',
      actor: 'owner',
      disposition: 'new_records_only',
      noticeVersion: COMPLETE_RECORD_NOTICE_VERSION,
    });
    expect(result).toMatchObject({
      securityMode: 'complete_record',
      changed: true,
      disposition: 'new_records_only',
      auditRecorded: false,
    });
    expect(events).toHaveLength(1);
    expect(events[0]?.event).toBe('factual_mode_switch_audit_gap');
    expect(events[0]?.fields).toMatchObject({
      personaId: PERSONA_A,
      fromMode: 'subjective_forgetting',
      toMode: 'complete_record',
      disposition: 'new_records_only',
      attempts: 3,
    });
    expect(JSON.stringify(events)).not.toContain(CANARY);
    expect(
      fixture.repos.securityModeAudits.listPageByPersona({ personaId: PERSONA_A }),
    ).toHaveLength(0);
    expect(fixture.repos.personas.getById(PERSONA_A)?.securityMode).toBe('complete_record');

    rawExec(fixture, 'DROP TRIGGER fail_switch_audit;');
    const back = service.switchMode({
      personaId: PERSONA_A,
      targetMode: 'subjective_forgetting',
      actor: 'owner',
      disposition: 'retain_ciphertext_without_key',
    });
    expect(back.auditRecorded).toBe(true);
    expect(
      fixture.repos.securityModeAudits.listPageByPersona({ personaId: PERSONA_A }),
    ).toHaveLength(1);
  });
});
