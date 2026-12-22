import { afterEach, describe, expect, it } from 'vitest';

import type { AdapterId, PersonaId, SourceId } from '@soul-harness/contracts';

import { databaseOf } from '../src/db/store.js';
import { allRows } from '../src/db/rows.js';
import { PersistenceError } from '../src/errors.js';
import {
  SECURITY_MODE_SWITCH_DISPOSITIONS,
  createPersonaRepository,
  createPersonaSecurityModeAuditRepository,
  createAdapterRegistryRepository,
  migrate,
  openStore,
  verifySchema,
} from '../src/index.js';
import type { Store } from '../src/index.js';
import { dbPathIn, makeTempDir, removeTempDir } from './helpers/temp.js';

const PERSONA = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC' as PersonaId;
const PERSONA_B = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABD' as PersonaId;
const CAP_HASH = 'a'.repeat(64);
const CAP_HASH_2 = 'b'.repeat(64);

const dirs: string[] = [];
const stores: Store[] = [];

function setup(): Store {
  const dir = makeTempDir('sh-e4-persist-');
  dirs.push(dir);
  const store = openStore({ file: dbPathIn(dir) });
  stores.push(store);
  migrate(store);
  return store;
}

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    return error instanceof PersistenceError ? error.code : 'unexpected';
  }
  return undefined;
}

afterEach(() => {
  while (stores.length > 0) stores.pop()?.close();
  while (dirs.length > 0) removeTempDir(dirs.pop() as string);
});

describe('E4 persistence: personas.compareAndSetSecurityMode', () => {
  it('updates only security_mode, bumps the shared version and leaves runtime state untouched', () => {
    const store = setup();
    const personas = createPersonaRepository(store);
    const created = personas.insert({
      id: PERSONA,
      displayName: 'A',
      state: 'RUNNING',
      createdAt: 10,
      updatedAt: 10,
    });
    expect(created.securityMode).toBe('subjective_forgetting');
    expect(created.version).toBe(0);

    const switched = personas.compareAndSetSecurityMode({
      id: PERSONA,
      expectedMode: 'subjective_forgetting',
      expectedVersion: 0,
      nextMode: 'complete_record',
      updatedAt: 20,
    });
    expect(switched).toMatchObject({
      id: PERSONA,
      state: 'RUNNING',
      securityMode: 'complete_record',
      version: 1,
      updatedAt: 20,
    });
    // runtime_state mirror was not touched by the mode switch.
    expect(
      allRows(
        databaseOf(store).prepare('SELECT * FROM runtime_state WHERE persona_id = ?'),
        PERSONA,
      ),
    ).toHaveLength(0);
  });

  it('returns null on mode or version mismatch without writing', () => {
    const store = setup();
    const personas = createPersonaRepository(store);
    personas.insert({
      id: PERSONA,
      displayName: 'A',
      state: 'RUNNING',
      createdAt: 10,
      updatedAt: 10,
    });
    expect(
      personas.compareAndSetSecurityMode({
        id: PERSONA,
        expectedMode: 'complete_record',
        expectedVersion: 0,
        nextMode: 'subjective_forgetting',
        updatedAt: 20,
      }),
    ).toBeNull();
    expect(
      personas.compareAndSetSecurityMode({
        id: PERSONA,
        expectedMode: 'subjective_forgetting',
        expectedVersion: 5,
        nextMode: 'complete_record',
        updatedAt: 20,
      }),
    ).toBeNull();
    expect(personas.getById(PERSONA)).toMatchObject({
      securityMode: 'subjective_forgetting',
      version: 0,
      updatedAt: 10,
    });
  });

  it('shares personas.version with lifecycle CAS (conflicting write loses)', () => {
    const store = setup();
    const personas = createPersonaRepository(store);
    personas.insert({
      id: PERSONA,
      displayName: 'A',
      state: 'RUNNING',
      createdAt: 10,
      updatedAt: 10,
    });
    // Simulate a concurrent lifecycle state write that bumps version to 1.
    const lifecycle = personas.updateState({
      id: PERSONA,
      state: 'SUSPENDED',
      updatedAt: 15,
    });
    expect(lifecycle?.version).toBe(1);
    // The previously read version 0 is stale and must not overwrite state/mode.
    expect(
      personas.compareAndSetSecurityMode({
        id: PERSONA,
        expectedMode: 'subjective_forgetting',
        expectedVersion: 0,
        nextMode: 'complete_record',
        updatedAt: 20,
      }),
    ).toBeNull();
    expect(personas.getById(PERSONA)).toMatchObject({
      state: 'SUSPENDED',
      securityMode: 'subjective_forgetting',
      version: 1,
    });
  });

  it('validates identifiers, modes and versions', () => {
    const store = setup();
    const personas = createPersonaRepository(store);
    expect(
      codeOf(() =>
        personas.compareAndSetSecurityMode({
          id: 'bad' as never,
          expectedMode: 'subjective_forgetting',
          expectedVersion: 0,
          nextMode: 'complete_record',
          updatedAt: 1,
        }),
      ),
    ).toBe('invalid_identifier');
    expect(
      codeOf(() =>
        personas.compareAndSetSecurityMode({
          id: PERSONA,
          expectedMode: 'archive' as never,
          expectedVersion: 0,
          nextMode: 'complete_record',
          updatedAt: 1,
        }),
      ),
    ).toBe('invalid_argument');
    expect(
      codeOf(() =>
        personas.compareAndSetSecurityMode({
          id: PERSONA,
          expectedMode: 'subjective_forgetting',
          expectedVersion: -1,
          nextMode: 'complete_record',
          updatedAt: 1,
        }),
      ),
    ).toBe('invalid_argument');
  });
});

