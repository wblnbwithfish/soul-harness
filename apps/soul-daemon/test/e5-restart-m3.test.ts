import { chmodSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { LOCK_FILE_NAME } from '../src/lock.js';
import {
  MARKER_SIGNAL_RUNNER,
  makeTempDir,
  removeTempDir,
  spawnDaemon,
  type SpawnedDaemon,
} from './helpers/harness.js';
import {
  openV2,
  sendStimulus,
  type ApiResult,
  type V2Probe,
} from './helpers/ws-v2-fault-fixtures.js';

const DAEMON_URL = 'http://127.0.0.1:18700';
const TOKEN = `e5_${'x'.repeat(40)}`;
const TRANSITION_KILL_RUNNER = fileURLToPath(
  new URL('./fixtures/transition-kill-runner.mjs', import.meta.url),
);

const daemons: SpawnedDaemon[] = [];
const dirs: string[] = [];
const probes: V2Probe[] = [];

afterEach(async () => {
  for (const probe of probes.splice(0)) probe.close();
  for (const daemon of daemons.splice(0)) {
    if (daemon.child.exitCode === null) daemon.child.kill('SIGKILL');
    await daemon.waitForExit(10_000).catch(() => undefined);
  }
  for (const dir of dirs.splice(0)) removeTempDir(dir);
});

function tempDir(): string {
  const dir = makeTempDir('sh012-e5-');
  dirs.push(dir);
  writeFileSync(join(dir, 'api.token'), `${TOKEN}\n`, { mode: 0o600 });
  try {
    chmodSync(join(dir, 'api.token'), 0o600);
  } catch {
    // Windows does not support POSIX modes; the token file still exists.
  }
  return dir;
}

function start(dir: string, extraEnv: Record<string, string> = {}, entry?: string): SpawnedDaemon {
  const spawned = spawnDaemon({
    env: {
      SOUL_DATA_DIR: dir,
      SOUL_LOG_LEVEL: 'info',
      SOUL_NOTIFICATION_POLL_MS: '50',
      SOUL_NOTIFICATION_V2_PAGE_SIZE: '1',
      SOUL_NOTIFICATION_V2_MAX_ITEMS_PER_SNAPSHOT: '20',
      SOUL_NOTIFICATION_V2_DISCONNECT_GRACE_MS: '10000',
      ...extraEnv,
    },
    ...(entry === undefined ? {} : { entry }),
  });
  daemons.push(spawned);
  return spawned;
}

async function waitRunning(spawned: SpawnedDaemon): Promise<void> {
  await spawned.waitFor((record) => record['event'] === 'daemon_running', 15_000);
}

async function api<T = Record<string, unknown>>(
  path: string,
  options: { readonly method?: string; readonly body?: unknown } = {},
): Promise<ApiResult<T>> {
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetch(`${DAEMON_URL}${path}`, {
      method: options.method ?? 'GET',
      headers: {
        authorization: `Bearer ${TOKEN}`,
        ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    });
    const text = await response.text();
    if (response.status === 429 && attempt < 6) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      continue;
    }
    let body: unknown;
    try {
      body = text.length === 0 ? null : (JSON.parse(text) as unknown);
    } catch {
      body = null;
    }
    return { status: response.status, body: body as T, text };
  }
}

async function createPersona(displayName: string): Promise<string> {
  const result = await api<{ persona: { id: string } }>('/v1/personas', {
    method: 'POST',
    body: { displayName },
  });
  expect(result.status).toBe(201);
  return result.body.persona.id;
}

async function issueCapability(input: {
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
      actor: 'sh012-e5',
      reason: 'restart recovery e2e',
    },
  });
  expect(result.status).toBe(201);
  return result.body.capability;
}

async function subscribe(personaId: string): Promise<{ probe: V2Probe; subscriberId: string }> {
  const probe = await openV2({
    token: TOKEN,
    personaIds: [personaId],
    waitForSnapshot: true,
  });
  probes.push(probe);
  if (probe.subscriberId === null) throw new Error('v2 subscriberId missing');
  return { probe, subscriberId: probe.subscriberId };
}

