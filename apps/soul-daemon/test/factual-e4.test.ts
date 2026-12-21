/**
 * SH-013 E4 daemon route E2E (T4/T5/T12/T15/T20).
 *
 * Real SQLite (openStore + migrate to latest), real KeyProvider, real Adapter
 * Registry, real factual-record service and real Fastify loopback server.
 */

import { randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Ajv } from 'ajv';
import {
  EPHEMERAL_KEYWORD,
  errorResponseSchema,
  factualGateResponseSchema,
  type AdapterId,
  type FactualRecordId,
  type PersonaId,
  type SourceId,
} from '@soul-harness/contracts';
import {
  COMPLETE_RECORD_NOTICE,
  COMPLETE_RECORD_NOTICE_VERSION,
  createFactualRecordService,
  type FactualRecordService,
} from '@soul-harness/factual-record';
import { createMemoryKeyProvider, type MemoryKeyProvider } from '@soul-harness/memory-graph';
import {
  createRepositories,
  migrate,
  openStore,
  withWrite,
  type Repositories,
  type Store,
} from '@soul-harness/persistence';
import { afterEach, describe, expect, it } from 'vitest';

import { createAdapterAdminService } from '../src/adapters/admin.js';
import { createAdapterRegistryService } from '../src/adapters/registry.js';
import { createAdapterRateLimiter } from '../src/adapters/rate-limit.js';
import type { DaemonApi } from '../src/api/daemon-api.js';
import { createLocalApiServer, type LocalApiServer } from '../src/api/server.js';
import type { ApiTokenVerifier } from '../src/api/token.js';
import type { Logger } from '../src/logger.js';

const TOKEN = 'e'.repeat(43);
const PORT = 18700;
const BASE = `http://127.0.0.1:${PORT}`;
const HOST = `127.0.0.1:${PORT}`;
const PERSONA_A = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC' as PersonaId;
const PERSONA_B = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABD' as PersonaId;
const ADAPTER_A = 'gate-a' as AdapterId;
const ADAPTER_B = 'gate-b' as AdapterId;
const ADAPTER_PLAIN = 'plain-a' as AdapterId;
const SOURCE = 'gate.chat' as SourceId;
const KEY_A = 'factual:key-00000001';
const KEY_B = 'factual:key-00000002';
const CANARY_A = 'E4-GATE-CANARY-A-7f3a9c21-秘密';
const CANARY_B = 'E4-GATE-CANARY-B-2b7d4e10';
const NOW = 1_731_700_000_000;
const verifier: ApiTokenVerifier = { verify: (candidate) => candidate === TOKEN };

const ajv = new Ajv({ allErrors: true, strict: true });
ajv.addKeyword(EPHEMERAL_KEYWORD);
const validateError = ajv.compile(errorResponseSchema);
const validateGateResponse = ajv.compile(factualGateResponseSchema);

