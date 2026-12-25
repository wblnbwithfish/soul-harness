import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { EventId, FactualRecordId, PersonaId } from '@soul-harness/contracts';

import { databaseOf } from '../src/db/store.js';
import { PersistenceError } from '../src/errors.js';
import { createRepositories, migrate, openStore, withWrite } from '../src/index.js';
import type { Repositories, Store } from '../src/index.js';
import { P1_TABLE_COLUMNS } from '../src/migrations/expected-schema.js';
import { dbPathIn, makeTempDir, removeTempDir } from './helpers/temp.js';

const PERSONA_A = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC' as PersonaId;
const PERSONA_B = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABD' as PersonaId;
const PERSONA_MISSING = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABE' as PersonaId;

const RECORD_A = 'fact-record-a' as FactualRecordId;
const RECORD_B = 'fact-record-b' as FactualRecordId;
const RECORD_MISSING = 'fact-record-missing' as FactualRecordId;

const EVENT_A = 'evt_01JQ8Z3K5M7P9R2T4V6X8Z0ABC' as EventId;
const FACTUAL_KEY = 'factual:key-00000001';
const FACTUAL_KEY_B = 'factual:key-00000002';
const SUBJECTIVE_KEY = 'subjective:key-00000001';
const SHA_A = 'a'.repeat(64);
const CIPHERTEXT = new Uint8Array([5, 6, 7, 255]);

const dirs: string[] = [];
const stores: Store[] = [];

let store: Store;
let repos: Repositories;

function errorCode(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    return error instanceof PersistenceError ? error.code : 'unexpected';
  }
  return undefined;
}

function seedPersona(id: PersonaId): void {
  repos.personas.insert({
    id,
    displayName: id,
    state: 'RUNNING',
    createdAt: 10,
    updatedAt: 10,
  });
}

function baseRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: RECORD_A,
    personaId: PERSONA_A,
    contentEnc: CIPHERTEXT,
    encKeyId: FACTUAL_KEY,
    sourceEventId: EVENT_A,
    ciphertextSha256: SHA_A,
    createdAt: 100,
    updatedAt: 100,
    ...overrides,
  };
}

beforeEach(() => {
  const dir = makeTempDir();
  dirs.push(dir);
  store = openStore({ file: dbPathIn(dir) });
  stores.push(store);
  migrate(store);
  repos = createRepositories(store);
  seedPersona(PERSONA_A);
  seedPersona(PERSONA_B);
});

afterEach(() => {
  while (stores.length > 0) {
    (stores.pop() as Store).close();
  }
  while (dirs.length > 0) {
    removeTempDir(dirs.pop() as string);
  }
});

