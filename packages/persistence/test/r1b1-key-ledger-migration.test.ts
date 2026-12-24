import { afterEach, describe, expect, it } from 'vitest';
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
  auditLegacyMemoryKeys,
  createRepositories,
  defaultMigrationsDir,
  loadMigrationsFromDir,
  migrate,
  openStore,
  type InsertMemoryNodeInput,
  type Repositories,
  type Store,
} from '../src/index.js';
import { dbPathIn, makeTempDir, removeTempDir } from './helpers/temp.js';

const PERSONA_A = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC' as PersonaId;
const PERSONA_B = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABD' as PersonaId;
const NODE_1 = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AB1' as MemoryNodeId;
const NODE_2 = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AB2' as MemoryNodeId;
const NODE_3 = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AB3' as MemoryNodeId;
const NODE_4 = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AB4' as MemoryNodeId;
const NODE_5 = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AB5' as MemoryNodeId;
const FRAG_1 = 'frg_01JQ8Z3K5M7P9R2T4V6X8Z0AB1' as MemoryFragmentId;
const FRAG_2 = 'frg_01JQ8Z3K5M7P9R2T4V6X8Z0AB2' as MemoryFragmentId;
const FRAG_3 = 'frg_01JQ8Z3K5M7P9R2T4V6X8Z0AB3' as MemoryFragmentId;
const KEY_1 = 'subjective:key-00000001';
const KEY_2 = 'subjective:key-00000002';
const KEY_3 = 'subjective:key-00000003';
const KEY_5 = 'subjective:key-00000005';

interface Fixture {
  readonly dir: string;
  readonly file: string;
  readonly store: Store;
  readonly repos: Repositories;
}

const fixtures: Fixture[] = [];

afterEach(() => {
  for (const fx of fixtures.splice(0)) {
    try {
      fx.store.close();
    } catch {
      // closed
    }
    removeTempDir(fx.dir);
  }
});

function createAt13(): Fixture {
  const dir = makeTempDir('sh-ledger-mig-');
  const file = dbPathIn(dir);
  const store = openStore({ file });
  const upTo13 = loadMigrationsFromDir(defaultMigrationsDir()).filter(
    (migration) => migration.version <= 13,
  );
  migrate(store, { migrations: upTo13 });
  const repos = createRepositories(store);
  for (const id of [PERSONA_A, PERSONA_B]) {
    repos.personas.insert({
      id,
      displayName: id,
      state: 'RUNNING',
      createdAt: 10,
      updatedAt: 10,
    });
  }
  const fx = { dir, file, store, repos };
  fixtures.push(fx);
  return fx;
}

function nodeInput(overrides: Partial<InsertMemoryNodeInput> = {}): InsertMemoryNodeInput {
  return {
    id: NODE_1,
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
    createdAt: 100,
    updatedAt: 200,
    ...overrides,
  };
}

function insertLegacyNode(
  fx: Fixture,
  id: MemoryNodeId,
  personaId: PersonaId,
  keyId: string | null,
  times: { createdAt: number; updatedAt: number } = { createdAt: 100, updatedAt: 200 },
): void {
  fx.repos.memoryNodes.insert(
    nodeInput({
      id,
      personaId,
      keyId: null,
      createdAt: times.createdAt,
      updatedAt: times.updatedAt,
    }),
  );
  if (keyId !== null) {
    databaseOf(fx.store)
      .prepare('UPDATE memory_nodes SET key_id = ? WHERE persona_id = ? AND id = ?')
      .run(keyId, personaId, id);
  }
}

function insertLegacyFragment(
  fx: Fixture,
  id: MemoryFragmentId,
  personaId: PersonaId,
  nodeId: MemoryNodeId,
  ordinal: number,
  keyId: string | null,
): void {
  fx.repos.memoryFragments.insert({
    id,
    personaId,
    nodeId,
    ordinal,
    contentEnc: new Uint8Array([9, 8, 7]),
    keyId: null,
  });
  if (keyId !== null) {
    databaseOf(fx.store)
      .prepare('UPDATE memory_fragments SET key_id = ? WHERE persona_id = ? AND id = ?')
      .run(keyId, personaId, id);
  }
}

function tableExists(store: Store, name: string): boolean {
  return (
    databaseOf(store)
      .prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(name) !== undefined
  );
}