const stores: Store[] = [];
const dirs: string[] = [];
const servers: LocalApiServer[] = [];
const providers: MemoryKeyProvider[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    try {
      await server.close();
    } catch {
      /* already closed */
    }
  }
  for (const provider of providers.splice(0)) {
    try {
      provider.destroyAll();
    } catch {
      /* already destroyed */
    }
  }
  for (const store of stores.splice(0)) {
    try {
      store.close();
    } catch {
      /* already closed */
    }
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function logger(): Logger {
  return {
    level: 'error',
    child: () => logger(),
    debug() {},
    info() {},
    warn() {},
    error() {},
  } as unknown as Logger;
}

function minimalApi(): DaemonApi {
  return {
    getStatus: () => ({ phase: 'RUNNING' }) as never,
    getReadiness: () => ({ ready: true, reason: null }),
    listPersonas: () => [],
    getPersona: () => null,
    createPersona: async () => ({}) as never,
    startPersona: async () => ({}) as never,
    suspendPersona: async () => ({}) as never,
    resumePersona: async () => ({}) as never,
    stopPersona: async () => ({}) as never,
    listEvents: () => [],
    getEvent: () => null,
    listTasks: () => [],
    listSessions: () => [],
  };
}

interface Fixture {
  readonly dir: string;
  readonly store: Store;
  readonly repos: Repositories;
  readonly provider: MemoryKeyProvider;
  readonly service: FactualRecordService;
  readonly registry: ReturnType<typeof createAdapterRegistryService>;
  readonly server: LocalApiServer;
  readonly recordA: FactualRecordId;
  readonly recordB: FactualRecordId;
  readonly capabilityA: string;
  readonly capabilityB: string;
  readonly capabilityPlain: string;
  setNowFailure(value: boolean): void;
}

async function makeFixture(
  options: {
    readonly clock?: () => number;
    readonly gateLimiter?: ReturnType<typeof createAdapterRateLimiter>;
    readonly emptyProvider?: boolean;
  } = {},
): Promise<Fixture> {
  const dir = mkdtempSync(join(tmpdir(), 'sh-e4-routes-'));
  dirs.push(dir);
  const store = openStore({ file: join(dir, 'soul.db') });
  stores.push(store);
  migrate(store);
  const repos = createRepositories(store);
  for (const [id, name] of [
    [PERSONA_A, 'A'],
    [PERSONA_B, 'B'],
  ] as const) {
    repos.personas.insert({
      id,
      displayName: name,
      state: 'RUNNING',
      createdAt: NOW,
      updatedAt: NOW,
    });
  }

  let nowFailure = false;
  const now = (): number => {
    if (nowFailure) throw new Error('clock failure');
    return NOW;
  };
  const seeds = options.emptyProvider
    ? []
    : [
        {
          personaId: PERSONA_A,
          domain: 'factual' as const,
          keyPointer: KEY_A,
          key: randomBytes(32),
        },
        {
          personaId: PERSONA_B,
          domain: 'factual' as const,
          keyPointer: KEY_B,
          key: randomBytes(32),
        },
      ];
  const provider = createMemoryKeyProvider(seeds);
  providers.push(provider);
  const service = createFactualRecordService({ store, keyProvider: provider, now });

  // Mode ② for A and B; B is later forced back to ① while its key stays
  // injected to prove the gate rejects mode ① independently of key presence.
  for (const personaId of [PERSONA_A, PERSONA_B]) {
    service.switchMode({
      personaId,
      targetMode: 'complete_record',
      actor: 'operator',
      disposition: 'new_records_only',
      noticeVersion: COMPLETE_RECORD_NOTICE_VERSION,
    });
  }
  const recordA = service.createRecord({
    personaId: PERSONA_A,
    content: CANARY_A,
    keyPointer: KEY_A,
  }).recordId;
  const recordB = service.createRecord({
    personaId: PERSONA_B,
    content: CANARY_B,
    keyPointer: KEY_B,
  }).recordId;

  const registry = createAdapterRegistryService({
    repository: repos.adapterRegistry,
    now: () => NOW,
    rotationOverlapMs: 0,
  });
  const capabilityA = registry.issue({
    adapterId: ADAPTER_A,
    sources: [SOURCE],
    personaIds: [PERSONA_A],
    scopes: ['factual:gate'],
  }).capability;
  const capabilityB = registry.issue({
    adapterId: ADAPTER_B,
    sources: [SOURCE],
    personaIds: [PERSONA_B],
    scopes: ['factual:gate'],
  }).capability;
  const capabilityPlain = registry.issue({
    adapterId: ADAPTER_PLAIN,
    sources: [SOURCE],
    personaIds: [PERSONA_A],
  }).capability;

  const admin = createAdapterAdminService({
    registry,
    audits: repos.adapterAudits,
    logger: logger(),
    now: () => NOW,
  });

  const server = createLocalApiServer({
    api: minimalApi(),
    token: verifier,
    readiness: () => ({ ready: true, reason: null }),
    port: PORT,
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    adapters: { admin },
    factualGate: {
      registry,
      gate: service,
      rateLimiter:
        options.gateLimiter ?? createAdapterRateLimiter({ refillPerSecond: 1_000, burst: 1_000 }),
      now: () => NOW,
    },
    securityModes: { service },
  });
  await server.listen();
  servers.push(server);

  return {
    dir,
    store,
    repos,
    provider,
    service,
    registry,
    server,
    recordA,
    recordB,
    capabilityA,
    capabilityB,
    capabilityPlain,
    setNowFailure(value: boolean) {
      nowFailure = value;
    },
  };
}

interface HttpResult {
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
    readonly rawBody?: string;
  } = {},
): Promise<HttpResult> {
  const headers: Record<string, string> = {
    origin: BASE,
    'content-type': 'application/json',
    connection: 'close',
  };
  if (options.capability !== undefined) {
    headers['authorization'] = `Bearer ${options.capability}`;
  } else {
    const token = options.token === undefined ? TOKEN : options.token;
    if (token !== null) headers['authorization'] = `Bearer ${token}`;
  }
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers,
    ...(options.body === undefined && options.rawBody === undefined
      ? {}
      : { body: options.rawBody ?? JSON.stringify(options.body) }),
  });
  const text = await response.text();
  return {
    status: response.status,
    body: text.length === 0 ? null : (JSON.parse(text) as unknown),
    text,
    headers: response.headers,
  };
}

