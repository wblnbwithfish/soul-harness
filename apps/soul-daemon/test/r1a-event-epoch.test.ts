/**
 * SH-013 E7.R1-A — real SoulDaemon HTTP E2E (A-17).
 *
 * Covers: accepted epoch persisted at HTTP acceptance; real forget via
 * POST /v1/memory/forget; stale proposals (409 memory_proposal_stale) after
 * forget; fresh admissions use the new epoch; concurrent admission/forget
 * (write-lock ordering on a second connection) surfaces 409 conflict with the
 * fixed error envelope and structured internal log without body leakage.
 */

import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';

import type { AdapterId, EventId, PersonaId } from '@soul-harness/contracts';
import { createEmptyKeyProvider, type KeyProvider } from '@soul-harness/factual-record';
import { afterEach, describe, expect, it } from 'vitest';

import { API_TOKEN_FILE_NAME } from '../src/api/token.js';
import { loadConfig } from '../src/config.js';
import { SoulDaemon } from '../src/daemon.js';
import { createRecordingLogger, removeTempDir, TEST_POLICY_ENV } from './helpers/harness.js';

const BASE = 'http://127.0.0.1:18700';
const SOURCE = 'cli.chat';
const CANARY = 'R1A-DAEMON-CANARY-7c2e9a10';

const dirs: string[] = [];
const daemons: SoulDaemon[] = [];

afterEach(async () => {
  for (const daemon of daemons.splice(0)) {
    try {
      await daemon.stop('r1a-test-cleanup');
    } catch {
      /* already stopped */
    }
  }
  while (dirs.length > 0) removeTempDir(dirs.pop() as string);
});

interface HttpResponse {
  readonly status: number;
  readonly body: unknown;
  readonly text: string;
}

async function call(
  method: string,
  path: string,
  options: {
    readonly body?: unknown;
    readonly token?: string | null;
    readonly capability?: string;
  } = {},
): Promise<HttpResponse> {
  const headers: Record<string, string> = {
    origin: BASE,
    'content-type': 'application/json',
    connection: 'close',
  };
  if (options.capability !== undefined) {
    headers['authorization'] = `Bearer ${options.capability}`;
  } else if (options.token !== undefined && options.token !== null) {
    headers['authorization'] = `Bearer ${options.token}`;
  }
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  const text = await response.text();
  return { status: response.status, body: text.length === 0 ? null : JSON.parse(text), text };
}

function stimulusBody(personaId: PersonaId, ref: string): Record<string, unknown> {
  return {
    schema: 'soul.stimulus.input.v1',
    personaId,
    adapterId: 'cli' as AdapterId,
    source: SOURCE,
    adapterEventRef: ref,
    requestNonce: 'NQ7xK2mR9tVb4Wc8',
    payload: { kind: 'text.plain', version: 1, text: CANARY },
  };
}

function proposalBody(
  personaId: PersonaId,
  eventId: EventId,
  version: number,
  epoch: number,
): Record<string, unknown> {
  return {
    personaId,
    sourceEventId: eventId,
    baseVersion: version,
    baseEpoch: epoch,
    nodes: [{ tempId: 'n1', kind: 'Experience', text: CANARY }],
    edges: [],
  };
}

function readAll(
  dbFile: string,
  sql: string,
  ...params: Array<string | number>
): Array<Record<string, unknown>> {
  const db = new DatabaseSync(dbFile);
  try {
    return db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
  } finally {
    db.close();
  }
}

function personaState(dbFile: string, personaId: PersonaId): { version: number; epoch: number } {
  const row = readAll(dbFile, 'SELECT version, epoch FROM personas WHERE id = ?', personaId)[0]!;
  return { version: Number(row['version']), epoch: Number(row['epoch']) };
}

function eventEpoch(dbFile: string, eventId: EventId): number | null {
  const row = readAll(dbFile, 'SELECT accepted_epoch FROM events WHERE id = ?', eventId)[0];
  if (row === undefined || row['accepted_epoch'] === null) return null;
  return Number(row['accepted_epoch']);
}

function scanDirForCanary(dir: string, canary: string): string[] {
  const needle = Buffer.from(canary, 'utf8');
  const hits: string[] = [];
  for (const name of readdirSync(dir)) {
    let content: Buffer;
    try {
      content = readFileSync(join(dir, name));
    } catch {
      continue;
    }
    if (content.includes(needle)) hits.push(name);
  }
  return hits;
}

interface LockedForgetTransaction {
  readonly worker: Worker;
  readonly locked: Promise<void>;
  readonly committed: Promise<void>;
}

