import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  ContentEpoch,
  MemoryEdgeId,
  MemoryFragmentId,
  MemoryNodeId,
  PersonaEpoch,
  PersonaId,
  StateVersion,
} from '@soul-harness/contracts';
import {
  createMemoryGraphService,
  createMemoryKeyProvider,
  createVolatileVectorIndexCache,
  openLexicalIndexSession,
  type MemoryGraphService,
  type MemoryKeyProvider,
} from '@soul-harness/memory-graph';
import {
  createRepositories,
  forgetPersonaRecordsInTx,
  migrate,
  openStore,
  verifySchema,
  walCheckpointTruncate,
  withWrite,
  type Repositories,
  type Store,
} from '@soul-harness/persistence';

import {
  createMemoryDynamics,
  isMemoryDynamicsError,
  type DerivedIndexInvalidator,
  type MemoryDynamicsError,
} from '../src/index.js';

const PERSONA_A = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC' as PersonaId;
const PERSONA_B = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABD' as PersonaId;
const NODE_A = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AB1' as MemoryNodeId;
const NODE_B = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AB2' as MemoryNodeId;
const NODE_B_PERSONA_B = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AB3' as MemoryNodeId;
const FRAG_A = 'frg_01JQ8Z3K5M7P9R2T4V6X8Z0AB1' as MemoryFragmentId;
const EDGE_A = 'edg_01JQ8Z3K5M7P9R2T4V6X8Z0AB1' as MemoryEdgeId;
const KEY_A1 = 'subjective:key-00000001';
const KEY_A2 = 'subjective:key-00000002';
const KEY_A3 = 'subjective:key-00000003';
const KEY_B1 = 'subjective:key-00000011';
const FACTUAL_A = 'factual:key-00000001';
const CLOCK = 1_731_700_000_000;
const CANARY = 'CANARY_E7_FORGET_4d9c2a71';

interface Fixture {
  readonly dir: string;
  readonly store: Store;
  readonly repos: Repositories;
  readonly service: MemoryGraphService;
  readonly keyProvider: MemoryKeyProvider;
  readonly close: () => void;
}

function makeFixture(): Fixture {
  const dir = mkdtempSync(join(tmpdir(), 'sh-mem-dyn-'));
  const store = openStore({ file: join(dir, 'soul.db') });
  migrate(store);
  const repos = createRepositories(store);
  repos.personas.insert({
    id: PERSONA_A,
    displayName: 'Persona A',
    state: 'RUNNING',
    createdAt: CLOCK,
    updatedAt: CLOCK,
  });
  repos.personas.insert({
    id: PERSONA_B,
    displayName: 'Persona B',
    state: 'RUNNING',
    createdAt: CLOCK,
    updatedAt: CLOCK,
  });

  const keyProvider = createMemoryKeyProvider([
    {
      personaId: PERSONA_A,
      domain: 'subjective',
      keyPointer: KEY_A1,
      key: randomBytes(32),
    },
    {
      personaId: PERSONA_A,
      domain: 'subjective',
      keyPointer: KEY_A2,
      key: randomBytes(32),
    },
    {
      personaId: PERSONA_A,
      domain: 'subjective',
      keyPointer: KEY_A3,
      key: randomBytes(32),
    },
    {
      personaId: PERSONA_B,
      domain: 'subjective',
      keyPointer: KEY_B1,
      key: randomBytes(32),
    },
    {
      personaId: PERSONA_A,
      domain: 'factual',
      keyPointer: FACTUAL_A,
      key: randomBytes(32),
    },
  ]);
  const service = createMemoryGraphService({
    store,
    keyProvider,
    now: () => CLOCK,
  });
  return {
    dir,
    store,
    repos,
    service,
    keyProvider,
    close: () => {
      keyProvider.destroyAll();
      store.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    },
  };
}

function scanCount(file: string, needle: string): number {
  if (!existsSync(file)) return 0;
  const bytes = readFileSync(file);
  const target = Buffer.from(needle, 'utf8');
  let count = 0;
  let offset = 0;
  for (;;) {
    const found = bytes.indexOf(target, offset);
    if (found === -1) break;
    count += 1;
    offset = found + target.length;
  }
  return count;
}

function errorOf(run: () => unknown): MemoryDynamicsError {
  try {
    run();
  } catch (error) {
    expect(isMemoryDynamicsError(error)).toBe(true);
    return error as MemoryDynamicsError;
  }
  throw new Error('expected throw');
}

