/** Exercise the real read snapshot and the contested BEGIN IMMEDIATE boundary. */
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { ContentEpoch, MemoryNodeId, PersonaId, StateVersion } from '@soul-harness/contracts';

import { databaseOf } from '../src/db/store.js';
import {
  createRepositories,
  forgetPersonaRecordsInTx,
  MAX_CONSOLIDATION_NODES,
  migrate,
  openStore,
  withWrite,
  type ConsolidationCommit,
  type ConsolidationNode,
  type MemoryConsolidationRepository,
  type Store,
} from '../src/index.js';
import { buildPersistenceForCrashChild } from './helpers/crash-build.js';
import { dbPathIn, makeTempDir, removeTempDir } from './helpers/temp.js';

const A = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC' as PersonaId;
const B = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABD' as PersonaId;
const N1 = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AC1' as MemoryNodeId;
const N2 = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AC2' as MemoryNodeId;
const N3 = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AC3' as MemoryNodeId;

const stores: Store[] = [];
const dirs: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const dir of dirs.splice(0)) removeTempDir(dir);
});

function setup() {
  const dir = makeTempDir('sh-e7c-commit-');
  dirs.push(dir);
  const connect = () => {
    const store = openStore({ file: dbPathIn(dir) });
    stores.push(store);
    return store;
  };
  const store = connect();
  migrate(store);
  const repos = createRepositories(store);
  for (const id of [A, B]) {
    repos.personas.insert({
      id,
      state: 'RUNNING',
      displayName: 'test',
      createdAt: 1,
      updatedAt: 1,
    });
  }
  for (const [id, personaId] of [
    [N1, A],
    [N2, A],
    [N3, B],
  ] as const) {
    repos.memoryNodes.insert({
      id,
      personaId,
      kind: 'EventMemory',
      vividness: 0.3,
      accessibility: 0.8,
      stability: 0.7,
      salience: 0.5,
      subjectiveConfidence: 0.4,
      contentEpoch: 1 as ContentEpoch,
      stateVersion: 0 as StateVersion,
      lifecycle: 'ACTIVE',
      createdAt: 1,
      updatedAt: 1,
    });
  }
  return { store, repos, db: databaseOf(store), repo: repos.memoryConsolidation, connect };
}

function snapshot(repo: MemoryConsolidationRepository, id = A) {
  const read = repo.snapshot(id);
  if (read.status !== 'ready') throw new Error('test persona not available');
  return read;
}

function prepare(repo: MemoryConsolidationRepository, id = A): ConsolidationCommit {
  const { epoch, version, nodes } = snapshot(repo, id);
  return {
    personaId: id,
    expectedEpoch: epoch,
    expectedVersion: version,
    startMs: 100,
    endMs: 200,
    changes: nodes.map((node) => ({ ...node, accessibility: 0.4, stability: 0.9 })),
  };
}