/**
 * Holds a real write lock while running the same single forget transaction as
 * `forgetPersonaRecordsInTx` on an independent SQLite connection:
 * delete edges/fragments/nodes/activation_states, write tombstones for the
 * removed node ids, retire deleted content keys in the ledger, enqueue the
 * checkpoint aftercare task, and CAS-bump persona epoch/version. The fork is
 * still open (uncommitted) while the HTTP admission reads the old snapshot,
 * then commits while the admission's commit transaction waits for the write lock.
 */
function holdWriteLockAndRunForget(
  dbFile: string,
  personaId: PersonaId,
  holdMs: number,
  now: number,
): LockedForgetTransaction {
  const script = `
    const { DatabaseSync } = require('node:sqlite');
    const { parentPort, workerData } = require('node:worker_threads');
    const db = new DatabaseSync(workerData.file);
    db.exec('PRAGMA busy_timeout = 5000');
    db.exec('BEGIN IMMEDIATE');
    const p = db.prepare('SELECT epoch, version FROM personas WHERE id = ?').get(workerData.personaId);
    if (!p) throw new Error('persona missing in forget worker');
    const previousEpoch = Number(p.epoch);
    const previousVersion = Number(p.version);
    const nextEpoch = previousEpoch + 1;
    const nodeRows = db
      .prepare('SELECT id, key_id FROM memory_nodes WHERE persona_id = ? ORDER BY id ASC')
      .all(workerData.personaId);
    const fragmentKeyRows = db
      .prepare('SELECT id, key_id FROM memory_fragments WHERE persona_id = ? AND key_id IS NOT NULL ORDER BY id ASC')
      .all(workerData.personaId);
    db.prepare('DELETE FROM memory_edges WHERE persona_id = ?').run(workerData.personaId);
    db.prepare('DELETE FROM memory_fragments WHERE persona_id = ?').run(workerData.personaId);
    db.prepare('DELETE FROM memory_nodes WHERE persona_id = ?').run(workerData.personaId);
    db.prepare('DELETE FROM activation_states WHERE persona_id = ?').run(workerData.personaId);
    const insertTombstone = db.prepare(
      \`INSERT INTO erasure_tombstones (persona_id, node_id, erase_epoch, erased_at, reason_code)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (persona_id, node_id) DO NOTHING\`,
    );
    for (const node of nodeRows) {
      insertTombstone.run(workerData.personaId, node.id, nextEpoch, workerData.now, 'user_request');
    }
    const retire = db.prepare(
      "UPDATE memory_key_ledger SET state = 'pending_destroy', destruction_origin = 'content', reservation_owner = NULL, reservation_expires_at = NULL, claimed_by = NULL, claimed_at = NULL, updated_at = ? WHERE persona_id = ? AND domain = 'subjective' AND key_pointer = ? AND state = 'active' AND owner_kind = ? AND owner_id = ?",
    );
    for (const node of nodeRows) {
      if (node.key_id === null || node.key_id === undefined) continue;
      if (Number(retire.run(workerData.now, workerData.personaId, node.key_id, 'node_payload', node.id).changes) !== 1) {
        throw new Error('node ledger retirement rejected in forget worker');
      }
    }
    for (const fragment of fragmentKeyRows) {
      if (Number(retire.run(workerData.now, workerData.personaId, fragment.key_id, 'fragment', fragment.id).changes) !== 1) {
        throw new Error('fragment ledger retirement rejected in forget worker');
      }
    }
    const leftover = db
      .prepare("SELECT key_pointer FROM memory_key_ledger WHERE persona_id = ? AND domain = 'subjective' AND state = 'active' LIMIT 1")
      .get(workerData.personaId);
    if (leftover) throw new Error('active orphan ledger row in forget worker');
    db.prepare(
      "INSERT INTO memory_forget_aftercare (persona_id, erase_epoch, steps_pending, claimed_by, claimed_at, claim_generation, attempts, next_attempt_at, last_error_code, last_failed_at, created_at, updated_at) VALUES (?, ?, 'checkpoint', NULL, NULL, 0, 0, NULL, NULL, NULL, ?, ?)",
    ).run(workerData.personaId, nextEpoch, workerData.now, workerData.now);
    const updated = Number(
      db
        .prepare(
          \`UPDATE personas SET epoch = ?, version = version + 1, updated_at = ?
            WHERE id = ? AND epoch = ? AND version = ?\`,
        )
        .run(nextEpoch, workerData.now, workerData.personaId, previousEpoch, previousVersion)
        .changes,
    );
    if (updated !== 1) throw new Error('persona epoch update conflicted in forget worker');
    parentPort.postMessage('locked');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, workerData.holdMs);
    db.exec('COMMIT');
    db.close();
    parentPort.postMessage('committed');
  `;
  const worker = new Worker(script, {
    eval: true,
    workerData: { file: dbFile, personaId, holdMs, now },
  });
  let markLocked: () => void = () => {};
  let markCommitted: () => void = () => {};
  const locked = new Promise<void>((resolve) => {
    markLocked = resolve;
  });
  const committed = new Promise<void>((resolve) => {
    markCommitted = resolve;
  });
  worker.on('message', (message: unknown) => {
    if (message === 'locked') markLocked();
    if (message === 'committed') markCommitted();
  });
  return { worker, locked, committed };
}

