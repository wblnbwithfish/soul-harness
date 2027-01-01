/**
 * SH-013 E7.R1-A — Event forgetting-generation binding (persistence layer).
 *
 * Real SQLite only: 0012 -> 0013 upgrade, accepted_epoch persistence, epoch
 * conflict rejection, lifecycle immutability and the in-transaction batch guard.
 */

import type {
  AdapterId,
  AttentionOutcome,
  ContentEpoch,
  EventId,
  MemoryEdgeId,
  MemoryFragmentId,
  MemoryNodeId,
  PersonaId,
  SourceId,
  StateVersion,
} from '@soul-harness/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { allRows, oneRow } from '../src/db/rows.js';
import { databaseOf } from '../src/db/store.js';
import { isPersistenceError } from '../src/errors.js';
import {
  createRepositories,
  defaultMigrationsDir,
  forgetPersonaRecordsInTx,
  loadMigrationsFromDir,
  migrate,
  openStore,
  verifySchema,
  withWrite,
  type Repositories,
  type Store,
} from '../src/index.js';
import type {
  InsertMemoryEdgeInput,
  InsertMemoryFragmentInput,
  InsertMemoryNodeInput,
} from '../src/index.js';
import { dbPathIn, makeTempDir, removeTempDir } from './helpers/temp.js';

const BODY = '01JQ8Z3K5M7P9R2T4V6X8Z';
const PERSONA = `psn_${BODY}0E10` as PersonaId;
const EVENT = `evt_${BODY}0E10` as EventId;
const LEGACY_EVENT = `evt_${BODY}0E11` as EventId;
const EVENT_2 = `evt_${BODY}0E12` as EventId;
const NODE = `mem_${BODY}0E11` as MemoryNodeId;
const NODE_2 = `mem_${BODY}0E12` as MemoryNodeId;
const FRAG = `frg_${BODY}0E11` as MemoryFragmentId;
const EDGE = `edg_${BODY}0E11` as MemoryEdgeId;
const ADAPTER = 'minecraft' as AdapterId;
const SOURCE = 'minecraft.chat' as SourceId;
const NOW = 1_731_700_000_000;
const TTL = 60_000;

const dirs: string[] = [];
const stores: Store[] = [];

afterEach(() => {
  while (stores.length > 0) stores.pop()?.close();
  while (dirs.length > 0) removeTempDir(dirs.pop() as string);
});

function tempStore(): { store: Store; file: string } {
  const dir = makeTempDir();
  dirs.push(dir);
  const file = dbPathIn(dir);
  const store = openStore({ file });
  stores.push(store);
  return { store, file };
}

function seedPersona(repos: Repositories): void {
  repos.personas.insert({
    id: PERSONA,
    displayName: 'R1A',
    state: 'RUNNING',
    createdAt: NOW,
    updatedAt: NOW,
  });
}

function commit(
  repos: Repositories,
  input: {
    id?: EventId;
    ref?: string;
    admissionEpoch?: number;
    at?: number;
    outcome?: { status: 'accepted' } | { status: 'expired'; reason: 'queue_overflow' };
  } = {},
) {
  return repos.events.commitP1Envelope({
    id: input.id ?? EVENT,
    personaId: PERSONA,
    source: SOURCE,
    adapterId: ADAPTER,
    adapterEventRef: input.ref ?? 'r1a-1',
    receivedAt: input.at ?? NOW,
    updatedAt: input.at ?? NOW,
    admissionEpoch: input.admissionEpoch ?? 1,
    outcome: input.outcome ?? { status: 'accepted' },
  });
}

function codeOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (isPersistenceError(error)) return error.code;
    throw error;
  }
  throw new Error('expected the call to throw');
}

