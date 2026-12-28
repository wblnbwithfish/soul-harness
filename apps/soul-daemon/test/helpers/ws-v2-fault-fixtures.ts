/**
 * Test-only drivers for real-Daemon `soul.ws.v2` fault scenarios.
 *
 * No production seam is added here. These helpers only use the public HTTP/WS
 * surface and existing daemon configuration; they never import production
 * internals to inject state.
 */

import { randomBytes } from 'node:crypto';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { beforeAll, onTestFinished } from 'vitest';

import { terminateChild, watchChild } from './child-watch.js';
import { buildDaemonApp, removeTempDir, spawnDaemon, type SpawnedDaemon } from './harness.js';

export const DAEMON_URL = 'http://127.0.0.1:18700';
export const DAEMON_WS_URL = 'ws://127.0.0.1:18700/v1/ws';
export const FIXTURE_TOKEN = `e1_${'x'.repeat(40)}`;

interface RealDaemon {
  readonly spawned: SpawnedDaemon;
  readonly dir: string;
  readonly token: string;
}

export interface ApiResult<T = unknown> {
  readonly status: number;
  readonly body: T;
  readonly text: string;
}

/** Build once per suite, outside the individual protocol test deadlines. */
export function useRealDaemon(): typeof startRealDaemon {
  beforeAll(() => buildDaemonApp(), 60_000);
  return startRealDaemon;
}

async function startRealDaemon(env: Record<string, string> = {}): Promise<RealDaemon> {
  const dir = mkdtempSync(join(tmpdir(), 'sh012-e1-'));
  const tokenFile = join(dir, 'api.token');
  writeFileSync(tokenFile, `${FIXTURE_TOKEN}\n`, { mode: 0o600 });
  chmodSync(tokenFile, 0o600);

  const spawned = spawnDaemon({
    env: {
      SOUL_DATA_DIR: dir,
      SOUL_LOG_LEVEL: 'info',
      SOUL_NOTIFICATION_POLL_MS: '50',
      ...env,
    },
  });

  // Register before awaiting readiness. A test can time out while its child
  // is still starting. Let afterEach close sockets before killing the child.
  const { child } = spawned;
  // The watchdog starts at spawn. Allow the longest case (30 s) plus cleanup.
  const watch = watchChild(child, { timeoutMs: 40_000 });
  onTestFinished(async () => {
    await terminateChild({ child, watch });
    removeTempDir(dir);
  });

  await waitForReady(spawned);
  return { spawned, dir, token: FIXTURE_TOKEN };
}

async function waitForReady({ child, records, waitForExit }: SpawnedDaemon): Promise<void> {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) {
      const code = await waitForExit();
      if (code === 5 && records.some((r) => r['code'] === 'http_api_start_failed')) {
        throw new Error('real daemon exited before readiness (http_api_start_failed)');
      }
      throw new Error('real daemon exited before readiness');
    }
    // Every fixture uses the same port and token. Only probe it after our
    // own child has reported a successful bind and reached RUNNING.
    if (records.some((r) => r['event'] === 'daemon_running' && r['pid'] === child.pid)) {
      const response = await fetch(`${DAEMON_URL}/v1/health/ready`);
      const health = (await response.json()) as { status: string };
      if (response.ok && health.status === 'ready') return;
    }
    await sleep(250);
  }
  throw new Error('real daemon did not become ready');
}