async function startDaemon(): Promise<{
  readonly dir: string;
  readonly databaseFile: string;
  readonly token: string;
  readonly records: ReturnType<typeof createRecordingLogger>['records'];
  readonly daemon: SoulDaemon;
}> {
  const dir = mkdtempSync(join(tmpdir(), 'sh-r1a-daemon-'));
  dirs.push(dir);
  const databaseFile = join(dir, 'soul.db');
  const keyProvider: KeyProvider = createEmptyKeyProvider();
  const config = loadConfig(
    {
      SOUL_DATA_DIR: dir,
      ...TEST_POLICY_ENV,
      SOUL_INGRESS_BUFFER_TTL_MS: '60000',
    },
    process.cwd(),
  );
  const { logger, records } = createRecordingLogger();
  const daemon = new SoulDaemon({ config, logger, keyProvider });
  daemons.push(daemon);
  const report = await daemon.start();
  expect(report.phase).toBe('RUNNING');
  const token = readFileSync(join(dir, API_TOKEN_FILE_NAME), 'utf8').replace(/\r?\n$/u, '');
  return { dir, databaseFile, token, records, daemon };
}

async function createPersonaAndCapability(
  token: string,
): Promise<{ readonly personaId: PersonaId; readonly capability: string }> {
  const created = await call('POST', '/v1/personas', {
    token,
    body: { displayName: 'R1A E2E' },
  });
  expect(created.status).toBe(201);
  const personaId = (created.body as { persona: { id: PersonaId } }).persona.id;
  expect((await call('POST', `/v1/personas/${personaId}/start`, { token, body: {} })).status).toBe(
    200,
  );
  const issued = await call('POST', '/v1/adapters', {
    token,
    body: {
      adapterId: 'cli',
      sources: [SOURCE],
      personaIds: [personaId],
      scopes: ['memory:propose'],
      actor: 'operator',
      reason: 'r1a e2e',
    },
  });
  expect(issued.status).toBe(201);
  return { personaId, capability: (issued.body as { capability: string }).capability };
}

