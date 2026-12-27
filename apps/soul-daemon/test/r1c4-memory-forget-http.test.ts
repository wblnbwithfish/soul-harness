/**
 * SH-013 E7.R1-C.4 — real HTTP mapping for post-commit D3 failures.
 *
 * Real SQLite + real memory-dynamics service + Fastify inject; asserts the
 * public error envelope and that internal classification never downgrades an
 * internal failure into invalid_request.
 */

import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterEach, describe, expect, it } from 'vitest';
import type { MemoryNodeId, PersonaId } from '@soul-harness/contracts';
import {
  createMemoryGraphService,
  createMemoryKeyProvider,
  type KeyProvider,
  type MemoryKeyProvider,
} from '@soul-harness/memory-graph';
import {
  createRepositories,
  migrate,
  openStore,
  type Repositories,
  type Store,
} from '@soul-harness/persistence';
import {
  createMemoryDynamics,
  type DerivedIndexInvalidator,
  type MaintenanceLogFields,
  type MemoryDynamicsService,
  type MemoryMaintenanceLogger,
} from '@soul-harness/memory-dynamics';

import type { DaemonApi } from '../src/api/daemon-api.js';
import { createLocalApiServer, type LocalApiServer } from '../src/api/server.js';
import type { ApiTokenVerifier } from '../src/api/token.js';

const TOKEN = 'a'.repeat(43);
const HOST = { host: '127.0.0.1:18700' };
const PERSONA = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC' as PersonaId;
const NODE = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AB1' as MemoryNodeId;
const KEY_1 = 'subjective:key-00000001';
const CLOCK = 1_731_700_000_000;
const CANARY = 'R1C-HTTP-CANARY-2d9f7c1b';

const verifier: ApiTokenVerifier = { verify: (candidate) => candidate === TOKEN };
const stubApi = {} as DaemonApi;
const AUTH = { ...HOST, authorization: `Bearer ${TOKEN}` };

interface CapturedLog {
  readonly level: string;
  readonly event: string;
  readonly fields: MaintenanceLogFields;
}

interface HttpFixture {
  readonly dir: string;
  readonly file: string;
  readonly store: Store;
  readonly repos: Repositories;
  readonly provider: MemoryKeyProvider;
  readonly server: LocalApiServer;
  readonly logs: CapturedLog[];
  readonly rawRun: (sql: string, ...params: (string | number | null)[]) => number;
  readonly close: () => Promise<void>;
}

const fixtures: HttpFixture[] = [];

afterEach(async () => {
  while (fixtures.length > 0) {
    await fixtures.pop()?.close();
  }
});

interface FixtureOptions {
  readonly keyProvider?: Pick<KeyProvider, 'invalidate'>;
  readonly derivedIndexes?: readonly DerivedIndexInvalidator[];
  readonly busyTimeoutMs?: number;
}

async function makeHttpFixture(options: FixtureOptions = {}): Promise<HttpFixture> {
  const dir = mkdtempSync(join(tmpdir(), 'sh-r1c-http-'));
  const file = join(dir, 'soul.db');
  const store = openStore({
    file,
    ...(options.busyTimeoutMs === undefined ? {} : { busyTimeoutMs: options.busyTimeoutMs }),
  });
  migrate(store);
  const repos = createRepositories(store);
  repos.personas.insert({
    id: PERSONA,
    displayName: 'R1C Persona',
    state: 'STOPPED',
    createdAt: CLOCK,
    updatedAt: CLOCK,
  });
  const provider = createMemoryKeyProvider([
    {
      personaId: PERSONA,
      domain: 'subjective',
      keyPointer: KEY_1,
      key: randomBytes(32),
    },
  ]);
  const graph = createMemoryGraphService({
    store,
    keyProvider: provider,
    now: () => CLOCK,
  });
  graph.createNode({
    id: NODE,
    personaId: PERSONA,
    kind: 'Experience',
    vividness: 0.5,
    accessibility: 0.4,
    stability: 0.6,
    salience: 0.7,
    subjectiveConfidence: 0.8,
    payload: { text: CANARY, keyPointer: KEY_1 },
  });
  const logs: CapturedLog[] = [];
  const logger: MemoryMaintenanceLogger = {
    info: (event, fields = {}) => logs.push({ level: 'info', event, fields }),
    warn: (event, fields = {}) => logs.push({ level: 'warn', event, fields }),
    error: (event, fields = {}) => logs.push({ level: 'error', event, fields }),
  };
  const dynamics: MemoryDynamicsService = createMemoryDynamics({
    store,
    keyProvider: options.keyProvider ?? provider,
    now: () => CLOCK,
    logger,
    workerId: 'http-dyn',
    ...(options.derivedIndexes === undefined ? {} : { derivedIndexes: options.derivedIndexes }),
  });
  const server = createLocalApiServer({
    api: stubApi,
    token: verifier,
    readiness: () => ({ ready: true, reason: null }),
    memoryForget: { service: dynamics },
  });
  const fixture: HttpFixture = {
    dir,
    file,
    store,
    repos,
    provider,
    server,
    logs,
    rawRun: (sql, ...params) => {
      const db = new DatabaseSync(file);
      try {
        db.exec('PRAGMA busy_timeout = 5000');
        return Number(db.prepare(sql).run(...params).changes);
      } finally {
        db.close();
      }
    },
    close: async () => {
      await server.close();
      try {
        provider.destroyAll();
      } catch {
        // already destroyed
      }
      try {
        store.close();
      } catch {
        // already closed
      }
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    },
  };
  fixtures.push(fixture);
  return fixture;
}