describe('factual_records repository', () => {
  it('stores ciphertext, factual key pointer and hash; exposes no byte_len', () => {
    const created = repos.factualRecords.insert(baseRecord() as never);

    expect(created.id).toBe(RECORD_A);
    expect(Array.from(created.contentEnc)).toStrictEqual([5, 6, 7, 255]);
    expect(created.encKeyId).toBe(FACTUAL_KEY);
    expect(created.sourceEventId).toBe(EVENT_A);
    expect(created.ciphertextSha256).toBe(SHA_A);
    expect(repos.factualRecords.getById(PERSONA_A, RECORD_A)).toStrictEqual(created);

    const columns = databaseOf(store)
      .prepare('SELECT name FROM pragma_table_info(?) ORDER BY cid')
      .all('factual_records')
      .map((row) => String((row as { name: unknown }).name));
    expect(columns).toStrictEqual([...P1_TABLE_COLUMNS.factual_records]);
    expect(columns).not.toContain('byte_len');
    expect(P1_TABLE_COLUMNS.factual_records).not.toContain('state_version');
  });

  it('allows nullable non-unique source_event_id and validates pointer/hash/content', () => {
    expect(() =>
      repos.factualRecords.insert(baseRecord({ id: RECORD_A, sourceEventId: null }) as never),
    ).not.toThrow();
    // B2 (OD-9=A): each encrypted content row owns its pointer, so the second
    // row needs its own factual pointer even in a repository-level test.
    expect(() =>
      repos.factualRecords.insert(
        baseRecord({ id: RECORD_B, encKeyId: FACTUAL_KEY_B, sourceEventId: EVENT_A }) as never,
      ),
    ).not.toThrow();

    expect(
      errorCode(() =>
        repos.factualRecords.insert(
          baseRecord({ id: RECORD_B, encKeyId: SUBJECTIVE_KEY }) as never,
        ),
      ),
    ).toBe('invalid_argument');
    expect(
      errorCode(() =>
        repos.factualRecords.insert(baseRecord({ id: RECORD_B, encKeyId: 'raw-key' }) as never),
      ),
    ).toBe('invalid_argument');
    expect(
      errorCode(() =>
        repos.factualRecords.insert(baseRecord({ id: RECORD_B, ciphertextSha256: 'abc' }) as never),
      ),
    ).toBe('invalid_argument');
    expect(
      errorCode(() =>
        repos.factualRecords.insert(
          baseRecord({ id: RECORD_B, ciphertextSha256: 'A'.repeat(64) }) as never,
        ),
      ),
    ).toBe('invalid_argument');
    expect(
      errorCode(() =>
        repos.factualRecords.insert(baseRecord({ id: RECORD_B, contentEnc: 'text' }) as never),
      ),
    ).toBe('invalid_argument');
    expect(
      errorCode(() =>
        repos.factualRecords.insert(
          baseRecord({ id: RECORD_B, sourceEventId: 'bad-event' }) as never,
        ),
      ),
    ).toBe('invalid_identifier');
    expect(
      errorCode(() => repos.factualRecords.insert(baseRecord({ id: 'bad id!' }) as never)),
    ).toBe('invalid_identifier');
  });

  it('enforces NOT NULL, FK and persona scope', () => {
    expect(
      errorCode(() =>
        withWrite(store, (tx) => {
          tx.prepare(
            `INSERT INTO factual_records
               (id, persona_id, content_enc, enc_key_id, source_event_id, ciphertext_sha256, created_at, updated_at)
             VALUES (?, ?, NULL, ?, NULL, ?, 1, 1)`,
          ).run(RECORD_A, PERSONA_A, FACTUAL_KEY, SHA_A);
        }),
      ),
    ).toBe('not_null_violation');
    expect(
      errorCode(() =>
        withWrite(store, (tx) => {
          tx.prepare(
            `INSERT INTO factual_records
               (id, persona_id, content_enc, enc_key_id, source_event_id, ciphertext_sha256, created_at, updated_at)
             VALUES (?, ?, ?, NULL, NULL, ?, 1, 1)`,
          ).run(RECORD_A, PERSONA_A, CIPHERTEXT, SHA_A);
        }),
      ),
    ).toBe('not_null_violation');
    expect(
      errorCode(() =>
        withWrite(store, (tx) => {
          tx.prepare(
            `INSERT INTO factual_records
               (id, persona_id, content_enc, enc_key_id, source_event_id, ciphertext_sha256, created_at, updated_at)
             VALUES (?, ?, ?, ?, NULL, NULL, 1, 1)`,
          ).run(RECORD_A, PERSONA_A, CIPHERTEXT, FACTUAL_KEY);
        }),
      ),
    ).toBe('not_null_violation');

    expect(
      errorCode(() =>
        repos.factualRecords.insert(baseRecord({ personaId: PERSONA_MISSING }) as never),
      ),
    ).toBe('foreign_key_violation');

    repos.factualRecords.insert(baseRecord() as never);
    expect(repos.factualRecords.getById(PERSONA_B, RECORD_A)).toBeNull();
    expect(repos.factualRecords.deleteById(PERSONA_B, RECORD_A)).toBe(false);
    expect(repos.factualRecords.listPageByPersona({ personaId: PERSONA_B })).toStrictEqual([]);
    expect(
      repos.factualRecords.listPageByPersona({ personaId: PERSONA_A }).map((r) => r.id),
    ).toStrictEqual([RECORD_A]);

    repos.factualRecords.insert(baseRecord({ id: RECORD_B, encKeyId: FACTUAL_KEY_B }) as never);
    expect(
      repos.factualRecords.listPageByPersona({ personaId: PERSONA_A, limit: 1 }).map((r) => r.id),
    ).toStrictEqual([RECORD_A]);
    expect(
      repos.factualRecords
        .listPageByPersona({ personaId: PERSONA_A, afterId: RECORD_A, limit: 1 })
        .map((r) => r.id),
    ).toStrictEqual([RECORD_B]);
    expect(
      errorCode(() => repos.factualRecords.listPageByPersona({ personaId: PERSONA_A, limit: 0 })),
    ).toBe('invalid_argument');
    expect(repos.factualRecords.deleteById(PERSONA_A, RECORD_A)).toBe(true);
    expect(repos.factualRecords.getById(PERSONA_A, RECORD_A)).toBeNull();
  });

  it('B2 (OD-9=A): rejects a pointer already owned by another record and keeps cross-persona isolation', () => {
    repos.factualRecords.insert(baseRecord() as never);
    // Same persona, second row, same pointer: rejected by the repository
    // pre-check (and backed by ux_factual_persona_key).
    expect(
      errorCode(() => repos.factualRecords.insert(baseRecord({ id: RECORD_B }) as never)),
    ).toBe('key_pointer_occupied');
    expect(repos.factualRecords.getById(PERSONA_A, RECORD_B)).toBeNull();

    // The identical pointer string under another persona is an isolated
    // namespace and stays legal (record ids are globally unique, so this row
    // uses its own id).
    expect(() =>
      repos.factualRecords.insert(baseRecord({ id: RECORD_B, personaId: PERSONA_B }) as never),
    ).not.toThrow();

    // After the owning row is deleted the pointer is reusable again (no
    // factual-domain ledger exists; exclusivity is per live content row).
    expect(repos.factualRecords.deleteById(PERSONA_A, RECORD_A)).toBe(true);
    expect(() =>
      repos.factualRecords.insert(baseRecord({ id: RECORD_MISSING }) as never),
    ).not.toThrow();
  });
});

