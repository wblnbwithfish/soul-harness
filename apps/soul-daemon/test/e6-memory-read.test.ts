/**
 * SH-013 E6 acceptance tests with real SoulDaemon + real SQLite + real capability auth:
 *   - E5 write path -> encrypted rows -> POST /v1/memory/read active subgraph + decrypted x-ephemeral fragments
 *   - auth / scope / single-persona binding / independent rate-limit / fixed error surface
 *   - cross-persona isolation, input validation, no writes, no canary in disk/logs
 */

import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { AdapterId, EventId, PersonaId, SourceId } from '@soul-harness/contracts';
import { createEmptyKeyProvider, type KeyProvider } from '@soul-harness/factual-record';
import { afterEach, describe, expect, it } from 'vitest';

import { API_TOKEN_FILE_NAME } from '../src/api/token.js';
import { loadConfig } from '../src/config.js';
import { SoulDaemon } from '../src/daemon.js';
import { createRecordingLogger, removeTempDir, TEST_POLICY_ENV } from './helpers/harness.js';

const BASE = 'http://127.0.0.1:18700';
const SOURCE = 'cli.chat' as SourceId;
const CANARY_1 = 'E6-DAEMON-CANARY-1-绝密-MEMORY';
const CANARY_2 = 'E6-DAEMON-CANARY-2-绝密-MEMORY';

const dirs: string[] = [];
const daemons: SoulDaemon[] = [];

