import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  ContentEpoch,
  MemoryFragmentId,
  MemoryNodeId,
  PersonaId,
  StateVersion,
} from '@soul-harness/contracts';

import { databaseOf } from '../src/db/store.js';
import { PersistenceError } from '../src/errors.js';
import {
  createMemoryKeyLedgerRepository,
  createRepositories,
  migrate,
  openStore,
  withWrite,
  type InsertMemoryNodeInput,
  type MemoryKeyLedgerOptions,
} from '../src/index.js';
import { dbPathIn, makeTempDir, removeTempDir } from './helpers/temp.js';

const PERSONA_A = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC' as PersonaId;
const PERSONA_B = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABD' as PersonaId;
const NODE_A = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AB1' as MemoryNodeId;
const NODE_B = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AB2' as MemoryNodeId;
const FRAG_A = 'frg_01JQ8Z3K5M7P9R2T4V6X8Z0AB1' as MemoryFragmentId;
const KEY_1 = 'subjective:key-00000001';
const KEY_2 = 'subjective:key-00000002';
const KEY_3 = 'subjective:key-00000003';
const KEY_4 = 'subjective:key-00000004';
const KEY_5 = 'subjective:key-00000005';
const KEY_6 = 'subjective:key-00000006';
const T = 1_800_000_000_000;

interface ClockState {
  value: number;
  calls: number;
}

function makeFixture() {
  const dir = makeTempDir('sh-key-ledger-');
  const file = dbPathIn(dir);
  const store = openStore({ file });
  migrate(store);
  const clock: ClockState = { value: T, calls: 0 };
  const trace: string[] = [];
  const ledgerOptions: MemoryKeyLedgerOptions = {
    now: () => {
      clock.calls += 1;
      return clock.value;
    },
    trace: (event, info) => {
      trace.push(info?.now === undefined ? event : `${event}:${String(info.now)}`);
    },
  };
  const repos = createRepositories(store, {}, ledgerOptions);
  for (const id of [PERSONA_A, PERSONA_B]) {
    repos.personas.insert({
      id,
      displayName: id,
      state: 'RUNNING',
      createdAt: 10,
      updatedAt: 10,
    });
  }
  const ledger = createMemoryKeyLedgerRepository(store, ledgerOptions);
  return { dir, file, store, repos, ledger, clock, trace };
}

let fixtures: Array<ReturnType<typeof makeFixture>> = [];

function fixture() {
  const fx = makeFixture();
  fixtures.push(fx);
  return fx;
}

afterEach(() => {
  for (const fx of fixtures) {
    try {
      fx.store.close();
    } catch {
      // already closed
    }
    removeTempDir(fx.dir);
  }
  fixtures = [];
});

function errorCode(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    return error instanceof PersistenceError ? error.code : `unexpected:${String(error)}`;
  }
  return undefined;
}

function nodeInput(overrides: Partial<InsertMemoryNodeInput> = {}): InsertMemoryNodeInput {
  return {
    id: NODE_A,
    personaId: PERSONA_A,
    sourceEventId: null,
    kind: 'EventMemory',
    payloadEnc: new Uint8Array([1, 2, 3]),
    keyId: null,
    vividness: 0.5,
    accessibility: 0.4,
    stability: 0.6,
    salience: 0.7,
    subjectiveConfidence: 0.8,
    sourceImpression: 'direct',
    sourceGroup: 'group-1',
    causalRootId: null,
    emotionJson: null,
    subjectiveTime: 'today',
    contentEpoch: 1 as ContentEpoch,
    stateVersion: 0 as StateVersion,
    lifecycle: 'ACTIVE',
    createdAt: T,
    updatedAt: T,
    ...overrides,
  };
}

