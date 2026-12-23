/**
 * SH-013 E7 management route tests: real SQLite + real memory-dynamics service,
 * management Bearer only (no capability exemption), fixed error envelope,
 * no content/key leakage.
 */

import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';
import type { MemoryNodeId, PersonaId } from '@soul-harness/contracts';
import {
  createMemoryGraphService,
  createMemoryKeyProvider,
  type MemoryKeyProvider,
} from '@soul-harness/memory-graph';
import {
  createRepositories,
  migrate,
  openStore,
  type Repositories,
  type Store,
} from '@soul-harness/persistence';
import { createMemoryDynamics } from '@soul-harness/memory-dynamics';

import type { DaemonApi } from '../src/api/daemon-api.js';
import { createLocalApiServer, type LocalApiServer } from '../src/api/server.js';
import type { ApiTokenVerifier } from '../src/api/token.js';

const TOKEN = 'a'.repeat(43);
const HOST = { host: '127.0.0.1:18700' };
const PERSONA = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC' as PersonaId;
const NODE = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AB1' as MemoryNodeId;
const CANARY = 'E7-ROUTE-CANARY-2d9f7c1b';

const verifier: ApiTokenVerifier = { verify: (candidate) => candidate === TOKEN };
const stubApi = {} as DaemonApi;

const dirs: string[] = [];
const stores: Store[] = [];
const providers: MemoryKeyProvider[] = [];
const servers: LocalApiServer[] = [];

afterEach(async () => {
  while (servers.length > 0) await servers.pop()?.close();
  while (providers.length > 0) providers.pop()?.destroyAll();
  while (stores.length > 0) stores.pop()?.close();
  while (dirs.length > 0)
    rmSync(dirs.pop() as string, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

function makeServer(): {
  readonly repos: Repositories;
  readonly server: LocalApiServer;
  readonly provider: MemoryKeyProvider;
} {
  const dir = mkdtempSync(join(tmpdir(), 'sh-e7-route-'));
  dirs.push(dir);
  const store = openStore({ file: join(dir, 'soul.db') });
  stores.push(store);
  migrate(store);
  const repos = createRepositories(store);
  repos.personas.insert({
    id: PERSONA,
    displayName: 'E7 Persona',
    state: 'STOPPED',
    createdAt: 1_731_700_000_000,
    updatedAt: 1_731_700_000_000,
  });
  const provider = createMemoryKeyProvider([
    {
      personaId: PERSONA,
      domain: 'subjective',
      keyPointer: 'subjective:key-00000001',
      key: randomBytes(32),
    },
  ]);
  providers.push(provider);
  const graph = createMemoryGraphService({
    store,
    keyProvider: provider,
    now: () => 1_731_700_000_000,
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
    payload: { text: CANARY, keyPointer: 'subjective:key-00000001' },
  });
  const dynamics = createMemoryDynamics({
    store,
    keyProvider: provider,
    now: () => 1_731_700_000_000,
  });
  const server = createLocalApiServer({
    api: stubApi,
    token: verifier,
    readiness: () => ({ ready: true, reason: null }),
    memoryForget: { service: dynamics },
  });
  servers.push(server);
  return { repos, server, provider };
}

describe('POST /v1/memory/forget (management Bearer)', () => {
  it('requires management Bearer and never accepts an unauthenticated/capability request', async () => {
    const { server } = makeServer();
    for (const headers of [
      HOST,
      { ...HOST, authorization: 'Bearer not-a-management-token' },
      { ...HOST, authorization: 'Bearer aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaZZ' },
    ]) {
      const response = await server.app.inject({
        method: 'POST',
        url: '/v1/memory/forget',
        headers,
        payload: { personaId: PERSONA },
      });
      expect(response.statusCode).toBe(401);
      expect(response.json()).toStrictEqual({
        error: { code: 'unauthorized', message: 'authentication required' },
      });
    }
  });

  it('validates the body, maps missing persona to 404 and forgets with a fixed response', async () => {
    const { server, repos } = makeServer();
    const auth = { ...HOST, authorization: `Bearer ${TOKEN}` };

    const unknownField = await server.app.inject({
      method: 'POST',
      url: '/v1/memory/forget',
      headers: auth,
      payload: { personaId: PERSONA, extra: true },
    });
    expect(unknownField.statusCode).toBe(400);
    expect(unknownField.json()).toStrictEqual({
      error: { code: 'invalid_request', message: 'invalid request' },
    });

    const badReason = await server.app.inject({
      method: 'POST',
      url: '/v1/memory/forget',
      headers: auth,
      payload: { personaId: PERSONA, reasonCode: 123 },
    });
    expect(badReason.statusCode).toBe(400);

    const missing = await server.app.inject({
      method: 'POST',
      url: '/v1/memory/forget',
      headers: auth,
      payload: { personaId: 'psn_01JQ8Z3K5M7P9R2T4V6X8Z9ZZZ' },
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toStrictEqual({
      error: { code: 'not_found', message: 'resource not found' },
    });

    const ok = await server.app.inject({
      method: 'POST',
      url: '/v1/memory/forget',
      headers: auth,
      payload: { personaId: PERSONA, reasonCode: 'user_request' },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['cache-control']).toBe('no-store');
    const body = ok.json() as Record<string, unknown>;
    expect(body).toMatchObject({
      personaId: PERSONA,
      epoch: 2,
      deletedNodes: 1,
      deletedFragments: 0,
      deletedEdges: 0,
      clearedActivationStates: 0,
      tombstonesWritten: 1,
      invalidatedKeys: 1,
      invalidatedDerivedIndexes: 0,
    });
    expect(ok.body).not.toContain(CANARY);
    expect(ok.body).not.toContain('key-00000001');
    expect(repos.memoryNodes.getById(PERSONA, NODE)).toBeNull();
    expect(repos.erasureTombstones.getById(PERSONA, NODE)?.eraseEpoch).toBe(2);
    expect(repos.personas.getById(PERSONA)?.epoch).toBe(2);
  });
});