describe('R1-A real Daemon HTTP E2E (A-17)', () => {
  it('binds accepted epochs through HTTP acceptance, forget, stale proposals and fresh admissions', async () => {
    const { databaseFile, token, records } = await startDaemon();
    const { personaId, capability } = await createPersonaAndCapability(token);

    const accepted = await call('POST', '/v1/stimuli', {
      capability,
      body: stimulusBody(personaId, 'r1a-1'),
    });
    expect(accepted.status).toBe(202);
    const eventId = (accepted.body as { eventId: EventId }).eventId;
    expect(eventEpoch(databaseFile, eventId)).toBe(1);
    const beforeForget = personaState(databaseFile, personaId);

    const forgotten = await call('POST', '/v1/memory/forget', {
      token,
      body: { personaId, reasonCode: 'user_request' },
    });
    expect(forgotten.status).toBe(200);
    expect((forgotten.body as { epoch: number }).epoch).toBe(2);
    expect(eventEpoch(databaseFile, eventId)).toBe(1);
    const afterForget = personaState(databaseFile, personaId);
    expect(afterForget).toMatchObject({
      epoch: beforeForget.epoch + 1,
      version: beforeForget.version + 1,
    });

    // Old event cannot encode even with the new outer base: 409 stale, no rows.
    const stale = await call('POST', '/v1/memory/propose', {
      capability,
      body: proposalBody(personaId, eventId, afterForget.version, afterForget.epoch),
    });
    expect(stale.status).toBe(409);
    expect(stale.body).toStrictEqual({
      error: { code: 'memory_proposal_stale', message: 'memory proposal is stale' },
    });
    expect(
      readAll(databaseFile, 'SELECT id FROM memory_nodes WHERE persona_id = ?', personaId),
    ).toHaveLength(0);

    // A fresh admission after forget uses epoch 2 and encodes normally.
    const fresh = await call('POST', '/v1/stimuli', {
      capability,
      body: stimulusBody(personaId, 'r1a-2'),
    });
    expect(fresh.status).toBe(202);
    const event2 = (fresh.body as { eventId: EventId }).eventId;
    expect(eventEpoch(databaseFile, event2)).toBe(2);

    const committed = await call('POST', '/v1/memory/propose', {
      capability,
      body: proposalBody(personaId, event2, afterForget.version, afterForget.epoch),
    });
    expect(committed.status).toBe(200);
    expect((committed.body as { status: string }).status).toBe('committed');
    expect(
      readAll(databaseFile, 'SELECT id FROM memory_nodes WHERE persona_id = ?', personaId),
    ).toHaveLength(1);

    // Forget again: replay of the already-encoded event cannot resurrect it.
    const forgottenAgain = await call('POST', '/v1/memory/forget', {
      token,
      body: { personaId, reasonCode: 'user_request' },
    });
    expect(forgottenAgain.status).toBe(200);
    const afterSecondForget = personaState(databaseFile, personaId);
    expect(afterSecondForget).toMatchObject({
      epoch: afterForget.epoch + 1,
      version: afterForget.version + 1,
    });
    const replay = await call('POST', '/v1/memory/propose', {
      capability,
      body: proposalBody(personaId, event2, afterSecondForget.version, afterSecondForget.epoch),
    });
    expect(replay.status).toBe(409);
    expect(
      readAll(databaseFile, 'SELECT id FROM memory_nodes WHERE persona_id = ?', personaId),
    ).toHaveLength(0);
    expect(eventEpoch(databaseFile, event2)).toBe(2);

    // Body leakage checks: logs and disk never contain the stimulus canary.
    expect(JSON.stringify(records)).not.toContain(CANARY);
    expect(scanDirForCanary(join(databaseFile, '..'), CANARY)).toStrictEqual([]);
  });

  it('rejects an in-flight admission with 409 conflict when a real forget transaction commits first', async () => {
    const { dir, databaseFile, token, records } = await startDaemon();
    const { personaId, capability } = await createPersonaAndCapability(token);

    // Create real memory content first so the concurrent forget has rows to erase.
    const beforeMemory = personaState(databaseFile, personaId);
    const seeded = await call('POST', '/v1/stimuli', {
      capability,
      body: stimulusBody(personaId, 'r1a-before-forget'),
    });
    expect(seeded.status).toBe(202);
    const seededEvent = (seeded.body as { eventId: EventId }).eventId;
    const committedBefore = await call('POST', '/v1/memory/propose', {
      capability,
      body: proposalBody(personaId, seededEvent, beforeMemory.version, beforeMemory.epoch),
    });
    expect(committedBefore.status).toBe(200);
    expect(
      readAll(databaseFile, 'SELECT id FROM memory_nodes WHERE persona_id = ?', personaId),
    ).toHaveLength(1);

    const before = personaState(databaseFile, personaId);
    const forget = holdWriteLockAndRunForget(databaseFile, personaId, 1500, Date.now());
    await forget.locked;
    const response = await call('POST', '/v1/stimuli', {
      capability,
      body: stimulusBody(personaId, 'r1a-conflict'),
    });
    await forget.committed;
    await forget.worker.terminate();

    expect(response.status).toBe(409);
    expect(response.body).toStrictEqual({
      error: { code: 'conflict', message: 'state conflict' },
    });
    expect(response.text).not.toContain(CANARY);
    expect(personaState(databaseFile, personaId)).toMatchObject({
      epoch: before.epoch + 1,
      version: before.version + 1,
    });
    // The forget transaction really erased memory and wrote tombstones.
    expect(
      readAll(databaseFile, 'SELECT id FROM memory_nodes WHERE persona_id = ?', personaId),
    ).toHaveLength(0);
    expect(
      readAll(databaseFile, 'SELECT id FROM memory_fragments WHERE persona_id = ?', personaId),
    ).toHaveLength(0);
    expect(
      readAll(databaseFile, 'SELECT id FROM memory_edges WHERE persona_id = ?', personaId),
    ).toHaveLength(0);
    expect(
      readAll(
        databaseFile,
        'SELECT node_id, erase_epoch FROM erasure_tombstones WHERE persona_id = ?',
        personaId,
      ),
    ).toEqual([expect.objectContaining({ erase_epoch: before.epoch + 1 })]);
    // The previously accepted event keeps its original accepted epoch.
    expect(eventEpoch(databaseFile, seededEvent)).toBe(before.epoch);
    expect(
      readAll(
        databaseFile,
        'SELECT id FROM events WHERE persona_id = ? AND adapter_event_ref = ?',
        personaId,
        'r1a-conflict',
      ),
    ).toHaveLength(0);

    // Structured internal log carries persona id and both epoch values, no body.
    const conflictLog = records.find((entry) => entry['event'] === 'ingress.epoch_conflict');
    expect(conflictLog).toBeDefined();
    expect(conflictLog).toMatchObject({
      level: 'warn',
      event: 'ingress.epoch_conflict',
      personaId,
      admissionEpoch: before.epoch,
      commitEpoch: before.epoch + 1,
    });
    expect(JSON.stringify(conflictLog)).not.toContain(CANARY);
    expect(JSON.stringify(records)).not.toContain(CANARY);
    expect(scanDirForCanary(dir, CANARY)).toStrictEqual([]);
  });
});
