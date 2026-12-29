/**
 * SH-013 E7.R1-C.7. No in-process restarts, fixture-written ledger states or
 * timing guesses. Each process hits a real persistence boundary or completes
 * its first startup poll before the parent kills it and waits for close.
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { MemoryNodeId, PersonaId } from '@soul-harness/contracts';
import {
  AFTERCARE_DEFAULT_LEASE_MS,
  DEFAULT_KEY_CLAIM_LEASE_MS,
  createRepositories,
  openStore,
} from '@soul-harness/persistence';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { terminateChild, watchChild } from './helpers/child-watch.js';
import { buildDaemonApp, makeTempDir, removeTempDir, spawnDaemon } from './helpers/harness.js';

const entry = join(import.meta.dirname, 'fixtures', 'r1c7-crash.mjs');
const personaId = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC' as PersonaId;
const nodeId = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AB1' as MemoryNodeId;
const T = 1_800_000_000_000;
type Phase = 'committed' | 'invalidated' | 'checkpointed' | 'during-recovery' | 'restart';
const dirs = new Set<string>();

beforeAll(() => buildDaemonApp(), 60_000);
afterEach(() => {
  for (const dir of dirs) removeTempDir(dir);
  dirs.clear();
});

function fixture() {
  const parent = makeTempDir('sh-r1c7-');
  const dir = join(parent, 'sh-r1c7-data');
  mkdirSync(dir, { mode: 0o700 });
  const file = join(dir, 'soul.db');
  dirs.add(parent);

  async function crash(phase: Phase, now = T) {
    const processRun = spawnDaemon({
      entry,
      env: {
        SOUL_DATA_DIR: dir,
        SOUL_TEST_C7_PHASE: phase,
        SOUL_TEST_C7_NOW: String(now),
      },
    });
    const { child, records, stderr } = processRun;
    const watch = watchChild(child, { timeoutMs: 45_000 });
    let stdout = '';
    child.stdout?.on('data', (chunk: string) => {
      stdout += chunk;
    });
    // Do not delete the database if a child never reports close.
    dirs.delete(parent);
    try {
      const marker = await processRun.waitFor(
        (row) =>
          phase === 'restart'
            ? row['event'] === 'memory_maintenance_run' && row['runs'] === 1
            : row['event'] === 'c7_barrier' && row['at'] === phase,
        30_000,
      );
      expect(marker['pid']).toBe(child.pid);
      if (phase === 'restart') {
        const response = await fetch('http://127.0.0.1:18700/v1/health/ready', {
          headers: { connection: 'close' },
          signal: AbortSignal.timeout(5000),
        });
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ status: 'ready' });
      }
      expect(child.exitCode).toBeNull();
      expect(child.signalCode).toBeNull();
    } finally {
      await terminateChild({ child, watch });
      dirs.add(parent);
    }
    expect(child.signalCode).toBe('SIGKILL');
    const canary = 'C7-forgotten-canary';
    for (const value of [canary, 'subjective:c7-pointer-0001']) {
      expect(stdout).not.toContain(value);
      expect(stderr.join('')).not.toContain(value);
    }
    // Check the crashed files before opening the store can checkpoint the WAL.
    expect(existsSync(file)).toBe(true);
    for (const path of [file, file + '-wal']) {
      if (existsSync(path)) expect(readFileSync(path).includes(Buffer.from(canary))).toBe(false);
    }
    // Inspect the external authority independently. Only the crash *before*
    // recovery has a live key, even if the application claim is still leased.
    const vault = new DatabaseSync(join(dir + '.memory-keys', 'envelopes.sqlite'), {
      readOnly: true,
    });
    try {
      expect(vault.prepare('SELECT wrapped IS NULL AS retired FROM envelopes').all()).toEqual([
        { retired: phase === 'committed' ? 0 : 1 },
      ]);
    } finally {
      vault.close();
    }
    return records;
  }

  function inspect() {
    const store = openStore({ file });
    try {
      const repos = createRepositories(store);
      // Every reboot must preserve the original commit, including its timestamp.
      expect(repos.personas.getById(personaId)).toMatchObject({ epoch: 2, version: 1 });
      expect(repos.memoryNodes.getById(personaId, nodeId)).toBeNull();
      expect(repos.erasureTombstones.listPageByPersona({ personaId })).toEqual([
        { personaId, nodeId, eraseEpoch: 2, erasedAt: T, reasonCode: null },
      ]);
      const keys = repos.memoryKeyLedger.listByPersona(personaId);
      expect(keys).toHaveLength(1);
      expect(keys[0]).toMatchObject({ ownerId: nodeId, keyPointer: 'subjective:c7-pointer-0001' });
      const task = repos.memoryForgetAftercare.get(personaId, 2);
      expect(repos.memoryForgetAftercare.listAll()).toEqual(task ? [task] : []);
      return { key: keys[0]!, task };
    } finally {
      store.close();
    }
  }
  return { file, crash, inspect };
}

describe('C.7 real process crash recovery', { timeout: 120_000 }, () => {
  it('C-14/18: resumes a committed forget, survives a second crash during startup and persists WAL backoff', async () => {
    const f = fixture();
    await f.crash('committed');
    const committed = f.inspect();
    expect(committed.key.state).toBe('pending_destroy');
    expect(committed.task).toMatchObject({
      stepsPending: 'checkpoint',
      attempts: 0,
      claimGeneration: 0,
    });

    await f.crash('during-recovery');
    const interrupted = f.inspect();
    expect(interrupted.key).toMatchObject({ state: 'destroyed', claimGeneration: 1 });
    expect(interrupted.task).toEqual(committed.task);

    // Block the real startup TRUNCATE, independent of SQLite auto-checkpoint.
    const reader = new DatabaseSync(f.file);
    try {
      reader.exec('BEGIN');
      reader.prepare('SELECT COUNT(*) FROM personas').get();
      const records = await f.crash('restart');
      expect(records).toContainEqual(
        expect.objectContaining({
          event: 'memory_aftercare_steps',
          checkpointStatus: 'failed',
          checkpointErrorCode: 'wal_checkpoint_busy',
        }),
      );
    } finally {
      reader.close();
    }
    const blocked = f.inspect();
    expect(blocked.task).toMatchObject({
      stepsPending: 'checkpoint',
      claimedBy: null,
      attempts: 1,
      claimGeneration: 1,
      lastErrorCode: 'wal_checkpoint_busy',
    });
    const due = blocked.task?.nextAttemptAt;
    if (due == null || due <= T) throw new Error('missing durable backoff');
    await f.crash('restart', due - 1);
    expect(f.inspect()).toEqual(blocked);
    const completed = await f.crash('restart', due);
    expect(completed).toContainEqual(
      expect.objectContaining({
        event: 'memory_aftercare_steps',
        checkpointStatus: 'ok',
        claimGeneration: 2,
      }),
    );
    expect(f.inspect()).toEqual({ key: interrupted.key, task: null });
  });

  it('C-10: resumes after provider invalidation and before ledger settlement only after lease expiry', async () => {
    const f = fixture();
    await f.crash('invalidated');
    const claimed = f.inspect();
    expect(claimed.key).toMatchObject({ state: 'destroying', claimedAt: T, claimGeneration: 1 });
    expect(claimed.task?.stepsPending).toBe('checkpoint');
    const expiry = T + DEFAULT_KEY_CLAIM_LEASE_MS;
    await f.crash('restart', expiry);
    // The live key claim cannot block the independent checkpoint.
    expect(f.inspect()).toEqual({ key: claimed.key, task: null });
    const records = await f.crash('restart', expiry + 1);
    expect(records).toContainEqual(
      expect.objectContaining({
        event: 'memory_key_destroyed',
        claimGeneration: 2,
      }),
    );
    expect(f.inspect().key).toMatchObject({
      state: 'destroyed',
      claimGeneration: 2,
      claimedBy: null,
    });
  });

  it('C-11/18: repeats a successful TRUNCATE interrupted before completion without taking a live claim', async () => {
    const f = fixture();
    await f.crash('checkpointed');
    const claimed = f.inspect();
    expect(claimed.key.state).toBe('destroyed');
    expect(claimed.task).toMatchObject({
      stepsPending: 'checkpoint',
      attempts: 0,
      claimGeneration: 1,
      claimedAt: T,
    });
    const expiry = T + AFTERCARE_DEFAULT_LEASE_MS;
    await f.crash('restart', expiry);
    expect(f.inspect()).toEqual(claimed);
    const records = await f.crash('restart', expiry + 1);
    expect(records).toContainEqual(
      expect.objectContaining({
        event: 'memory_aftercare_steps',
        checkpointStatus: 'ok',
        claimGeneration: 2,
      }),
    );
    expect(f.inspect()).toEqual({ key: claimed.key, task: null });
  });
});
