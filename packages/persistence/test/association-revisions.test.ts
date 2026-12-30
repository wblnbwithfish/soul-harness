/** Exercise deployed SQLite triggers and the real reader. No timing assertion. */
import { constants } from 'node:sqlite';
import type { PersonaId } from '@soul-harness/contracts';
import { expect, it, onTestFinished } from 'vitest';
import { databaseOf } from '../src/db/store.js';
import {
  createRepositories,
  defaultMigrationsDir,
  forgetPersonaRecordsInTx,
  loadMigrationsFromDir,
  migrate,
  openAssociationSnapshot,
  openStore,
  verifySchema,
  withWrite,
  type Store,
} from '../src/index.js';
import { dbPathIn, makeTempDir, removeTempDir } from './helpers/temp.js';

const owner = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC' as PersonaId;
const other = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABD' as PersonaId;
const legacy = loadMigrationsFromDir(defaultMigrationsDir()).filter((m) => m.version <= 16);
const mem = (n: number) => 'mem_' + String(n).padStart(26, '0');
const edge = (n: number) => 'edg_' + String(n).padStart(26, '0');
const insertNode = `INSERT INTO memory_nodes (id,persona_id,kind,vividness,accessibility,
    stability,salience,subjective_confidence,content_epoch,state_version,lifecycle,created_at,updated_at)
    VALUES (?,?,'Experience',1,1,1,1,1,1,0,'ACTIVE',1,1)`;
const insertEdge = `INSERT INTO memory_edges (id,persona_id,src_id,dst_id,relation,weight,gain,decay,confidence,state_version)
    VALUES(?,?,?,?,'Semantic',1,1,0,1,0)`;

function fixture(old = false) {
  const dir = makeTempDir('sh015-revision-');
  const file = dbPathIn(dir);
  const store = openStore({ file });
  const writer = openStore({ file });
  onTestFinished(() => {
    writer.close();
    store.close();
    removeTempDir(dir);
  });
  migrate(store, old ? { migrations: legacy } : {});
  for (const id of [owner, other])
    createRepositories(store).personas.insert({
      id,
      state: 'RUNNING',
      displayName: 'test',
      createdAt: 1,
      updatedAt: 1,
    });
  withWrite(store, (tx) => {
    for (const [i, p] of [
      [1, owner],
      [3, other],
    ] as const) {
      tx.prepare(insertNode).run(mem(i), p);
      tx.prepare(insertNode).run(mem(i + 1), p);
      tx.prepare(insertEdge).run(edge(i), p, mem(i), mem(i + 1));
    }
  });
  return { store, writer, db: databaseOf(store), w: databaseOf(writer) };
}
function snapshot(store: Store, personaId = owner) {
  const result = openAssociationSnapshot(store, personaId);
  if (result.status !== 'ready') throw Error(result.status);
  return result;
}

it('does not re-read either graph after writes on another connection', () => {
  const { store, db, w } = fixture();
  const a = snapshot(store);
  const b = snapshot(store, other);
  let probes = 0;
  db.setAuthorizer((action, table) => {
    if (
      action === constants.SQLITE_READ &&
      (table === 'memory_nodes' || table === 'memory_edges')
    ) {
      probes++;
      return constants.SQLITE_DENY;
    }
    return constants.SQLITE_OK;
  });
  try {
    expect(() => db.prepare('SELECT id FROM memory_nodes')).toThrow();
    probes = 0;
    w.prepare('UPDATE personas SET updated_at=2 WHERE id=?').run(other);
    expect(a.isCurrent()).toBe(true);
    expect(b.isCurrent()).toBe(true);
    w.prepare('UPDATE memory_nodes SET salience=.77 WHERE persona_id=?').run(other);
    expect(a.isCurrent()).toBe(true);
    expect(b.isCurrent()).toBe(false);
    w.prepare('UPDATE memory_edges SET weight=.3 WHERE persona_id=?').run(owner);
    expect(a.isCurrent()).toBe(false);
    expect(probes).toBe(0);
  } finally {
    db.setAuthorizer(null);
  }
});

