/**
 * SH-013 E7.R1-B2 — migration 0015 factual per-row key exclusivity (OD-9=A).
 *
 * The unique index `ux_factual_persona_key` closes the factual-domain row
 * exclusivity gap. The pre-migration audit must fail closed on legacy
 * duplicate (persona, enc_key_id) rows or malformed pointers — shared legacy
 * pointers are never auto-split, re-encrypted or deleted.
 */

import { afterEach, describe, expect, it } from 'vitest';
import type { PersonaId } from '@soul-harness/contracts';

import { databaseOf } from '../src/db/store.js';
import {
  createRepositories,
  defaultMigrationsDir,
  loadMigrationsFromDir,
  migrate,
  openStore,
  verifySchema,
  type Repositories,
  type Store,
} from '../src/index.js';
import { dbPathIn, makeTempDir, removeTempDir } from './helpers/temp.js';

const PERSONA_A = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC' as PersonaId;
const PERSONA_B = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABD' as PersonaId;
const RECORD_A = 'fact-record-a';
const RECORD_B = 'fact-record-b';
const EVENT_A = 'evt_01JQ8Z3K5M7P9R2T4V6X8Z0ABC';
const FACTUAL_KEY = 'factual:key-00000001';
const FACTUAL_KEY_B = 'factual:key-00000002';
const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);
const CIPHERTEXT = new Uint8Array([1, 2, 3, 4]);

interface Fixture {
  readonly dir: string;
  readonly store: Store;
  readonly repos: Repositories;
}

const fixtures: Fixture[] = [];

afterEach(() => {
  for (const fx of fixtures.splice(0)) {
    try {
      fx.store.close();
    } catch {
      // closed
    }
    removeTempDir(fx.dir);
  }
});

function createAt14(): Fixture {
  const dir = makeTempDir('sh-factual-mig-');
  const store = openStore({ file: dbPathIn(dir) });
  const upTo14 = loadMigrationsFromDir(defaultMigrationsDir()).filter(
    (migration) => migration.version <= 14,
  );
  migrate(store, { migrations: upTo14 });
  const repos = createRepositories(store);
  for (const id of [PERSONA_A, PERSONA_B]) {
    repos.personas.insert({
      id,
      displayName: id,
      state: 'RUNNING',
      createdAt: 10,
      updatedAt: 10,
    });
  }
  const fx = { dir, store, repos };
  fixtures.push(fx);
  return fx;
}

function rawInsert(
  fx: Fixture,
  id: string,
  personaId: string,
  encKeyId: string,
  sha: string,
  sourceEventId: string | null,
): void {
  databaseOf(fx.store)
    .prepare(
      `INSERT INTO factual_records
         (id, persona_id, content_enc, enc_key_id, source_event_id,
          ciphertext_sha256, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 100, 100)`,
    )
    .run(id, personaId, CIPHERTEXT, encKeyId, sourceEventId, sha);
}

function currentVersion(store: Store): number | null {
  const row = databaseOf(store)
    .prepare('SELECT MAX(version) AS max_version FROM schema_migrations')
    .get() as { max_version: number | null };
  return row.max_version;
}

function indexExists(store: Store): boolean {
  const row = databaseOf(store)
    .prepare("SELECT 1 AS present FROM sqlite_master WHERE name = 'ux_factual_persona_key'")
    .get();
  return row !== undefined;
}

describe('R1-B2 — migration 0015 factual key exclusivity', () => {
  it('a fresh store migrates through 0015 and creates the per-row unique index', () => {
    const dir = makeTempDir('sh-factual-fresh-');
    const store = openStore({ file: dbPathIn(dir) });
    try {
      const result = migrate(store);
      expect(result.currentVersion).toBe(17);
      expect(indexExists(store)).toBe(true);
      // verifySchema must know the new index (expected schema registry).
      expect(() => verifySchema(store)).not.toThrow();
    } finally {
      store.close();
      removeTempDir(dir);
    }
  });

  it('legacy same-persona duplicate pointers stop the migration fail-closed, with rollback', () => {
    const fx = createAt14();
    rawInsert(fx, RECORD_A, PERSONA_A, FACTUAL_KEY, SHA_A, EVENT_A);
    rawInsert(fx, RECORD_B, PERSONA_A, FACTUAL_KEY, SHA_B, null);

    expect(() => migrate(fx.store)).toThrowError(/migration_legacy_key_audit_failed/);
    // Nothing changed: no index, no 0015 row, no partial data edits.
    expect(currentVersion(fx.store)).toBe(14);
    expect(indexExists(fx.store)).toBe(false);
    const rows = databaseOf(fx.store)
      .prepare('SELECT COUNT(*) AS n FROM factual_records')
      .get() as { n: number };
    expect(rows.n).toBe(2);
  });

  it('legacy malformed factual pointers stop the migration fail-closed', () => {
    const fx = createAt14();
    rawInsert(fx, RECORD_A, PERSONA_A, 'raw-key-not-a-pointer', SHA_A, null);

    expect(() => migrate(fx.store)).toThrowError(/migration_legacy_key_audit_failed/);
    expect(currentVersion(fx.store)).toBe(14);
    expect(indexExists(fx.store)).toBe(false);
  });

  it('identical pointer strings under different personas are legal and upgrade cleanly', () => {
    const fx = createAt14();
    rawInsert(fx, RECORD_A, PERSONA_A, FACTUAL_KEY, SHA_A, EVENT_A);
    rawInsert(fx, RECORD_B, PERSONA_B, FACTUAL_KEY, SHA_B, null);

    const result = migrate(fx.store);
    expect(result.applied).toEqual([15, 16, 17]);
    expect(indexExists(fx.store)).toBe(true);
  });

  it('clean legacy data upgrades through 0015; the index then enforces per-row exclusivity', () => {
    const fx = createAt14();
    rawInsert(fx, RECORD_A, PERSONA_A, FACTUAL_KEY, SHA_A, EVENT_A);
    rawInsert(fx, RECORD_B, PERSONA_A, FACTUAL_KEY_B, SHA_B, null);

    const result = migrate(fx.store);
    expect(result.applied).toEqual([15, 16, 17]);
    expect(indexExists(fx.store)).toBe(true);

    // Post-migration, the repository pre-check and the index both reject a
    // reused pointer.
    expect(() =>
      databaseOf(fx.store)
        .prepare(
          `INSERT INTO factual_records
             (id, persona_id, content_enc, enc_key_id, source_event_id,
              ciphertext_sha256, created_at, updated_at)
           VALUES ('fact-record-c', ?, ?, ?, NULL, ?, 100, 100)`,
        )
        .run(PERSONA_A, CIPHERTEXT, FACTUAL_KEY, SHA_A),
    ).toThrowError(/UNIQUE constraint failed/);
  });
});
