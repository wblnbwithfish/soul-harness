import { afterEach, describe, expect, it } from 'vitest';

import {
  DAEMON_WS_URL,
  createPersona,
  issueCapability,
  openV2,
  sendStimulus,
  sleep,
  startRealDaemon,
  type RealDaemon,
  type V2Probe,
} from './helpers/ws-v2-fault-fixtures.js';

const daemons: RealDaemon[] = [];
const probes: V2Probe[] = [];
const rawSockets: WebSocket[] = [];

afterEach(async () => {
  for (const probe of probes.splice(0)) probe.close();
  for (const socket of rawSockets.splice(0)) {
    try {
      socket.close();
    } catch {
      // Already closed.
    }
  }
  for (const daemon of daemons.splice(0)) await daemon.stop();
});

function waitForClose(socket: WebSocket): Promise<{ code: number; reason: string }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('raw v2 close timeout')), 10_000);
    socket.addEventListener(
      'close',
      (event) => {
        clearTimeout(timer);
        resolve({ code: event.code, reason: event.reason });
      },
      { once: true },
    );
  });
}

async function openRawV2(): Promise<WebSocket> {
  const socket = new WebSocket(DAEMON_WS_URL, ['soul.ws.v2']);
  rawSockets.push(socket);
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('raw v2 open timeout')), 10_000);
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
        reject(new Error('raw v2 open failed'));
      },
      { once: true },
    );
  });
  return socket;
}

async function waitForMessage(
  probe: V2Probe,
  predicate: (message: Record<string, unknown>) => boolean,
  timeoutMs = 10_000,
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = probe.messages.find(predicate);
    if (found !== undefined) return found;
    if (Date.now() > deadline) throw new Error('v2 message predicate timeout');
    await sleep(50);
  }
}

function pageCursor(page: Record<string, unknown>): string {
  const value = (page['page'] as { cursor?: unknown } | undefined)?.cursor;
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error('event_snapshot page cursor is missing');
  }
  return value;
}