it('does not miss an edit followed by restoration of the old values', () => {
  const { store, w } = fixture();
  const a = snapshot(store),
    b = snapshot(store, other);
  w.prepare('UPDATE memory_edges SET weight=0 WHERE persona_id=?').run(owner);
  w.prepare('UPDATE memory_edges SET weight=1 WHERE persona_id=?').run(owner);
  expect(a.isCurrent()).toBe(false);
  expect(b.isCurrent()).toBe(true);
});

it('invalidates on a schema change and refuses a producer with a missing trigger', () => {
  const { store, w } = fixture();
  const a = snapshot(store);
  w.exec('DROP TRIGGER invalidate_graph_on_edge_update');
  expect(a.isCurrent()).toBe(false);
  expect(() => verifySchema(store)).toThrowError(
    expect.objectContaining({ code: 'schema_mismatch' }),
  );
  expect(() => openAssociationSnapshot(store, owner)).toThrowError(
    expect.objectContaining({ code: 'schema_mismatch' }),
  );
});

it('upgrades an existing 0016 without content changes and reopens with the same markers', () => {
  const { db, store, writer } = fixture(true);
  const rows = () =>
    ['personas', 'memory_nodes', 'memory_edges'].map((table) =>
      db.prepare('SELECT * FROM ' + table + ' ORDER BY id').all(),
    );
  const prior = rows();
  expect(migrate(store).applied).toEqual([17]);
  expect(rows()).toEqual(prior);
  verifySchema(store);
  const tags = () => db.prepare('SELECT * FROM memory_graph_revisions ORDER BY persona_id').all();
  const after = tags();
  expect(after).toHaveLength(2);
  expect(after.map((r) => r['revision'])).toEqual([0, 0]);
  expect(Object.keys(after[0]!).sort()).toEqual(['generation', 'persona_id', 'revision']);
  const fresh = openStore({ file: store.file });
  try {
    expect(migrate(fresh).applied).toEqual([]);
    verifySchema(fresh);
    expect(snapshot(fresh).edges).toHaveLength(1);
    expect(tags()).toEqual(after);
    expect(() => migrate(writer, { migrations: legacy })).toThrowError(
      expect.objectContaining({ code: 'migration_not_found' }),
    );
  } finally {
    fresh.close();
  }
});

it('rolls back an interrupted upgrade and allows a clean retry', () => {
  const { store, db } = fixture(true);
  // Conflict at the last trigger, after the backfill and previous triggers.
  db.exec(
    'CREATE TRIGGER invalidate_graph_on_edge_delete AFTER DELETE ON memory_edges BEGIN SELECT 1; END;',
  );
  const schema = () =>
    db.prepare('SELECT type,name,sql FROM sqlite_master ORDER BY type,name').all();
  const before = schema();
  expect(() => migrate(store)).toThrowError(expect.objectContaining({ code: 'migration_failed' }));
  expect(schema()).toEqual(before);
  expect(db.prepare('SELECT max(version) AS v FROM schema_migrations').get()?.['v']).toBe(16);
  db.exec('DROP TRIGGER invalidate_graph_on_edge_delete');
  expect(migrate(store).applied).toEqual([17]);
  verifySchema(store);
  expect(snapshot(store).nodes).toHaveLength(2);
});

it('rejects a trigger replaced with a no-op under the same name', () => {
  const { store, w } = fixture();
  const snap = snapshot(store);
  w.exec(`DROP TRIGGER invalidate_graph_on_node_update;
    CREATE TRIGGER invalidate_graph_on_node_update BEFORE UPDATE ON memory_nodes BEGIN SELECT 1; END;`);
  expect(snap.isCurrent()).toBe(false);
  expect(() => openAssociationSnapshot(store, owner)).toThrowError(
    expect.objectContaining({ code: 'schema_mismatch' }),
  );
});

it('neither opens nor validates a running persona without a marker', () => {
  const { store, w } = fixture();
  const snap = snapshot(store);
  w.prepare('DELETE FROM memory_graph_revisions WHERE persona_id=?').run(owner);
  expect(() => snap.isCurrent()).toThrow();
  expect(() => openAssociationSnapshot(store, owner)).toThrow();
  expect(snapshot(store, other).isCurrent()).toBe(true);
});