function expectContractError(result: HttpResult, status: number, code: string): void {
  expect(result.status).toBe(status);
  expect(validateError(result.body), JSON.stringify(validateError.errors)).toBe(true);
  expect(result.body).toStrictEqual({
    error: {
      code,
      message: (result.body as { error: { message: string } }).error.message,
    },
  });
  expect(result.text).not.toContain(CANARY_A);
  expect(result.text).not.toContain(CANARY_B);
  expect(result.headers.get('cache-control')).toContain('no-store');
}

function auditRows(repos: Repositories, personaId: PersonaId) {
  return repos.factualGateAudits.listPageByPersona({ personaId });
}

describe('E4 factual gate route (real SQLite + real Fastify)', () => {
  it('returns a schema-valid one-shot response and writes metadata-only granted audit', async () => {
    const tick = { value: NOW };
    const fixture = await makeFixture({ clock: () => (tick.value += 1_000_000) });
    const result = await call('POST', '/v1/factual/gate', {
      capability: fixture.capabilityA,
      body: { personaId: PERSONA_A, recordId: fixture.recordA },
    });

    expect(result.status).toBe(200);
    expect(validateGateResponse(result.body), JSON.stringify(validateGateResponse.errors)).toBe(
      true,
    );
    expect(result.body).toMatchObject({
      personaId: PERSONA_A,
      recordId: fixture.recordA,
      content: CANARY_A,
      createdAt: NOW,
    });
    expect(result.headers.get('cache-control')).toBe('no-store');
    expect(result.text).not.toContain(fixture.capabilityA);

    const audits = auditRows(fixture.repos, PERSONA_A);
    expect(audits.length).toBe(1);
    expect(audits[0]).toMatchObject({
      personaId: PERSONA_A,
      recordId: fixture.recordA,
      caller: ADAPTER_A,
      resultCode: 'granted',
    });
    for (const value of Object.values(audits[0] as unknown as Record<string, unknown>)) {
      expect(String(value)).not.toContain(CANARY_A);
      expect(String(value)).not.toContain(fixture.capabilityA);
    }
  });

  it('rejects management Bearer, malformed capability and schema-invalid bodies with fixed codes', async () => {
    const tick = { value: NOW };
    const fixture = await makeFixture({ clock: () => (tick.value += 1_000_000) });

    const management = await call('POST', '/v1/factual/gate', {
      token: TOKEN,
      body: { personaId: PERSONA_A, recordId: fixture.recordA },
    });
    expectContractError(management, 401, 'auth_failed');

    const missing = await call('POST', '/v1/factual/gate', {
      token: null,
      body: { personaId: PERSONA_A, recordId: fixture.recordA },
    });
    expectContractError(missing, 401, 'auth_failed');

    const malformedCapability = await call('POST', '/v1/factual/gate', {
      capability: 'not-a-capability',
      body: { personaId: PERSONA_A, recordId: fixture.recordA },
    });
    expectContractError(malformedCapability, 401, 'auth_failed');

    const invalidBodies: readonly unknown[] = [
      [],
      null,
      {},
      { personaId: PERSONA_A },
      { recordId: fixture.recordA },
      { personaId: PERSONA_A, recordId: fixture.recordA, extra: true },
      { personaId: 'bad', recordId: fixture.recordA },
      { personaId: PERSONA_A, recordId: 'bad record' },
    ];
    for (const body of invalidBodies) {
      const result = await call('POST', '/v1/factual/gate', {
        capability: fixture.capabilityA,
        body,
      });
      expectContractError(result, 400, 'schema_invalid');
    }
    const malformedJson = await call('POST', '/v1/factual/gate', {
      capability: fixture.capabilityA,
      rawBody: '{"personaId":',
    });
    expectContractError(malformedJson, 400, 'schema_invalid');
    expect(auditRows(fixture.repos, PERSONA_A)).toHaveLength(0);
  });

  it('enforces unrevoked/valid capability, factual:gate scope and single-persona binding without audits on scope denial', async () => {
    const tick = { value: NOW };
    const fixture = await makeFixture({ clock: () => (tick.value += 1_000_000) });

    // No factual:gate scope (stimulus-only adapter) → 403, no audit.
    const plain = await call('POST', '/v1/factual/gate', {
      capability: fixture.capabilityPlain,
      body: { personaId: PERSONA_A, recordId: fixture.recordA },
    });
    expectContractError(plain, 403, 'factual_gate_denied');
    expect(auditRows(fixture.repos, PERSONA_A)).toHaveLength(0);

    // Bound to B, asks for A → 403, no audit on A or B.
    const cross = await call('POST', '/v1/factual/gate', {
      capability: fixture.capabilityB,
      body: { personaId: PERSONA_A, recordId: fixture.recordA },
    });
    expectContractError(cross, 403, 'factual_gate_denied');
    expect(auditRows(fixture.repos, PERSONA_A)).toHaveLength(0);
    expect(auditRows(fixture.repos, PERSONA_B)).toHaveLength(0);

    // A asks for a missing record on A → 403 and a denied audit.
    const missingRecord = await call('POST', '/v1/factual/gate', {
      capability: fixture.capabilityA,
      body: { personaId: PERSONA_A, recordId: `fact_${'0'.repeat(32)}` },
    });
    expectContractError(missingRecord, 403, 'factual_gate_denied');
    expect(auditRows(fixture.repos, PERSONA_A)).toMatchObject([
      { recordId: `fact_${'0'.repeat(32)}`, resultCode: 'denied', caller: ADAPTER_A },
    ]);

    // Revoked capability → 401 auth_failed.
    fixture.registry.revoke(ADAPTER_A);
    const revoked = await call('POST', '/v1/factual/gate', {
      capability: fixture.capabilityA,
      body: { personaId: PERSONA_A, recordId: fixture.recordA },
    });
    expectContractError(revoked, 401, 'auth_failed');
  });

  it('mode ① always rejects at the route even with injected key and denies without plaintext', async () => {
    const tick = { value: NOW };
    const fixture = await makeFixture({ clock: () => (tick.value += 1_000_000) });
    // Force B back to mode ① while its factual key is still injected.
    withWrite(fixture.store, (tx) => {
      tx.prepare("UPDATE personas SET security_mode = 'subjective_forgetting' WHERE id = ?").run(
        PERSONA_B,
      );
    });
    const result = await call('POST', '/v1/factual/gate', {
      capability: fixture.capabilityB,
      body: { personaId: PERSONA_B, recordId: fixture.recordB },
    });
    expectContractError(result, 403, 'factual_gate_denied');
    expect(auditRows(fixture.repos, PERSONA_B)).toMatchObject([
      { personaId: PERSONA_B, recordId: fixture.recordB, resultCode: 'denied', caller: ADAPTER_B },
    ]);
    expect(result.text).not.toContain(CANARY_B);
  });

  it('maps unexpected internal failures to fixed 500 internal_error without leaking plaintext', async () => {
    const tick = { value: NOW };
    const fixture = await makeFixture({ clock: () => (tick.value += 1_000_000) });
    fixture.setNowFailure(true);
    const result = await call('POST', '/v1/factual/gate', {
      capability: fixture.capabilityA,
      body: { personaId: PERSONA_A, recordId: fixture.recordA },
    });
    expectContractError(result, 500, 'internal_error');
    expect(auditRows(fixture.repos, PERSONA_A)).toHaveLength(0);
  });

  it('inherits Host/Origin protection, exempts only exact POST gate path and keeps management routes isolated', async () => {
    const tick = { value: NOW };
    const fixture = await makeFixture({ clock: () => (tick.value += 1_000_000) });

    const badHost = await fixture.server.app.inject({
      method: 'POST',
      url: '/v1/factual/gate',
      headers: {
        host: '127.0.0.1:19999',
        'content-type': 'application/json',
        authorization: `Bearer ${fixture.capabilityA}`,
      },
      payload: JSON.stringify({ personaId: PERSONA_A, recordId: fixture.recordA }),
    });
    expect(badHost.statusCode).toBe(403);
    expect(badHost.json()).toStrictEqual({
      error: { code: 'forbidden', message: 'request forbidden' },
    });

    const badOrigin = await fixture.server.app.inject({
      method: 'POST',
      url: '/v1/factual/gate',
      headers: {
        host: HOST,
        origin: 'http://evil.example',
        'content-type': 'application/json',
        authorization: `Bearer ${fixture.capabilityA}`,
      },
      payload: JSON.stringify({ personaId: PERSONA_A, recordId: fixture.recordA }),
    });
    expect(badOrigin.statusCode).toBe(403);

    // Deformed gate path does not bypass management auth; with management
    // Bearer it is a fixed local 404.
    const deformedCapability = await fixture.server.app.inject({
      method: 'POST',
      url: '/v1/factual/gate/',
      headers: {
        host: HOST,
        'content-type': 'application/json',
        authorization: `Bearer ${fixture.capabilityA}`,
      },
      payload: JSON.stringify({ personaId: PERSONA_A, recordId: fixture.recordA }),
    });
    expect(deformedCapability.statusCode).toBe(401);
    const deformedManagement = await fixture.server.app.inject({
      method: 'POST',
      url: '/v1/factual/gate/',
      headers: {
        host: HOST,
        'content-type': 'application/json',
        authorization: `Bearer ${TOKEN}`,
      },
      payload: JSON.stringify({ personaId: PERSONA_A, recordId: fixture.recordA }),
    });
    expect(deformedManagement.statusCode).toBe(404);
    expect(deformedManagement.json()).toStrictEqual({
      error: { code: 'not_found', message: 'resource not found' },
    });

    // Adapter capability cannot call management security-mode routes.
    const capabilityOnManagement = await call('GET', `/v1/personas/${PERSONA_A}/security-mode`, {
      capability: fixture.capabilityA,
    });
    expect(capabilityOnManagement.status).toBe(401);
    expect(capabilityOnManagement.text).not.toContain(CANARY_A);
  });

  it('enforces global token bucket and independent per-capability gate rate limits before decryption', async () => {
    // Global bucket: fixed clock, burst 20 → 21st request is 429.
    let fixture = await makeFixture({ clock: () => 0 });
    let last: HttpResult | null = null;
    for (let index = 0; index < 21; index += 1) {
      last = await call('POST', '/v1/factual/gate', {
        capability: fixture.capabilityA,
        body: { personaId: PERSONA_A, recordId: fixture.recordA },
      });
      if (index < 20) expect(last.status).toBe(200);
    }
    expect(last).not.toBeNull();
    expect(last?.status).toBe(429);
    expect(validateError(last?.body), JSON.stringify(validateError.errors)).toBe(true);
    expect((last?.body as { error: { code: string } }).error.code).toBe('rate_limited');
    expect(last?.text).not.toContain(CANARY_A);
    await fixture.server.close();
    servers.splice(servers.indexOf(fixture.server), 1);

    // Per-capability: A burst 1 is limited on its 2nd call; B is unaffected.
    const limiter = createAdapterRateLimiter({ refillPerSecond: 0, burst: 1 });
    fixture = await makeFixture({ clock: () => 0, gateLimiter: limiter });
    const a1 = await call('POST', '/v1/factual/gate', {
      capability: fixture.capabilityA,
      body: { personaId: PERSONA_A, recordId: fixture.recordA },
    });
    expect(a1.status).toBe(200);
    const auditsAfterA1 = auditRows(fixture.repos, PERSONA_A).length;
    const a2 = await call('POST', '/v1/factual/gate', {
      capability: fixture.capabilityA,
      body: { personaId: PERSONA_A, recordId: fixture.recordA },
    });
    expectContractError(a2, 429, 'rate_limited');
    // Rate limited before decryption: no second granted audit or denied audit.
    expect(auditRows(fixture.repos, PERSONA_A).length).toBe(auditsAfterA1);
    const b1 = await call('POST', '/v1/factual/gate', {
      capability: fixture.capabilityB,
      body: { personaId: PERSONA_B, recordId: fixture.recordB },
    });
    expect(b1.status).toBe(200);
    expect((b1.body as { content: string }).content).toBe(CANARY_B);
  });
});