describe('SH-012 E4 M7 real-daemon WS v2 protocol', () => {
  it('enforces first-frame auth, pages Snapshot with H+C6, pushes live and reconnects with a fresh Snapshot', async () => {
    const daemon = await startRealDaemon({
      SOUL_NOTIFICATION_V2_PAGE_SIZE: '1',
      SOUL_NOTIFICATION_V2_MAX_ITEMS_PER_SNAPSHOT: '5',
    });
    daemons.push(daemon);
    const personaId = await createPersona('E4 M7 Protocol');
    const adapterId = 'e4-m7';
    const source = 'e4.m7';
    const capability = await issueCapability({ adapterId, source, personaId });

    const raw = await openRawV2();
    raw.send(JSON.stringify({ type: 'pull' }));
    expect(await waitForClose(raw)).toStrictEqual({ code: 1008, reason: 'invalid_auth' });

    for (const [index, ref] of ['e4-initial-1', 'e4-initial-2'].entries()) {
      const sent = await sendStimulus({
        personaId,
        adapterId,
        source,
        capability,
        ref,
        text: `e4-body-${index}`,
      });
      expect(sent.status).toBe(202);
    }

    const first = await openV2({
      token: daemon.token,
      personaIds: [personaId],
      waitForSnapshot: true,
    });
    probes.push(first);
    expect(first.messages[0]?.['type']).toBe('hello');
    const firstComplete = await first.waitFor('snapshot_complete');
    const firstSnapshotId = firstComplete['snapshotId'];
    expect(typeof firstSnapshotId).toBe('string');

    const firstPages = first.messages.filter((message) => message['type'] === 'event_snapshot');
    expect(firstPages.length).toBeGreaterThanOrEqual(2);
    for (const page of firstPages) {
      expect(page['snapshotId']).toBe(firstSnapshotId);
      expect(page['c6']).toMatchObject({
        version: expect.any(Number),
        epoch: expect.any(Number),
      });
      expect((page['scope'] as { complete?: unknown } | undefined)?.complete).toBe(true);
      expect(typeof page['watermark']).toBe('number');
      expect(page['page']).toMatchObject({
        hasMore: expect.any(Boolean),
      });
    }

    const liveSent = await sendStimulus({
      personaId,
      adapterId,
      source,
      capability,
      ref: 'e4-live-1',
      text: 'e4-live-body',
    });
    expect(liveSent.status).toBe(202);
    const liveEventId = (liveSent.body as { eventId?: string }).eventId;
    expect(liveEventId).toBeTruthy();
    const live = await waitForMessage(
      first,
      (message) => message['type'] === 'event_status' && message['eventId'] === liveEventId,
    );
    expect(live).toMatchObject({
      type: 'event_status',
      status: 'accepted',
      personaId,
    });
    expect(typeof live['sequence']).toBe('number');

    first.close();
    await sleep(300);

    const second = await openV2({
      token: daemon.token,
      personaIds: [personaId],
      waitForSnapshot: true,
    });
    probes.push(second);
    const secondComplete = await second.waitFor('snapshot_complete');
    expect(secondComplete['snapshotId']).not.toBe(firstSnapshotId);
    expect(second.messages.some((message) => message['type'] === 'event_status')).toBe(false);

    const secondPages = second.messages.filter((message) => message['type'] === 'event_snapshot');
    const snapshotEventIds = secondPages.flatMap((page) => {
      const events = page['events'];
      return Array.isArray(events)
        ? events.map((event) => (event as { eventId?: unknown }).eventId)
        : [];
    });
    expect(snapshotEventIds).toContain(liveEventId);
  }, 30_000);

  it('returns stale_snapshot and snapshot_too_large on Pull without closing the connection', async () => {
    const daemon = await startRealDaemon({
      SOUL_NOTIFICATION_V2_PAGE_SIZE: '1',
      SOUL_NOTIFICATION_V2_MAX_ITEMS_PER_SNAPSHOT: '2',
    });
    daemons.push(daemon);
    const personaId = await createPersona('E4 M7 Limits');
    const adapterId = 'e4-m7-limits';
    const source = 'e4.m7.limits';
    const capability = await issueCapability({ adapterId, source, personaId });

    for (const [index, ref] of ['e4-limit-1', 'e4-limit-2'].entries()) {
      const sent = await sendStimulus({
        personaId,
        adapterId,
        source,
        capability,
        ref,
        text: `e4-limit-body-${index}`,
      });
      expect(sent.status).toBe(202);
    }

    const probe = await openV2({
      token: daemon.token,
      personaIds: [personaId],
      waitForSnapshot: true,
    });
    probes.push(probe);
    const oldComplete = await probe.waitFor('snapshot_complete');
    const oldSnapshotId = oldComplete['snapshotId'];
    const oldPage = probe.messages.find((message) => message['type'] === 'event_snapshot');
    if (oldPage === undefined) throw new Error('initial event_snapshot missing');
    const oldCursor = pageCursor(oldPage);

    probe.messages.length = 0;
    probe.socket.send(JSON.stringify({ type: 'pull' }));
    const refreshed = await waitForMessage(
      probe,
      (message) => message['type'] === 'snapshot_complete',
    );
    expect(refreshed['snapshotId']).not.toBe(oldSnapshotId);

    probe.messages.length = 0;
    probe.socket.send(
      JSON.stringify({ type: 'pull', snapshotId: oldSnapshotId, cursor: oldCursor }),
    );
    const stale = await waitForMessage(
      probe,
      (message) => message['type'] === 'error' && message['code'] === 'stale_snapshot',
    );
    expect(stale).toMatchObject({ type: 'error', code: 'stale_snapshot' });
    expect(probe.socket.readyState).toBe(WebSocket.OPEN);

    const third = await sendStimulus({
      personaId,
      adapterId,
      source,
      capability,
      ref: 'e4-limit-3',
      text: 'e4-limit-body-3',
    });
    expect(third.status).toBe(202);
    const thirdId = (third.body as { eventId?: string }).eventId;
    await waitForMessage(
      probe,
      (message) => message['type'] === 'event_status' && message['eventId'] === thirdId,
    );

    probe.messages.length = 0;
    probe.socket.send(JSON.stringify({ type: 'pull' }));
    const tooLarge = await waitForMessage(
      probe,
      (message) => message['type'] === 'error' && message['code'] === 'snapshot_too_large',
    );
    expect(tooLarge).toMatchObject({ type: 'error', code: 'snapshot_too_large' });
    expect(probe.messages.some((message) => message['type'] === 'snapshot_complete')).toBe(false);
    expect(probe.socket.readyState).toBe(WebSocket.OPEN);
  }, 30_000);
});
