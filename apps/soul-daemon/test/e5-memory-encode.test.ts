/**
 * SH-013 E5 acceptance tests with real SQLite and real boundaries:
 *   - real SoulDaemon E2E: stimulus -> perception attention -> encode task ->
 *     external adapter POST /v1/memory/propose -> submitter -> encrypted rows
 *   - route auth / scope / binding / independent rate limit (DP5, T12)
 *   - TTL stale proposal, duplicate idempotency, task window < TTL
 *   - session clear entry perception.clearSession + Ingress close hook (S6, T9)
 */

import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { AdapterId, EventId, PersonaId, SessionId, SourceId } from '@soul-harness/contracts';
import { createAttentionGate } from '@soul-harness/attention';
import { createEmptyKeyProvider, type KeyProvider } from '@soul-harness/factual-record';
import { decrypt } from '@soul-harness/memory-graph';
import { createPerceptionService, type PerceptionService } from '@soul-harness/perception';
import { createRepositories, migrate, openStore, type Store } from '@soul-harness/persistence';
import {
  allocateTaskId,
  createMemoryEncodeSessionCleanup,
  createMemorySubmitter,
  createStimulusIngress,
  type StimulusIngress,
} from '@soul-harness/runtime';
import { afterEach, describe, expect, it } from 'vitest';

import { API_TOKEN_FILE_NAME } from '../src/api/token.js';
import { loadConfig } from '../src/config.js';
import { SoulDaemon } from '../src/daemon.js';
import { createRecordingLogger, removeTempDir, TEST_POLICY_ENV } from './helpers/harness.js';

const BASE = 'http://127.0.0.1:18700';
const SOURCE = 'cli.chat' as SourceId;
const CANARY = 'E5-DAEMON-CANARY-4d8a1f90-绝密-MEMORY';
const BODY = '01JQ8Z3K5M7P9R2T4V6X8Z';
const NOW = 1_731_700_000_000;

const dirs: string[] = [];
const daemons: SoulDaemon[] = [];
const stores: Store[] = [];
const ingresses: StimulusIngress[] = [];

