import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { allRows } from '../src/db/rows.js';
import { databaseOf } from '../src/db/store.js';
import { PersistenceError } from '../src/errors.js';
import {
  createMigrationFile,
  createRepositories,
  defaultMigrationsDir,
  loadMigrationsFromDir,
  migrate,
  openStore,
  verifySchema,
} from '../src/index.js';
import { P1_INDEXES, P1_TABLE_COLUMNS } from '../src/migrations/expected-schema.js';
import type { MigrateOptions, Store } from '../src/index.js';
import {
  copyMigrations,
  dbPathIn,
  makeTempDir,
  removeTempDir,
  writeMigrationFile,
} from './helpers/temp.js';

const PERSONA = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC';
const dirs: string[] = [];
const stores: Store[] = [];

function tempDir(prefix?: string): string {
  const dir = makeTempDir(prefix);
  dirs.push(dir);
  return dir;
}

function freshStore(): Store {
  const store = openStore({ file: dbPathIn(tempDir()) });
  stores.push(store);
  return store;
}

function tableNames(store: Store): string[] {
  return allRows<{ name: string }>(
    databaseOf(store).prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    ),
  ).map((row) => row.name);
}

function indexNames(store: Store): string[] {
  return allRows<{ name: string }>(
    databaseOf(store).prepare(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    ),
  ).map((row) => row.name);
}

function errorCode(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    return error instanceof PersistenceError ? error.code : 'unexpected';
  }
  return undefined;
}

afterEach(() => {
  while (stores.length > 0) {
    (stores.pop() as Store).close();
  }
  while (dirs.length > 0) {
    removeTempDir(dirs.pop() as string);
  }
});

describe('SH-013 E2/E4/E7 migrations (0001→0017)', () => {
  it('replays 0001→0017 on an empty database and passes verifySchema', () => {
    const store = freshStore();

    const result = migrate(store);

    expect(result.applied).toStrictEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17,
    ]);
    expect(result.currentVersion).toBe(17);
    expect(() => verifySchema(store)).not.toThrow();
    expect(tableNames(store)).toStrictEqual([...Object.keys(P1_TABLE_COLUMNS)].sort());
    expect(indexNames(store)).toStrictEqual([...P1_INDEXES].sort());
  });

  it('creates no resident FTS table (plan A)', () => {
    const store = freshStore();
    migrate(store);

    const fts = allRows<{ name: string }>(
      databaseOf(store).prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'memory_fts%'",
      ),
    );
    expect(fts).toHaveLength(0);
  });

  it('upgrades a 0006 database to the latest schema and defaults legacy personas to mode 1', () => {
    const store = freshStore();
    const all = loadMigrationsFromDir(defaultMigrationsDir());
    const through6 = all.filter((migration) => migration.version <= 6);

    expect(migrate(store, { migrations: through6 }).applied).toStrictEqual([1, 2, 3, 4, 5, 6]);
    databaseOf(store)
      .prepare(
        `INSERT INTO personas (id, display_name, state, version, epoch, boot_id, created_at, updated_at)
         VALUES (?, 'Legacy', 'RUNNING', 3, 2, NULL, 111, 222)`,
      )
      .run(PERSONA);

    const upgrade = migrate(store);

    expect(upgrade.applied).toStrictEqual([7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]);
    expect(upgrade.alreadyApplied).toStrictEqual([1, 2, 3, 4, 5, 6]);
    expect(upgrade.currentVersion).toBe(17);
    expect(() => verifySchema(store)).not.toThrow();

    const raw = allRows<{ security_mode: string; version: number; epoch: number }>(
      databaseOf(store).prepare('SELECT security_mode, version, epoch FROM personas WHERE id = ?'),
      PERSONA,
    )[0];
    expect(raw).toMatchObject({ security_mode: 'subjective_forgetting', version: 3, epoch: 2 });

    const persona = createRepositories(store).personas.getById(PERSONA as never);
    expect(persona?.securityMode).toBe('subjective_forgetting');
  });

  it('rejects checksum tampering of an applied 0008 migration', () => {
    const dir = tempDir();
    const migrationsDir = join(dir, 'migrations');
    copyMigrations(defaultMigrationsDir(), migrationsDir);
    const store = openStore({ file: dbPathIn(dir) });
    stores.push(store);

    expect(migrate(store, { dir: migrationsDir }).currentVersion).toBe(17);
    appendFileSync(join(migrationsDir, '0008_memory_graph.sql'), '\n-- tampered\n', 'utf8');

    expect(errorCode(() => migrate(store, { dir: migrationsDir }))).toBe(
      'migration_checksum_mismatch',
    );
    const count = allRows<{ n: number }>(
      databaseOf(store).prepare('SELECT count(*) AS n FROM schema_migrations'),
    )[0];
    expect(count?.n).toBe(17);
  });

  it('rejects a duplicate migration version', () => {
    const dir = tempDir();
    const migrationsDir = join(dir, 'migrations');
    copyMigrations(defaultMigrationsDir(), migrationsDir);
    writeMigrationFile(migrationsDir, '0008_duplicate_memory_graph.sql', 'SELECT 1;\n');

    expect(errorCode(() => loadMigrationsFromDir(migrationsDir))).toBe(
      'migration_duplicate_version',
    );
  });

  it('rejects an out-of-order pending migration after 0008/0009 were applied', () => {
    const store = freshStore();
    const all = loadMigrationsFromDir(defaultMigrationsDir());
    const without7 = all.filter((migration) => migration.version !== 7);

    expect(migrate(store, { migrations: without7 }).applied).toStrictEqual([
      1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17,
    ]);
    expect(errorCode(() => migrate(store))).toBe('migration_out_of_order');
  });

  it('rolls back a failing 0009 so no half tables are left behind', () => {
    const store = freshStore();
    const all = loadMigrationsFromDir(defaultMigrationsDir());
    const through8 = all.filter((migration) => migration.version <= 8);
    const broken = createMigrationFile(
      9,
      'broken_factual',
      '/tmp/0009_broken_factual.sql',
      `CREATE TABLE factual_partial (id TEXT PRIMARY KEY);
       INSERT INTO table_that_does_not_exist (id) VALUES ('x');`,
    );
    const options: MigrateOptions = { migrations: [...through8, broken] };

    expect(errorCode(() => migrate(store, options))).toBe('migration_failed');

    const names = tableNames(store);
    expect(names).not.toContain('factual_records');
    expect(names).not.toContain('factual_gate_audits');
    expect(names).not.toContain('factual_partial');
    const applied = allRows<{ version: number }>(
      databaseOf(store).prepare('SELECT version FROM schema_migrations ORDER BY version'),
    ).map((row) => row.version);
    expect(applied).toStrictEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('rejects checksum tampering of an applied 0009 migration', () => {
    const dir = tempDir();
    const migrationsDir = join(dir, 'migrations');
    copyMigrations(defaultMigrationsDir(), migrationsDir);
    const store = openStore({ file: dbPathIn(dir) });
    stores.push(store);

    expect(migrate(store, { dir: migrationsDir }).applied).toStrictEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17,
    ]);
    appendFileSync(join(migrationsDir, '0009_factual_records.sql'), '\n-- tampered\n', 'utf8');

    try {
      migrate(store, { dir: migrationsDir });
      expect.unreachable('tampered 0009 must be rejected');
    } catch (error) {
      expect(error).toBeInstanceOf(PersistenceError);
      expect((error as PersistenceError).code).toBe('migration_checksum_mismatch');
      expect((error as PersistenceError).details?.['version']).toBe(9);
    }
  });
});