function postForget(fx: HttpFixture, payload: Record<string, unknown>) {
  return fx.server.app.inject({
    method: 'POST',
    url: '/v1/memory/forget',
    headers: AUTH,
    payload,
  });
}

describe('POST /v1/memory/forget — R1-C.4 HTTP mapping', () => {
  it('D-05: checkpoint-only failure returns 503 unavailable and keeps the durable task', async () => {
    const fx = await makeHttpFixture({ busyTimeoutMs: 50 });
    const other = new DatabaseSync(fx.file);
    other.exec('BEGIN');
    other.prepare('SELECT count(*) FROM personas').get();
    try {
      const response = await postForget(fx, { personaId: PERSONA });

      expect(response.statusCode).toBe(503);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.json()).toStrictEqual({
        error: { code: 'unavailable', message: 'service unavailable' },
      });
      expect(response.body).not.toContain(CANARY);
      expect(response.body).not.toContain(KEY_1);
    } finally {
      other.exec('ROLLBACK');
      other.close();
    }
    expect(fx.repos.memoryNodes.getById(PERSONA, NODE)).toBeNull();
    expect(fx.repos.personas.getById(PERSONA)?.epoch).toBe(2);
    expect(fx.repos.memoryKeyLedger.getByPointer(PERSONA, KEY_1)?.state).toBe('destroyed');
    expect(fx.repos.memoryForgetAftercare.get(PERSONA, 2)).toMatchObject({
      stepsPending: 'checkpoint',
      attempts: 1,
      lastErrorCode: 'wal_checkpoint_busy',
      claimedBy: null,
    });
  });

  it('D-06: key-only failure returns 500 internal_error while checkpoint still settles', async () => {
    const provider: Pick<KeyProvider, 'invalidate'> = {
      invalidate: () => {
        const error = new Error('provider down');
        (error as { code?: string }).code = 'provider_down';
        throw error;
      },
    };
    const fx = await makeHttpFixture({ keyProvider: provider });

    const response = await postForget(fx, { personaId: PERSONA });

    expect(response.statusCode).toBe(500);
    expect(response.json()).toStrictEqual({
      error: { code: 'internal_error', message: 'internal error' },
    });
    expect(fx.repos.memoryNodes.getById(PERSONA, NODE)).toBeNull();
    expect(fx.repos.memoryForgetAftercare.get(PERSONA, 2)).toBeNull();
    expect(fx.repos.memoryKeyLedger.getByPointer(PERSONA, KEY_1)).toMatchObject({
      state: 'pending_destroy',
      attemptCount: 1,
      lastErrorCode: 'key_invalidate_failed',
    });
  });

  it('D-07: derived-only failure returns 500 internal_error', async () => {
    const fx = await makeHttpFixture({
      derivedIndexes: [
        {
          name: 'broken',
          invalidatePersona: () => {
            const error = new Error('derived down');
            (error as { code?: string }).code = 'derived_down';
            throw error;
          },
        },
      ],
    });

    const response = await postForget(fx, { personaId: PERSONA });

    expect(response.statusCode).toBe(500);
    expect(response.json()).toStrictEqual({
      error: { code: 'internal_error', message: 'internal error' },
    });
    expect(fx.repos.memoryKeyLedger.getByPointer(PERSONA, KEY_1)?.state).toBe('destroyed');
    expect(fx.repos.memoryForgetAftercare.get(PERSONA, 2)).toBeNull();
  });

  it('D-08: all applicable steps failing returns 500 with the complete failure set logged', async () => {
    const fx = await makeHttpFixture({
      busyTimeoutMs: 50,
      keyProvider: {
        invalidate: () => {
          const error = new Error('provider down');
          (error as { code?: string }).code = 'provider_down';
          throw error;
        },
      },
      derivedIndexes: [
        {
          name: 'broken',
          invalidatePersona: () => {
            const error = new Error('derived down');
            (error as { code?: string }).code = 'derived_down';
            throw error;
          },
        },
      ],
    });
    const other = new DatabaseSync(fx.file);
    other.exec('BEGIN');
    other.prepare('SELECT count(*) FROM personas').get();
    try {
      const response = await postForget(fx, { personaId: PERSONA });

      expect(response.statusCode).toBe(500);
      expect(response.json()).toStrictEqual({
        error: { code: 'internal_error', message: 'internal error' },
      });
    } finally {
      other.exec('ROLLBACK');
      other.close();
    }
    const entry = fx.logs.find((log) => log.event === 'memory_forget_post_commit');
    expect(entry?.fields).toMatchObject({
      keyFailureCount: 1,
      derivedFailureCount: 1,
      checkpointStatus: 'failed',
      checkpointErrorCode: 'wal_checkpoint_busy',
      failedSteps: 'key,derived,checkpoint',
    });
    expect(JSON.stringify(entry?.fields)).not.toContain(CANARY);
    expect(JSON.stringify(entry?.fields)).not.toContain(KEY_1);
  });

  it('F-02: canary error codes never leak through HTTP, logs, ledger or aftercare rows', async () => {
    const fx = await makeHttpFixture({
      busyTimeoutMs: 50,
      keyProvider: {
        invalidate: () => {
          throw { code: 'private_canary_42' };
        },
      },
      derivedIndexes: [
        {
          name: 'canary',
          invalidatePersona: () => {
            throw { code: 'private_canary_43' };
          },
        },
      ],
    });
    const other = new DatabaseSync(fx.file);
    other.exec('BEGIN');
    other.prepare('SELECT count(*) FROM personas').get();
    try {
      const response = await postForget(fx, { personaId: PERSONA });

      expect(response.statusCode).toBe(500);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.json()).toStrictEqual({
        error: { code: 'internal_error', message: 'internal error' },
      });
      expect(response.body).not.toContain('private_canary');
      expect(response.body).not.toContain(CANARY);
    } finally {
      other.exec('ROLLBACK');
      other.close();
    }
    expect(JSON.stringify(fx.logs)).not.toContain('private_canary');
    expect(JSON.stringify(fx.logs)).not.toContain(CANARY);
    expect(fx.repos.memoryKeyLedger.getByPointer(PERSONA, KEY_1)).toMatchObject({
      state: 'pending_destroy',
      attemptCount: 1,
      lastErrorCode: 'key_invalidate_failed',
    });
    const aftercareRow = fx.repos.memoryForgetAftercare.get(PERSONA, 2);
    expect(aftercareRow).toMatchObject({
      stepsPending: 'checkpoint',
      attempts: 1,
      lastErrorCode: 'wal_checkpoint_busy',
    });
    expect(JSON.stringify(aftercareRow)).not.toContain('private_canary');
  });

  it('D-10: a ledger inconsistency rolls back the transaction and returns 500 internal_error (not 400)', async () => {
    const fx = await makeHttpFixture();
    fx.rawRun(
      'DELETE FROM memory_key_ledger WHERE persona_id = ? AND key_pointer = ?',
      PERSONA,
      KEY_1,
    );

    const response = await postForget(fx, { personaId: PERSONA });

    expect(response.statusCode).toBe(500);
    expect(response.json()).toStrictEqual({
      error: { code: 'internal_error', message: 'internal error' },
    });
    expect(fx.repos.personas.getById(PERSONA)?.epoch).toBe(1);
    expect(fx.repos.memoryNodes.getById(PERSONA, NODE)).not.toBeNull();
    expect(fx.repos.erasureTombstones.listPageByPersona({ personaId: PERSONA })).toEqual([]);
    expect(fx.repos.memoryForgetAftercare.listAll()).toEqual([]);
  });

  it('D-11/D-12: invalid request stays 400 and missing persona stays 404', async () => {
    const fx = await makeHttpFixture();

    const invalid = await postForget(fx, { personaId: PERSONA, extra: true });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json()).toStrictEqual({
      error: { code: 'invalid_request', message: 'invalid request' },
    });

    const missing = await postForget(fx, { personaId: 'psn_01JQ8Z3K5M7P9R2T4V6X8Z9ZZZ' });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toStrictEqual({
      error: { code: 'not_found', message: 'resource not found' },
    });
  });

  it('D-13/D-14: success keeps the fixed response fields and leaks no sensitive material', async () => {
    const fx = await makeHttpFixture();

    const response = await postForget(fx, { personaId: PERSONA, reasonCode: 'user_request' });

    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    const body = response.json() as Record<string, unknown>;
    expect(Object.keys(body).sort()).toStrictEqual([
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
    expect(body).toMatchObject({
      personaId: PERSONA,
      epoch: 2,
      deletedNodes: 1,
      tombstonesWritten: 1,
      invalidatedKeys: 1,
      invalidatedDerivedIndexes: 0,
    });
    expect(body['checkpoint']).toEqual({
      logFrames: expect.any(Number),
      checkpointedFrames: expect.any(Number),
    });
    expect(response.body).not.toContain(CANARY);
    expect(response.body).not.toContain(KEY_1);
    expect(JSON.stringify(fx.logs)).not.toContain(CANARY);
    expect(JSON.stringify(fx.logs)).not.toContain(KEY_1);
    expect(fx.repos.memoryForgetAftercare.get(PERSONA, 2)).toBeNull();
  });
});