it('checks a fresh committed snapshot after projecting a graph during a concurrent write', () => {
  const { store, db, w } = fixture();
  for (const target of [other, owner]) {
    let committed = false;
    // Run the writer after the read transaction has established its snapshot.
    db.setAuthorizer((action, table) => {
      if (!committed && action === constants.SQLITE_READ && table === 'memory_edges') {
        w.prepare('UPDATE memory_nodes SET salience=.19 WHERE persona_id=?').run(target);
        committed = true;
      }
      return constants.SQLITE_OK;
    });
    try {
      const result = openAssociationSnapshot(store, owner);
      expect(committed).toBe(true);
      expect(result.status).toBe(target === owner ? 'stale' : 'ready');
    } finally {
      db.setAuthorizer(null);
    }
  }
});

it('rejects a caller transaction and preserves both guard and graph on rollback', () => {
  const { store, db, writer } = fixture();
  const snap = snapshot(store);
  const tags = () => db.prepare('SELECT * FROM memory_graph_revisions ORDER BY persona_id').all();
  const prior = tags();
  expect(() =>
    withWrite(writer, (tx) => {
      tx.prepare('DELETE FROM memory_edges WHERE id=?').run(edge(1));
      tx.prepare('UPDATE personas SET epoch=epoch+1 WHERE id=?').run(owner);
      expect(snap.isCurrent()).toBe(true);
      throw Error('rollback');
    }),
  ).toThrow('rollback');
  expect(tags()).toEqual(prior);
  expect(snap.isCurrent()).toBe(true);
  expect(snapshot(store).edges).toHaveLength(1);
  db.exec('BEGIN DEFERRED');
  try {
    expect(() => snap.isCurrent()).toThrowError(
      expect.objectContaining({ code: 'invalid_argument' }),
    );
    expect(() => openAssociationSnapshot(store, owner)).toThrowError(
      expect.objectContaining({ code: 'invalid_argument' }),
    );
  } finally {
    db.exec('ROLLBACK');
  }
  expect(snap.isCurrent()).toBe(true);
});

it('invalidates only affected owners for each graph operation, including a transfer', () => {
  const { store, w } = fixture();
  const check = (write: () => void, both = false) => {
    const a = snapshot(store),
      b = snapshot(store, other);
    write();
    expect(a.isCurrent()).toBe(false);
    expect(b.isCurrent()).toBe(!both);
  };
  check(() => w.prepare(insertNode).run(mem(5), owner));
  check(() => w.prepare('UPDATE memory_nodes SET salience=.4 WHERE id=?').run(mem(5)));
  check(() => w.prepare(insertEdge).run(edge(5), owner, mem(2), mem(5)));
  check(() => w.prepare('UPDATE memory_edges SET gain=.5 WHERE id=?').run(edge(5)));
  check(() => w.prepare('DELETE FROM memory_edges WHERE id=?').run(edge(5)));
  check(() => w.prepare('DELETE FROM memory_nodes WHERE id=?').run(mem(5)));
  check(
    () =>
      w
        .prepare('UPDATE memory_edges SET persona_id=?,src_id=?,dst_id=? WHERE id=?')
        .run(other, mem(3), mem(4), edge(1)),
    true,
  );
  check(
    () => w.prepare('UPDATE memory_nodes SET persona_id=? WHERE id=?').run(other, mem(1)),
    true,
  );
});

it('covers implicit REPLACE deletes on either key when recursive triggers are off', () => {
  const { store, w } = fixture();
  w.exec('PRAGMA recursive_triggers=OFF');
  const replace = (write: () => void) => {
    const a = snapshot(store),
      b = snapshot(store, other);
    write();
    expect(a.isCurrent()).toBe(false);
    expect(b.isCurrent()).toBe(false);
  };
  w.prepare(insertNode).run(mem(5), owner);
  replace(() =>
    w.prepare(insertNode.replace('INSERT INTO', 'INSERT OR REPLACE INTO')).run(mem(5), other),
  );
  replace(() =>
    w
      .prepare(insertEdge.replace('INSERT INTO', 'INSERT OR REPLACE INTO'))
      .run(edge(1), other, mem(3), mem(4)),
  );
  w.prepare(insertNode).run(mem(6), owner);
  replace(() =>
    w.prepare('UPDATE OR REPLACE memory_nodes SET id=? WHERE id=?').run(mem(6), mem(5)),
  );
  w.prepare(insertEdge).run(edge(7), owner, mem(1), mem(2));
  replace(() =>
    w
      .prepare(
        'UPDATE OR REPLACE memory_edges SET rowid=(SELECT rowid FROM memory_edges WHERE id=?) WHERE id=?',
      )
      .run(edge(7), edge(3)),
  );
  w.prepare(insertNode).run(mem(7), owner);
  const explicitRow = insertNode
    .replace('INSERT INTO', 'INSERT OR REPLACE INTO')
    .replace('(id,', '(rowid,id,')
    .replace('VALUES (', 'VALUES ((SELECT rowid FROM memory_nodes WHERE id=?),');
  replace(() => w.prepare(explicitRow).run(mem(7), mem(8), other));
});