describe('E4 persistence: persona_security_mode_audits repository', () => {
  function withPersona(store: Store) {
    createPersonaRepository(store).insert({
      id: PERSONA,
      displayName: 'A',
      state: 'RUNNING',
      createdAt: 1,
      updatedAt: 1,
    });
  }

  it('appends metadata-only rows and pages by persona keyset', () => {
    const store = setup();
    withPersona(store);
    const audits = createPersonaSecurityModeAuditRepository(store);
    const first = audits.append({
      personaId: PERSONA,
      fromMode: 'complete_record',
      toMode: 'subjective_forgetting',
      at: 100,
      actor: '  owner  ',
      disposition: 'retain_ciphertext_without_key',
    });
    expect(first).toMatchObject({
      personaId: PERSONA,
      fromMode: 'complete_record',
      toMode: 'subjective_forgetting',
      at: 100,
      actor: 'owner',
      disposition: 'retain_ciphertext_without_key',
    });
    audits.append({
      personaId: PERSONA,
      fromMode: 'subjective_forgetting',
      toMode: 'complete_record',
      at: 101,
      actor: 'owner',
      disposition: 'new_records_only',
    });
    const page = audits.listPageByPersona({ personaId: PERSONA, limit: 1 });
    expect(page).toHaveLength(1);
    const afterId = page[0]?.id;
    if (afterId === undefined) throw new Error('expected first audit row');
    const next = audits.listPageByPersona({ personaId: PERSONA, afterId, limit: 10 });
    expect(next).toHaveLength(1);
    expect(next[0]).toMatchObject({ disposition: 'new_records_only' });
    expect(audits.listPageByPersona({ personaId: PERSONA, limit: 10 })).toHaveLength(2);
    expect(audits.listPageByPersona({ personaId: PERSONA_B })).toHaveLength(0);
    expect(SECURITY_MODE_SWITCH_DISPOSITIONS).toHaveLength(3);
  });

  it('rejects unsupported transitions, dispositions, actor and identifiers', () => {
    const store = setup();
    withPersona(store);
    const audits = createPersonaSecurityModeAuditRepository(store);
    const base = {
      personaId: PERSONA,
      fromMode: 'complete_record' as const,
      toMode: 'subjective_forgetting' as const,
      at: 100,
      actor: 'owner',
      disposition: 'delete_factual_records' as const,
    };
    expect(codeOf(() => audits.append({ ...base, toMode: 'complete_record' }))).toBe(
      'invalid_argument',
    );
    expect(codeOf(() => audits.append({ ...base, disposition: 'new_records_only' }))).toBe(
      'invalid_argument',
    );
    expect(
      codeOf(() =>
        audits.append({
          ...base,
          fromMode: 'subjective_forgetting',
          toMode: 'complete_record',
          disposition: 'delete_factual_records',
        }),
      ),
    ).toBe('invalid_argument');
    expect(codeOf(() => audits.append({ ...base, actor: '   ' }))).toBe('invalid_argument');
    expect(codeOf(() => audits.append({ ...base, actor: 'a'.repeat(129) }))).toBe(
      'invalid_argument',
    );
    expect(codeOf(() => audits.append({ ...base, actor: 'bad\u0000actor' }))).toBe(
      'invalid_argument',
    );
    expect(codeOf(() => audits.append({ ...base, personaId: 'bad' as never }))).toBe(
      'invalid_identifier',
    );
    // Missing persona is rejected by the FK constraint mapped by the store.
    expect(codeOf(() => audits.append({ ...base, personaId: PERSONA_B as never }))).toBeDefined();
  });
});