function maxVersion(store: Store): number {
  const row = databaseOf(store)
    .prepare('SELECT MAX(version) AS v FROM schema_migrations')
    .get() as {
    v: number;
  };
  return Number(row.v);
}

function errorOf(fn: () => unknown): PersistenceError {
  try {
    fn();
  } catch (error) {
    if (error instanceof PersistenceError) return error;
    throw error;
  }
  throw new Error('expected migration to throw');
}

describe('SH-013 E7.R1-B1 — migration 0014 audit, backfill and rollback', () => {
  it('audits read-only and backfills legacy active keys with correct provenance (cross-persona pointer is isolated)', () => {
    const fx = createAt13();
    insertLegacyNode(fx, NODE_1, PERSONA_A, KEY_1, { createdAt: 111, updatedAt: 222 });
    insertLegacyFragment(fx, FRAG_1, PERSONA_A, NODE_1, 0, KEY_2);
    insertLegacyNode(fx, NODE_2, PERSONA_B, KEY_1, { createdAt: 333, updatedAt: 444 });

    const audit = auditLegacyMemoryKeys(fx.store, { keyExists: () => true });
    expect(audit).toEqual({
      ok: true,
      providerProbePerformed: true,
      duplicateNodeKeys: [],
      duplicateFragmentKeys: [],
      crossTableDuplicateKeys: [],
      malformedPointers: [],
      unattributableKeys: [],
      orphanRows: [],
    });
    // Read-only audit did not apply migration or create ledger tables.
    expect(maxVersion(fx.store)).toBe(13);
    expect(tableExists(fx.store, 'memory_key_ledger')).toBe(false);
    expect(tableExists(fx.store, 'memory_forget_aftercare')).toBe(false);

    migrate(fx.store, { legacyKeyProbe: () => true });
    expect(maxVersion(fx.store)).toBe(14);
    const rows = databaseOf(fx.store)
      .prepare(
        `SELECT persona_id, domain, key_pointer, state, destruction_origin,
                owner_kind, owner_id, reservation_owner, reservation_expires_at,
                claimed_by, claimed_at, claim_generation, attempt_count,
                last_error_code, created_at, updated_at
           FROM memory_key_ledger ORDER BY persona_id, key_pointer`,
      )
      .all() as Array<Record<string, unknown>>;
    expect(rows).toEqual([
      {
        persona_id: PERSONA_A,
        domain: 'subjective',
        key_pointer: KEY_1,
        state: 'active',
        destruction_origin: null,
        owner_kind: 'node_payload',
        owner_id: NODE_1,
        reservation_owner: null,
        reservation_expires_at: null,
        claimed_by: null,
        claimed_at: null,
        claim_generation: 0,
        attempt_count: 0,
        last_error_code: null,
        created_at: 111,
        updated_at: 222,
      },
      {
        persona_id: PERSONA_A,
        domain: 'subjective',
        key_pointer: KEY_2,
        state: 'active',
        destruction_origin: null,
        owner_kind: 'fragment',
        owner_id: FRAG_1,
        reservation_owner: null,
        reservation_expires_at: null,
        claimed_by: null,
        claimed_at: null,
        claim_generation: 0,
        attempt_count: 0,
        last_error_code: null,
        created_at: 111,
        updated_at: 222,
      },
      {
        persona_id: PERSONA_B,
        domain: 'subjective',
        key_pointer: KEY_1,
        state: 'active',
        destruction_origin: null,
        owner_kind: 'node_payload',
        owner_id: NODE_2,
        reservation_owner: null,
        reservation_expires_at: null,
        claimed_by: null,
        claimed_at: null,
        claim_generation: 0,
        attempt_count: 0,
        last_error_code: null,
        created_at: 333,
        updated_at: 444,
      },
    ]);
    // Content rows untouched.
    expect(
      databaseOf(fx.store)
        .prepare('SELECT key_id, payload_enc FROM memory_nodes WHERE persona_id = ? AND id = ?')
        .get(PERSONA_A, NODE_1),
    ).toMatchObject({ key_id: KEY_1 });
    const indexes = databaseOf(fx.store)
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('ux_nodes_persona_key','ux_fragments_persona_key','ux_ledger_persona_pointer') ORDER BY name",
      )
      .all() as Array<{ name: string }>;
    expect(indexes.map((r) => r.name)).toEqual([
      'ux_fragments_persona_key',
      'ux_ledger_persona_pointer',
      'ux_nodes_persona_key',
    ]);
  });

  it('stops before applying 0014 when duplicate, cross-table, malformed or unattributable rows exist', () => {
    const fx = createAt13();
    // duplicate nodes (persona A, KEY_1) + duplicate fragments (persona A, KEY_3)
    insertLegacyNode(fx, NODE_1, PERSONA_A, KEY_1);
    insertLegacyNode(fx, NODE_2, PERSONA_A, KEY_1);
    insertLegacyFragment(fx, FRAG_1, PERSONA_A, NODE_1, 0, KEY_3);
    insertLegacyFragment(fx, FRAG_2, PERSONA_A, NODE_1, 1, KEY_3);
    // cross-table duplicate (persona A, KEY_2)
    insertLegacyNode(fx, NODE_3, PERSONA_A, KEY_2);
    insertLegacyFragment(fx, FRAG_3, PERSONA_A, NODE_3, 0, KEY_2);
    // malformed pointer
    insertLegacyNode(fx, NODE_4, PERSONA_A, 'bad-pointer');
    // provider missing pointer
    insertLegacyNode(fx, NODE_5, PERSONA_A, KEY_5);

    const audit = auditLegacyMemoryKeys(fx.store, {
      keyExists: (_personaId, pointer) => pointer !== KEY_5,
    });
    expect(audit.ok).toBe(false);
    expect(audit.providerProbePerformed).toBe(true);
    expect(audit.duplicateNodeKeys).toEqual([{ personaId: PERSONA_A, keyId: KEY_1, count: 2 }]);
    expect(audit.duplicateFragmentKeys).toEqual([{ personaId: PERSONA_A, keyId: KEY_3, count: 2 }]);
    expect(audit.crossTableDuplicateKeys).toContainEqual({
      personaId: PERSONA_A,
      keyId: KEY_2,
    });
    expect(audit.malformedPointers).toEqual([
      { table: 'memory_nodes', rowId: NODE_4, personaId: PERSONA_A, keyId: 'bad-pointer' },
    ]);
    expect(audit.unattributableKeys).toEqual([
      { table: 'memory_nodes', rowId: NODE_5, personaId: PERSONA_A, keyId: KEY_5 },
    ]);

    const error = errorOf(() =>
      migrate(fx.store, { legacyKeyProbe: (_personaId, pointer) => pointer !== KEY_5 }),
    );
    expect(error.code).toBe('migration_legacy_key_audit_failed');
    expect(error.details).toMatchObject({
      duplicateNodeKeys: 1,
      duplicateFragmentKeys: 1,
      crossTableDuplicateKeys: 1,
      malformedPointers: 1,
      unattributableKeys: 1,
    });
    // No partial migration: version stays 13 and no new table/row was written.
    expect(maxVersion(fx.store)).toBe(13);
    expect(tableExists(fx.store, 'memory_key_ledger')).toBe(false);
    expect(tableExists(fx.store, 'memory_forget_aftercare')).toBe(false);
  });

  it('rolls back the whole 0014 migration when a later statement fails', () => {
    const fx = createAt13();
    insertLegacyNode(fx, NODE_1, PERSONA_A, KEY_1);
    // Pre-create a conflicting table so CREATE TABLE memory_forget_aftercare fails
    // after memory_key_ledger and its indexes were already created in the tx.
    databaseOf(fx.store).exec('CREATE TABLE memory_forget_aftercare (dummy INTEGER)');
    expect(() => migrate(fx.store)).toThrow(PersistenceError);
    expect(maxVersion(fx.store)).toBe(13);
    expect(tableExists(fx.store, 'memory_key_ledger')).toBe(false);
    expect(tableExists(fx.store, 'memory_forget_aftercare')).toBe(true);
    const count = databaseOf(fx.store)
      .prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE name = 'ux_ledger_persona_pointer'")
      .get() as { c: number };
    expect(Number(count.c)).toBe(0);
  });

  it('applies 0014 to a v13 database with no legacy content keys', () => {
    const fx = createAt13();
    migrate(fx.store);
    expect(maxVersion(fx.store)).toBe(14);
    expect(tableExists(fx.store, 'memory_key_ledger')).toBe(true);
    expect(tableExists(fx.store, 'memory_forget_aftercare')).toBe(true);
    const count = databaseOf(fx.store)
      .prepare('SELECT COUNT(*) AS c FROM memory_key_ledger')
      .get() as { c: number };
    expect(Number(count.c)).toBe(0);
  });
});