it('distinguishes a resumed or recreated persona even if version and graph are unchanged', () => {
  const { store, w } = fixture();
  const a = snapshot(store),
    b = snapshot(store, other);
  const state = w.prepare('UPDATE personas SET state=? WHERE id=?');
  state.run('STOPPED', owner);
  state.run('RUNNING', owner);
  expect(a.isCurrent()).toBe(false);
  const id = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABE' as PersonaId;
  const create = () =>
    createRepositories(store).personas.insert({
      id,
      state: 'RUNNING',
      displayName: 'test',
      createdAt: 1,
      updatedAt: 1,
    });
  create();
  const c = snapshot(store, id);
  w.prepare('DELETE FROM personas WHERE id=?').run(id);
  expect(
    w.prepare('SELECT * FROM memory_graph_revisions WHERE persona_id=?').get(id),
  ).toBeUndefined();
  create();
  expect(c.isCurrent()).toBe(false);
  expect(b.isCurrent()).toBe(true);
  expect(JSON.stringify(b)).not.toMatch(/generation|revision|schemaVersion/);
});

it('restarts the owner counter on real forget without retaining a history or altering another owner', () => {
  const { store, writer, db } = fixture();
  const tag = (id: PersonaId) =>
    db.prepare('SELECT generation,revision FROM memory_graph_revisions WHERE persona_id=?').get(id);
  const a = snapshot(store),
    b = snapshot(store, other);
  const original = tag(owner),
    unrelated = tag(other);
  expect(original?.['revision']).toBeGreaterThan(0);
  withWrite(writer, (tx) => forgetPersonaRecordsInTx(tx, { personaId: owner, now: 50 }));
  const fresh = tag(owner);
  expect(fresh?.['generation']).not.toBe(original?.['generation']);
  expect(fresh?.['revision']).toBe(0);
  expect(db.prepare('SELECT count(*) AS n FROM memory_graph_revisions').get()?.['n']).toBe(2);
  expect(tag(other)).toEqual(unrelated);
  expect(a.isCurrent()).toBe(false);
  expect(b.isCurrent()).toBe(true);
  const current = snapshot(store);
  expect(current.baseEpoch).toBe(a.baseEpoch + 1);
  expect(current.nodes).toEqual([]);
  expect(current.edges).toEqual([]);
});

it('does not reuse guards across a round trip to another security mode', () => {
  const { store, w } = fixture();
  const a = snapshot(store),
    b = snapshot(store, other);
  // Simulate out-of-process storage writes without changing the user-facing switch flow.
  const mode = w.prepare('UPDATE personas SET security_mode=? WHERE id=?');
  mode.run('complete_record', owner);
  const mid = snapshot(store);
  mode.run('subjective_forgetting', owner);
  expect(a.isCurrent()).toBe(false);
  expect(mid.isCurrent()).toBe(false);
  expect(b.isCurrent()).toBe(true);
});

it('does not expire a graph on an ignored duplicate or a failed statement', () => {
  const { store, w } = fixture();
  const a = snapshot(store),
    b = snapshot(store, other);
  expect(
    w.prepare(insertNode.replace('INSERT INTO', 'INSERT OR IGNORE INTO')).run(mem(1), owner)
      .changes,
  ).toBe(0);
  expect(
    w
      .prepare(insertEdge.replace('INSERT INTO', 'INSERT OR IGNORE INTO'))
      .run(edge(1), owner, mem(1), mem(2)).changes,
  ).toBe(0);
  expect(() => w.prepare(insertNode).run(mem(1), other)).toThrow();
  expect(a.isCurrent()).toBe(true);
  expect(b.isCurrent()).toBe(true);
});