describe('E7C numeric snapshot and serialized cycle commits', () => {
  it('admits only one of two overlapping observations, including after a fresh connection', () => {
    const { repo, connect, repos } = setup();
    const other = createRepositories(connect()).memoryConsolidation;
    const first = prepare(repo);
    const second = prepare(other);
    expect(snapshot(repo).nodes).toHaveLength(2);
    expect(Object.keys(first.changes[0]!).sort()).toEqual([
      'accessibility',
      'contentEpoch',
      'createdAt',
      'lifecycle',
      'nodeId',
      'stability',
      'stateVersion',
    ]);
    expect(other.commit(second)).toEqual({ status: 'committed', updated: 2, skipped: 0 });
    expect(repo.commit(first)).toEqual({ status: 'overlap' });
    const reopened = createRepositories(connect()).memoryConsolidation;
    expect(reopened.commit({ ...prepare(reopened), startMs: 199, endMs: 299 })).toEqual({
      status: 'overlap',
    });
    expect(repos.memoryNodes.getById(A, N1)).toMatchObject({
      stateVersion: 1,
      contentEpoch: 1,
      accessibility: 0.4,
      stability: 0.9,
      updatedAt: 200,
    });
    expect(snapshot(reopened, B).throughMs).toBeNull();
    expect(
      reopened.commit({ ...prepare(reopened), changes: [], startMs: 200, endMs: 300 }),
    ).toEqual({
      status: 'committed',
      updated: 0,
      skipped: 0,
    });
    expect(snapshot(other).throughMs).toBe(300);
  });

  it('never applies a stale, foreign, or reserved lifecycle patch', () => {
    const { repo, repos, connect, db } = setup();
    const foreign = prepare(repo, B).changes[0]!;
    const original = prepare(repo);
    const next = createRepositories(connect());
    next.memoryNodes.updateCas({
      personaId: A,
      id: N1,
      expectedStateVersion: 0 as StateVersion,
      changes: { stability: 0.12 },
      updatedAt: 99,
    });
    db.prepare("UPDATE memory_nodes SET lifecycle = 'ERASURE_PENDING' WHERE id = ?").run(N2);
    expect(repo.commit({ ...original, changes: [...original.changes, foreign] })).toEqual({
      status: 'committed',
      updated: 0,
      skipped: 3,
    });
    expect(repos.memoryNodes.getById(A, N1)).toMatchObject({ stability: 0.12, stateVersion: 1 });
    expect(repos.memoryNodes.getById(A, N2)).toMatchObject({
      lifecycle: 'ERASURE_PENDING',
      stateVersion: 0,
    });
    expect(repos.memoryNodes.getById(B, N3)).toMatchObject({ stability: 0.7, stateVersion: 0 });
    expect(snapshot(repo).nodes.map((n) => n.nodeId)).toEqual([N1]);
  });

  it('fences the content epoch independently of state version and rejects a newer timestamp', () => {
    const { repo, db, repos } = setup();
    const input = prepare(repo);
    db.prepare('UPDATE memory_nodes SET content_epoch = 2 WHERE id = ?').run(N1);
    db.prepare('UPDATE memory_nodes SET updated_at = 201 WHERE id = ?').run(N2);
    expect(repo.commit(input)).toEqual({ status: 'committed', updated: 0, skipped: 2 });
    expect(repos.memoryNodes.getById(A, N1)).toMatchObject({ contentEpoch: 2, stateVersion: 0 });
    expect(repos.memoryNodes.getById(A, N2)).toMatchObject({ stateVersion: 0, updatedAt: 201 });
  });

  it('rejects stale lifecycle work even after the persona runs again', () => {
    const { repo, repos } = setup();
    const input = prepare(repo);
    repos.personas.updateState({ id: A, state: 'STOPPED', updatedAt: 110 });
    expect(repo.snapshot(A)).toEqual({ status: 'not_running' });
    expect(repo.commit(input)).toEqual({ status: 'stale' });
    repos.personas.updateState({ id: A, state: 'RUNNING', updatedAt: 120 });
    expect(repo.commit(input)).toEqual({ status: 'stale' });
    expect(snapshot(repo).throughMs).toBeNull();
  });

  it('clears only the forgotten persona cursor, and rolls it back if erasure fails', () => {
    const { repo, store, db, connect } = setup();
    repo.commit(prepare(repo));
    repo.commit(prepare(repo, B));
    const later = { ...prepare(repo), startMs: 200, endMs: 300 };
    const clear = () =>
      withWrite(store, (tx) => forgetPersonaRecordsInTx(tx, { personaId: A, now: 251 }));
    db.exec(
      "CREATE TRIGGER stop_epoch BEFORE UPDATE OF epoch ON personas BEGIN SELECT RAISE(ABORT, 'stop'); END",
    );
    expect(clear).toThrow();
    expect(snapshot(repo).throughMs).toBe(200);
    expect(snapshot(repo).nodes).toHaveLength(2);
    db.exec('DROP TRIGGER stop_epoch');
    expect(clear()?.deletedNodes).toBe(2);
    const other = createRepositories(connect()).memoryConsolidation;
    expect(snapshot(other).throughMs).toBeNull();
    expect(snapshot(other, B).throughMs).toBe(200);
    expect(other.commit({ ...later, expectedVersion: snapshot(other).version })).toEqual({
      status: 'stale',
    });
    expect(snapshot(other).nodes).toEqual([]);
  });

  it.each(['abort', 'ignore', 'cursor'] as const)(
    'rolls back the entire window on %s',
    (failure) => {
      const { repo, db, connect } = setup();
      const before = snapshot(repo);
      const input = prepare(repo);
      const action = failure === 'ignore' ? 'IGNORE' : "ABORT, 'probe'";
      const target =
        failure === 'cursor'
          ? 'INSERT ON memory_consolidation_watermarks'
          : 'UPDATE ON memory_nodes WHEN (SELECT count(*) FROM memory_nodes WHERE state_version > 0) = 1';
      db.exec(`CREATE TRIGGER fail_cycle BEFORE ${target} BEGIN SELECT RAISE(${action}); END`);
      expect(() => repo.commit(input)).toThrow();
      expect(snapshot(createRepositories(connect()).memoryConsolidation)).toEqual(before);
      db.exec('DROP TRIGGER fail_cycle');
      expect(repo.commit(input)).toEqual({ status: 'committed', updated: 2, skipped: 0 });
    },
  );

  it('rejects duplicate IDs, unsafe arithmetic, invalid state and overflowing updates before writing', () => {
    const { repo } = setup();
    const input = prepare(repo);
    const first = input.changes[0]!;
    const change = (patch: Partial<ConsolidationNode>) => ({
      ...input,
      changes: [{ ...first, ...patch }],
    });
    for (const bad of [
      { ...input, startMs: input.endMs },
      { ...input, endMs: 2 ** 53 },
      { ...input, expectedEpoch: -1 },
      { ...input, changes: [first, first] },
      { ...input, changes: Array<ConsolidationNode>(MAX_CONSOLIDATION_NODES + 1).fill(first) },
      change({ stateVersion: Number.MAX_SAFE_INTEGER }),
      change({ stability: Infinity }),
      change({ accessibility: -0.01 }),
      change({ lifecycle: 'ERASED' as 'ACTIVE' }),
    ]) {
      expect(() => repo.commit(bad)).toThrowError(
        expect.objectContaining({ code: 'invalid_argument' }),
      );
    }
    expect(snapshot(repo).throughMs).toBeNull();
  });

  it('fails closed at the graph budget without issuing a partial snapshot', () => {
    const { repo, db } = setup();
    db.prepare(
      `WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM seq WHERE i < ?)
       INSERT INTO memory_nodes
         (id, persona_id, kind, vividness, accessibility, stability, salience,
          subjective_confidence, content_epoch, state_version, lifecycle, created_at, updated_at)
       SELECT printf('mem_%026d',i), ?, 'EventMemory', .2,.3,.4,.5,.6,1,0,'ACTIVE',1,1 FROM seq`,
    ).run(MAX_CONSOLIDATION_NODES - 2, A);
    expect(snapshot(repo).nodes).toHaveLength(MAX_CONSOLIDATION_NODES);
    db.prepare('UPDATE memory_nodes SET persona_id = ? WHERE id = ?').run(A, N3);
    expect(repo.snapshot(A)).toEqual({ status: 'over_limit' });
    expect(db.prepare('SELECT * FROM memory_consolidation_watermarks').all()).toEqual([]);
  });
});