function node(
  id: MemoryNodeId,
  sourceEventId: EventId,
  overrides: Partial<InsertMemoryNodeInput> = {},
): InsertMemoryNodeInput {
  return {
    id,
    personaId: PERSONA,
    sourceEventId,
    kind: 'Experience',
    payloadEnc: null,
    keyId: null,
    vividness: 0.5,
    accessibility: 0.5,
    stability: 0.5,
    salience: 0.5,
    subjectiveConfidence: 0.5,
    sourceImpression: null,
    sourceGroup: null,
    causalRootId: null,
    emotionJson: null,
    subjectiveTime: null,
    contentEpoch: 1 as ContentEpoch,
    stateVersion: 0 as StateVersion,
    lifecycle: 'ACTIVE',
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function fragment(id: MemoryFragmentId, nodeId: MemoryNodeId): InsertMemoryFragmentInput {
  return {
    id,
    personaId: PERSONA,
    nodeId,
    ordinal: 0,
    contentEnc: new Uint8Array([1, 2, 3]),
    keyId: `subjective:frg.${id}`,
    keyReservationOwner: 'r1a-owner',
  };
}

function stageBatchKeys(
  repos: Repositories,
  input: Parameters<Repositories['memoryEncodes']['write']>[0],
): void {
  for (const row of [...input.nodes, ...input.fragments]) {
    if (row.keyId === undefined || row.keyId === null) continue;
    const owner = row.keyReservationOwner;
    if (owner === undefined) continue;
    if (repos.memoryKeyLedger.getByPointer(input.personaId, row.keyId) === null) {
      repos.memoryKeyLedger.stage({
        personaId: input.personaId,
        keyPointer: row.keyId,
        reservationOwner: owner,
      });
    }
  }
}

function edge(id: MemoryEdgeId, srcId: MemoryNodeId, dstId: MemoryNodeId): InsertMemoryEdgeInput {
  return {
    id,
    personaId: PERSONA,
    srcId,
    dstId,
    relation: 'Episodic',
    weight: 0.5,
    gain: 1,
    decay: 0.1,
    directional: true,
    originGroup: null,
    confidence: 0.5,
    lastCoactivatedAt: null,
    stateVersion: 0 as StateVersion,
  };
}

function batch(
  eventId: EventId,
  overrides: { expectedVersion?: number; expectedEpoch?: number } = {},
): Parameters<Repositories['memoryEncodes']['write']>[0] {
  return {
    personaId: PERSONA,
    sourceEventId: eventId,
    expectedVersion: overrides.expectedVersion ?? 0,
    expectedEpoch: overrides.expectedEpoch ?? 1,
    now: NOW + 1_000,
    ttlMs: TTL,
    nodes: [node(NODE, eventId), node(NODE_2, eventId, { vividness: 0.2 })],
    fragments: [fragment(FRAG, NODE)],
    edges: [edge(EDGE, NODE, NODE_2)],
  };
}

function count(store: Store, table: string): number {
  const row = oneRow<{ n: number }>(
    databaseOf(store).prepare(`SELECT count(*) AS n FROM ${table}`),
  );
  return Number(row?.n ?? 0);
}

function eventCount(store: Store): number {
  return count(store, 'events');
}

function rawEventEpoch(store: Store, id: EventId): number | null {
  const row = oneRow<{ accepted_epoch: number | null }>(
    databaseOf(store).prepare('SELECT accepted_epoch FROM events WHERE id = ?'),
    id,
  );
  return row?.accepted_epoch ?? null;
}

function qualify(
  repos: Repositories,
  id: EventId,
  outcome: AttentionOutcome = 'fully_aware',
): void {
  const written = repos.events.setAttentionOutcome({
    id,
    personaId: PERSONA,
    outcome,
    updatedAt: NOW + 5,
  });
  expect(written).not.toBeNull();
}

describe('R1-A migration 0013 (legacy NULL fail-closed)', () => {
  it('upgrades a real 0012 database, keeps legacy accepted_epoch NULL and fails closed', () => {
    const { store } = tempStore();
    const all = loadMigrationsFromDir(defaultMigrationsDir());
    const through12 = all.filter((migration) => migration.version <= 12);
    expect(migrate(store, { migrations: through12 }).currentVersion).toBe(12);

    const repos = createRepositories(store);
    // Persona state must have the table default epoch 1 for the legacy seed.
    databaseOf(store)
      .prepare(
        `INSERT INTO personas (id, display_name, state, version, epoch, boot_id, created_at, updated_at)
         VALUES (?, 'Legacy', 'RUNNING', 0, 1, NULL, ?, ?)`,
      )
      .run(PERSONA, NOW, NOW);
    // Legacy accepted event written before 0013 exists (no accepted_epoch column).
    databaseOf(store)
      .prepare(
        `INSERT INTO events
           (id, persona_id, source, adapter_id, adapter_event_ref, status, attention_outcome,
            salience, summary, received_at, updated_at, archive_state, status_reason)
         VALUES (?, ?, ?, ?, 'legacy-1', 'accepted', 'fully_aware', 0, NULL, ?, ?, 'none', NULL)`,
      )
      .run(LEGACY_EVENT, PERSONA, SOURCE, ADAPTER, NOW, NOW);

    const upgraded = migrate(store);
    expect(upgraded.applied).toStrictEqual([13, 14, 15, 16, 17]);
    expect(upgraded.currentVersion).toBe(17);
    expect(() => verifySchema(store)).not.toThrow();
    expect(migrate(store).applied).toStrictEqual([]);

    const legacy = repos.events.getById({ personaId: PERSONA, id: LEGACY_EVENT });
    expect(legacy?.acceptedEpoch).toBeNull();
    expect(rawEventEpoch(store, LEGACY_EVENT)).toBeNull();

    const legacyBatch = batch(LEGACY_EVENT);
    stageBatchKeys(repos, legacyBatch);
    const stale = repos.memoryEncodes.write(legacyBatch);
    expect(stale).toEqual({ status: 'stale', reason: 'event_epoch_mismatch' });
    expect(count(store, 'memory_nodes')).toBe(0);
    expect(count(store, 'memory_fragments')).toBe(0);
    expect(count(store, 'memory_edges')).toBe(0);

    // A new event accepted after 0013 must persist a non-null epoch and encode.
    const fresh = commit(repos, { id: EVENT, ref: 'fresh-1', admissionEpoch: 1 });
    expect(fresh.acceptedEpoch).toBe(1);
    qualify(repos, EVENT);
    const freshBatch = batch(EVENT);
    stageBatchKeys(repos, freshBatch);
    expect(repos.memoryEncodes.write(freshBatch).status).toBe('committed');
  });
});

describe('R1-A commitP1Envelope epoch binding', () => {
  it('persists the committed persona epoch (accepted and queue_overflow)', () => {
    const { store } = tempStore();
    migrate(store);
    const repos = createRepositories(store);
    seedPersona(repos);

    const accepted = commit(repos);
    expect(accepted.acceptedEpoch).toBe(1);
    expect(accepted.status).toBe('accepted');
    expect(rawEventEpoch(store, EVENT)).toBe(1);

    const overflow = commit(repos, {
      id: EVENT_2,
      ref: 'r1a-overflow',
      outcome: { status: 'expired', reason: 'queue_overflow' },
    });
    expect(overflow.status).toBe('expired');
    expect(overflow.acceptedEpoch).toBe(1);
    expect(rawEventEpoch(store, EVENT_2)).toBe(1);
  });

  it('rejects admission/commit epoch mismatch without inserting a row', () => {
    const { store } = tempStore();
    migrate(store);
    const repos = createRepositories(store);
    seedPersona(repos);

    // Commit epoch 1, then advance the persona epoch (forget) before the old
    // admission tries to commit.
    commit(repos, { id: EVENT, ref: 'before-forget', admissionEpoch: 1 });
    withWrite(store, (tx) => {
      forgetPersonaRecordsInTx(tx, { personaId: PERSONA, now: NOW + 100 });
    });
    expect(repos.personas.getById(PERSONA)?.epoch).toBe(2);

    let details: Record<string, string | number> | undefined;
    try {
      commit(repos, { id: EVENT_2, ref: 'stale-admission', admissionEpoch: 1 });
    } catch (error) {
      expect(isPersistenceError(error)).toBe(true);
      if (isPersistenceError(error)) {
        expect(error.code).toBe('epoch_conflict');
        details = error.details;
      }
    }
    expect(details).toMatchObject({ admissionEpoch: 1, commitEpoch: 2 });
    expect(repos.events.getById({ personaId: PERSONA, id: EVENT_2 })).toBeNull();
    expect(eventCount(store)).toBe(1);

    // A fresh admission after forget commits with the new epoch.
    const fresh = commit(repos, { id: EVENT_2, ref: 'new-admission', admissionEpoch: 2 });
    expect(fresh.acceptedEpoch).toBe(2);
    expect(rawEventEpoch(store, EVENT_2)).toBe(2);
  });

  it('rejects illegal admissionEpoch values', () => {
    const { store } = tempStore();
    migrate(store);
    const repos = createRepositories(store);
    seedPersona(repos);

    expect(codeOf(() => commit(repos, { admissionEpoch: 0 }))).toBe('invalid_argument');
    expect(codeOf(() => commit(repos, { admissionEpoch: 1.5 }))).toBe('invalid_argument');
    expect(eventCount(store)).toBe(0);
  });

  it('duplicate delivery cannot refresh accepted_epoch', () => {
    const { store } = tempStore();
    migrate(store);
    const repos = createRepositories(store);
    seedPersona(repos);

    const first = commit(repos, { id: EVENT, ref: 'dup-1', admissionEpoch: 1 });
    expect(first.acceptedEpoch).toBe(1);

    // Simulate forget advancing persona epoch, then a repeated delivery of the
    // same dedupe tuple: insertion conflicts, existing row stays old (epoch 1).
    withWrite(store, (tx) => {
      forgetPersonaRecordsInTx(tx, { personaId: PERSONA, now: NOW + 100 });
    });
    expect(codeOf(() => commit(repos, { id: EVENT_2, ref: 'dup-1', admissionEpoch: 2 }))).toBe(
      'unique_conflict',
    );
    expect(rawEventEpoch(store, EVENT)).toBe(1);
    expect(eventCount(store)).toBe(1);
  });
});

describe('R1-A lifecycle immutability', () => {
  it('expire, reject, attention and recovery never rewrite accepted_epoch', () => {
    const { store } = tempStore();
    migrate(store);
    const repos = createRepositories(store);
    seedPersona(repos);

    commit(repos, { id: EVENT, ref: 'life-1', admissionEpoch: 1 });
    const attended = repos.events.setAttentionOutcome({
      id: EVENT,
      personaId: PERSONA,
      outcome: 'partially_aware',
      updatedAt: NOW + 1,
    });
    expect(attended?.acceptedEpoch).toBe(1);

    const expired = repos.events.expireActive({
      id: EVENT,
      personaId: PERSONA,
      updatedAt: NOW + 2,
      reason: 'ttl_expired',
    });
    expect(expired?.acceptedEpoch).toBe(1);

    expect(rawEventEpoch(store, EVENT)).toBe(1);
    // Repeated TTL/expiry/reject attempts on terminal rows do not touch it either.
    expect(
      repos.events.expireIfActive({ id: EVENT, personaId: PERSONA, updatedAt: NOW + 3 }),
    ).toBeNull();
    expect(
      repos.events.rejectIfActive({
        id: EVENT,
        personaId: PERSONA,
        updatedAt: NOW + 4,
        reason: 'processing_failed',
      }),
    ).toBeNull();
    expect(rawEventEpoch(store, EVENT)).toBe(1);

    commit(repos, { id: EVENT_2, ref: 'life-2', admissionEpoch: 1 });
    const rejected = repos.events.rejectIfActive({
      id: EVENT_2,
      personaId: PERSONA,
      updatedAt: NOW + 5,
      reason: 'processing_failed',
    });
    expect(rejected?.acceptedEpoch).toBe(1);
    expect(rawEventEpoch(store, EVENT_2)).toBe(1);
  });
});

describe('R1-A in-transaction batch guard (A-12)', () => {
  it('rejects event_epoch_mismatch when accepted_epoch differs from persona epoch', () => {
    const { store } = tempStore();
    migrate(store);
    const repos = createRepositories(store);
    seedPersona(repos);
    commit(repos, { id: EVENT, ref: 'guard-1', admissionEpoch: 1 });
    qualify(repos, EVENT);

    // Tamper persona epoch only; expectedEpoch matches persona, accepted_epoch does not.
    databaseOf(store).prepare('UPDATE personas SET epoch = 2 WHERE id = ?').run(PERSONA);
    const guardBatch = batch(EVENT, { expectedEpoch: 2 });
    stageBatchKeys(repos, guardBatch);
    expect(repos.memoryEncodes.write(guardBatch)).toEqual({
      status: 'stale',
      reason: 'event_epoch_mismatch',
    });

    // Restore persona epoch, tamper event accepted_epoch instead.
    databaseOf(store).prepare('UPDATE personas SET epoch = 1 WHERE id = ?').run(PERSONA);
    databaseOf(store).prepare('UPDATE events SET accepted_epoch = 2 WHERE id = ?').run(EVENT);
    expect(repos.memoryEncodes.write(batch(EVENT, { expectedEpoch: 1 }))).toEqual({
      status: 'stale',
      reason: 'event_epoch_mismatch',
    });

    // Legacy NULL accepted_epoch always fails closed.
    databaseOf(store).prepare('UPDATE events SET accepted_epoch = NULL WHERE id = ?').run(EVENT);
    expect(repos.memoryEncodes.write(batch(EVENT, { expectedEpoch: 1 }))).toEqual({
      status: 'stale',
      reason: 'event_epoch_mismatch',
    });

    expect(count(store, 'memory_nodes')).toBe(0);
    expect(count(store, 'memory_fragments')).toBe(0);
    expect(count(store, 'memory_edges')).toBe(0);
  });

  it('batch guard fires inside the write transaction after an outer gate already passed', () => {
    const { store } = tempStore();
    migrate(store);
    const repos = createRepositories(store);
    seedPersona(repos);
    commit(repos, { id: EVENT, ref: 'guard-2', admissionEpoch: 1 });
    qualify(repos, EVENT);

    // Reads confirm the batch is acceptable before the epoch changes.
    const before = allRows<{ accepted_epoch: number; epoch: number }>(
      databaseOf(store).prepare(
        `SELECT e.accepted_epoch AS accepted_epoch, p.epoch AS epoch
           FROM events e JOIN personas p ON p.id = e.persona_id
          WHERE e.id = ?`,
      ),
      EVENT,
    )[0];
    expect(before).toEqual({ accepted_epoch: 1, epoch: 1 });

    // Forget commits before the write transaction opens.
    withWrite(store, (tx) => {
      forgetPersonaRecordsInTx(tx, { personaId: PERSONA, now: NOW + 100 });
    });
    // Proposal still carries the old base epoch: persona guard rejects first.
    const oldEpochBatch = batch(EVENT, { expectedEpoch: 1, expectedVersion: 1 });
    stageBatchKeys(repos, oldEpochBatch);
    expect(repos.memoryEncodes.write(oldEpochBatch)).toEqual({
      status: 'stale',
      reason: 'persona_epoch_mismatch',
    });
    // Even with the new persona epoch, the old event cannot encode: event guard rejects.
    expect(
      repos.memoryEncodes.write(batch(EVENT, { expectedEpoch: 2, expectedVersion: 1 })),
    ).toEqual({ status: 'stale', reason: 'event_epoch_mismatch' });
    expect(count(store, 'memory_nodes')).toBe(0);
  });
});