describe('E4 security_mode management routes', () => {
  it('reads mode + complete notice, switches with audit and keeps PersonaView out of runtime', async () => {
    const tick = { value: NOW };
    const fixture = await makeFixture({ clock: () => (tick.value += 1_000_000) });

    const unauthorized = await call('GET', `/v1/personas/${PERSONA_A}/security-mode`, {
      token: null,
    });
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.body).toStrictEqual({
      error: { code: 'unauthorized', message: 'authentication required' },
    });

    const read = await call('GET', `/v1/personas/${PERSONA_A}/security-mode`);
    expect(read.status).toBe(200);
    expect(read.body).toStrictEqual({
      personaId: PERSONA_A,
      securityMode: 'complete_record',
      completeRecordNotice: COMPLETE_RECORD_NOTICE,
    });
    expect(
      (read.body as { completeRecordNotice: { statements: string[] } }).completeRecordNotice,
    ).toHaveProperty('statements');
    expect(
      (read.body as { completeRecordNotice: { statements: string[] } }).completeRecordNotice
        .statements,
    ).toHaveLength(3);

    // Same-mode idempotent response: no audit, no change.
    const auditsBefore = fixture.repos.securityModeAudits.listPageByPersona({
      personaId: PERSONA_A,
    }).length;
    const same = await call('POST', `/v1/personas/${PERSONA_A}/security-mode`, {
      body: {
        targetMode: 'complete_record',
        actor: 'operator',
        disposition: 'new_records_only',
        noticeVersion: COMPLETE_RECORD_NOTICE_VERSION,
      },
    });
    expect(same.status).toBe(200);
    expect(same.body).toMatchObject({
      personaId: PERSONA_A,
      securityMode: 'complete_record',
      changed: false,
      auditRecorded: false,
    });
    expect(
      fixture.repos.securityModeAudits.listPageByPersona({ personaId: PERSONA_A }).length,
    ).toBe(auditsBefore);

    const unknown = await call('GET', `/v1/personas/psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABE/security-mode`);
    expect(unknown.status).toBe(404);
    expect(unknown.body).toStrictEqual({
      error: { code: 'not_found', message: 'resource not found' },
    });

    const invalidBodies = [
      {},
      { targetMode: 'bogus', actor: 'operator' },
      { targetMode: 'subjective_forgetting', disposition: 'delete_factual_records' },
      { targetMode: 'subjective_forgetting', actor: 'operator', extra: true },
      { targetMode: 'subjective_forgetting', actor: 7, disposition: 'delete_factual_records' },
    ];
    for (const body of invalidBodies) {
      const invalid = await call('POST', `/v1/personas/${PERSONA_A}/security-mode`, { body });
      expect(invalid.status).toBe(400);
      expect(invalid.body).toStrictEqual({
        error: { code: 'invalid_request', message: 'invalid request' },
      });
    }

    // ②→① missing disposition → 400 fixed transition error.
    const missingDisposition = await call('POST', `/v1/personas/${PERSONA_A}/security-mode`, {
      body: { targetMode: 'subjective_forgetting', actor: 'operator' },
    });
    expect(missingDisposition.status).toBe(400);
    expect(missingDisposition.body).toStrictEqual({
      error: { code: 'invalid_request', message: 'invalid request' },
    });

    const off = await call('POST', `/v1/personas/${PERSONA_A}/security-mode`, {
      body: {
        targetMode: 'subjective_forgetting',
        actor: ' operator ',
        disposition: 'retain_ciphertext_without_key',
      },
    });
    expect(off.status).toBe(200);
    expect(off.body).toMatchObject({
      personaId: PERSONA_A,
      securityMode: 'subjective_forgetting',
      changed: true,
      disposition: 'retain_ciphertext_without_key',
      auditRecorded: true,
    });
    expect(off.text).not.toContain(CANARY_A);
    expect(
      fixture.repos.securityModeAudits.listPageByPersona({ personaId: PERSONA_A }).at(-1),
    ).toMatchObject({
      personaId: PERSONA_A,
      fromMode: 'complete_record',
      toMode: 'subjective_forgetting',
      actor: 'operator',
      disposition: 'retain_ciphertext_without_key',
    });
    // Stored row retained (retain disposition) but key is destroyed → gate denies.
    expect(fixture.repos.factualRecords.getById(PERSONA_A, fixture.recordA)).not.toBeNull();
    const denied = await call('POST', '/v1/factual/gate', {
      capability: fixture.capabilityA,
      body: { personaId: PERSONA_A, recordId: fixture.recordA },
    });
    expectContractError(denied, 403, 'factual_gate_denied');
    expect(denied.text).not.toContain(CANARY_A);

    // ①→② requires the exact noticed version.
    const noNotice = await call('POST', `/v1/personas/${PERSONA_A}/security-mode`, {
      body: { targetMode: 'complete_record', actor: 'operator' },
    });
    expect(noNotice.status).toBe(400);
    const wrongNotice = await call('POST', `/v1/personas/${PERSONA_A}/security-mode`, {
      body: {
        targetMode: 'complete_record',
        actor: 'operator',
        disposition: 'new_records_only',
        noticeVersion: 'complete_record_notice_v0',
      },
    });
    expect(wrongNotice.status).toBe(400);
    const on = await call('POST', `/v1/personas/${PERSONA_A}/security-mode`, {
      body: {
        targetMode: 'complete_record',
        actor: 'operator',
        disposition: 'new_records_only',
        noticeVersion: COMPLETE_RECORD_NOTICE_VERSION,
      },
    });
    expect(on.status).toBe(200);
    expect(on.body).toMatchObject({ securityMode: 'complete_record', changed: true });

    const readAfter = await call('GET', `/v1/personas/${PERSONA_A}/security-mode`);
    expect(readAfter.body).toMatchObject({ securityMode: 'complete_record' });
    const canaryBytes = Buffer.from(CANARY_A, 'utf8');
    for (const name of readdirSync(fixture.dir)) {
      expect(readFileSync(join(fixture.dir, name)).includes(canaryBytes)).toBe(false);
    }
  });
});

