import { existsSync, statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PersonaId } from '@soul-harness/contracts';

import { databaseOf } from '../src/db/store.js';
import { PersistenceError } from '../src/errors.js';
import {
  createRepositories,
  migrate,
  openStore,
  walCheckpointTruncate,
  withRead,
  withWrite,
} from '../src/index.js';
import type { Repositories, Store } from '../src/index.js';
import { dbPathIn, makeTempDir, removeTempDir } from './helpers/temp.js';

const PERSONA = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC' as PersonaId;

const dirs: string[] = [];
const stores: Store[] = [];

let dir: string;
let file: string;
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

function walSize(): number {
  const wal = `${file}-wal`;
  return existsSync(wal) ? statSync(wal).size : 0;
}

beforeEach(() => {
  dir = makeTempDir();
  dirs.push(dir);
  file = dbPathIn(dir);
  store = openStore({ file });
  stores.push(store);
  migrate(store);
  repos = createRepositories(store);
  repos.personas.insert({
    id: PERSONA,
    displayName: 'Canary',
    state: 'RUNNING',
    createdAt: 1,
    updatedAt: 1,
  });
});

afterEach(() => {
  while (stores.length > 0) {
    (stores.pop() as Store).close();
  }
  while (dirs.length > 0) {
    removeTempDir(dirs.pop() as string);
  }
});

describe('walCheckpointTruncate primitive (SH-013 E2 D6)', () => {
  it('reports secure_delete as ON', () => {
    const row = databaseOf(store).prepare('PRAGMA secure_delete').get() as {
      secure_delete: number;
    };
    expect(row.secure_delete).toBe(1);
  });

  it('truncates a real WAL file after deletion', () => {
    expect(walSize()).toBeGreaterThan(0);

    withWrite(store, (tx) => {
      tx.prepare('DELETE FROM personas WHERE id = ?').run(PERSONA);
    });
    expect(walSize()).toBeGreaterThan(0);

    const result = walCheckpointTruncate(store);

    expect(typeof result.logFrames).toBe('number');
    expect(typeof result.checkpointedFrames).toBe('number');
    expect(walSize()).toBe(0);
    expect(existsSync(file)).toBe(true);
  });

  it('refuses to run inside a write transaction or read scope', () => {
    expect(
      errorCode(() =>
        withWrite(store, () => {
          walCheckpointTruncate(store);
        }),
      ),
    ).toBe('wal_checkpoint_in_transaction');
    expect(
      errorCode(() =>
        withRead(store, () => {
          walCheckpointTruncate(store);
        }),
      ),
    ).toBe('wal_checkpoint_in_transaction');
  });

  it('reports wal_checkpoint_busy when another connection blocks truncation', () => {
    const other = new DatabaseSync(file);
    try {
      other.exec('BEGIN');
      other.prepare('SELECT count(*) FROM personas').get();
      // Keep the busy wait short so the busy path is exercised quickly.
      databaseOf(store).exec('PRAGMA busy_timeout = 50');
      // Write more frames while the other connection holds an older snapshot.
      repos.personas.insert({
        id: 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABD' as PersonaId,
        displayName: 'Second',
        state: 'RUNNING',
        createdAt: 2,
        updatedAt: 2,
      });

      expect(errorCode(() => walCheckpointTruncate(store))).toBe('wal_checkpoint_busy');
    } finally {
      other.exec('ROLLBACK');
      other.close();
      databaseOf(store).exec('PRAGMA busy_timeout = 5000');
    }

    expect(() => walCheckpointTruncate(store)).not.toThrow();
    expect(walSize()).toBe(0);
  }, 15_000);

  it('reports store_closed after close', () => {
    const closedDir = makeTempDir();
    dirs.push(closedDir);
    const closed = openStore({ file: dbPathIn(closedDir) });
    closed.close();
    expect(errorCode(() => walCheckpointTruncate(closed))).toBe('store_closed');
  });
});