describe('E7C process death around COMMIT', () => {
  let built: ReturnType<typeof buildPersistenceForCrashChild>;
  beforeAll(() => {
    built = buildPersistenceForCrashChild();
    return () => built.cleanup();
  }, 60_000);

  it.each(['in-transaction', 'committed'])(
    'reopens after SIGKILL at %s',
    async (phase) => {
      const { store, repo, connect } = setup();
      const before = snapshot(repo);
      const input = prepare(repo);
      const file = store.file;
      store.close();
      stores.splice(stores.indexOf(store), 1);

      const child = spawn(
        process.execPath,
        [join(import.meta.dirname, 'helpers', 'e7c-crash-child.mjs'), built.entry, file, A, phase],
        { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
      );
      const closed = new Promise<[number | null, NodeJS.Signals | null]>((resolve) => {
        child.once('close', (code, signal) => resolve([code, signal]));
      });
      let stderr = '';
      child.stderr.on('data', (data: Buffer) => {
        stderr += data.toString('utf8');
      });
      try {
        const marker = await new Promise<string>((resolve, reject) => {
          let out = '';
          const timer = setTimeout(() => reject(new Error('cycle barrier timeout')), 15_000);
          child.once('error', reject);
          child.once('close', () => {
            clearTimeout(timer);
            reject(new Error(`child exited before barrier: ${stderr}`));
          });
          child.stdout.on('data', (data: Buffer) => {
            out += data.toString('utf8');
            if (out.includes('\n')) {
              clearTimeout(timer);
              resolve(out.trim());
            }
          });
        });
        expect(marker).toBe(`${child.pid} ${phase}`);
      } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        await closed;
      }
      expect(await closed).toEqual([null, 'SIGKILL']);

      const fresh = createRepositories(connect()).memoryConsolidation;
      if (phase === 'in-transaction') {
        expect(snapshot(fresh)).toEqual(before);
        expect(fresh.commit(input)).toEqual({ status: 'committed', updated: 2, skipped: 0 });
      }
      expect(snapshot(fresh).throughMs).toBe(200);
      expect(snapshot(fresh).nodes.map((node) => [node.accessibility, node.stateVersion])).toEqual([
        [0.4, 1],
        [0.4, 1],
      ]);
      expect(fresh.commit(prepare(fresh))).toEqual({ status: 'overlap' });
    },
    25_000,
  );
});
