import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DatabaseSync } from 'node:sqlite';

import { databaseOf } from '../src/db/store.js';
import { PersistenceError } from '../src/errors.js';
import { migrate, openStore, verifySchema } from '../src/index.js';
import type { Store } from '../src/index.js';
import { P1_TABLE_COLUMNS } from '../src/migrations/expected-schema.js';
import { dbPathIn, makeTempDir, removeTempDir } from './helpers/temp.js';

const dirs: string[] = [];
const stores: Store[] = [];

let store: Store;
let db: DatabaseSync;

beforeEach(() => {
  const dir = makeTempDir();
  dirs.push(dir);
  store = openStore({ file: dbPathIn(dir) });
  stores.push(store);
  migrate(store);
  db = databaseOf(store);
});

afterEach(() => {
  while (stores.length > 0) {
    (stores.pop() as Store).close();
  }
  while (dirs.length > 0) {
    removeTempDir(dirs.pop() as string);
  }
});

function problemsOf(fn: () => void): string {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(PersistenceError);
    const persistenceError = error as PersistenceError;
    expect(persistenceError.code).toBe('schema_mismatch');
    return String(persistenceError.details?.['problems'] ?? '');
  }
  expect.unreachable('verifySchema must report a drift');
}

describe('verifySchema for SH-013 E2 schema', () => {
  it('accepts the migrated schema and sees the new tables/indexes/columns', () => {
    expect(() => verifySchema(store)).not.toThrow();

    for (const table of [
      'memory_nodes',
      'memory_fragments',
      'memory_edges',
      'activation_states',
      'factual_records',
      'factual_gate_audits',
    ] as const) {
      const actual = db
        .prepare('SELECT name FROM pragma_table_info(?) ORDER BY cid')
        .all(table)
        .map((row) => String((row as { name: unknown }).name));
      expect(actual).toStrictEqual([...P1_TABLE_COLUMNS[table]]);
    }

    const personaColumns = db
      .prepare("SELECT name FROM pragma_table_info('personas') ORDER BY cid")
      .all()
      .map((row) => String((row as { name: unknown }).name));
    expect(personaColumns.at(-1)).toBe('security_mode');
  });

  it('reports missing factual index', () => {
    db.exec('DROP INDEX ix_factual_records_persona');
    expect(problemsOf(() => verifySchema(store))).toContain(
      'missing index: ix_factual_records_persona',
    );
  });

  it('reports missing fragment ordinal unique index (Owner R1)', () => {
    db.exec('DROP INDEX ux_fragments_node_ordinal');
    expect(problemsOf(() => verifySchema(store))).toContain(
      'missing index: ux_fragments_node_ordinal',
    );
  });

  it('reports the unique index that kept its name but lost UNIQUE', () => {
    db.exec('DROP INDEX ux_fragments_node_ordinal');
    db.exec('CREATE INDEX ux_fragments_node_ordinal ON memory_fragments (node_id, ordinal)');
    const problems = problemsOf(() => verifySchema(store));
    expect(problems).toContain('schema fingerprint mismatch: ux_fragments_node_ordinal');
    expect(problems).not.toContain('missing index: ux_fragments_node_ordinal');
  });

  it('reports a missing new table', () => {
    db.exec('DROP TABLE factual_records');
    expect(problemsOf(() => verifySchema(store))).toContain('missing table: factual_records');
  });

  it('reports an unexpected byte_len column on factual_records', () => {
    db.exec('ALTER TABLE factual_records ADD COLUMN byte_len INTEGER');
    const problems = problemsOf(() => verifySchema(store));
    expect(problems).toContain('column mismatch: factual_records');
    expect(problems).toContain('schema fingerprint mismatch: factual_records');
  });

  it('reports an extra column on memory_nodes', () => {
    db.exec('ALTER TABLE memory_nodes ADD COLUMN smuggled TEXT');
    expect(problemsOf(() => verifySchema(store))).toContain('column mismatch: memory_nodes');
  });

  it('reports a memory_nodes table recreated without the lifecycle CHECK', () => {
    db.exec('PRAGMA foreign_keys = OFF');
    db.exec(`
      CREATE TABLE memory_nodes_unchecked (
        id TEXT PRIMARY KEY,
        persona_id TEXT NOT NULL REFERENCES personas(id),
        source_event_id TEXT,
        kind TEXT NOT NULL,
        payload_enc BLOB,
        key_id TEXT,
        vividness REAL NOT NULL,
        accessibility REAL NOT NULL,
        stability REAL NOT NULL,
        salience REAL NOT NULL,
        subjective_confidence REAL NOT NULL,
        source_impression TEXT,
        source_group TEXT,
        causal_root_id TEXT,
        emotion_json TEXT,
        subjective_time TEXT,
        content_epoch INTEGER NOT NULL,
        state_version INTEGER NOT NULL,
        lifecycle TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      DROP TABLE memory_nodes;
      ALTER TABLE memory_nodes_unchecked RENAME TO memory_nodes;
    `);
    db.exec('PRAGMA foreign_keys = ON');

    const problems = problemsOf(() => verifySchema(store));
    expect(problems).toContain('schema fingerprint mismatch: memory_nodes');
    expect(problems).not.toContain('column mismatch: memory_nodes');
  });
});
