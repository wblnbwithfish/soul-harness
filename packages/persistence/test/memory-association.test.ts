/** Exercised with the real migrations and WAL, including the hard graph caps. */
import type { PersonaId } from '@soul-harness/contracts';
import { expect, it, onTestFinished } from 'vitest';
import {
  createRepositories,
  migrate,
  openStore,
  openAssociationSnapshot,
  withWrite,
} from '../src/index.js';
import { dbPathIn, makeTempDir, removeTempDir } from './helpers/temp.js';

const owner = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC' as PersonaId;
const other = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABD' as PersonaId;

function fixture() {
  const dir = makeTempDir('sh015-');
  const file = dbPathIn(dir);
  const store = openStore({ file });
  onTestFinished(() => {
    store.close();
    removeTempDir(dir);
  });
  migrate(store);
  const repos = createRepositories(store);
  for (const id of [owner, other])
    repos.personas.insert({
      id,
      state: 'RUNNING',
      displayName: 'private-name',
      createdAt: 1,
      updatedAt: 1,
    });
  function nodes(start: number, count: number) {
    withWrite(store, (tx) => {
      const insert =
        tx.prepare(`INSERT INTO memory_nodes(id,persona_id,kind,vividness,accessibility,
        stability,salience,subjective_confidence,content_epoch,state_version,lifecycle,created_at,updated_at)
        VALUES(?,?,'Experience',1,1,1,1,1,1,0,'ACTIVE',1,1)`);
      for (let i = start; i < start + count; i++)
        insert.run('mem_' + String(i).padStart(26, '0'), owner);
    });
  }
  return { store, nodes, repos };
}

it('rejects oversized node snapshots instead of treating missing nodes as forgotten', () => {
  const { store, nodes } = fixture();
  nodes(1, 5000);
  const accepted = openAssociationSnapshot(store, owner);
  if (accepted.status !== 'ready') throw Error('unexpected snapshot');
  expect(accepted.nodes.length).toBe(5000);
  nodes(5001, 1);
  expect(accepted.isCurrent()).toBe(false);
  expect(openAssociationSnapshot(store, owner)).toEqual({ status: 'over_limit' });
  expect(openAssociationSnapshot(store, other)).toMatchObject({ status: 'ready', nodes: [] });
}, 20000);

it('counts all inspected edges and excludes payload and provenance columns', () => {
  const { store, nodes } = fixture();
  nodes(1, 2);
  withWrite(store, (tx) => {
    const insert = tx.prepare(`INSERT INTO memory_edges(id,persona_id,src_id,dst_id,relation,
      weight,gain,decay,confidence,origin_group,state_version)
      VALUES(?,?,?,?,'Semantic',1,1,0,1,'private-group',0)`);
    for (let i = 1; i <= 10000; i++)
      insert.run(
        'edg_' + String(i).padStart(26, '0'),
        owner,
        'mem_' + String(1).padStart(26, '0'),
        'mem_' + String(2).padStart(26, '0'),
      );
  });
  const accepted = openAssociationSnapshot(store, owner);
  if (accepted.status !== 'ready') throw Error('unexpected snapshot');
  expect(accepted.edges.length).toBe(10000);
  expect(JSON.stringify(accepted)).not.toMatch(
    /private-|payload|keyId|originGroup|sourceEventId|fragment/,
  );
  withWrite(store, (tx) => {
    tx.prepare(
      `INSERT INTO memory_edges(id,persona_id,src_id,dst_id,relation,
    weight,gain,decay,confidence,state_version) SELECT ?,persona_id,src_id,dst_id,relation,
    weight,gain,decay,confidence,state_version FROM memory_edges LIMIT 1`,
    ).run('edg_' + String(10001).padStart(26, '0'));
  });
  expect(openAssociationSnapshot(store, owner)).toEqual({ status: 'over_limit' });
}, 20000);

it('revalidates after rollback and never lets a closed store appear current', () => {
  const { store, nodes } = fixture();
  nodes(1, 2);
  const snapshot = openAssociationSnapshot(store, owner);
  if (snapshot.status !== 'ready') throw Error('unexpected snapshot');
  expect(() =>
    withWrite(store, (tx) => {
      tx.prepare('DELETE FROM memory_nodes WHERE persona_id=?').run(owner);
      throw Error('rollback');
    }),
  ).toThrow();
  expect(snapshot.isCurrent()).toBe(true);
  store.close();
  expect(() => snapshot.isCurrent()).toThrow();
});

it('omits links to a different persona and to nodes outside the eligible snapshot', () => {
  const { store, nodes } = fixture();
  nodes(1, 4);
  const id = (i: number) => 'mem_' + String(i).padStart(26, '0');
  withWrite(store, (tx) => {
    tx.prepare('UPDATE memory_nodes SET persona_id=? WHERE id=?').run(other, id(3));
    tx.prepare("UPDATE memory_nodes SET lifecycle='ERASED' WHERE id=?").run(id(4));
    const add = tx.prepare(`INSERT INTO memory_edges(id,persona_id,src_id,dst_id,relation,
  weight,gain,decay,confidence,state_version) VALUES(?,?,?,?,'Semantic',1,1,0,1,0)`);
    for (const i of [2, 3, 4]) add.run('edg_' + String(i).padStart(26, '0'), owner, id(1), id(i));
  });
  const snap = openAssociationSnapshot(store, owner);
  if (snap.status !== 'ready') throw Error('unexpected snapshot');
  expect(snap.nodes.map((n) => n.nodeId).sort()).toEqual([id(1), id(2)]);
  expect(snap.edges.map((e) => e.dstId)).toEqual([id(2)]);
  expect(JSON.stringify(snap)).not.toContain(id(3));
  expect(JSON.stringify(snap)).not.toContain(id(4));
});

it('detects an edge replaced under the same id and version, without a cardinality change', () => {
  const { store, nodes } = fixture();
  nodes(1, 2);
  const insert = `INSERT INTO memory_edges(id,persona_id,src_id,dst_id,relation,
  weight,gain,decay,confidence,state_version) VALUES(?,?,?,?,'Semantic',?,1,0,1,0)`;
  function setEdge(weight: number) {
    withWrite(store, (tx) => {
      tx.prepare('DELETE FROM memory_edges WHERE persona_id=?').run(owner);
      tx.prepare(insert).run(
        'edg_00000000000000000000000001',
        owner,
        'mem_00000000000000000000000001',
        'mem_00000000000000000000000002',
        weight,
      );
    });
  }
  setEdge(1);
  const snap = openAssociationSnapshot(store, owner);
  if (snap.status !== 'ready') throw Error('unexpected snapshot');
  setEdge(1 - Number.EPSILON);
  expect(snap.isCurrent()).toBe(false);
});