describe('SH-013 E7.R1-B1 — memory_key_ledger schema and state machine', () => {
  it('keeps metadata only and enforces DDL CHECK / unique index combinations', () => {
    const fx = fixture();
    const columns = databaseOf(fx.store)
      .prepare('SELECT name FROM pragma_table_info(?) ORDER BY cid')
      .all('memory_key_ledger')
      .map((row) => String((row as { name: unknown }).name));
    expect(columns).toEqual([
      'id',
      'persona_id',
      'domain',
      'key_pointer',
      'state',
      'destruction_origin',
      'owner_kind',
      'owner_id',
      'reservation_owner',
      'reservation_expires_at',
      'claimed_by',
      'claimed_at',
      'claim_generation',
      'attempt_count',
      'last_error_code',
      'created_at',
      'updated_at',
    ]);
    expect(columns.join(',')).not.toMatch(/payload|cipher|key_material|plaintext/u);

    const db = databaseOf(fx.store);
    const insert = (
      state: string,
      extra: Record<string, string | number | null>,
    ): string | undefined =>
      errorCode(() =>
        db
          .prepare(
            `INSERT INTO memory_key_ledger
               (id, persona_id, domain, key_pointer, state, destruction_origin,
                owner_kind, owner_id, reservation_owner, reservation_expires_at,
                claimed_by, claimed_at, claim_generation, attempt_count, last_error_code,
                created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            `raw_${Math.random().toString(16).slice(2)}`,
            PERSONA_A,
            'subjective',
            `subjective:key-raw-${Math.random().toString(16).slice(2)}`,
            state,
            extra['origin'] ?? null,
            extra['owner_kind'] ?? null,
            extra['owner_id'] ?? null,
            extra['reservation_owner'] ?? null,
            extra['expires'] ?? null,
            extra['claimed_by'] ?? null,
            extra['claimed_at'] ?? null,
            extra['generation'] ?? 0,
            extra['attempts'] ?? 0,
            null,
            T,
            T,
          ),
      );

    // Invalid owner pair.
    expect(
      insert('active', { owner_kind: 'node_payload', origin: null, expires: null }),
    ).not.toBeUndefined();
    // staged missing reservation owner.
    expect(insert('staged', {})).not.toBeUndefined();
    // active with claim fields.
    expect(
      insert('active', {
        owner_kind: 'node_payload',
        owner_id: 'n1',
        claimed_by: 'w1',
        claimed_at: T,
      }),
    ).not.toBeUndefined();
    // destroyed content missing owner provenance.
    expect(insert('destroyed', { origin: 'content' })).not.toBeUndefined();
    // destroyed orphan with owner fields.
    expect(
      insert('destroyed', {
        origin: 'orphan',
        reservation_owner: 'res',
        owner_kind: 'fragment',
        owner_id: 'f1',
      }),
    ).not.toBeUndefined();
    // destroying requires claim pair.
    expect(
      insert('destroying', {
        origin: 'content',
        owner_kind: 'node_payload',
        owner_id: 'n1',
      }),
    ).not.toBeUndefined();
    // negative generation rejected.
    expect(
      insert('staged', {
        reservation_owner: 'res',
        expires: T + 1000,
        generation: -1,
      }),
    ).not.toBeUndefined();
    // domain outside subjective rejected.
    expect(
      errorCode(() =>
        db
          .prepare(
            `INSERT INTO memory_key_ledger
               (id, persona_id, domain, key_pointer, state, reservation_owner, reservation_expires_at, created_at, updated_at)
             VALUES ('raw-domain', ?, 'factual', ?, 'staged', 'res', ?, ?, ?)`,
          )
          .run(PERSONA_A, 'factual:key-1', T + 1000, T, T),
      ),
    ).not.toBeUndefined();
  });

  it('enforces per-persona unique ledger ownership and content partial unique indexes', () => {
    const fx = fixture();
    fx.ledger.stage({ personaId: PERSONA_A, keyPointer: KEY_1, reservationOwner: 'r1' });
    expect(
      errorCode(() =>
        fx.ledger.stage({ personaId: PERSONA_A, keyPointer: KEY_1, reservationOwner: 'r2' }),
      ),
    ).toBe('key_pointer_occupied');
    // Cross-persona identical pointer is a legal isolated namespace (OD-17).
    expect(() =>
      fx.ledger.stage({ personaId: PERSONA_B, keyPointer: KEY_1, reservationOwner: 'rb' }),
    ).not.toThrow();

    fx.ledger.stage({ personaId: PERSONA_A, keyPointer: KEY_2, reservationOwner: 'r2' });
    fx.repos.memoryNodes.insert(nodeInput({ id: NODE_A, keyId: KEY_1, keyReservationOwner: 'r1' }));
    fx.repos.memoryNodes.insert(nodeInput({ id: NODE_B, keyId: KEY_2, keyReservationOwner: 'r2' }));
    expect(
      errorCode(() =>
        databaseOf(fx.store)
          .prepare('UPDATE memory_nodes SET key_id = ? WHERE persona_id = ? AND id = ?')
          .run(KEY_1, PERSONA_A, NODE_B),
      ),
    ).toContain('UNIQUE constraint failed: memory_nodes');

    fx.ledger.stage({ personaId: PERSONA_A, keyPointer: KEY_3, reservationOwner: 'r3' });
    fx.repos.memoryFragments.insert({
      id: FRAG_A,
      personaId: PERSONA_A,
      nodeId: NODE_A,
      ordinal: 0,
      contentEnc: new Uint8Array([4]),
      keyId: KEY_3,
      keyReservationOwner: 'r3',
    });
    expect(
      errorCode(() =>
        databaseOf(fx.store)
          .prepare('UPDATE memory_fragments SET key_id = ? WHERE persona_id = ? AND id = ?')
          .run(KEY_3, PERSONA_A, 'frg_missing'),
      ),
    ).toBeUndefined();
  });

  it('rejects unregistered key writes and requires a staged reservation owner', () => {
    const fx = fixture();
    expect(
      errorCode(() =>
        fx.repos.memoryNodes.insert(
          nodeInput({ id: NODE_A, keyId: KEY_1, keyReservationOwner: 'owner' }),
        ),
      ),
    ).toBe('key_reservation_not_found');
    expect(
      errorCode(() => fx.repos.memoryNodes.insert(nodeInput({ id: NODE_A, keyId: KEY_1 }))),
    ).toBe('key_reservation_required');
    fx.ledger.stage({ personaId: PERSONA_A, keyPointer: KEY_1, reservationOwner: 'owner' });
    expect(
      errorCode(() =>
        fx.repos.memoryNodes.insert(
          nodeInput({ id: NODE_A, keyId: KEY_1, keyReservationOwner: 'other' }),
        ),
      ),
    ).toBe('key_reservation_owner_mismatch');
    expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_A)).toBeNull();
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_1)?.state).toBe('staged');
  });

  it('runs all seven states with correct origins and never reallocates a pointer', () => {
    const fx = fixture();
    const expire = (): void => {
      fx.clock.value += 120_000;
    };

    // 1 staged / 2 active / 3 pending_destroy / 4 destroying / 5 destroyed(content)
    fx.ledger.stage({ personaId: PERSONA_A, keyPointer: KEY_1, reservationOwner: 'owner1' });
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_1)?.state).toBe('staged');
    fx.repos.memoryNodes.insert(
      nodeInput({ id: NODE_A, keyId: KEY_1, keyReservationOwner: 'owner1' }),
    );
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_1)).toMatchObject({
      state: 'active',
      ownerKind: 'node_payload',
      ownerId: NODE_A,
      destructionOrigin: null,
    });
    expect(fx.ledger.markPendingDestroy({ personaId: PERSONA_A, keyPointer: KEY_1 })).toBe(true);
    const pending = fx.ledger.getByPointer(PERSONA_A, KEY_1);
    expect(pending).toMatchObject({
      state: 'pending_destroy',
      destructionOrigin: 'content',
      ownerKind: 'node_payload',
      ownerId: NODE_A,
    });
    const claimed = fx.ledger.claimDestroy({ workerId: 'w1', leaseMs: 1000 });
    expect(claimed).toMatchObject({
      keyPointer: KEY_1,
      state: 'destroying',
      claimedBy: 'w1',
      claimGeneration: 1,
    });
    expect(
      fx.ledger.completeDestroying({
        personaId: PERSONA_A,
        keyPointer: KEY_1,
        claimGeneration: 1,
        workerId: 'w1',
      }),
    ).toBe(true);
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_1)).toMatchObject({
      state: 'destroyed',
      destructionOrigin: 'content',
      ownerKind: 'node_payload',
      ownerId: NODE_A,
      claimedBy: null,
      claimedAt: null,
      claimGeneration: 1,
    });

    // staged / abandoned / reclaiming / destroyed(orphan)
    fx.ledger.stage({ personaId: PERSONA_A, keyPointer: KEY_2, reservationOwner: 'owner2' });
    expect(
      fx.ledger.abandon({ personaId: PERSONA_A, keyPointer: KEY_2, reservationOwner: 'wrong' }),
    ).toBe(false);
    expect(
      fx.ledger.abandon({ personaId: PERSONA_A, keyPointer: KEY_2, reservationOwner: 'owner2' }),
    ).toBe(true);
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_2)?.state).toBe('abandoned');
    const orphan = fx.ledger.acquireOrphanReclaim({
      personaId: PERSONA_A,
      keyPointer: KEY_2,
      workerId: 'w2',
      leaseMs: 1000,
    });
    expect(orphan).toMatchObject({
      state: 'reclaiming',
      destructionOrigin: 'orphan',
      reservationOwner: 'owner2',
      ownerKind: null,
      ownerId: null,
      claimedBy: 'w2',
      claimGeneration: 1,
    });
    expect(
      fx.ledger.completeReclaiming({
        personaId: PERSONA_A,
        keyPointer: KEY_2,
        claimGeneration: 1,
        workerId: 'w2',
      }),
    ).toBe(true);
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_2)).toMatchObject({
      state: 'destroyed',
      destructionOrigin: 'orphan',
      reservationOwner: 'owner2',
      ownerKind: null,
      ownerId: null,
    });

    // Every state stays permanently occupied: re-staging any used pointer fails.
    for (const pointer of [KEY_1, KEY_2]) {
      expect(
        errorCode(() =>
          fx.ledger.stage({
            personaId: PERSONA_A,
            keyPointer: pointer,
            reservationOwner: 'new-owner',
          }),
        ),
      ).toBe('key_pointer_occupied');
    }

    // Additional states (staged, reclaiming, destroying) also block reallocation.
    fx.ledger.stage({ personaId: PERSONA_A, keyPointer: KEY_3, reservationOwner: 'owner3' });
    fx.ledger.stage({ personaId: PERSONA_A, keyPointer: KEY_4, reservationOwner: 'owner4' });
    fx.ledger.abandon({ personaId: PERSONA_A, keyPointer: KEY_4, reservationOwner: 'owner4' });
    expect(
      fx.ledger.acquireOrphanReclaim({
        personaId: PERSONA_A,
        keyPointer: KEY_4,
        workerId: 'w4',
      }),
    ).not.toBeNull();
    fx.ledger.stage({ personaId: PERSONA_A, keyPointer: KEY_5, reservationOwner: 'owner5' });
    fx.ledger.abandon({ personaId: PERSONA_A, keyPointer: KEY_5, reservationOwner: 'owner5' });
    fx.ledger.acquireOrphanReclaim({ personaId: PERSONA_A, keyPointer: KEY_5, workerId: 'w5' });
    fx.ledger.completeReclaiming({
      personaId: PERSONA_A,
      keyPointer: KEY_5,
      claimGeneration: 1,
      workerId: 'w5',
    });
    fx.ledger.markPendingDestroy({ personaId: PERSONA_A, keyPointer: KEY_5 });
    expect(fx.ledger.markPendingDestroy({ personaId: PERSONA_A, keyPointer: KEY_5 })).toBe(false);

    fx.ledger.stage({ personaId: PERSONA_A, keyPointer: KEY_6, reservationOwner: 'owner6' });
    fx.repos.memoryNodes.insert(
      nodeInput({ id: NODE_B, keyId: KEY_6, keyReservationOwner: 'owner6' }),
    );
    fx.ledger.markPendingDestroy({ personaId: PERSONA_A, keyPointer: KEY_6 });
    fx.ledger.claimDestroy({ workerId: 'w6' });

    for (const pointer of [KEY_3, KEY_4, KEY_6]) {
      expect(
        errorCode(() =>
          fx.ledger.stage({
            personaId: PERSONA_A,
            keyPointer: pointer,
            reservationOwner: 'reuse',
          }),
        ),
      ).toBe('key_pointer_occupied');
    }
    // Terminal rows reject every further transition.
    expect(
      fx.ledger.completeDestroying({
        personaId: PERSONA_A,
        keyPointer: KEY_1,
        claimGeneration: 1,
        workerId: 'w1',
      }),
    ).toBe(false);
    expect(
      fx.ledger.failDestroying({
        personaId: PERSONA_A,
        keyPointer: KEY_1,
        claimGeneration: 1,
        workerId: 'w1',
        errorCode: 'invalidate_failed',
      }),
    ).toBe(false);
    expect(
      fx.ledger.failReclaiming({
        personaId: PERSONA_A,
        keyPointer: KEY_2,
        claimGeneration: 1,
        workerId: 'w2',
        errorCode: 'invalidate_failed',
      }),
    ).toBe(false);
    evaluateNoDeleteEntry(fx.ledger);
    void expire;
  });

  it('fences stale workers on takeover and preserves failure recovery', () => {
    const fx = fixture();
    fx.ledger.stage({ personaId: PERSONA_A, keyPointer: KEY_1, reservationOwner: 'o1' });
    fx.repos.memoryNodes.insert(nodeInput({ id: NODE_A, keyId: KEY_1, keyReservationOwner: 'o1' }));
    fx.ledger.markPendingDestroy({ personaId: PERSONA_A, keyPointer: KEY_1 });

    const w1 = fx.ledger.claimDestroy({ workerId: 'w1', leaseMs: 1000 });
    expect(w1?.claimGeneration).toBe(1);
    expect(
      fx.ledger.failDestroying({
        personaId: PERSONA_A,
        keyPointer: KEY_1,
        claimGeneration: 1,
        workerId: 'w1',
        errorCode: 'invalidate_failed',
      }),
    ).toBe(true);
    let row = fx.ledger.getByPointer(PERSONA_A, KEY_1);
    expect(row).toMatchObject({
      state: 'pending_destroy',
      claimedBy: null,
      claimedAt: null,
      attemptCount: 1,
      lastErrorCode: 'invalidate_failed',
      claimGeneration: 1,
    });

    // Lease takeover while another worker holds destroying.
    const w2 = fx.ledger.claimDestroy({ workerId: 'w2', leaseMs: 1000 });
    expect(w2).toMatchObject({ state: 'destroying', claimGeneration: 2, claimedBy: 'w2' });
    fx.clock.value += 1001;
    const w3 = fx.ledger.claimDestroy({ workerId: 'w3', leaseMs: 1000 });
    expect(w3).toMatchObject({ state: 'destroying', claimGeneration: 3, claimedBy: 'w3' });
    // Old workers cannot write state or failure through any entry point.
    expect(
      fx.ledger.completeDestroying({
        personaId: PERSONA_A,
        keyPointer: KEY_1,
        claimGeneration: 2,
        workerId: 'w2',
      }),
    ).toBe(false);
    expect(
      fx.ledger.failDestroying({
        personaId: PERSONA_A,
        keyPointer: KEY_1,
        claimGeneration: 2,
        workerId: 'w2',
        errorCode: 'invalidate_failed',
      }),
    ).toBe(false);

    // Orphan reclaim takeover fencing.
    fx.ledger.stage({ personaId: PERSONA_A, keyPointer: KEY_2, reservationOwner: 'o2' });
    fx.clock.value += 120_000;
    expect(
      fx.ledger.acquireOrphanReclaim({
        personaId: PERSONA_A,
        keyPointer: KEY_2,
        workerId: 'o-w1',
        leaseMs: 1000,
      }),
    ).toMatchObject({ claimGeneration: 1 });
    fx.clock.value += 1001;
    expect(fx.ledger.claimReclaiming({ workerId: 'o-w2', leaseMs: 1000 })).toMatchObject({
      claimGeneration: 2,
      claimedBy: 'o-w2',
    });
    expect(
      fx.ledger.failReclaiming({
        personaId: PERSONA_A,
        keyPointer: KEY_2,
        claimGeneration: 1,
        workerId: 'o-w1',
        errorCode: 'invalidate_failed',
      }),
    ).toBe(false);
    expect(
      fx.ledger.completeReclaiming({
        personaId: PERSONA_A,
        keyPointer: KEY_2,
        claimGeneration: 1,
        workerId: 'o-w1',
      }),
    ).toBe(false);

    row = fx.ledger.getByPointer(PERSONA_A, KEY_2);
    expect(row?.state).toBe('reclaiming');
    expect(
      fx.ledger.completeReclaiming({
        personaId: PERSONA_A,
        keyPointer: KEY_2,
        claimGeneration: 2,
        workerId: 'o-w2',
      }),
    ).toBe(true);
  });

  it('keeps staged rows when content still references the pointer and cannot verify owner death', () => {
    const fx = fixture();
    fx.ledger.stage({ personaId: PERSONA_A, keyPointer: KEY_1, reservationOwner: 'o1' });
    fx.clock.value += 120_000;
    // Raw legacy-looking reference blocks conservative reclaim.
    fx.repos.memoryNodes.insert(nodeInput({ id: NODE_A }));
    databaseOf(fx.store)
      .prepare('UPDATE memory_nodes SET key_id = ? WHERE persona_id = ? AND id = ?')
      .run(KEY_1, PERSONA_A, NODE_A);
    expect(
      fx.ledger.acquireOrphanReclaim({ personaId: PERSONA_A, keyPointer: KEY_1, workerId: 'w' }),
    ).toBeNull();
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_1)?.state).toBe('staged');
  });
});

function evaluateNoDeleteEntry(ledger: ReturnType<typeof createMemoryKeyLedgerRepository>): void {
  expect('delete' in ledger).toBe(false);
  expect('remove' in ledger).toBe(false);
  expect('purge' in ledger).toBe(false);
}

describe('SH-013 E7.R1-B1 — R8 strict time sampling and linearization (T-R8)', () => {
  beforeEach(() => {
    // fixtures created per test
  });

  it('T-R8-1: waits for BEGIN IMMEDIATE, then samples after lock acquisition so lock-wait expiry rejects', async () => {
    const fx = fixture();
    const clockFile = join(fx.dir, 'clock.txt');
    const marker = join(fx.dir, 'locked.txt');
    writeFileSync(clockFile, String(T), 'utf8');
    let currentNow = T;
    const observedTrace: string[] = [];
    const ledger = createMemoryKeyLedgerRepository(fx.store, {
      now: () => {
        currentNow = Number(readFileSync(clockFile, 'utf8'));
        return currentNow;
      },
      trace: (event) => observedTrace.push(event),
    });
    const repos = createRepositories(
      fx.store,
      {},
      {
        now: () => Number(readFileSync(clockFile, 'utf8')),
        trace: (event) => observedTrace.push(event),
      },
    );
    ledger.stage({ personaId: PERSONA_A, keyPointer: KEY_1, reservationOwner: 'owner' });

    const childScript = `
      const { DatabaseSync } = require('node:sqlite');
      const fs = require('node:fs');
      const db = new DatabaseSync(${JSON.stringify(fx.file)});
      db.exec('PRAGMA busy_timeout = 2000');
      db.exec('BEGIN IMMEDIATE');
      fs.writeFileSync(${JSON.stringify(marker)}, 'locked');
      const end = Date.now() + 500;
      while (Date.now() < end) {}
      fs.writeFileSync(${JSON.stringify(clockFile)}, '${String(T + 60_001)}');
      db.exec('COMMIT');
      db.close();
    `;
    const child = spawn(process.execPath, ['-e', childScript], { stdio: 'ignore' });
    const exited = new Promise<number | null>((resolve) => child.on('exit', resolve));

    // Wait until the competing connection holds BEGIN IMMEDIATE.
    const waitStart = Date.now();
    while (!existsSync(marker)) {
      if (Date.now() - waitStart > 5000) throw new Error('child did not acquire lock');
    }

    let code: string | undefined;
    try {
      repos.memoryNodes.insert(
        nodeInput({ id: NODE_A, keyId: KEY_1, keyReservationOwner: 'owner' }),
      );
    } catch (error) {
      code = error instanceof PersistenceError ? error.code : undefined;
    }
    expect(code).toBe('key_reservation_expired');
    expect(observedTrace).toEqual(['read', 'non_time_checked', 'sampled']);
    await exited;
    expect(Number(readFileSync(clockFile, 'utf8'))).toBe(T + 60_001);
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_1)?.state).toBe('staged');
  }, 20_000);

  for (const advanceOn of ['read', 'non_time_checked'] as const) {
    it(`T-R8-2: advancing time during ${advanceOn} is observed only by the post-check sample`, () => {
      const fx = fixture();
      const trace: string[] = [];
      let currentNow = T;
      const ledger = createMemoryKeyLedgerRepository(fx.store, {
        now: () => currentNow,
        trace: (event) => {
          trace.push(event);
          if (event === advanceOn) {
            currentNow = T + 60_001;
          }
        },
      });
      ledger.stage({ personaId: PERSONA_A, keyPointer: KEY_1, reservationOwner: 'owner' });
      const repos = createRepositories(
        fx.store,
        {},
        {
          now: () => currentNow,
          trace: (event) => {
            trace.push(event);
            if (event === advanceOn) {
              currentNow = T + 60_001;
            }
          },
        },
      );
      expect(
        errorCode(() =>
          repos.memoryNodes.insert(
            nodeInput({ id: NODE_A, keyId: KEY_1, keyReservationOwner: 'owner' }),
          ),
        ),
      ).toBe('key_reservation_expired');
      expect(trace).toEqual(['read', 'non_time_checked', 'sampled']);
      expect(trace).not.toContain('cas');
      expect(ledger.getByPointer(PERSONA_A, KEY_1)?.state).toBe('staged');
    });
  }

  it('T-R8-3: a valid sampled now still commits while time advances before/around CAS; no re-sampling', () => {
    const fx = fixture();
    const trace: string[] = [];
    let currentNow = T;
    let clockCalls = 0;
    const options: MemoryKeyLedgerOptions = {
      now: () => {
        clockCalls += 1;
        return currentNow;
      },
      trace: (event) => {
        trace.push(event);
        if (event === 'sampled') {
          currentNow = T + 120_000;
        }
      },
    };
    const ledger = createMemoryKeyLedgerRepository(fx.store, options);
    const repos = createRepositories(fx.store, {}, options);
    ledger.stage({ personaId: PERSONA_A, keyPointer: KEY_1, reservationOwner: 'owner' });
    expect(() =>
      repos.memoryNodes.insert(
        nodeInput({ id: NODE_A, keyId: KEY_1, keyReservationOwner: 'owner' }),
      ),
    ).not.toThrow();
    expect(trace).toEqual(['read', 'non_time_checked', 'sampled', 'cas']);
    // sample used for lease and CAS is the captured T, never the later clock value.
    expect(ledger.getByPointer(PERSONA_A, KEY_1)?.updatedAt).toBe(T);
    expect(clockCalls).toBeGreaterThanOrEqual(1);
  });

  it('T-R8-4: lease boundary allows equality (expires_at == now) and rejects expires_at < now', () => {
    const fx = fixture();
    const expiresAt = T + 1000;
    fx.ledger.stage({
      personaId: PERSONA_A,
      keyPointer: KEY_1,
      reservationOwner: 'owner',
      leaseMs: 1000,
    });
    fx.clock.value = expiresAt;
    fx.repos.memoryNodes.insert(
      nodeInput({ id: NODE_A, keyId: KEY_1, keyReservationOwner: 'owner' }),
    );
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_1)).toMatchObject({
      state: 'active',
      updatedAt: expiresAt,
    });

    fx.ledger.stage({
      personaId: PERSONA_A,
      keyPointer: KEY_2,
      reservationOwner: 'owner2',
      leaseMs: 1000,
    });
    const base = fx.clock.value;
    fx.clock.value = base + 1001;
    expect(
      errorCode(() =>
        fx.repos.memoryNodes.insert(
          nodeInput({ id: NODE_B, keyId: KEY_2, keyReservationOwner: 'owner2' }),
        ),
      ),
    ).toBe('key_reservation_expired');
  });

  it('T-R8 boundary: reclaim requires strict expiry (< now), equality keeps staged', () => {
    const fx = fixture();
    fx.ledger.stage({
      personaId: PERSONA_A,
      keyPointer: KEY_1,
      reservationOwner: 'owner',
      leaseMs: 1000,
    });
    const expiresAt = fx.ledger.getByPointer(PERSONA_A, KEY_1)?.reservationExpiresAt;
    expect(expiresAt).toBe(T + 1000);
    fx.clock.value = T + 1000;
    expect(
      fx.ledger.acquireOrphanReclaim({ personaId: PERSONA_A, keyPointer: KEY_1, workerId: 'w' }),
    ).toBeNull();
    fx.clock.value = T + 1001;
    expect(
      fx.ledger.acquireOrphanReclaim({ personaId: PERSONA_A, keyPointer: KEY_1, workerId: 'w' }),
    ).not.toBeNull();
  });

  it('uses BEGIN IMMEDIATE transaction and rolls back staged activation with content insert failure', () => {
    const fx = fixture();
    fx.ledger.stage({ personaId: PERSONA_A, keyPointer: KEY_1, reservationOwner: 'owner' });
    // Duplicate node id causes the content insert to fail after activation in the same tx.
    fx.repos.memoryNodes.insert(nodeInput({ id: NODE_A }));
    expect(
      errorCode(() =>
        fx.repos.memoryNodes.insert(
          nodeInput({ id: NODE_A, keyId: KEY_1, keyReservationOwner: 'owner' }),
        ),
      ),
    ).toBe('unique_conflict');
    expect(fx.ledger.getByPointer(PERSONA_A, KEY_1)?.state).toBe('staged');
    expect(() =>
      withWrite(fx.store, (tx) => {
        const row = tx
          .prepare('SELECT state FROM memory_key_ledger WHERE persona_id = ? AND key_pointer = ?')
          .get(PERSONA_A, KEY_1) as { state: string };
        expect(row.state).toBe('staged');
      }),
    ).not.toThrow();
  });
});