async function subscriberCursors(subscriberId: string): Promise<readonly unknown[]> {
  const result = await api<{ cursors: readonly unknown[] }>(
    `/v1/notification-subscribers/${subscriberId}`,
  );
  expect(result.status).toBe(200);
  return result.body.cursors;
}

async function waitCursor(subscriberId: string): Promise<readonly unknown[]> {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    const cursors = await subscriberCursors(subscriberId);
    if (cursors.length > 0) return cursors;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('notification cursor did not advance');
}

async function createActiveEvent(input: {
  readonly personaId: string;
  readonly adapterId: string;
  readonly source: string;
  readonly capability: string;
  readonly ref: string;
  readonly probe: V2Probe;
}): Promise<string> {
  const sent = await sendStimulus({
    personaId: input.personaId,
    adapterId: input.adapterId,
    source: input.source,
    capability: input.capability,
    ref: input.ref,
    text: 'e5-active-event',
  });
  expect(sent.status).toBe(202);
  const eventId = (sent.body as { eventId?: string }).eventId;
  if (eventId === undefined) throw new Error('eventId missing');
  const status = await input.probe.waitFor('event_status', 10_000);
  expect(status['eventId']).toBe(eventId);
  expect(status['status']).toBe('accepted');
  return eventId;
}

async function eventState(personaId: string, eventId: string): Promise<Record<string, unknown>> {
  const result = await api<{
    events: Array<Record<string, unknown>>;
  }>(`/v1/personas/${personaId}/events?limit=50`);
  expect(result.status).toBe(200);
  const event = result.body.events.find((candidate) => candidate['id'] === eventId);
  if (event === undefined) throw new Error('event not found');
  return event;
}