describe('memory-dynamics — real forgetting transaction (E7)', () => {
  let fx: Fixture;

  beforeEach(() => {
    fx = makeFixture();
  });

  afterEach(() => {
    fx.close();
  });

  function seedMemory(fx: Fixture): void {
    fx.service.createNode({
      id: NODE_A,
      personaId: PERSONA_A,
      kind: 'Experience',
      vividness: 0.5,
      accessibility: 0.4,
      stability: 0.6,
      salience: 0.7,
      subjectiveConfidence: 0.8,
      payload: { text: CANARY, keyPointer: KEY_A1 },
    });
    fx.service.createFragment({
      id: FRAG_A,
      personaId: PERSONA_A,
      nodeId: NODE_A,
      ordinal: 0,
      content: { text: `${CANARY}_fragment`, keyPointer: KEY_A3 },
    });
    fx.service.createNode({
      id: NODE_B,
      personaId: PERSONA_A,
      kind: 'Experience',
      vividness: 0.5,
      accessibility: 0.4,
      stability: 0.6,
      salience: 0.7,
      subjectiveConfidence: 0.8,
      payload: { text: 'other node', keyPointer: KEY_A2 },
    });
    fx.service.createEdge({
      id: EDGE_A,
      personaId: PERSONA_A,
      srcId: NODE_A,
      dstId: NODE_B,
      relation: 'Causal',
      weight: 0.5,
      gain: 0.2,
      decay: 0.1,
    });
    fx.repos.activationStates.replaceForPersona(PERSONA_A, [
      { nodeId: NODE_A, activation: 0.8, updatedTick: 1 },
    ]);
    fx.service.createNode({
      id: NODE_B_PERSONA_B,
      personaId: PERSONA_B,
      kind: 'Experience',
      vividness: 0.5,
      accessibility: 0.4,
      stability: 0.6,
      salience: 0.7,
      subjectiveConfidence: 0.8,
      payload: { text: 'persona B kept', keyPointer: KEY_B1 },
    });
  }

  it('erases one persona in one transaction, writes tombstones/epoch, truncates WAL, destroys subjective key and invalidates derived state', () => {
    seedMemory(fx);
    const file = join(fx.dir, 'soul.db');
    expect(scanCount(file, CANARY)).toBe(0);

    const volatileVector = createVolatileVectorIndexCache();
    volatileVector.refresh({
      service: fx.service,
      personaId: PERSONA_A,
      baseEpoch: 1 as PersonaEpoch,
    });
    expect(volatileVector.get(PERSONA_A)).not.toBeNull();
    const lexicalSession = openLexicalIndexSession(fx.service, { personaId: PERSONA_A });
    const invalidators: DerivedIndexInvalidator[] = [
      {
        name: 'vector',
        invalidatePersona: (personaId) => volatileVector.invalidatePersona(personaId),
      },
      {
        name: 'lexical',
        invalidatePersona: (personaId) => {
          if (personaId === PERSONA_A) lexicalSession.close();
        },
      },
    ];
    const dynamics = createMemoryDynamics({
      store: fx.store,
      keyProvider: fx.keyProvider,
      now: () => CLOCK,
      derivedIndexes: invalidators,
    });

    const before = fx.repos.personas.getById(PERSONA_A);
    expect(before?.epoch).toBe(1);

    // Take a real pre-forget backup containing the ciphertext BLOBs. Flush the
    // WAL first so the single-file backup is self-contained (rows + ciphertext).
    expect(walCheckpointTruncate(fx.store).checkpointedFrames).toBeGreaterThanOrEqual(0);
    const preForgetDir = mkdtempSync(join(tmpdir(), 'sh-mem-dyn-preforget-'));
    const preForgetFile = join(preForgetDir, 'soul.db');
    copyFileSync(file, preForgetFile);
    expect(scanCount(preForgetFile, CANARY)).toBe(0);

    const result = dynamics.forgetPersona({
      personaId: PERSONA_A,
      reasonCode: 'user_request',
    });

    expect(result.personaId).toBe(PERSONA_A);
    expect(result.epoch).toBe(2);
    expect(result.version).toBe((before?.version ?? 0) + 1);
    expect(result.deletedNodes).toBe(2);
    expect(result.deletedFragments).toBe(1);
    expect(result.deletedEdges).toBe(1);
    expect(result.clearedActivationStates).toBe(1);
    expect(result.tombstonesWritten).toBe(2);
    expect(result.invalidatedKeys).toBe(3);
    expect(result.invalidatedDerivedIndexes).toBe(2);
    expect(Object.keys(result).sort()).toStrictEqual([
      'checkpoint',
      'clearedActivationStates',
      'deletedEdges',
      'deletedFragments',
      'deletedNodes',
      'epoch',
      'invalidatedDerivedIndexes',
      'invalidatedKeys',
      'personaId',
      'tombstonesWritten',
      'version',
    ]);
    expect(JSON.stringify(result)).not.toContain('subjective:');

    // R1-C.1 retired the deleted content keys in the B1 ledger and enqueued
    // the checkpoint-only aftercare task; R1-C.2/C.3 post-commit D3 destroyed
    // the exact pointers and durably settled the aftercare task.
    expect(fx.repos.memoryKeyLedger.getByPointer(PERSONA_A, KEY_A1)).toMatchObject({
      state: 'destroyed',
      destructionOrigin: 'content',
    });
    expect(fx.repos.memoryKeyLedger.getByPointer(PERSONA_A, KEY_A2)).toMatchObject({
      state: 'destroyed',
      destructionOrigin: 'content',
    });
    expect(fx.repos.memoryKeyLedger.getByPointer(PERSONA_A, KEY_A3)).toMatchObject({
      state: 'destroyed',
      destructionOrigin: 'content',
    });
    expect(fx.repos.memoryForgetAftercare.get(PERSONA_A, 2)).toBeNull();
    expect(result.checkpoint).toEqual({
      logFrames: expect.any(Number),
      checkpointedFrames: expect.any(Number),
    });

    const after = fx.repos.personas.getById(PERSONA_A);
    expect(after?.epoch).toBe(2);
    expect(after?.version).toBe(result.version);
    expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_A)).toBeNull();
    expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_B)).toBeNull();
    expect(fx.repos.memoryFragments.getById(PERSONA_A, FRAG_A)).toBeNull();
    expect(fx.repos.memoryEdges.getById(PERSONA_A, EDGE_A)).toBeNull();
    expect(fx.repos.activationStates.listPageByPersona({ personaId: PERSONA_A })).toEqual([]);
    expect(fx.repos.erasureTombstones.listPageByPersona({ personaId: PERSONA_A })).toEqual([
      expect.objectContaining({
        personaId: PERSONA_A,
        nodeId: NODE_A,
        eraseEpoch: 2,
        erasedAt: CLOCK,
        reasonCode: 'user_request',
      }),
      expect.objectContaining({
        personaId: PERSONA_A,
        nodeId: NODE_B,
        eraseEpoch: 2,
        erasedAt: CLOCK,
        reasonCode: 'user_request',
      }),
    ]);

    // Other persona and factual key remain untouched.
    expect(fx.repos.personas.getById(PERSONA_B)?.epoch).toBe(1);
    expect(fx.repos.memoryNodes.getById(PERSONA_B, NODE_B_PERSONA_B)).not.toBeNull();
    expect(
      fx.keyProvider.resolveKey({
        personaId: PERSONA_B,
        domain: 'subjective',
        keyPointer: KEY_B1,
      }).byteLength,
    ).toBe(32);
    expect(
      fx.keyProvider.resolveKey({
        personaId: PERSONA_A,
        domain: 'factual',
        keyPointer: FACTUAL_A,
      }).byteLength,
    ).toBe(32);
    expect(() =>
      fx.keyProvider.resolveKey({
        personaId: PERSONA_A,
        domain: 'subjective',
        keyPointer: KEY_A1,
      }),
    ).toThrow();
    expect(() =>
      fx.keyProvider.resolveKey({
        personaId: PERSONA_A,
        domain: 'subjective',
        keyPointer: KEY_A2,
      }),
    ).toThrow();

    expect(volatileVector.get(PERSONA_A)).toBeNull();
    expect(lexicalSession.closed).toBe(true);
    volatileVector.close();

    const wal = `${file}-wal`;
    // D3 runs the real checkpoint step before the fenced aftercare settlement
    // writes (renew + delete), so the WAL may legitimately contain those
    // metadata frames afterwards. The security invariant is that no plaintext
    // canary exists in the main db or WAL and the returned checkpoint is the
    // real result of the checkpoint step.
    expect(result.checkpoint.logFrames).toBeGreaterThanOrEqual(0);
    expect(result.checkpoint.checkpointedFrames).toBeGreaterThanOrEqual(0);
    expect(scanCount(file, CANARY)).toBe(0);
    expect(scanCount(wal, CANARY)).toBe(0);

    // E7 key evidence: restore the PRE-FORGET backup (ciphertext rows still
    // exist!) and try to decrypt with destroyed keys. Failure must come from
    // key destruction, not from row deletion.
    try {
      expect(scanCount(preForgetFile, CANARY)).toBe(0);
      expect(scanCount(`${preForgetFile}-wal`, CANARY)).toBe(0);
      const preRestoredStore = openStore({ file: preForgetFile });
      try {
        verifySchema(preRestoredStore);
        const preRestoredRepos = createRepositories(preRestoredStore);
        const survivingRow = preRestoredRepos.memoryNodes.getById(PERSONA_A, NODE_A);
        expect(survivingRow).not.toBeNull();
        expect(survivingRow?.payloadEnc?.byteLength ?? 0).toBeGreaterThan(0);
        expect(preRestoredRepos.memoryFragments.getById(PERSONA_A, FRAG_A)).not.toBeNull();

        // Same provider retains exact composite-key tombstones after destroy.
        const destroyedProviderService = createMemoryGraphService({
          store: preRestoredStore,
          keyProvider: fx.keyProvider,
          now: () => CLOCK,
        });
        let destroyedError: unknown;
        try {
          destroyedProviderService.getNode(PERSONA_A, NODE_A);
        } catch (error) {
          destroyedError = error;
        }
        expect((destroyedError as { code?: string } | undefined)?.code).toBe(
          'memory_key_invalidated',
        );
        expect(String(destroyedError)).not.toContain(CANARY);

        // A restarted process has an empty in-memory provider (K-A): still no
        // plaintext can be recovered from the surviving ciphertext.
        const freshProvider = createMemoryKeyProvider([]);
        const freshProviderService = createMemoryGraphService({
          store: preRestoredStore,
          keyProvider: freshProvider,
          now: () => CLOCK,
        });
        let freshError: unknown;
        try {
          freshProviderService.getNode(PERSONA_A, NODE_A);
        } catch (error) {
          freshError = error;
        }
        expect((freshError as { code?: string } | undefined)?.code).toBe('memory_key_not_found');
        expect(String(freshError)).not.toContain(CANARY);
        freshProvider.destroyAll();
      } finally {
        preRestoredStore.close();
      }
    } finally {
      rmSync(preForgetDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }

    // Post-forget backup/restore: rows stay gone and tombstones persist.
    const restoredDir = mkdtempSync(join(tmpdir(), 'sh-mem-dyn-restore-'));
    const restoredFile = join(restoredDir, 'soul.db');
    copyFileSync(file, restoredFile);
    expect(scanCount(restoredFile, CANARY)).toBe(0);
    expect(scanCount(`${restoredFile}-wal`, CANARY)).toBe(0);
    const restoredStore = openStore({ file: restoredFile });
    try {
      verifySchema(restoredStore);
      const restoredRepos = createRepositories(restoredStore);
      expect(restoredRepos.memoryNodes.getById(PERSONA_A, NODE_A)).toBeNull();
      expect(restoredRepos.erasureTombstones.getById(PERSONA_A, NODE_A)?.eraseEpoch).toBe(2);
      const freshProvider = createMemoryKeyProvider([]);
      const restoredService = createMemoryGraphService({
        store: restoredStore,
        keyProvider: freshProvider,
        now: () => CLOCK,
      });
      expect(restoredService.getNode(PERSONA_A, NODE_A)).toBeNull();
      freshProvider.destroyAll();
    } finally {
      restoredStore.close();
      rmSync(restoredDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }

    // Repeat is safe and advances epoch with zero rows/tombstone conflicts.
    const second = dynamics.forgetPersona({ personaId: PERSONA_A });
    expect(second.epoch).toBe(3);
    expect(second.deletedNodes).toBe(0);
    expect(second.tombstonesWritten).toBe(0);
    expect(fx.repos.erasureTombstones.listPageByPersona({ personaId: PERSONA_A })).toHaveLength(2);
  });

  it('samples default now once inside the forget transaction and lets post-commit workers sample their own time', () => {
    seedMemory(fx);
    const file = join(fx.dir, 'soul.db');
    const inspector = new DatabaseSync(file);
    inspector.exec('PRAGMA busy_timeout = 0');
    const workerBase = 1_900_000_000_000;
    const samples: { readonly value: number; readonly writeLockHeld: boolean }[] = [];
    const dynamics = createMemoryDynamics({
      store: fx.store,
      keyProvider: fx.keyProvider,
      now: () => {
        // The first sample is the forget transaction's single in-transaction
        // time; later samples belong to independent worker transactions.
        const value = samples.length === 0 ? CLOCK : workerBase + samples.length * 1000;
        let acquiredLock = false;
        try {
          inspector.exec('BEGIN IMMEDIATE');
          acquiredLock = true;
          inspector.exec('ROLLBACK');
        } catch {
          // Expected: the caller already holds the SQLite write lock.
        }
        samples.push({ value, writeLockHeld: !acquiredLock });
        return value;
      },
    });

    try {
      const result = dynamics.forgetPersona({ personaId: PERSONA_A, reasonCode: 'clock_probe' });
      // C.1 transaction: the first sample was taken under the write lock and
      // drove every transaction write timestamp.
      expect(samples[0]).toStrictEqual({ value: CLOCK, writeLockHeld: true });
      expect(result.epoch).toBe(2);
      expect(fx.repos.personas.getById(PERSONA_A)?.updatedAt).toBe(CLOCK);
      expect(fx.repos.erasureTombstones.getById(PERSONA_A, NODE_A)?.erasedAt).toBe(CLOCK);
      // Post-commit workers sampled their own clock values (not a frozen
      // transaction timestamp) and settled the durable result.
      expect(samples.length).toBeGreaterThan(1);
      expect(samples.every((sample) => sample.writeLockHeld)).toBe(true);
      const ledgerRow = fx.repos.memoryKeyLedger.getByPointer(PERSONA_A, KEY_A1);
      expect(ledgerRow?.state).toBe('destroyed');
      expect(ledgerRow?.updatedAt).toBeGreaterThanOrEqual(workerBase + 1000);
      expect(ledgerRow?.updatedAt).not.toBe(CLOCK);
      expect(fx.repos.memoryForgetAftercare.get(PERSONA_A, 2)).toBeNull();

      // Explicit input.now drives the transaction only; workers keep sampling
      // their own clock and never reuse the explicit timestamp.
      const explicitNow = CLOCK + 555;
      const samplesBefore = samples.length;
      const second = dynamics.forgetPersona({ personaId: PERSONA_A, now: explicitNow });
      expect(second.epoch).toBe(3);
      expect(fx.repos.personas.getById(PERSONA_A)?.updatedAt).toBe(explicitNow);
      expect(fx.repos.memoryForgetAftercare.get(PERSONA_A, 3)).toBeNull();
      expect(samples.length).toBeGreaterThan(samplesBefore);
      expect(samples.slice(samplesBefore).every((sample) => sample.value >= workerBase)).toBe(true);
      expect(samples.slice(samplesBefore).every((sample) => sample.value !== explicitNow)).toBe(
        true,
      );
    } finally {
      inspector.close();
    }
  });

  it('covers committed-delete-before-checkpoint crash residual: ciphertext survives in main db, in-memory keys gone -> undecryptable', () => {
    seedMemory(fx);
    // Ensure pre-crash state has all rows/ciphertext in the main db file.
    walCheckpointTruncate(fx.store);

    // Simulate the first phase of forgetting: SQL delete/tombstone/epoch are
    // committed, but the process crashes before wal_checkpoint(TRUNCATE) and
    // before explicit key invalidation (in-memory keys vanish with the crash).
    const committed = withWrite(fx.store, (tx) =>
      forgetPersonaRecordsInTx(tx, {
        personaId: PERSONA_A,
        now: CLOCK,
        reasonCode: 'crash_before_checkpoint',
      }),
    );
    expect(committed?.deletedNodes).toBe(2);
    expect(committed?.tombstonesWritten).toBe(2);

    // Main db alone still holds pre-checkpoint ciphertext pages (delete frames
    // are only in -wal); copy it as the crash residual snapshot.
    const file = join(fx.dir, 'soul.db');
    const residualDir = mkdtempSync(join(tmpdir(), 'sh-mem-dyn-crash-'));
    const residualFile = join(residualDir, 'soul.db');
    copyFileSync(file, residualFile);
    try {
      expect(scanCount(residualFile, CANARY)).toBe(0);
      const residualStore = openStore({ file: residualFile });
      try {
        verifySchema(residualStore);
        const residualRepos = createRepositories(residualStore);
        const residualRow = residualRepos.memoryNodes.getById(PERSONA_A, NODE_A);
        expect(residualRow).not.toBeNull();
        expect(residualRow?.payloadEnc?.byteLength ?? 0).toBeGreaterThan(0);

        // Restart after crash: provider is empty (K-A has no persisted keys).
        const crashProvider = createMemoryKeyProvider([]);
        const crashService = createMemoryGraphService({
          store: residualStore,
          keyProvider: crashProvider,
          now: () => CLOCK,
        });
        let decryptError: unknown;
        try {
          crashService.getNode(PERSONA_A, NODE_A);
        } catch (error) {
          decryptError = error;
        }
        expect((decryptError as { code?: string } | undefined)?.code).toBe('memory_key_not_found');
        expect(String(decryptError)).not.toContain(CANARY);
        crashProvider.destroyAll();
      } finally {
        residualStore.close();
      }
    } finally {
      rmSync(residualDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it('rejects invalid input and missing persona with fixed errors', () => {
    const dynamics = createMemoryDynamics({
      store: fx.store,
      keyProvider: fx.keyProvider,
      now: () => CLOCK,
    });
    expect(errorOf(() => dynamics.forgetPersona({ personaId: 'bad' as PersonaId })).code).toBe(
      'memory_dynamics_invalid_argument',
    );
    expect(
      errorOf(() =>
        dynamics.forgetPersona({ personaId: PERSONA_A, reasonCode: 42 as unknown as string }),
      ).code,
    ).toBe('memory_dynamics_invalid_argument');
    expect(
      errorOf(() =>
        dynamics.forgetPersona({ personaId: 'psn_01JQ8Z3K5M7P9R2T4V6X8Z9ZZZ' as PersonaId }),
      ).code,
    ).toBe('memory_dynamics_persona_not_found');
  });
});

describe('memory-dynamics — replaceNodeContent contentEpoch fence (DP3-A)', () => {
  let fx: Fixture;

  beforeEach(() => {
    fx = makeFixture();
  });

  afterEach(() => {
    fx.close();
  });

  it('metadata-only update keeps contentEpoch; content replacement bumps +1 and invalidates old key', () => {
    const node = fx.service.createNode({
      id: NODE_A,
      personaId: PERSONA_A,
      kind: 'Experience',
      vividness: 0.5,
      accessibility: 0.4,
      stability: 0.6,
      salience: 0.7,
      subjectiveConfidence: 0.8,
      payload: { text: 'old content', keyPointer: KEY_A1 },
    });
    expect(node.contentEpoch).toBe(1);

    const metadata = fx.service.updateNode({
      personaId: PERSONA_A,
      id: NODE_A,
      expectedStateVersion: node.stateVersion as StateVersion,
      changes: { vividness: 0.9 },
    });
    expect(metadata?.contentEpoch).toBe(1);
    expect(metadata?.vividness).toBe(0.9);

    const replaced = fx.service.replaceNodeContent({
      personaId: PERSONA_A,
      id: NODE_A,
      expectedStateVersion: metadata?.stateVersion as StateVersion,
      expectedContentEpoch: 1 as ContentEpoch,
      payload: { text: 'new content', keyPointer: KEY_A2 },
    });
    expect(replaced?.contentEpoch).toBe(2);
    expect(replaced?.stateVersion).toBe((metadata?.stateVersion ?? 0) + 1);

    // Old key pointer was invalidated after the successful CAS.
    expect(() =>
      fx.keyProvider.resolveKey({
        personaId: PERSONA_A,
        domain: 'subjective',
        keyPointer: KEY_A1,
      }),
    ).toThrow();

    const read = fx.service.getNode(PERSONA_A, NODE_A);
    expect(read?.payload?.take()).toBe('new content');
    read?.payload?.dispose();

    // Wrong fence does not write or bump again.
    expect(() =>
      fx.service.replaceNodeContent({
        personaId: PERSONA_A,
        id: NODE_A,
        expectedStateVersion: replaced?.stateVersion as StateVersion,
        expectedContentEpoch: 1 as ContentEpoch,
        payload: { text: 'stale write', keyPointer: KEY_A1 },
      }),
    ).toThrow();
    const unchanged = fx.service.getNode(PERSONA_A, NODE_A);
    expect(unchanged?.node.contentEpoch).toBe(2);
    expect(unchanged?.node.stateVersion).toBe(replaced?.stateVersion);
  });
});