export async function api<T = Record<string, unknown>>(
  path: string,
  options: {
    readonly method?: string;
    readonly body?: unknown;
    readonly token?: string;
  } = {},
): Promise<ApiResult<T>> {
  const response = await fetch(`${DAEMON_URL}${path}`, {
    method: options.method ?? 'GET',
    headers: {
      authorization: `Bearer ${options.token ?? FIXTURE_TOKEN}`,
      ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  const text = await response.text();
  let body: unknown;
  try {
    body = text.length === 0 ? null : (JSON.parse(text) as unknown);
  } catch {
    body = null;
  }
  return { status: response.status, body: body as T, text };
}

export async function createPersona(displayName: string): Promise<string> {
  const result = await api<{ persona: { id: string } }>('/v1/personas', {
    method: 'POST',
    body: { displayName },
  });
  if (result.status !== 201) {
    throw new Error(`create persona failed: ${result.status} ${result.text}`);
  }
  return result.body.persona.id;
}

export async function issueCapability(input: {
  readonly adapterId: string;
  readonly source: string;
  readonly personaId: string;
}): Promise<string> {
  const result = await api<{ capability: string }>('/v1/adapters', {
    method: 'POST',
    body: {
      adapterId: input.adapterId,
      sources: [input.source],
      personaIds: [input.personaId],
      actor: 'sh012-e1',
      reason: 'test-only fixture',
    },
  });
  if (result.status !== 201) {
    throw new Error(`issue capability failed: ${result.status} ${result.text}`);
  }
  return result.body.capability;
}

export async function sendStimulus(input: {
  readonly personaId: string;
  readonly adapterId: string;
  readonly source: string;
  readonly capability: string;
  readonly ref: string;
  readonly text?: string;
}): Promise<ApiResult> {
  return api('/v1/stimuli', {
    method: 'POST',
    token: input.capability,
    body: {
      schema: 'soul.stimulus.input.v1',
      personaId: input.personaId,
      adapterId: input.adapterId,
      source: input.source,
      adapterEventRef: input.ref,
      requestNonce: randomBytes(16).toString('base64url'),
      payload: { kind: 'text.plain', version: 1, text: input.text ?? input.ref },
    },
  });
}

export interface V2Probe {
  readonly socket: WebSocket;
  readonly messages: Array<Record<string, unknown>>;
  readonly subscriberId: string | null;
  waitFor(type: string, timeoutMs?: number): Promise<Record<string, unknown>>;
  waitForClose(timeoutMs?: number): Promise<{ code: number; reason: string }>;
  close(): void;
}

/**
 * Opens and authenticates one real v2 connection. All received messages,
 * including `hello`, stay in `messages` for assertions.
 */
export async function openV2(input: {
  readonly token: string;
  readonly personaIds?: readonly string[];
  readonly waitForSnapshot?: boolean;
  readonly timeoutMs?: number;
}): Promise<V2Probe> {
  const socket = new WebSocket(DAEMON_WS_URL, ['soul.ws.v2']);
  const messages: Array<Record<string, unknown>> = [];
  let subscriberId: string | null = null;
  const waiters: Array<{
    readonly type: string;
    readonly resolve: (value: Record<string, unknown>) => void;
    readonly reject: (error: Error) => void;
    readonly timer: ReturnType<typeof setTimeout>;
  }> = [];
  const closeWaiters: Array<{
    readonly resolve: (value: { code: number; reason: string }) => void;
    readonly timer: ReturnType<typeof setTimeout>;
  }> = [];
  let closed = false;
  let closeResult: { code: number; reason: string } | null = null;

  socket.addEventListener('message', (event) => {
    if (typeof event.data !== 'string') return;
    const message = JSON.parse(event.data) as Record<string, unknown>;
    if (message['type'] === 'hello' && typeof message['subscriberId'] === 'string') {
      subscriberId = message['subscriberId'];
    }
    messages.push(message);
    for (const waiter of waiters.filter((candidate) => candidate.type === message['type'])) {
      const index = waiters.indexOf(waiter);
      if (index >= 0) waiters.splice(index, 1);
      clearTimeout(waiter.timer);
      waiter.resolve(message);
    }
  });
  socket.addEventListener('close', (event) => {
    closed = true;
    closeResult = { code: event.code, reason: event.reason };
    for (const waiter of waiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error(`v2 socket closed (${event.code}:${event.reason})`));
    }
    for (const waiter of closeWaiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.resolve(closeResult);
    }
  });

  const timeoutMs = input.timeoutMs ?? 10_000;
  const waitFor = (type: string, waitMs = timeoutMs): Promise<Record<string, unknown>> => {
    const existing = messages.find((message) => message['type'] === type);
    if (existing !== undefined) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      if (closed) {
        reject(new Error(`v2 socket already closed while waiting for ${type}`));
        return;
      }
      const waiter = {
        type,
        resolve,
        reject,
        timer: setTimeout(() => {
          const index = waiters.indexOf(waiter);
          if (index >= 0) waiters.splice(index, 1);
          reject(new Error(`v2 message timeout: ${type}`));
        }, waitMs),
      };
      waiters.push(waiter);
    });
  };

  const waitForClose = (waitMs = timeoutMs): Promise<{ code: number; reason: string }> => {
    if (closeResult !== null) return Promise.resolve(closeResult);
    return new Promise((resolve, reject) => {
      const waiter = {
        resolve,
        timer: setTimeout(() => {
          const index = closeWaiters.indexOf(waiter);
          if (index >= 0) closeWaiters.splice(index, 1);
          reject(new Error('v2 close timeout'));
        }, waitMs),
      };
      closeWaiters.push(waiter);
    });
  };

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('v2 open timeout')), timeoutMs);
    socket.addEventListener(
      'open',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
    socket.addEventListener(
      'error',
      () => {
        clearTimeout(timer);
        reject(new Error('v2 open failed'));
      },
      { once: true },
    );
  });

  socket.send(
    JSON.stringify({
      type: 'auth',
      token: input.token,
      ...(input.personaIds === undefined ? {} : { subscription: { personaIds: input.personaIds } }),
    }),
  );
  await waitFor('hello');
  if (input.waitForSnapshot === true) await waitFor('snapshot_complete');

  return {
    socket,
    messages,
    get subscriberId() {
      return subscriberId;
    },
    waitFor,
    waitForClose,
    close: () => {
      try {
        socket.close();
      } catch {
        // Already closed.
      }
    },
  };
}

export async function sleep(milliseconds: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, milliseconds));
}