describe('SH-012 E5 M3 real-process restart and recovery (narrowed)', () => {
  it('SIGTERM graceful restart preserves Persona/event/cursor and releases the lock', async () => {
    const dir = tempDir();
    const marker = join(dir, 'stop.marker');
    const first = start(dir, { SOUL_TEST_SIGNAL_MARKER: marker }, MARKER_SIGNAL_RUNNER);
    await waitRunning(first);

    const personaId = await createPersona('E5 Graceful');
    const adapterId = 'e5-grace';
    const source = 'e5.grace';
    const capability = await issueCapability({ adapterId, source, personaId });
    const { probe, subscriberId } = await subscribe(personaId);
    const eventId = await createActiveEvent({
      personaId,
      adapterId,
      source,
      capability,
      ref: 'e5-grace-event',
      probe,
    });
    const cursorBefore = await waitCursor(subscriberId);

    const startResult = await api<{ persona: { state: string } }>(
      `/v1/personas/${personaId}/start`,
      { method: 'POST' },
    );
    expect(startResult.status).toBe(200);
    expect(startResult.body.persona.state).toBe('RUNNING');

    writeFileSync(marker, 'stop\n');
    const exitCode = await first.waitForExit(15_000);
    expect(exitCode).toBe(0);
    expect(existsSync(join(dir, LOCK_FILE_NAME))).toBe(false);

    const signalAt = first.records.findIndex((record) => record['event'] === 'signal_received');
    const schedulerAt = first.records.findIndex(
      (record) => record['event'] === 'scheduler_stopped',
    );
    const stoppedAt = first.records.findIndex((record) => record['event'] === 'daemon_stopped');
    expect(signalAt).toBeGreaterThanOrEqual(0);
    expect(schedulerAt).toBeGreaterThan(signalAt);
    expect(stoppedAt).toBeGreaterThan(schedulerAt);
    expect(first.records.some((record) => record['event'] === 'cleanup_failed')).toBe(false);

    const restarted = start(dir);
    await waitRunning(restarted);

    const persona = await api<{ persona: { state: string } }>(`/v1/personas/${personaId}`);
    expect(persona.status).toBe(200);
    expect(persona.body.persona.state).toBe('RUNNING');

    const event = await eventState(personaId, eventId);
    // Recovery expires an active Event on every restart; the row itself remains readable.
    expect(event).toMatchObject({ status: 'expired', statusReason: 'buffer_lost' });
    expect(JSON.stringify(await subscriberCursors(subscriberId))).toBe(
      JSON.stringify(cursorBefore),
    );

    const reconnected = await openV2({
      token: TOKEN,
      personaIds: [personaId],
      waitForSnapshot: true,
    });
    probes.push(reconnected);
    const complete = await reconnected.waitFor('snapshot_complete');
    expect(complete['snapshotId']).toBeTruthy();
  }, 60_000);

  it('SIGKILL leaves a STARTING Persona, Recovery normalizes it and expires the active event; second start is idempotent', async () => {
    const dir = tempDir();
    const first = start(dir, { SOUL_TEST_KILL_PERSONA: '*' }, TRANSITION_KILL_RUNNER);
    await waitRunning(first);

    const personaId = await createPersona('E5 Crash');
    const adapterId = 'e5-crash';
    const source = 'e5.crash';
    const capability = await issueCapability({ adapterId, source, personaId });
    const { probe, subscriberId } = await subscribe(personaId);
    const eventId = await createActiveEvent({
      personaId,
      adapterId,
      source,
      capability,
      ref: 'e5-crash-event',
      probe,
    });
    const cursorBefore = await waitCursor(subscriberId);

    // Kill at the committed STARTING transition; the start request must not
    // complete through RUNNING.
    const startRequest = fetch(`${DAEMON_URL}/v1/personas/${personaId}/start`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}` },
    })
      .then((response) => response.text())
      .catch(() => null);
    const crashCode = await first.waitForExit(15_000);
    await startRequest;
    expect(crashCode).not.toBe(0);
    expect(first.records.some((record) => record['event'] === 'daemon_stopped')).toBe(false);
    expect(existsSync(join(dir, LOCK_FILE_NAME))).toBe(true);
    expect(
      first.records.some(
        (record) =>
          record['event'] === 'persona.transition' &&
          record['personaId'] === personaId &&
          record['to'] === 'STARTING',
      ),
    ).toBe(true);

    const recovered = start(dir);
    await waitRunning(recovered);
    const personaStep = recovered.records.find(
      (record) => record['event'] === 'step_ok' && record['step'] === 'persona_recovery',
    );
    expect(personaStep?.['normalized']).toBe(1);
    const runtimeStep = recovered.records.find(
      (record) => record['event'] === 'step_ok' && record['step'] === 'runtime_recovery',
    );
    expect(runtimeStep?.['eventsExpired']).toBe(1);

    const persona = await api<{ persona: { state: string } }>(`/v1/personas/${personaId}`);
    expect(persona.status).toBe(200);
    expect(persona.body.persona.state).toBe('STOPPED');
    const event = await eventState(personaId, eventId);
    expect(event).toMatchObject({ status: 'expired', statusReason: 'buffer_lost' });
    expect(JSON.stringify(await subscriberCursors(subscriberId))).toBe(
      JSON.stringify(cursorBefore),
    );

    // Complete recovery, then restart again: no row should be processed twice.
    recovered.child.kill('SIGKILL');
    expect(await recovered.waitForExit(15_000)).not.toBe(0);
    const second = start(dir);
    await waitRunning(second);
    const personaStepAgain = second.records.find(
      (record) => record['event'] === 'step_ok' && record['step'] === 'persona_recovery',
    );
    expect(personaStepAgain?.['normalized']).toBe(0);
    const runtimeStepAgain = second.records.find(
      (record) => record['event'] === 'step_ok' && record['step'] === 'runtime_recovery',
    );
    expect(runtimeStepAgain?.['eventsExpired']).toBe(0);
    expect(runtimeStepAgain?.['tasksRequeued']).toBe(0);

    const personaAgain = await api<{ persona: { state: string } }>(`/v1/personas/${personaId}`);
    expect(personaAgain.body.persona.state).toBe('STOPPED');
    expect(await eventState(personaId, eventId)).toMatchObject({
      status: 'expired',
      statusReason: 'buffer_lost',
    });

    const reconnected = await openV2({
      token: TOKEN,
      personaIds: [personaId],
      waitForSnapshot: true,
    });
    probes.push(reconnected);
    expect((await reconnected.waitFor('snapshot_complete'))['snapshotId']).toBeTruthy();
  }, 60_000);
});