describe('E4 persistence: adapter_registry scopes_json', () => {
  const ADAPTER = 'cli' as AdapterId;
  const SOURCE = 'cli.chat' as SourceId;

  function insertBase(
    repo: ReturnType<typeof createAdapterRegistryRepository>,
    extra: object = {},
  ) {
    return repo.insert({
      adapterId: ADAPTER,
      sources: [SOURCE],
      personaIds: [PERSONA],
      capabilityId: 'apt_test_0001',
      capabilityHash: CAP_HASH,
      createdAt: 10,
      expiresAt: 100,
      ...extra,
    });
  }

  it('defaults scopes to an empty array for legacy-shaped inserts', () => {
    const store = setup();
    const repo = createAdapterRegistryRepository(store);
    const row = insertBase(repo);
    expect(row.scopes).toStrictEqual([]);
  });

  it('persists controlled scopes, preserves them across rotation and validates rules', () => {
    const store = setup();
    const repo = createAdapterRegistryRepository(store);
    const row = insertBase(repo, { scopes: ['factual:gate'] });
    expect(row.scopes).toStrictEqual(['factual:gate']);
    const rotated = repo.rotate({
      adapterId: ADAPTER,
      capabilityId: 'apt_test_0002',
      capabilityHash: CAP_HASH_2,
      rotatedAt: 20,
      expiresAt: 200,
      previousCapabilityId: null,
      previousCapabilityHash: null,
      previousExpiresAt: null,
    });
    expect(rotated.scopes).toStrictEqual(['factual:gate']);
    expect(
      codeOf(() =>
        insertBase(repo, {
          adapterId: 'bw' as AdapterId,
          capabilityHash: CAP_HASH_2,
          capabilityId: 'apt_test_0003',
          scopes: ['bogus'],
        }),
      ),
    ).toBe('invalid_argument');
    expect(
      codeOf(() =>
        insertBase(repo, {
          adapterId: 'cw' as AdapterId,
          capabilityHash: 'c'.repeat(64),
          capabilityId: 'apt_test_0004',
          scopes: ['factual:gate', 'factual:gate'],
        }),
      ),
    ).toBe('invalid_argument');
    expect(
      codeOf(() =>
        insertBase(repo, {
          adapterId: 'dw' as AdapterId,
          capabilityHash: 'd'.repeat(64),
          capabilityId: 'apt_test_0005',
          personaIds: [PERSONA, PERSONA_B],
          scopes: ['factual:gate'],
        }),
      ),
    ).toBe('invalid_argument');
    expect(
      codeOf(() =>
        insertBase(repo, {
          adapterId: 'ew' as AdapterId,
          capabilityHash: 'e'.repeat(64),
          capabilityId: 'apt_test_0006',
          scopes: 'factual:gate' as never,
        }),
      ),
    ).toBe('invalid_argument');
  });

  it('keeps verifySchema green and rejects tampered scopes_json at the DB boundary', () => {
    const store = setup();
    expect(() => verifySchema(store)).not.toThrow();
    expect(
      codeOf(() =>
        databaseOf(store)
          .prepare(
            `INSERT INTO adapter_registry
               (adapter_id, status, sources_json, persona_ids_json, scopes_json, capability_id, capability_hash,
                created_at, expires_at, version)
             VALUES ('cli', 'active', '["cli.chat"]', '["psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC"]', '"x"', 'apt_test_0001', ?, 1, 2, 1)`,
          )
          .run(CAP_HASH),
      ),
    ).toBeDefined();
    expect(() => verifySchema(store)).not.toThrow();
  });
});
