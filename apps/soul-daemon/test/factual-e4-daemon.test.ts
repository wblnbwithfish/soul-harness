/**
 * SH-013 E4 full SoulDaemon E2E (T2/T4/T9/T12/T15).
 *
 * One real daemon process boundary: real data directory, migrations, injected
 * KeyProvider, management Bearer, adapter capability and loopback HTTP.
 */

import { randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Ajv } from 'ajv';
import {
  createAdapterMemoryClient,
  createDelivery,
  type SubjectivePayload,
} from '@soul-harness/adapter-sdk';
import {
  EPHEMERAL_KEYWORD,
  errorResponseSchema,
  factualGateResponseSchema,
  type AdapterEventRef,
  type AdapterId,
  type PersonaId,
  type SourceId,
} from '@soul-harness/contracts';
import {
  COMPLETE_RECORD_NOTICE,
  COMPLETE_RECORD_NOTICE_VERSION,
  createEmptyKeyProvider,
  createFactualRecordService,
} from '@soul-harness/factual-record';
import { createRepositories, migrate, openStore, type Store } from '@soul-harness/persistence';
import { afterEach, describe, expect, it } from 'vitest';

import { API_TOKEN_FILE_NAME } from '../src/api/token.js';
import { loadConfig } from '../src/config.js';
import { SoulDaemon } from '../src/daemon.js';
import { createRecordingLogger, removeTempDir, TEST_POLICY_ENV } from './helpers/harness.js';

const BASE = 'http://127.0.0.1:18700';
const PERSONA = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC' as PersonaId;
const ADAPTER = 'cli' as AdapterId;
const PLAIN_ADAPTER = 'cli2' as AdapterId;
const SOURCE = 'cli.chat' as SourceId;
const KEY_A = 'factual:key-00000001';
const CANARY = 'E4-DAEMON-CANARY-9c4e2a17-绝密';
const NOW = 1_731_700_000_000;

const ajv = new Ajv({ allErrors: true, strict: true });
ajv.addKeyword(EPHEMERAL_KEYWORD);
const validateError = ajv.compile(errorResponseSchema);
const validateGateResponse = ajv.compile(factualGateResponseSchema);

const dirs: string[] = [];
const daemons: SoulDaemon[] = [];

