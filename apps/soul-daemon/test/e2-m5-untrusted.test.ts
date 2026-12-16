import { request } from 'node:http';

import { afterEach, describe, expect, it } from 'vitest';

import {
  DAEMON_URL,
  api,
  createPersona,
  issueCapability,
  sendStimulus,
  startRealDaemon,
  type RealDaemon,
} from './helpers/ws-v2-fault-fixtures.js';

const daemons: RealDaemon[] = [];

afterEach(async () => {
  for (const daemon of daemons.splice(0)) await daemon.stop();
});

interface HttpResult {
  readonly status: number;
  readonly text: string;
  readonly json: Record<string, unknown> | null;
}

function httpRequest(options: {
  readonly method?: string;
  readonly path: string;
  readonly headers?: Record<string, string>;
  readonly body?: string;
}): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const body = options.body;
    const req = request(
      {
        host: '127.0.0.1',
        port: 18_700,
        method: options.method ?? 'GET',
        path: options.path,
        headers: {
          Host: '127.0.0.1:18700',
          ...(body === undefined
            ? {}
            : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }),
          ...options.headers,
        },
      },
      (response) => {
        let text = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => {
          text += chunk;
        });
        response.on('end', () => {
          let json: Record<string, unknown> | null;
          try {
            json = text.length === 0 ? null : (JSON.parse(text) as Record<string, unknown>);
          } catch {
            json = null;
          }
          resolve({ status: response.statusCode ?? 0, text, json });
        });
      },
    );
    req.once('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function waitForUnauthorizedWs(token: string): Promise<{ code: number; reason: string }> {
  const socket = new WebSocket('ws://127.0.0.1:18700/v1/ws', ['soul.ws.v2']);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error('ws unauthorized close timeout'));
    }, 10_000);
    socket.addEventListener('open', () => {
      socket.send(JSON.stringify({ type: 'auth', token }));
    });
    socket.addEventListener(
      'close',
      (event) => {
        clearTimeout(timer);
        resolve({ code: event.code, reason: event.reason });
      },
      { once: true },
    );
    socket.addEventListener('error', () => {
      // The server may reject the upgrade or close immediately; close is the
      // authoritative observation for the auth boundary.
    });
  });
}

describe('SH-012 E2 M5 untrusted callers', () => {
  it('rejects missing/wrong credentials, wrong scope, bad Host/Origin, and keeps tokens out of logs/URLs', async () => {
    const daemon = await startRealDaemon({ SOUL_LOG_LEVEL: 'debug' });
    daemons.push(daemon);
    const admin = daemon.token;
    const personaA = await createPersona('E2 M5 Persona A');
    const personaB = await createPersona('E2 M5 Persona B');
    const adapterId = 'e2-m5';
    const source = 'e2.m5.source';
    const capability = await issueCapability({ adapterId, source, personaId: personaA });
    const wrong = 'wrong-credential-0123456789';

    const authorization = { authorization: `Bearer ${admin}` };

    // No / wrong management Bearer on management endpoints.
    const statusNoAuth = await httpRequest({ path: '/v1/status' });
    expect(statusNoAuth.status).toBe(401);
    expect(statusNoAuth.json).toStrictEqual({
      error: { code: 'unauthorized', message: 'authentication required' },
    });
    expect((await api('/v1/status', { token: wrong })).status).toBe(401);
    expect((await api('/v1/status', { token: capability })).status).toBe(401);

    const createNoAuth = await httpRequest({
      method: 'POST',
      path: '/v1/personas',
      body: JSON.stringify({ displayName: 'No Auth' }),
    });
    expect(createNoAuth.status).toBe(401);
    expect(
      (
        await api('/v1/personas', {
          method: 'POST',
          token: wrong,
          body: { displayName: 'Wrong Auth' },
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await api('/v1/personas', {
          method: 'POST',
          token: capability,
          body: { displayName: 'Capability As Admin' },
        })
      ).status,
    ).toBe(401);

    // Adapter capability boundary: missing/wrong capability is 401; valid
    // capability is rejected for a different Persona or source with 403.
    expect(
      (
        await api('/v1/stimuli', {
          method: 'POST',
          token: '',
          body: {
            schema: 'soul.stimulus.input.v1',
            personaId: personaA,
            adapterId,
            source,
            adapterEventRef: 'm5-no-cap',
            requestNonce: 'm5-no-cap-nonce',
            payload: { kind: 'text.plain', version: 1, text: 'no' },
          },
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await sendStimulus({
          personaId: personaA,
          adapterId,
          source,
          capability: wrong,
          ref: 'm5-wrong-cap',
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await sendStimulus({
          personaId: personaA,
          adapterId,
          source,
          capability: admin,
          ref: 'm5-admin-as-cap',
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await sendStimulus({
          personaId: personaB,
          adapterId,
          source,
          capability,
          ref: 'm5-wrong-persona',
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await sendStimulus({
          personaId: personaA,
          adapterId,
          source: 'e2.m5.other',
          capability,
          ref: 'm5-wrong-source',
        })
      ).status,
    ).toBe(403);

    // Host/Origin are checked before the credential decision.
    expect(
      (await httpRequest({ path: '/v1/status', headers: { Host: 'evil.example' } })).status,
    ).toBe(403);
    expect(
      (
        await httpRequest({
          path: '/v1/status',
          headers: { ...authorization, Origin: 'http://evil.example' },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await httpRequest({
          path: '/v1/status',
          headers: { ...authorization, Origin: 'http://127.0.0.1:18701' },
        })
      ).status,
    ).toBe(200);

    // WebSocket auth is management Bearer only; no/wrong/capability tokens
    // close before any Snapshot.
    expect(await waitForUnauthorizedWs('')).toStrictEqual({ code: 1008, reason: 'unauthorized' });
    expect(await waitForUnauthorizedWs(wrong)).toStrictEqual({
      code: 1008,
      reason: 'unauthorized',
    });
    expect(await waitForUnauthorizedWs(capability)).toStrictEqual({
      code: 1008,
      reason: 'unauthorized',
    });

    const logs = JSON.stringify(daemon.spawned.records) + '\n' + daemon.spawned.stderr.join('\n');
    expect(logs.includes(admin)).toBe(false);
    expect(logs.includes(capability)).toBe(false);

    // No token is carried in the daemon URLs used by these probes.
    expect(DAEMON_URL).not.toContain(admin);
    expect(DAEMON_URL).not.toContain(capability);
    expect('ws://127.0.0.1:18700/v1/ws').not.toContain(admin);
    expect('ws://127.0.0.1:18700/v1/ws').not.toContain(capability);
  }, 30_000);
});