afterEach(async () => {
  for (const daemon of daemons.splice(0)) {
    try {
      await daemon.stop('e6-test-cleanup');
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
  readonly headers: Headers;
}

async function call(
  method: string,
  path: string,
  options: {
    readonly body?: unknown;
    readonly token?: string;
    readonly capability?: string;
  } = {},
): Promise<HttpResponse> {
  const headers: Record<string, string> = {
    origin: BASE,
    'content-type': 'application/json',
    connection: 'close',
  };
  if (options.capability !== undefined) headers['authorization'] = `Bearer ${options.capability}`;
  else if (options.token !== undefined) headers['authorization'] = `Bearer ${options.token}`;
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  const text = await response.text();
  return {
    status: response.status,
    body: text.length === 0 ? null : (JSON.parse(text) as unknown),
    text,
    headers: response.headers,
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

function expireAdapter(databaseFile: string, adapterId: string): void {
  const db = new DatabaseSync(databaseFile);
  try {
    db.prepare(
      'UPDATE adapter_registry SET created_at = 1, expires_at = 2 WHERE adapter_id = ?',
    ).run(adapterId);
  } finally {
    db.close();
  }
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

interface Started {
  readonly dir: string;
  readonly databaseFile: string;
  readonly token: string;
  readonly keyProvider: KeyProvider;
  readonly records: Array<Record<string, unknown>>;
}

async function startDaemon(prefix: string): Promise<Started> {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  const databaseFile = join(dir, 'soul.db');
  const keyProvider: KeyProvider = createEmptyKeyProvider();
  const config = loadConfig(
    {
      SOUL_DATA_DIR: dir,
      ...TEST_POLICY_ENV,
      SOUL_INGRESS_BUFFER_TTL_MS: '60000',
      SOUL_MEMORY_PROPOSE_RATE_PER_SECOND: '10',
      SOUL_MEMORY_PROPOSE_RATE_BURST: '20',
      SOUL_MEMORY_READ_RATE_PER_SECOND: '1',
      SOUL_MEMORY_READ_RATE_BURST: '3',
    },
    process.cwd(),
  );
  const { logger, records } = createRecordingLogger();
  const daemon = new SoulDaemon({ config, logger, keyProvider });
  daemons.push(daemon);
  expect((await daemon.start()).phase).toBe('RUNNING');
  const token = readFileSync(join(dir, API_TOKEN_FILE_NAME), 'utf8').replace(/\r?\n$/u, '');
  return { dir, databaseFile, token, keyProvider, records };
}

async function createPersona(token: string, name: string, start = true): Promise<PersonaId> {
  const created = await call('POST', '/v1/personas', { token, body: { displayName: name } });
  const personaId = (created.body as { persona: { id: PersonaId } }).persona.id;
  if (start) {
    expect(
      (await call('POST', `/v1/personas/${personaId}/start`, { token, body: {} })).status,
    ).toBe(200);
  }
  return personaId;
}

async function issue(
  token: string,
  adapterId: string,
  personaIds: PersonaId[],
  scopes?: string[],
): Promise<string> {
  const issued = await call('POST', '/v1/adapters', {
    token,
    body: {
      adapterId,
      sources: [SOURCE],
      personaIds,
      ...(scopes === undefined ? {} : { scopes }),
      actor: 'operator',
      reason: 'e6 test',
    },
  });
  expect(issued.status).toBe(201);
  return (issued.body as { capability: string }).capability;
}

describe('E6 real SoulDaemon read-only memory API E2E', () => {
  it('returns active subgraph + decrypted fragments through the real E5 write chain and never writes or leaks plaintext', async () => {
    const started = await startDaemon('sh-e6-read-happy-');
    const { dir, databaseFile, token, records } = started;
    const personaA = await createPersona(token, 'E6 A');
    const proposeCap = await issue(token, 'e6-writer', [personaA], ['memory:propose']);
    const readCap = await issue(token, 'e6-reader', [personaA], ['memory:read']);
    const baselineCap = await issue(token, 'e6-baseline', [personaA], ['memory:read']);

    const personaRow = readAll(
      databaseFile,
      'SELECT version, epoch FROM personas WHERE id = ?',
      personaA,
    )[0]!;
    const baseVersion = Number(personaRow['version']);
    const baseEpoch = Number(personaRow['epoch']);

    // Real E5 write chain (stimulus -> attention -> propose) creates encrypted nodes/edge/fragments.
    const stimulus = await call('POST', '/v1/stimuli', {
      capability: proposeCap,
      body: {
        schema: 'soul.stimulus.input.v1',
        personaId: personaA,
        adapterId: 'e6-writer' as AdapterId,
        source: SOURCE,
        adapterEventRef: 'e6-ref-1',
        requestNonce: 'NQ7xK2mR9tVb4Wc8',
        payload: { kind: 'text.plain', version: 1, text: 'seed stimulus' },
      },
    });
    expect(stimulus.status).toBe(202);
    const eventId = (stimulus.body as { eventId: EventId }).eventId;
    const proposed = await call('POST', '/v1/memory/propose', {
      capability: proposeCap,
      body: {
        personaId: personaA,
        sourceEventId: eventId,
        baseVersion,
        baseEpoch,
        nodes: [
          { tempId: 'n1', kind: 'Experience', text: CANARY_1 },
          { tempId: 'n2', kind: 'Experience', text: CANARY_2 },
        ],
        edges: [
          {
            tempId: 'e1',
            fromTempId: 'n1',
            toTempId: 'n2',
            relation: 'Episodic',
            weight: 1,
            confidence: 1,
          },
        ],
      },
    });
    expect(proposed.status).toBe(200);
    const committed = proposed.body as {
      status: string;
      nodeIds: string[];
      edgeIds: string[];
      fragmentIds: string[];
    };
    expect(committed.status).toBe('committed');
    expect(committed.nodeIds).toHaveLength(2);
    expect(committed.edgeIds).toHaveLength(1);
    expect(committed.fragmentIds).toHaveLength(2);
    const seedNodeId = committed.nodeIds[0]!;

    const rowsBefore = {
      nodes: readAll(databaseFile, 'SELECT COUNT(*) AS count FROM memory_nodes')[0]?.['count'],
      edges: readAll(databaseFile, 'SELECT COUNT(*) AS count FROM memory_edges')[0]?.['count'],
      fragments: readAll(databaseFile, 'SELECT COUNT(*) AS count FROM memory_fragments')[0]?.[
        'count'
      ],
    };

    const read = await call('POST', '/v1/memory/read', {
      capability: readCap,
      body: { personaId: personaA, seedNodeIds: [seedNodeId] },
    });
    expect(read.status).toBe(200);
    expect(read.headers.get('cache-control')).toBe('no-store');
    const response = read.body as {
      baseVersion: number;
      truncated?: boolean;
      fragmentBudget?: {
        maxFragments: number;
        maxBytes: number;
        returnedFragments: number;
        returnedBytes: number;
        truncated: boolean;
      };
      activeSet: {
        personaId: PersonaId;
        baseEpoch: number;
        nodes: Array<{ nodeId: string; activation: number; kind: string }>;
        edges: Array<{
          edgeId: string;
          srcId: string;
          dstId: string;
          relation: string;
          activation: number;
        }>;
        fragments: Array<{ fragmentId: string; nodeId: string; ordinal: number; text: string }>;
      };
    };
    expect(response.baseVersion).toBe(baseVersion);
    expect(response.truncated).toBe(false);
    expect(response.fragmentBudget?.maxFragments).toBe(256);
    expect(response.fragmentBudget?.maxBytes).toBe(256 * 1024);
    expect(response.fragmentBudget?.returnedFragments).toBe(2);
    expect(response.fragmentBudget?.truncated).toBe(false);
    expect(response.activeSet.personaId).toBe(personaA);
    expect(response.activeSet.baseEpoch).toBe(baseEpoch);
    expect(response.activeSet.nodes.map((node) => node.nodeId)).toEqual(committed.nodeIds);
    expect(response.activeSet.nodes.map((node) => node.activation)).toEqual([1, 0.45]);
    expect(response.activeSet.edges.map((edge) => edge.edgeId)).toEqual(committed.edgeIds);
    expect(response.activeSet.fragments.map((fragment) => fragment.text)).toEqual([
      CANARY_1,
      CANARY_2,
    ]);
    expect(read.text).toContain(CANARY_1);
    expect(read.text).not.toContain('key-000000');
    expect(read.text).not.toContain('content_enc');

    // Second read works (no consumed plaintext cache) and remains non-writing.
    const second = await call('POST', '/v1/memory/read', {
      capability: readCap,
      body: { personaId: personaA, seedNodeIds: [seedNodeId], limit: 1 },
    });
    expect(second.status).toBe(200);
    expect((second.body as typeof response).activeSet.nodes).toHaveLength(1);
    expect((second.body as typeof response).activeSet.fragments).toHaveLength(1);

    // DP4 clarification: default explicit mode (old request without seedMode) has no fallback.
    const legacyDefaultRead = await call('POST', '/v1/memory/read', {
      capability: readCap,
      body: { personaId: personaA },
    });
    expect(legacyDefaultRead.status).toBe(200);
    const legacyBody = legacyDefaultRead.body as typeof response;
    expect(legacyBody.truncated).toBe(false);
    expect(legacyBody.fragmentBudget).toEqual({
      maxFragments: 256,
      maxBytes: 256 * 1024,
      returnedFragments: 0,
      returnedBytes: 0,
      truncated: false,
    });
    expect(legacyBody.activeSet.nodes).toEqual([]);
    expect(legacyBody.activeSet.edges).toEqual([]);
    expect(legacyBody.activeSet.fragments).toEqual([]);

    // DP4 clarification: baseline is adapter opt-in only via seedMode.
    const baseline = await call('POST', '/v1/memory/read', {
      capability: baselineCap,
      body: { personaId: personaA, seedMode: 'baseline' },
    });
    expect(baseline.status).toBe(200);
    const baselineBody = baseline.body as typeof response;
    expect(baselineBody.truncated).toBe(false);
    expect(baselineBody.fragmentBudget?.returnedFragments).toBe(2);
    expect([...baselineBody.activeSet.nodes.map((node) => node.nodeId)].sort()).toEqual(
      [...committed.nodeIds].sort(),
    );
    expect([...baselineBody.activeSet.fragments.map((fragment) => fragment.text)].sort()).toEqual(
      [CANARY_1, CANARY_2].sort(),
    );

    expect(readAll(databaseFile, 'SELECT COUNT(*) AS count FROM memory_nodes')[0]?.['count']).toBe(
      rowsBefore.nodes,
    );
    expect(readAll(databaseFile, 'SELECT COUNT(*) AS count FROM memory_edges')[0]?.['count']).toBe(
      rowsBefore.edges,
    );
    expect(
      readAll(databaseFile, 'SELECT COUNT(*) AS count FROM memory_fragments')[0]?.['count'],
    ).toBe(rowsBefore.fragments);
    expect(
      readAll(databaseFile, 'SELECT COUNT(*) AS count FROM activation_states')[0]?.['count'],
    ).toBe(0);
    expect(
      readAll(databaseFile, 'SELECT version FROM personas WHERE id = ?', personaA)[0]?.['version'],
    ).toBe(baseVersion);
    expect(scanDirForCanary(dir, CANARY_1)).toEqual([]);
    expect(scanDirForCanary(dir, CANARY_2)).toEqual([]);
    const logText = JSON.stringify(records);
    expect(logText).not.toContain(CANARY_1);
    expect(logText).not.toContain(CANARY_2);
    expect(logText).not.toContain('seed stimulus');
    expect(logText).toContain('memory_read_completed');
  }, 20_000);

  it('enforces DP5 fixed errors: missing/expired/scope/persona capabilities 403 while management Bearer is 401', async () => {
    const started = await startDaemon('sh-e6-read-guards-');
    const { token, databaseFile } = started;
    const personaA = await createPersona(token, 'E6 Guard A', false);
    const personaB = await createPersona(token, 'E6 Guard B', false);
    const readCap = await issue(token, 'e6-reader', [personaA], ['memory:read']);
    const noScopeCap = await issue(token, 'e6-no-scope', [personaA]);
    const expiredCap = await issue(token, 'e6-reader-expired', [personaA], ['memory:read']);
    const readerB = await issue(token, 'e6-reader-b', [personaB], ['memory:read']);
    expireAdapter(databaseFile, 'e6-reader-expired');

    const multiPersona = await call('POST', '/v1/adapters', {
      token,
      body: {
        adapterId: 'e6-multi',
        sources: [SOURCE],
        personaIds: [personaA, personaB],
        scopes: ['memory:read'],
        actor: 'operator',
        reason: 'e6 test',
      },
    });
    expect(multiPersona.status).toBe(400);
    expect((multiPersona.body as { error: { code: string } }).error.code).toBe('invalid_request');

    const fixed403 = {
      error: { code: 'untrusted_source', message: 'source is not trusted for this adapter' },
    };
    const unauth = await call('POST', '/v1/memory/read', {
      body: { personaId: personaA },
    });
    expect(unauth.status).toBe(403);
    expect(unauth.body).toEqual(fixed403);
    const management = await call('POST', '/v1/memory/read', {
      token,
      body: { personaId: personaA },
    });
    expect(management.status).toBe(401);
    expect(management.body).toEqual({
      error: { code: 'auth_failed', message: 'authentication failed' },
    });
    const noScope = await call('POST', '/v1/memory/read', {
      capability: noScopeCap,
      body: { personaId: personaA },
    });
    expect(noScope.status).toBe(403);
    expect(noScope.body).toEqual(fixed403);
    const expired = await call('POST', '/v1/memory/read', {
      capability: expiredCap,
      body: { personaId: personaA },
    });
    expect(expired.status).toBe(403);
    expect(expired.body).toEqual(fixed403);
    const personaMismatch = await call('POST', '/v1/memory/read', {
      capability: readCap,
      body: { personaId: personaB },
    });
    expect(personaMismatch.status).toBe(403);
    expect(personaMismatch.body).toEqual(fixed403);

    const crossPersona = await call('POST', '/v1/memory/read', {
      capability: readerB,
      body: { personaId: personaB, seedNodeIds: ['mem_01JQ8Z3K5M7P9R2T4V6X8ZA001'] },
    });
    expect(crossPersona.status).toBe(200);
    const crossBody = crossPersona.body as {
      truncated?: boolean;
      fragmentBudget?: {
        maxFragments: number;
        maxBytes: number;
        returnedFragments: number;
        returnedBytes: number;
        truncated: boolean;
      };
      activeSet: {
        personaId: PersonaId;
        baseEpoch: number;
        nodes: unknown[];
        edges: unknown[];
        fragments: unknown[];
      };
    };
    expect(crossBody.activeSet.personaId).toBe(personaB);
    expect(crossBody.activeSet.nodes).toEqual([]);
    expect(crossBody.activeSet.edges).toEqual([]);
    expect(crossBody.activeSet.fragments).toEqual([]);
    expect(crossBody.truncated).toBe(false);
    expect(crossBody.fragmentBudget).toEqual({
      maxFragments: 256,
      maxBytes: 256 * 1024,
      returnedFragments: 0,
      returnedBytes: 0,
      truncated: false,
    });
  }, 20_000);

  it('validates request schema negatives and enforces an independent per-capability rate bucket', async () => {
    const started = await startDaemon('sh-e6-read-schema-rate-');
    const { token } = started;
    const personaA = await createPersona(token, 'E6 Rate A', false);
    const readCap = await issue(token, 'e6-reader-2', [personaA], ['memory:read']);
    const readRateCap = await issue(token, 'e6-reader-rate', [personaA], ['memory:read']);

    const badBody = await call('POST', '/v1/memory/read', {
      capability: readCap,
      body: { personaId: personaA, extra: true },
    });
    expect(badBody.status).toBe(400);
    expect(badBody.body).toEqual({
      error: { code: 'schema_invalid', message: 'envelope failed schema validation' },
    });
    const badSeed = await call('POST', '/v1/memory/read', {
      capability: readCap,
      body: {
        personaId: personaA,
        seedNodeIds: ['mem_01JQ8Z3K5M7P9R2T4V6X8ZA001', 'mem_01JQ8Z3K5M7P9R2T4V6X8ZA001'],
      },
    });
    expect(badSeed.status).toBe(400);
    const missingSeed = await call('POST', '/v1/memory/read', {
      capability: readCap,
      body: { personaId: personaA, seedNodeIds: ['mem_01JQ8Z3K5M7P9R2T4V6X8ZA999'] },
    });
    expect(missingSeed.status).toBe(200);
    const missingBody = missingSeed.body as {
      activeSet: { nodes: unknown[] };
      truncated?: boolean;
    };
    expect(missingBody.activeSet.nodes).toEqual([]);
    expect(missingBody.truncated).toBe(false);

    // Independent per-capability bucket: burst 3; a 4th invalid request is 429.
    for (let index = 0; index < 3; index += 1) {
      const invalid = await call('POST', '/v1/memory/read', {
        capability: readRateCap,
        body: { personaId: personaA, unknown: true },
      });
      expect(invalid.status).toBe(400);
      expect((invalid.body as { error: { code: string } }).error.code).toBe('schema_invalid');
    }
    const limited = await call('POST', '/v1/memory/read', {
      capability: readRateCap,
      body: { personaId: personaA },
    });
    expect(limited.status).toBe(429);
    expect(limited.body).toEqual({
      error: { code: 'rate_limited', message: 'too many requests' },
    });
  }, 20_000);
});