afterEach(async () => {
  for (const daemon of daemons.splice(0)) {
    try {
      await daemon.stop('e4-test-cleanup');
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
  return {
    status: response.status,
    body: text.length === 0 ? null : (JSON.parse(text) as unknown),
    text,
    headers: response.headers,
  };
}

function scanDirForCanary(dir: string, canary: string): string[] {
  const needle = Buffer.from(canary, 'utf8');
  const hits: string[] = [];
  for (const name of readdirSync(dir)) {
    if (readFileSync(join(dir, name)).includes(needle)) hits.push(name);
  }
  return hits;
}

describe('E4 real SoulDaemon E2E', () => {
  it('switches mode, gates a record, updates PersonaView and keeps disk/logs free of plaintext', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sh-e4-daemon-'));
    dirs.push(dir);
    const databaseFile = join(dir, 'soul.db');

    // Pre-seed a mode-② persona and one complete factual record before start.
    const seedProvider = createEmptyKeyProvider();
    seedProvider.injectKey({
      personaId: PERSONA,
      domain: 'factual',
      keyPointer: KEY_A,
      key: randomBytes(32),
    });
    const recordId = (() => {
      const store: Store = openStore({ file: databaseFile });
      try {
        migrate(store);
        createRepositories(store).personas.insert({
          id: PERSONA,
          displayName: 'E4 Persona',
          state: 'CREATED',
          createdAt: NOW,
          updatedAt: NOW,
        });
        const service = createFactualRecordService({
          store,
          keyProvider: seedProvider,
          now: () => NOW,
        });
        service.switchMode({
          personaId: PERSONA,
          targetMode: 'complete_record',
          actor: 'operator',
          disposition: 'new_records_only',
          noticeVersion: COMPLETE_RECORD_NOTICE_VERSION,
        });
        return service.createRecord({
          personaId: PERSONA,
          content: CANARY,
          keyPointer: KEY_A,
        }).recordId;
      } finally {
        store.close();
      }
    })();

    const config = loadConfig({ SOUL_DATA_DIR: dir, ...TEST_POLICY_ENV }, process.cwd());
    const { logger, records } = createRecordingLogger();
    const daemon = new SoulDaemon({ config, logger, keyProvider: seedProvider });
    daemons.push(daemon);
    const report = await daemon.start();
    expect(report.phase).toBe('RUNNING');
    const token = readFileSync(join(dir, API_TOKEN_FILE_NAME), 'utf8').replace(/\r?\n$/u, '');

    // PersonaView exposes securityMode (daemon-composed, runtime untouched).
    const persona = await call('GET', `/v1/personas/${PERSONA}`, { token });
    expect(persona.status).toBe(200);
    expect(persona.body).toMatchObject({
      persona: { id: PERSONA, securityMode: 'complete_record' },
    });

    const modeRead = await call('GET', `/v1/personas/${PERSONA}/security-mode`, { token });
    expect(modeRead.status).toBe(200);
    expect(modeRead.body).toStrictEqual({
      personaId: PERSONA,
      securityMode: 'complete_record',
      completeRecordNotice: COMPLETE_RECORD_NOTICE,
    });

    // Issue a factual:gate adapter through the management API.
    const issued = await call('POST', '/v1/adapters', {
      token,
      body: {
        adapterId: ADAPTER,
        sources: [SOURCE],
        personaIds: [PERSONA],
        scopes: ['factual:gate'],
        actor: 'operator',
        reason: 'open factual gate',
      },
    });
    expect(issued.status).toBe(201);
    const adapterView = (issued.body as { adapter: { scopes: string[] } }).adapter;
    expect(adapterView.scopes).toStrictEqual(['factual:gate']);
    const capability = (issued.body as { capability: string }).capability;

    const gate = await call('POST', '/v1/factual/gate', {
      capability,
      body: { personaId: PERSONA, recordId },
    });
    expect(gate.status).toBe(200);
    expect(validateGateResponse(gate.body), JSON.stringify(validateGateResponse.errors)).toBe(true);
    expect(gate.body).toMatchObject({
      personaId: PERSONA,
      recordId,
      content: CANARY,
      createdAt: NOW,
    });
    expect(gate.headers.get('cache-control')).toBe('no-store');

    // E8 goes through the compiled SDK and the same real gate. A grant for
    // deliberate retrieval must never imply permission to read the graph.
    const adapter = createAdapterMemoryClient({ personaId: PERSONA, capability });
    const query = { personaId: PERSONA, recordId };
    const granted = await adapter.readFact(query);
    expect(JSON.stringify(granted)).toBe('{}');
    expect(granted.take()).toStrictEqual(gate.body);
    expect(() => granted.take()).toThrow();
    await expect(adapter.read({ personaId: PERSONA })).rejects.toMatchObject({
      code: 'http',
      status: 403,
    });

    // With both scopes in mode ②, a granted fact must still stay out of E6 and egress.
    const mixedId = 'e8-both' as AdapterId;
    const mixedIssued = await call('POST', '/v1/adapters', {
      token,
      body: {
        adapterId: mixedId,
        sources: [SOURCE],
        personaIds: [PERSONA],
        scopes: ['factual:gate', 'memory:read'],
        actor: 'operator',
        reason: 'E8 isolation',
      },
    });
    expect(mixedIssued.status).toBe(201);
    const mixedCapability = (mixedIssued.body as { capability: string }).capability;
    const mixed = createAdapterMemoryClient({ personaId: PERSONA, capability: mixedCapability });
    expect((await mixed.readFact(query)).take().content).toBe(CANARY);
    const request = { personaId: PERSONA, seedMode: 'baseline' as const };
    expect((await mixed.read(request)).take().activeSet.fragments).toEqual([]);
    const { stimulus: current } = createDelivery({
      personaId: PERSONA,
      adapterId: mixedId,
      source: SOURCE,
      adapterEventRef: 'e8-current' as AdapterEventRef,
      payload: { kind: 'text.plain', version: 1, text: '当前刺激', history: CANARY },
    });
    const sent: SubjectivePayload[] = [];
    await mixed.sendSubjective({ stimulus: current, request, fragmentIds: [] }, (body) => {
      sent.push(body);
    });
    expect(sent).toStrictEqual([{ stimulus: '当前刺激', fragments: [] }]);

    const managementOnGate = await call('POST', '/v1/factual/gate', {
      token,
      body: { personaId: PERSONA, recordId },
    });
    expect(managementOnGate.status).toBe(401);
    expect(validateError(managementOnGate.body)).toBe(true);
    expect(managementOnGate.body).toStrictEqual({
      error: { code: 'auth_failed', message: 'authentication failed' },
    });

    // Existing stimulus-only adapter route is unchanged (regression).
    const plainIssued = await call('POST', '/v1/adapters', {
      token,
      body: {
        adapterId: PLAIN_ADAPTER,
        sources: [SOURCE],
        personaIds: [PERSONA],
        actor: 'operator',
        reason: 'plain adapter',
      },
    });
    expect(plainIssued.status).toBe(201);
    const plainCapability = (plainIssued.body as { capability: string }).capability;
    const stimulus = await call('POST', '/v1/stimuli', {
      capability: plainCapability,
      body: {
        schema: 'soul.stimulus.input.v1',
        personaId: PERSONA,
        adapterId: PLAIN_ADAPTER,
        source: SOURCE,
        adapterEventRef: 'e4-plain-1',
        requestNonce: 'NQ7xK2mR9tVb4Wc8',
        payload: { kind: 'text.plain', version: 1, text: 'hello' },
      },
    });
    expect(stimulus.status).toBe(202);

    // Switch back to mode ① retaining ciphertext but destroying the key.
    const switched = await call('POST', `/v1/personas/${PERSONA}/security-mode`, {
      token,
      body: {
        targetMode: 'subjective_forgetting',
        actor: 'operator',
        disposition: 'retain_ciphertext_without_key',
      },
    });
    expect(switched.status).toBe(200);
    expect(switched.body).toMatchObject({
      personaId: PERSONA,
      securityMode: 'subjective_forgetting',
      changed: true,
      disposition: 'retain_ciphertext_without_key',
      auditRecorded: true,
    });

    const personaAfter = await call('GET', `/v1/personas/${PERSONA}`, { token });
    expect(personaAfter.body).toMatchObject({
      persona: { id: PERSONA, securityMode: 'subjective_forgetting' },
    });

    const denied = await call('POST', '/v1/factual/gate', {
      capability,
      body: { personaId: PERSONA, recordId },
    });
    expect(denied.status).toBe(403);
    expect(validateError(denied.body)).toBe(true);
    expect(denied.body).toStrictEqual({
      error: { code: 'factual_gate_denied', message: 'factual gate denied' },
    });
    expect(denied.text).not.toContain(CANARY);
    await expect(adapter.readFact(query)).rejects.toMatchObject({ code: 'http', status: 403 });

    // No plaintext in any data-dir file (db, wal, shm, token, lock) or logs.
    expect(scanDirForCanary(dir, CANARY)).toStrictEqual([]);
    const logText = JSON.stringify(records);
    expect(logText).not.toContain(CANARY);
    expect(logText).not.toContain(capability);
    expect(logText).not.toContain(mixedCapability);
    expect(logText).not.toContain('当前刺激');
    expect(logText).not.toContain(KEY_A);

    await daemon.stop('e4-done');
    expect(scanDirForCanary(dir, CANARY)).toStrictEqual([]);
  }, 30_000);
});
