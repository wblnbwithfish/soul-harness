/**
 * Independent envelope store. Only opaque identifiers and wrapped bytes cross
 * this boundary. Never attach it to the application DB or include it in a
 * Store checkpoint. NULL leaves a durable, non-reusable pointer tombstone.
 */
import { DatabaseSync } from 'node:sqlite';

export interface EnvelopeStore {
  readonly id: Uint8Array;
  getScope(scope: string): Uint8Array | undefined;
  addScope(scope: string, wrapped: Uint8Array): void;
  get(scope: string, pointer: string): Uint8Array | null | undefined;
  hasPointer(pointer: string): boolean;
  add(scope: string, pointer: string, wrapped: Uint8Array): void;
  destroy(scope: string, pointer: string): boolean;
  destroyScope(scope: string): number;
  close(): void;
}

const SCHEMA = `
  CREATE TABLE vault (singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
    id BLOB NOT NULL CHECK(length(id) = 32)) STRICT;
  CREATE TABLE scopes (scope TEXT PRIMARY KEY, wrapped BLOB NOT NULL
    CHECK(length(wrapped) = 60)) STRICT;
  CREATE TABLE envelopes (scope TEXT NOT NULL, pointer TEXT NOT NULL,
    wrapped BLOB CHECK(wrapped IS NULL OR length(wrapped) = 60),
    PRIMARY KEY (scope, pointer)) STRICT;
  CREATE INDEX by_pointer ON envelopes(pointer);
  PRAGMA user_version = 1;
`;

function bytes(value: unknown, length: number): Uint8Array {
  if (!(value instanceof Uint8Array) || value.length !== length) {
    throw new Error('Invalid envelope store');
  }
  return value;
}

/** Pass a new random id only for a newly allocated empty file. */
export function openEnvelopeStore(file: string, newId?: Uint8Array): EnvelopeStore {
  const db = new DatabaseSync(file);
  try {
    db.exec(`
      PRAGMA trusted_schema = OFF;
      PRAGMA temp_store = MEMORY;
      PRAGMA journal_mode = DELETE;
      PRAGMA synchronous = EXTRA;
      PRAGMA secure_delete = ON;
    `);
    if (newId) {
      db.exec('BEGIN IMMEDIATE');
      db.exec(SCHEMA);
      db.prepare('INSERT INTO vault VALUES (1, ?)').run(newId);
      db.exec('COMMIT');
    }
    if (
      db.prepare('PRAGMA user_version').get()?.['user_version'] !== 1 ||
      db.prepare('PRAGMA journal_mode').get()?.['journal_mode'] !== 'delete' ||
      db.prepare('PRAGMA secure_delete').get()?.['secure_delete'] !== 1 ||
      db.prepare('PRAGMA quick_check(1)').get()?.['quick_check'] !== 'ok'
    ) {
      throw new Error('Invalid envelope store');
    }
    const id = bytes(db.prepare('SELECT id FROM vault WHERE singleton = 1').get()?.['id'], 32);
    const getScope = db.prepare('SELECT wrapped FROM scopes WHERE scope = ?');
    const addScope = db.prepare('INSERT INTO scopes VALUES (?, ?)');
    const get = db.prepare('SELECT wrapped FROM envelopes WHERE scope = ? AND pointer = ?');
    const any = db.prepare('SELECT 1 FROM envelopes WHERE pointer = ? LIMIT 1');
    const add = db.prepare('INSERT INTO envelopes VALUES (?, ?, ?)');
    const erase = db.prepare(
      'UPDATE envelopes SET wrapped = NULL WHERE scope = ? AND pointer = ? AND wrapped IS NOT NULL',
    );
    const eraseAll = db.prepare(
      'UPDATE envelopes SET wrapped = NULL WHERE scope = ? AND wrapped IS NOT NULL',
    );
    const dropScope = db.prepare('DELETE FROM scopes WHERE scope = ?');
    return {
      id,
      getScope(scope) {
        const row = getScope.get(scope);
        return row && bytes(row['wrapped'], 60);
      },
      addScope(scope, wrapped) {
        addScope.run(scope, wrapped);
      },
      get(scope, pointer) {
        const row = get.get(scope, pointer);
        if (!row) return undefined;
        return row['wrapped'] === null ? null : bytes(row['wrapped'], 60);
      },
      hasPointer(pointer) {
        return any.get(pointer) !== undefined;
      },
      add(scope, pointer, wrapped) {
        add.run(scope, pointer, wrapped);
      },
      destroy(scope, pointer) {
        return erase.run(scope, pointer).changes === 1;
      },
      destroyScope(scope) {
        db.exec('BEGIN IMMEDIATE');
        try {
          const count = Number(eraseAll.run(scope).changes);
          dropScope.run(scope);
          db.exec('COMMIT');
          return count;
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
      },
      close() {
        db.close();
      },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