afterEach(async () => {
  for (const daemon of daemons.splice(0)) {
    try {
      await daemon.stop('e5-test-cleanup');
    } catch {
      /* already stopped */
    }
  }
  for (const ingress of ingresses.splice(0)) {
    try {
      ingress.close();
    } catch {
      /* already closed */
    }
  }
  for (const store of stores.splice(0)) {
    try {
      store.close();
    } catch {
      /* already closed */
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
    readonly rawBody?: string;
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
    ...(options.rawBody !== undefined
      ? { body: options.rawBody }
      : options.body === undefined
        ? {}
        : { body: JSON.stringify(options.body) }),
  });
  const text = await response.text();
  return {
    status: response.status,
    body: text.length === 0 ? null : (JSON.parse(text) as unknown),
    text,
    headers: response.headers,
  };
}

function stimulusBody(
  personaId: PersonaId,
  adapterId: AdapterId,
  ref: string,
  text: string,
): Record<string, unknown> {
  return {
    schema: 'soul.stimulus.input.v1',
    personaId,
    adapterId,
    source: SOURCE,
    adapterEventRef: ref,
    requestNonce: 'NQ7xK2mR9tVb4Wc8',
    payload: { kind: 'text.plain', version: 1, text },
  };
}

function proposalBody(
  personaId: PersonaId,
  eventId: EventId,
  text: string,
  version = 0,
  epoch = 1,
): Record<string, unknown> {
  return {
    personaId,
    sourceEventId: eventId,
    baseVersion: version,
    baseEpoch: epoch,
    nodes: [{ tempId: 'n1', kind: 'Experience', text }],
    edges: [],
  };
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

describe('E5 real SoulDaemon E2E', () => {
  it('encodes a proposal, enforces route guards, keeps plaintext out of disk/logs, and expires late proposals', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sh-e5-daemon-'));
    dirs.push(dir);
    const databaseFile = join(dir, 'soul.db');
    const keyProvider: KeyProvider = createEmptyKeyProvider();

    const config = loadConfig(
      {
        SOUL_DATA_DIR: dir,
        ...TEST_POLICY_ENV,
        SOUL_INGRESS_BUFFER_TTL_MS: '800',
        SOUL_MEMORY_PROPOSE_RATE_PER_SECOND: '1',
        SOUL_MEMORY_PROPOSE_RATE_BURST: '3',
      },
      process.cwd(),
    );
    const { logger, records } = createRecordingLogger();
    const daemon = new SoulDaemon({ config, logger, keyProvider });
    daemons.push(daemon);
    const report = await daemon.start();
    expect(report.phase).toBe('RUNNING');
    const token = readFileSync(join(dir, API_TOKEN_FILE_NAME), 'utf8').replace(/\r?\n$/u, '');

    // Real management API: create + start two personas.
    const personaA = (
      (await call('POST', '/v1/personas', { token, body: { displayName: 'E5 A' } })).body as {
        persona: { id: PersonaId };
      }
    ).persona.id;
    const personaB = (
      (await call('POST', '/v1/personas', { token, body: { displayName: 'E5 B' } })).body as {
        persona: { id: PersonaId };
      }
    ).persona.id;
    expect((await call('POST', `/v1/personas/${personaA}/start`, { token, body: {} })).status).toBe(
      200,
    );
    expect((await call('POST', `/v1/personas/${personaB}/start`, { token, body: {} })).status).toBe(
      200,
    );

    const personaRow = readAll(
      databaseFile,
      'SELECT version, epoch FROM personas WHERE id = ?',
      personaA,
    )[0]!;
    const baseVersion = Number(personaRow['version']);
    const baseEpoch = Number(personaRow['epoch']);

    const issue = async (
      adapterId: string,
      personaIds: PersonaId[],
      scopes?: string[],
    ): Promise<string> => {
      const issued = await call('POST', '/v1/adapters', {
        token,
        body: {
          adapterId,
          sources: [SOURCE],
          personaIds,
          ...(scopes === undefined ? {} : { scopes }),
          actor: 'operator',
          reason: 'e5 test',
        },
      });
      expect(issued.status).toBe(201);
      return (issued.body as { capability: string }).capability;
    };

    const happyCap = await issue('cli', [personaA], ['memory:propose']);
    const rateCap = await issue('cli2', [personaA], ['memory:propose']);
    const noScopeCap = await issue('cli3', [personaA]);
    const mismatchCap = await issue('cli5', [personaA], ['memory:propose']);

    // Issuance refuses a scoped capability bound to more than one persona.
    const multiPersona = await call('POST', '/v1/adapters', {
      token,
      body: {
        adapterId: 'cli4',
        sources: [SOURCE],
        personaIds: [personaA, personaB],
        scopes: ['memory:propose'],
        actor: 'operator',
        reason: 'e5 test',
      },
    });
    expect(multiPersona.status).toBe(400);
    expect((multiPersona.body as { error: { code: string } }).error.code).toBe('invalid_request');

    // T7/T8/T11: real stimulus -> perception -> attention -> encode task.
    const stimulus = await call('POST', '/v1/stimuli', {
      capability: happyCap,
      body: stimulusBody(personaA, 'cli' as AdapterId, 'e5-e2e-1', CANARY),
    });
    expect(stimulus.status).toBe(202);
    const eventId = (stimulus.body as { eventId: EventId }).eventId;

    const attention = readAll(
      databaseFile,
      'SELECT status, attention_outcome, received_at FROM events WHERE id = ?',
      eventId,
    )[0]!;
    expect(attention['status']).toBe('accepted');
    expect(attention['attention_outcome']).toBe('partially_aware');
    const receivedAt = Number(attention['received_at']);

    const tasksAfterAccept = readAll(
      databaseFile,
      "SELECT id, kind, priority, payload_json, scheduled_at, state FROM tasks WHERE kind = 'stimulus.encode'",
    );
    expect(tasksAfterAccept).toHaveLength(1);
    const taskPayload = JSON.parse(String(tasksAfterAccept[0]!['payload_json'])) as Record<
      string,
      unknown
    >;
    expect(taskPayload).toMatchObject({ eventId });
    expect(Object.keys(taskPayload).sort()).toEqual(['eventId', 'schema']);
    expect(tasksAfterAccept[0]!['state']).toBe('queued');
    const scheduledAt = Number(tasksAfterAccept[0]!['scheduled_at']);
    expect(scheduledAt).toBeGreaterThanOrEqual(receivedAt + 250);
    expect(scheduledAt).toBeLessThan(receivedAt + 800);
    expect(scheduledAt).toBeLessThan(receivedAt + 400 + 250);

    // Happy commit through the real HTTP route.
    const first = await call('POST', '/v1/memory/propose', {
      capability: happyCap,
      body: proposalBody(personaA, eventId, CANARY, baseVersion, baseEpoch),
    });
    expect(first.status).toBe(200);
    expect(first.headers.get('cache-control')).toBe('no-store');
    expect(first.text).not.toContain(CANARY);
    const committed = first.body as {
      status: string;
      sourceEventId: string;
      nodeIds: string[];
      edgeIds: string[];
      fragmentIds: string[];
    };
    expect(committed).toMatchObject({
      status: 'committed',
      sourceEventId: eventId,
      edgeIds: [],
    });
    expect(committed.nodeIds).toHaveLength(1);
    expect(committed.fragmentIds).toHaveLength(1);

    // Idempotent duplicate through the route (still inside TTL).
    const duplicate = await call('POST', '/v1/memory/propose', {
      capability: happyCap,
      body: proposalBody(personaA, eventId, CANARY, baseVersion, baseEpoch),
    });
    expect(duplicate.status).toBe(200);
    expect(duplicate.body).toMatchObject({
      status: 'duplicate',
      sourceEventId: eventId,
      nodeIds: committed.nodeIds,
    });
    expect(
      readAll(databaseFile, 'SELECT id FROM memory_nodes WHERE persona_id = ?', personaA),
    ).toHaveLength(1);
    expect(
      readAll(databaseFile, 'SELECT id FROM memory_fragments WHERE persona_id = ?', personaA),
    ).toHaveLength(1);

    // Ciphertext on disk is not plaintext; the in-memory key decrypts it back.
    const fragmentRow = readAll(
      databaseFile,
      'SELECT id, content_enc, key_id FROM memory_fragments WHERE persona_id = ?',
      personaA,
    )[0]!;
    const ciphertext = fragmentRow['content_enc'] as Uint8Array;
    expect(Buffer.from(ciphertext).toString('utf8')).not.toContain(CANARY);
    const fragmentId = String(fragmentRow['id']);
    const keyPointer = String(fragmentRow['key_id']);
    const key = keyProvider.resolveKey({
      personaId: personaA,
      domain: 'subjective',
      keyPointer: keyPointer as never,
    });
    try {
      const plain = decrypt(ciphertext, key, {
        domain: 'subjective',
        personaId: personaA,
        entity: 'fragment',
        entityId: fragmentId as never,
        field: 'content_enc',
      });
      expect(Buffer.from(plain).toString('utf8')).toBe(CANARY);
      plain.fill(0);
    } finally {
      key.fill(0);
    }

    // Scheduler handler settles the encode task as done (real Scheduler dispatch).
    const deadline = Date.now() + 3_000;
    let tasksNow: Array<Record<string, unknown>> = [];
    while (Date.now() < deadline) {
      tasksNow = readAll(
        databaseFile,
        "SELECT state, attempt, finished_at FROM tasks WHERE kind = 'stimulus.encode'",
      );
      if (tasksNow[0]?.['state'] === 'done') break;
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    expect(tasksNow[0]?.['state']).toBe('done');

    // T12 route auth / scope / binding / fixed error surface.
    const unauth = await call('POST', '/v1/memory/propose', {
      body: proposalBody(personaA, eventId, CANARY, baseVersion, baseEpoch),
    });
    expect(unauth.status).toBe(401);
    expect(unauth.body).toEqual({
      error: { code: 'auth_failed', message: 'authentication failed' },
    });

    const management = await call('POST', '/v1/memory/propose', {
      token,
      body: proposalBody(personaA, eventId, CANARY, baseVersion, baseEpoch),
    });
    expect(management.status).toBe(401);
    expect(management.body).toEqual({
      error: { code: 'auth_failed', message: 'authentication failed' },
    });

    const noScope = await call('POST', '/v1/memory/propose', {
      capability: noScopeCap,
      body: proposalBody(personaA, eventId, CANARY, baseVersion, baseEpoch),
    });
    expect(noScope.status).toBe(403);
    expect(noScope.body).toEqual({
      error: { code: 'untrusted_source', message: 'source is not trusted for this adapter' },
    });

    const mismatch = await call('POST', '/v1/memory/propose', {
      capability: mismatchCap,
      body: proposalBody(personaB, eventId, CANARY, baseVersion, baseEpoch),
    });
    expect(mismatch.status).toBe(403);
    expect((mismatch.body as { error: { code: string } }).error.code).toBe('untrusted_source');
    expect(mismatch.text).not.toContain(CANARY);

    // Independent per-capability bucket: burst 3 allows three schema errors, the fourth is 429.
    for (let index = 0; index < 3; index += 1) {
      const invalid = await call('POST', '/v1/memory/propose', {
        capability: rateCap,
        body: { schema: 'ignored', text: CANARY },
      });
      expect(invalid.status).toBe(400);
      expect((invalid.body as { error: { code: string } }).error.code).toBe('schema_invalid');
      expect(invalid.text).not.toContain(CANARY);
    }
    const limited = await call('POST', '/v1/memory/propose', {
      capability: rateCap,
      body: {},
    });
    expect(limited.status).toBe(429);
    expect(limited.body).toEqual({
      error: { code: 'rate_limited', message: 'too many requests' },
    });

    // H13/TTL: a late proposal after the actual TTL is stale and writes nothing.
    const remaining = receivedAt + 800 + 80 - Date.now();
    if (remaining > 0) {
      await new Promise((resolve) => setTimeout(resolve, remaining));
    }
    const late = await call('POST', '/v1/memory/propose', {
      capability: happyCap,
      body: proposalBody(personaA, eventId, CANARY, baseVersion, baseEpoch),
    });
    expect(late.status).toBe(409);
    expect(late.body).toEqual({
      error: { code: 'memory_proposal_stale', message: 'memory proposal is stale' },
    });
    expect(
      readAll(databaseFile, 'SELECT id FROM memory_nodes WHERE persona_id = ?', personaA),
    ).toHaveLength(1);

    // No plaintext or capability leakage in logs or on disk.
    const logText = JSON.stringify(records);
    expect(logText).not.toContain(CANARY);
    expect(logText).not.toContain(happyCap);
    expect(scanDirForCanary(dir, CANARY)).toEqual([]);

    await daemon.stop('e5-done');
    expect(scanDirForCanary(dir, CANARY)).toEqual([]);
  }, 30_000);
});

describe('E5 session clear service entry (real SQLite)', () => {
  it('T9: perception.clearSession drops buffer, expires event, cancels queued/paused tasks and waiters', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sh-e5-session-'));
    dirs.push(dir);
    const store = openStore({ file: join(dir, 'soul.db') });
    migrate(store);
    stores.push(store);
    const repos = createRepositories(store);
    const personaId = `psn_${BODY}0C10` as PersonaId;
    repos.personas.insert({
      id: personaId,
      displayName: 'Session',
      state: 'RUNNING',
      createdAt: NOW,
      updatedAt: NOW,
    });

    const logs: Array<{ event: string; fields?: unknown }> = [];
    const logger = {
      debug: (event: string, fields?: unknown) => logs.push({ event, fields }),
      info: (event: string, fields?: unknown) => logs.push({ event, fields }),
      warn: (event: string, fields?: unknown) => logs.push({ event, fields }),
      error: (event: string, fields?: unknown) => logs.push({ event, fields }),
    };
    const keyProvider = createEmptyKeyProvider();
    const attentionGate = createAttentionGate();
    const taskIds: string[] = [];

    let ingressRef: StimulusIngress | null = null;
    let perception: PerceptionService | null = null;
    const submitter = createMemorySubmitter({
      store,
      logger,
      keyProvider,
      bufferTtlMs: 60_000,
      now: () => NOW,
      isEventBuffered: (persona, event) => ingressRef?.hasBuffered(persona, event) ?? false,
    });
    const sessionCleanup = createMemoryEncodeSessionCleanup({
      store,
      logger,
      submitter,
      now: () => NOW,
    });
    const ingress = createStimulusIngress({
      store,
      logger,
      now: () => NOW,
      config: { queueCapacity: 100, bufferTtlMs: 60_000, personaAdmissionCapacity: 10 },
      onAccepted: (info) => {
        perception?.handleAccepted({
          personaId: info.personaId,
          eventId: info.eventId,
          sessionId: info.sessionId,
          source: info.source,
          adapterId: info.adapterId,
          salience: info.salience,
          receivedAt: info.receivedAt,
          occurredAt: info.occurredAt,
          expiresAt: info.expiresAt,
        });
      },
      onSessionClosed: (info) => {
        sessionCleanup.cancelSession({
          personaId: info.personaId,
          sessionId: info.sessionId,
          eventIds: info.eventIds,
        });
      },
    });
    ingressRef = ingress;
    ingresses.push(ingress);

    perception = createPerceptionService({
      now: () => NOW,
      ports: {
        evaluateAttention: (meta) => attentionGate.evaluate(meta),
        writeAttentionOutcome: (input) =>
          repos.events.setAttentionOutcome({
            id: input.eventId,
            personaId: input.personaId,
            outcome: input.outcome,
            updatedAt: input.at,
          }) !== null,
        enqueueEncodeTask: (input) => {
          const id = allocateTaskId({ now: () => NOW });
          taskIds.push(id);
          repos.tasks.insertQueuedTask({
            id,
            personaId: input.personaId,
            kind: 'stimulus.encode',
            channel: 'external',
            priority: input.priority,
            payloadRefs: { eventId: input.eventId },
            scheduledAt: input.scheduledAt,
          });
        },
        closeSessionResources: async ({ personaId: persona, sessionId }) => {
          await ingress.closeSession({ personaId: persona, sessionId });
        },
      },
    });

    const accepted = await ingress.acceptStimulus({
      stimulus: stimulusBody(personaId, 'cli' as AdapterId, 'e5-session-1', CANARY),
      externalSessionRef: 'sess-e5-close',
    });
    expect(accepted.outcome).toBe('accepted');
    if (accepted.outcome !== 'accepted') throw new Error('expected accepted');
    const eventId = accepted.eventId;
    const sessionId = accepted.sessionId;
    expect(sessionId).not.toBeNull();
    expect(ingress.hasBuffered(personaId, eventId)).toBe(true);
    expect(repos.events.getById({ personaId, id: eventId })?.attentionOutcome).toBe(
      'partially_aware',
    );
    expect(taskIds).toHaveLength(1);
    expect(repos.tasks.getById({ personaId, id: taskIds[0] as never })?.state).toBe('queued');

    // Add a paused encode task for the same event as well.
    const pausedId = allocateTaskId({ now: () => NOW });
    taskIds.push(pausedId);
    repos.tasks.insertQueuedTask({
      id: pausedId,
      personaId,
      kind: 'stimulus.encode',
      channel: 'external',
      priority: 0,
      payloadRefs: { eventId },
      scheduledAt: NOW + 1000,
    });
    expect(
      repos.tasks.setTaskState({
        id: pausedId,
        personaId,
        expectedState: 'queued',
        nextState: 'paused',
        at: NOW,
      })?.state,
    ).toBe('paused');

    const waiter = submitter.waitForProposal({ personaId, eventId, timeoutMs: 5_000 });
    await perception.clearSession({ personaId, sessionId: sessionId as SessionId });
    await expect(waiter).resolves.toBe('cancelled');

    expect(ingress.hasBuffered(personaId, eventId)).toBe(false);
    expect(ingress.readBuffered(personaId, eventId)).toBeNull();
    const eventAfter = repos.events.getById({ personaId, id: eventId });
    expect(eventAfter?.status).toBe('expired');
    expect(eventAfter?.statusReason).toBe('ttl_expired');
    for (const id of taskIds) {
      expect(repos.tasks.getById({ personaId, id: id as never })?.state).toBe('cancelled');
    }

    // A late proposal after session clear is stale and writes no memory rows.
    try {
      submitter.submitProposal({
        proposal: proposalBody(personaId, eventId, CANARY),
        boundPersonaId: personaId,
      });
      throw new Error('expected stale');
    } catch (error) {
      expect((error as { code?: string }).code).toBe('memory_proposal_stale');
    }
    expect(
      readAll(store.file, 'SELECT id FROM memory_nodes WHERE persona_id = ?', personaId),
    ).toHaveLength(0);
    expect(ingress.readBuffered(personaId, eventId)).toBeNull();
    expect(JSON.stringify(logs)).not.toContain(CANARY);
    expect(scanDirForCanary(dir, CANARY)).toEqual([]);
  });
});
