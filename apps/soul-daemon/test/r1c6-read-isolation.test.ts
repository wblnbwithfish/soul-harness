/**
 * SH-013 E7.R1-C.6. Exercise the real E5 writer and E6 reader on one live
 * daemon. The second SQLite connection can commit while a fragment is being
 * opened. The injected timer lets reads observe committed, unfinished work.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import type { MemoryNodeId, MemoryReadResponse, PersonaId } from '@soul-harness/contracts';
import {
  createDeterministicEmbeddingProvider,
  createMemoryGraphService,
  createMemoryKeyProvider,
  createVolatileVectorIndexCache,
} from '@soul-harness/memory-graph';
import {
  createRepositories,
  forgetPersonaRecordsInTx,
  openStore,
  withWrite,
} from '@soul-harness/persistence';

import { API_TOKEN_FILE_NAME } from '../src/api/token.js';
import { loadConfig } from '../src/config.js';
import { SoulDaemon } from '../src/daemon.js';
import {
  createRecordingLogger,
  makeTempDir,
  removeTempDir,
  TEST_POLICY_ENV,
} from './helpers/harness.js';

const ORIGIN = 'http://127.0.0.1:18700';
const OLD = 'C6-旧片段-canary';
const NEW = 'C6-新片段-canary';
const OTHER = 'C6-独立人格-canary';
const cleanup: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  const errors: unknown[] = [];
  while (cleanup.length) {
    try {
      await cleanup.pop()?.();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length) throw new AggregateError(errors, 'C.6 cleanup failed');
});

interface Reader {
  readonly personaId: PersonaId;
  readonly adapterId: string;
  readonly capability: string;
}

async function fixture() {
  const dir = makeTempDir('sh-c6-');
  const config = loadConfig(
    {
      SOUL_DATA_DIR: dir,
      ...TEST_POLICY_ENV,
      SOUL_MEMORY_READ_RATE_BURST: '30',
      SOUL_INGRESS_BUFFER_TTL_MS: '60000',
    },
    process.cwd(),
  );
  const provider = createMemoryKeyProvider([]);
  const { logger, records } = createRecordingLogger();
  const time = { value: Date.now() };
  let pending: (() => void) | null = null;
  const daemon = new SoulDaemon({
    config,
    logger,
    keyProvider: provider,
    clock: () => new Date(time.value),
    scheduleMaintenance(run) {
      pending = run;
      return () => {
        pending = null;
      };
    },
  });
  cleanup.push(async () => {
    try {
      await daemon.stop();
    } finally {
      provider.destroyAll();
      removeTempDir(dir);
    }
  });
  expect((await daemon.start()).phase).toBe('RUNNING');
  const token = readFileSync(join(dir, API_TOKEN_FILE_NAME), 'utf8').trim();
  const store = openStore({ file: join(dir, 'soul.db') });
  cleanup.push(() => store.close());
  const repos = createRepositories(store);

  function tick(): void {
    if (pending === null) throw new Error('missing maintenance timer');
    const run = pending;
    pending = null;
    run();
  }
  tick();

  async function post<T>(path: string, bearer: string, body: unknown, status = 200): Promise<T> {
    const response = await fetch(ORIGIN + '/v1/' + path, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        authorization: 'Bearer ' + bearer,
        'content-type': 'application/json',
        connection: 'close',
      },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    expect(response.status, path).toBe(status);
    if (path.startsWith('memory/')) {
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(text).not.toContain('subjective:frg.');
      if (path !== 'memory/read') {
        for (const secret of [OLD, NEW, OTHER]) expect(text).not.toContain(secret);
      }
    }
    return JSON.parse(text) as T;
  }

  async function create(adapterId: string): Promise<Reader> {
    const {
      persona: { id: personaId },
    } = await post<{ persona: { id: PersonaId } }>(
      'personas',
      token,
      { displayName: adapterId },
      201,
    );
    await post(`personas/${personaId}/start`, token, {});
    const { capability } = await post<{ capability: string }>(
      'adapters',
      token,
      {
        adapterId,
        personaIds: [personaId],
        sources: ['cli.chat'],
        scopes: ['memory:read', 'memory:propose'],
        actor: 'operator',
        reason: 'C6',
      },
      201,
    );
    return { personaId, adapterId, capability };
  }

  async function write({ personaId, adapterId, capability }: Reader, text: string) {
    const { eventId } = await post<{ eventId: string }>(
      'stimuli',
      capability,
      {
        schema: 'soul.stimulus.input.v1',
        personaId,
        adapterId,
        source: 'cli.chat',
        adapterEventRef: randomUUID(),
        requestNonce: randomUUID(),
        payload: { kind: 'text.plain', version: 1, text: 'C6 admission' },
      },
      202,
    );
    const { version, epoch } = repos.personas.getById(personaId)!;
    const proposal = await post<{ status: string; nodeIds: MemoryNodeId[]; fragmentIds: string[] }>(
      'memory/propose',
      capability,
      {
        personaId,
        sourceEventId: eventId,
        baseVersion: version,
        baseEpoch: epoch,
        nodes: [{ tempId: 'n1', kind: 'Experience', text }],
        edges: [],
      },
    );
    expect(proposal.status).toBe('committed');
    expect(proposal.nodeIds).toHaveLength(1);
    expect(proposal.fragmentIds).toHaveLength(1);
    const row = repos.memoryKeyLedger
      .listByPersona(personaId)
      .find((item) => item.ownerId === proposal.fragmentIds[0]);
    expect(row?.state).toBe('active');
    return {
      node: proposal.nodeIds[0]!,
      fragment: proposal.fragmentIds[0]!,
      key: { personaId, domain: 'subjective', keyPointer: row!.keyPointer } as const,
    };
  }

  function read({ personaId, capability }: Reader, node?: MemoryNodeId) {
    return post<MemoryReadResponse>('memory/read', capability, {
      personaId,
      ...(node === undefined ? { seedMode: 'baseline' } : { seedNodeIds: [node] }),
    });
  }

  function checkLogs() {
    const logs = JSON.stringify(records);
    expect(logs).toContain('memory_read_completed');
    for (const value of [OLD, NEW, OTHER, 'subjective:frg.', token])
      expect(logs).not.toContain(value);
  }

  return {
    provider,
    store,
    repos,
    time,
    tick,
    create,
    write,
    read,
    checkLogs,
    forget: (personaId: PersonaId, status = 200) =>
      post('memory/forget', token, { personaId }, status),
    deny: (reader: Reader, personaId: PersonaId) =>
      post('memory/read', reader.capability, { personaId, seedMode: 'baseline' }, 403),
  };
}

function expectEmpty(
  response: MemoryReadResponse,
  personaId: PersonaId,
  epoch: number,
  version: number,
) {
  expect(response.baseVersion).toBe(version);
  expect(response.activeSet).toStrictEqual({
    personaId,
    baseEpoch: epoch,
    nodes: [],
    edges: [],
    fragments: [],
  });
  expect(response.fragmentBudget).toMatchObject({ returnedBytes: 0, returnedFragments: 0 });
  for (const secret of [OLD, NEW, OTHER]) expect(JSON.stringify(response)).not.toContain(secret);
}

function expectText(response: MemoryReadResponse, text: string, epoch: number) {
  expect(response.activeSet.baseEpoch).toBe(epoch);
  expect(response.activeSet.fragments.map((fragment) => fragment.text)).toEqual([text]);
  for (const other of [OLD, NEW, OTHER]) {
    if (text !== other) expect(JSON.stringify(response)).not.toContain(other);
  }
}

describe('C.6 real daemon read isolation', { timeout: 30_000 }, () => {
  it('C-15: discards an in-flight fragment if a second connection forgets during key resolution', async () => {
    const f = await fixture();
    const a = await f.create('c6-race');
    const old = await f.write(a, OLD);
    expectText(await f.read(a, old.node), OLD, 1);
    const resolve = f.provider.resolveKey.bind(f.provider);
    let committed = false;
    f.provider.resolveKey = (key) => {
      if (!committed && key.keyPointer === old.key.keyPointer) {
        // getFragment has already fetched the ciphertext. Commit a real forget
        // before the provider supplies the still-live key for this exact row.
        const result = withWrite(f.store, (tx) =>
          forgetPersonaRecordsInTx(tx, {
            personaId: a.personaId,
            now: f.time.value,
          }),
        );
        committed = result !== null;
      }
      return resolve(key);
    };
    const raced = await f.read(a, old.node);
    expect(committed).toBe(true);
    const current = f.repos.personas.getById(a.personaId)!;
    expect(current.epoch).toBe(2);
    expect(f.repos.memoryKeyLedger.getByPointer(a.personaId, old.key.keyPointer)?.state).toBe(
      'pending_destroy',
    );
    expect(JSON.stringify(raced).includes(OLD), 'old plaintext escaped the read in flight').toBe(
      false,
    );
    expectEmpty(raced, a.personaId, 2, current.version);
    expectEmpty(await f.read(a), a.personaId, 2, current.version);
    f.checkLogs();
  });

  it('C-15: repeated explicit and baseline reads cannot resurrect a forgotten persona or cross bindings', async () => {
    const f = await fixture();
    const a = await f.create('c6-first');
    const b = await f.create('c6-other');
    const old = await f.write(a, OLD);
    const other = await f.write(b, OTHER);
    expectText(await f.read(a, old.node), OLD, 1);
    expectText(await f.read(a), OLD, 1);
    expectText(await f.read(b, other.node), OTHER, 1);
    const before = f.repos.personas.getById(a.personaId)!;
    const otherBefore = f.repos.personas.getById(b.personaId);
    expect(await f.forget(a.personaId)).toMatchObject({
      epoch: 2,
      version: before.version + 1,
      deletedNodes: 1,
      deletedFragments: 1,
      invalidatedKeys: 1,
    });
    for (const seed of [old.node, undefined, other.node, old.node]) {
      expectEmpty(await f.read(a, seed), a.personaId, 2, before.version + 1);
    }
    expect(await f.deny(b, a.personaId)).toMatchObject({ error: { code: 'untrusted_source' } });
    expectText(await f.read(b), OTHER, 1);
    expect(f.repos.personas.getById(b.personaId)).toEqual(otherBefore);
    expect(f.repos.memoryKeyLedger.getByPointer(a.personaId, old.key.keyPointer)?.state).toBe(
      'destroyed',
    );
    expect(f.repos.memoryForgetAftercare.get(a.personaId, 2)).toBeNull();
    f.checkLogs();
  });

  it('C-16: a separate failed index cannot bypass the authoritative HTTP read', async () => {
    const f = await fixture();
    const a = await f.create('c6-index');
    const old = await f.write(a, OLD);
    // The test owns this index. It is deliberately never registered on the daemon.
    const cache = createVolatileVectorIndexCache();
    cleanup.push(() => cache.close());
    const service = createMemoryGraphService({ store: f.store, keyProvider: f.provider });
    const embedder = createDeterministicEmbeddingProvider();
    const before = await f.read(a);
    const input = { service, personaId: a.personaId, baseEpoch: before.activeSet.baseEpoch };
    const retained = cache.refresh(input);
    expect(retained.search(embedder.embed(OLD))[0]?.fragmentId).toBe(old.fragment);
    expect(await f.forget(a.personaId)).toMatchObject({ epoch: 2, invalidatedDerivedIndexes: 0 });
    // A stale standalone index exists until its owner invalidates it.
    expect(retained.search(embedder.embed(OLD))[0]?.fragmentId).toBe(old.fragment);
    expectEmpty(await f.read(a, old.node), a.personaId, 2, before.baseVersion + 1);
    retained.close = () => {
      throw new Error('injected close failure');
    };
    expect(() => cache.invalidatePersona(a.personaId)).toThrow();
    expect(retained.closed).toBe(true);
    const fresh = await f.write(a, NEW);
    const next = { ...input, baseEpoch: (await f.read(a)).activeSet.baseEpoch };
    expect(() =>
      cache.refresh({
        ...next,
        embeddingProvider: {
          ...embedder,
          embed() {
            throw new Error('build failed');
          },
        },
      }),
    ).toThrow();
    expect(cache.get(a.personaId)).toBeNull();
    expectEmpty(await f.read(a, old.node), a.personaId, 2, before.baseVersion + 1);
    expectText(await f.read(a), NEW, 2);
    expect(
      cache
        .refresh(next)
        .search(embedder.embed(NEW))
        .map((hit) => hit.fragmentId),
    ).toEqual([fresh.fragment]);
    f.checkLogs();
  });

  it('C-17/18: delayed destruction and a busy checkpoint preserve new keys and another persona', async () => {
    const f = await fixture();
    const a = await f.create('c6-retry');
    const b = await f.create('c6-keep');
    const old = await f.write(a, OLD);
    const other = await f.write(b, OTHER);
    expectText(await f.read(a), OLD, 1);
    const invalidate = f.provider.invalidate.bind(f.provider);
    f.provider.invalidate = () => {
      throw new Error(OLD);
    };
    // A real pinned snapshot blocks TRUNCATE through SQLite's busy timeout.
    const reader = new DatabaseSync(f.store.file);
    try {
      reader.exec('BEGIN');
      reader.prepare('SELECT count(*) FROM memory_fragments').get();
      expect(await f.forget(a.personaId, 500)).toStrictEqual({
        error: { code: 'internal_error', message: 'internal error' },
      });
    } finally {
      reader.close();
      f.provider.invalidate = invalidate;
    }
    const { memoryKeyLedger: ledger, memoryForgetAftercare: aftercare } = f.repos;
    const pending = aftercare.get(a.personaId, 2);
    expect(pending).toMatchObject({
      stepsPending: 'checkpoint',
      attempts: 1,
      lastErrorCode: 'wal_checkpoint_busy',
    });
    expect(ledger.getByPointer(a.personaId, old.key.keyPointer)).toMatchObject({
      state: 'pending_destroy',
      attemptCount: 1,
    });
    const liveKey = f.provider.resolveKey(old.key);
    try {
      expect(liveKey).toHaveLength(32);
    } finally {
      liveKey.fill(0);
    }
    const after = f.repos.personas.getById(a.personaId)!;
    expectEmpty(await f.read(a, old.node), a.personaId, 2, after.version);
    expectEmpty(await f.read(a), a.personaId, 2, after.version);
    const fresh = await f.write(a, NEW);
    expect(fresh.key.keyPointer).not.toBe(old.key.keyPointer);
    expectText(await f.read(a, fresh.node), NEW, 2);
    const due = pending?.nextAttemptAt;
    if (due == null) throw new Error('missing checkpoint deadline');
    f.time.value = due - 1;
    f.tick();
    expect(ledger.getByPointer(a.personaId, old.key.keyPointer)?.state).toBe('destroyed');
    expect(() => f.provider.resolveKey(old.key)).toThrowError(
      expect.objectContaining({ code: 'memory_key_invalidated' }),
    );
    expect(aftercare.get(a.personaId, 2)).toEqual(pending);
    f.time.value = due;
    f.tick();
    expect(aftercare.get(a.personaId, 2)).toBeNull();
    expect(f.repos.personas.getById(a.personaId)?.epoch).toBe(2);
    for (const { key } of [fresh, other]) {
      expect(ledger.getByPointer(key.personaId, key.keyPointer)?.state).toBe('active');
    }
    expectEmpty(await f.read(a, old.node), a.personaId, 2, after.version);
    expectText(await f.read(a), NEW, 2);
    expectText(await f.read(a, fresh.node), NEW, 2);
    expectText(await f.read(b, other.node), OTHER, 1);
    f.checkLogs();
  });
});