describe('factual_gate_audits repository', () => {
  it('appends metadata-only audit rows and pages by persona', () => {
    const granted = repos.factualGateAudits.append({
      personaId: PERSONA_A,
      recordId: RECORD_MISSING,
      at: 1000,
      caller: 'gate:main',
      resultCode: 'granted',
    });
    expect(granted.id).toBeGreaterThan(0);
    expect(granted).toMatchObject({
      personaId: PERSONA_A,
      recordId: RECORD_MISSING,
      at: 1000,
      caller: 'gate:main',
      resultCode: 'granted',
    });

    repos.factualGateAudits.append({
      personaId: PERSONA_A,
      recordId: RECORD_A,
      at: 2000,
      caller: 'gate:main',
      resultCode: 'denied',
    });
    repos.factualGateAudits.append({
      personaId: PERSONA_B,
      recordId: RECORD_B,
      at: 3000,
      caller: 'gate:other',
      resultCode: 'granted',
    });

    const pageA = repos.factualGateAudits.listPageByPersona({ personaId: PERSONA_A });
    expect(pageA.map((row) => row.resultCode)).toStrictEqual(['granted', 'denied']);
    const firstAuditId = pageA[0]?.id ?? 0;
    expect(
      repos.factualGateAudits
        .listPageByPersona({ personaId: PERSONA_A, afterId: firstAuditId, limit: 1 })
        .map((row) => row.resultCode),
    ).toStrictEqual(['denied']);
    expect(repos.factualGateAudits.listPageByPersona({ personaId: PERSONA_B })).toHaveLength(1);

    const columns = databaseOf(store)
      .prepare('SELECT name FROM pragma_table_info(?) ORDER BY cid')
      .all('factual_gate_audits')
      .map((row) => String((row as { name: unknown }).name));
    expect(columns).toStrictEqual([...P1_TABLE_COLUMNS.factual_gate_audits]);
  });

  it('validates caller/result/record and keeps append-only semantics without pruning', () => {
    expect(
      errorCode(() =>
        repos.factualGateAudits.append({
          personaId: PERSONA_A,
          recordId: RECORD_A,
          at: 1,
          caller: 'bad caller!',
          resultCode: 'granted',
        }),
      ),
    ).toBe('invalid_argument');
    expect(
      errorCode(() =>
        repos.factualGateAudits.append({
          personaId: PERSONA_A,
          recordId: RECORD_A,
          at: 1,
          caller: 'gate:main',
          resultCode: 'maybe' as never,
        }),
      ),
    ).toBe('invalid_argument');
    expect(
      errorCode(() =>
        repos.factualGateAudits.append({
          personaId: PERSONA_A,
          recordId: 'bad record!' as never,
          at: 1,
          caller: 'gate:main',
          resultCode: 'granted',
        }),
      ),
    ).toBe('invalid_identifier');
    expect(
      errorCode(() =>
        repos.factualGateAudits.append({
          personaId: PERSONA_MISSING,
          recordId: RECORD_A,
          at: 1,
          caller: 'gate:main',
          resultCode: 'granted',
        }),
      ),
    ).toBe('foreign_key_violation');
    expect(
      errorCode(() =>
        repos.factualGateAudits.listPageByPersona({ personaId: PERSONA_A, afterId: -1 }),
      ),
    ).toBe('invalid_argument');

    expect(
      errorCode(() =>
        withWrite(store, (tx) => {
          tx.prepare(
            `INSERT INTO factual_gate_audits (persona_id, record_id, at, caller, result_code)
             VALUES (?, ?, 1, 'gate:main', 'bogus')`,
          ).run(PERSONA_A, RECORD_A);
        }),
      ),
    ).toBe('check_violation');

    for (let i = 0; i < 3; i += 1) {
      repos.factualGateAudits.append({
        personaId: PERSONA_A,
        recordId: RECORD_A,
        at: 100 + i,
        caller: 'gate:main',
        resultCode: 'denied',
      });
    }
    // No automatic retention pruning in E2.
    expect(repos.factualGateAudits.listPageByPersona({ personaId: PERSONA_A })).toHaveLength(3);
  });
});
