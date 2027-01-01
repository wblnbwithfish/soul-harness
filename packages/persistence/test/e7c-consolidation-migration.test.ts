/** The cycle cursor contains no memory references and upgrades without backfill. */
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
  type Store,
} from '../src/index.js';
import { dbPathIn, makeTempDir, removeTempDir } from './helpers/temp.js';

const id = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC' as PersonaId;
let dir: string;
let store: Store;

function openAt15() {
  dir = makeTempDir('sh-e7c-upgrade-');
  store = openStore({ file: dbPathIn(dir) });
  const migrations = loadMigrationsFromDir(defaultMigrationsDir()).filter((m) => m.version <= 15);
  expect(migrate(store, { migrations }).currentVersion).toBe(15);
  const repos = createRepositories(store);
  repos.personas.insert({
    id,
    displayName: 'legacy',
    state: 'RUNNING',
    createdAt: 1,
    updatedAt: 1,
  });
  return databaseOf(store);
}

afterEach(() => {
  store.close();
  removeTempDir(dir);
});

describe('E7C migration 0016', () => {
  it('upgrades a populated 0015 with no invented cycles, then verifies on reopen', () => {
    const db = openAt15();
    const before = db.prepare('SELECT * FROM personas').all();
    expect(migrate(store).applied).toEqual([16, 17]);
    expect(db.prepare('SELECT * FROM personas').all()).toEqual(before);
    expect(db.prepare('SELECT * FROM memory_consolidation_watermarks').all()).toEqual([]);
    const names = db.prepare('PRAGMA table_info(memory_consolidation_watermarks)').all();
    expect(names.map((column) => column['name'])).toEqual(['persona_id', 'epoch', 'through_ms']);
    db.prepare('INSERT INTO memory_consolidation_watermarks VALUES (?, 1, 200)').run(id);
    store.close();
    store = openStore({ file: dbPathIn(dir) });
    expect(migrate(store).applied).toEqual([]);
    verifySchema(store);
    expect(
      databaseOf(store).prepare('SELECT * FROM memory_consolidation_watermarks').all(),
    ).toEqual([{ persona_id: id, epoch: 1, through_ms: 200 }]);
  });

  it('rejects unknown owners, duplicate progress, out-of-range and non-integer clocks', () => {
    const db = openAt15();
    migrate(store);
    const insert = db.prepare('INSERT INTO memory_consolidation_watermarks VALUES (?, ?, ?)');
    expect(() => insert.run('missing', 0, 100)).toThrow(/FOREIGN KEY/);
    for (const [epoch, end] of [
      [-1, 1],
      [1.5, 1],
      [0, -1],
      [0, 0],
      [0, 1.5],
      [0, 2 ** 53],
      [2 ** 53, 1],
    ] as const) {
      expect(() => insert.run(id, epoch, end)).toThrow(/CHECK/);
    }
    insert.run(id, 0, 1);
    expect(() => insert.run(id, 1, 2)).toThrow(/UNIQUE/);
  });

  it('detects a lookalike cursor missing its constraints', () => {
    const db = openAt15();
    migrate(store);
    db.exec('DROP TABLE memory_consolidation_watermarks');
    db.exec(
      'CREATE TABLE memory_consolidation_watermarks (persona_id TEXT, epoch INTEGER, through_ms INTEGER)',
    );
    expect(() => verifySchema(store)).toThrowError(
      expect.objectContaining({ code: 'schema_mismatch' }),
    );
  });
});