describe('E4 adapter management scopes', () => {
  it('issues scopes with single-persona binding and exposes them in the AdapterView', async () => {
    const tick = { value: NOW };
    await makeFixture({ clock: () => (tick.value += 1_000_000) });

    const issued = await call('POST', '/v1/adapters', {
      body: {
        adapterId: 'scoped-gate',
        sources: [SOURCE],
        personaIds: [PERSONA_A],
        scopes: ['factual:gate'],
        actor: 'operator',
        reason: 'grant gate',
      },
    });
    expect(issued.status).toBe(201);
    expect((issued.body as { adapter: { scopes: string[] } }).adapter.scopes).toStrictEqual([
      'factual:gate',
    ]);

    const twoPersonas = await call('POST', '/v1/adapters', {
      body: {
        adapterId: 'scoped-two',
        sources: [SOURCE],
        personaIds: [PERSONA_A, PERSONA_B],
        scopes: ['factual:gate'],
        actor: 'operator',
        reason: 'invalid scope binding',
      },
    });
    expect(twoPersonas.status).toBe(400);

    const badScope = await call('POST', '/v1/adapters', {
      body: {
        adapterId: 'scoped-bad',
        sources: [SOURCE],
        personaIds: [PERSONA_A],
        scopes: ['archive:read'],
        actor: 'operator',
        reason: 'invalid scope',
      },
    });
    expect(badScope.status).toBe(400);

    // Stimulus-only adapters keep working without scopes.
    const plain = await call('POST', '/v1/adapters', {
      body: {
        adapterId: 'scoped-plain',
        sources: [SOURCE],
        personaIds: [PERSONA_A],
        actor: 'operator',
        reason: 'plain adapter',
      },
    });
    expect(plain.status).toBe(201);
    expect((plain.body as { adapter: { scopes: string[] } }).adapter.scopes).toStrictEqual([]);
  });
});
