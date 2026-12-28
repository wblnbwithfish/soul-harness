import { afterEach, describe, expect, it } from 'vitest';

import {
  DAEMON_WS_URL,
  api,
  createPersona,
  issueCapability,
  openV2,
  sendStimulus,
  sleep,
  useRealDaemon,
  type V2Probe,
} from './helpers/ws-v2-fault-fixtures.js';

const startDevelopmentDaemon = useRealDaemon();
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
});

async function openRaw(socket: WebSocket): Promise<void> {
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
}

async function openRawV2(): Promise<WebSocket> {
  const socket = new WebSocket(DAEMON_WS_URL, ['soul.ws.v2']);
  await openRaw(socket);
  return socket;
}

function waitSessionClose(socket: WebSocket): Promise<{ code: number; reason: string }> {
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

describe('SH-012 E1 real-daemon v2 fault fixtures', () => {
  it('does not mistake another fixture on the fixed port for the new child', async () => {
    const first = await startDevelopmentDaemon();
    await expect(
      startDevelopmentDaemon({ SOUL_ADAPTER_ROTATION_OVERLAP_MS: '2000' }),
    ).rejects.toThrow('http_api_start_failed');

    const status = await api<{ pid: number }>('/v1/status');
    expect(status.status).toBe(200);
    expect(status.body.pid).toBe(first.spawned.child.pid);
  }, 30_000);

  it('triggers a real gap through the public disable → retention prune → enable/resync path', async () => {
    const daemon = await startDevelopmentDaemon({
      SOUL_NOTIFICATION_TTL_MS: '1000',
      SOUL_NOTIFICATION_RETENTION_POLL_MS: '1000',
      // Test-only configuration: lower the reorder window so the two skipped
      // notifications are a gap under this fixture. Production code is unchanged.
      SOUL_NOTIFICATION_PROJECTION_MAX_REORDER: '0',
    });
    const personaId = await createPersona('SH-012 E1 Gap');
    const adapterId = 'e1-gap';
    const source = 'e1.gap';
    const capability = await issueCapability({ adapterId, source, personaId });

    const probe = await openV2({
      token: daemon.token,
      personaIds: [personaId],
      waitForSnapshot: true,
    });
    probes.push(probe);
    const subscriberId = probe.subscriberId;
    expect(subscriberId).toBeTruthy();
    if (subscriberId === null) throw new Error('missing subscriberId');

    const authorization = { actor: 'sh012-e1', reason: 'test-only fixture' };
    const disabled = await api(`/v1/notification-subscribers/${subscriberId}/disable`, {
      method: 'POST',
      body: authorization,
    });
    expect(disabled.status).toBe(200);
    expect((disabled.body as { subscriber?: { state?: string } }).subscriber?.state).toBe(
      'disabled',
    );

    expect(
      (
        await sendStimulus({
          personaId,
          adapterId,
          source,
          capability,
          ref: 'gap-1',
        })
      ).status,
    ).toBe(202);
    expect(
      (
        await sendStimulus({
          personaId,
          adapterId,
          source,
          capability,
          ref: 'gap-2',
        })
      ).status,
    ).toBe(202);

    let gap: { gapThrough: number } | undefined;
    for (let attempt = 0; attempt < 12 && gap === undefined; attempt += 1) {
      await sleep(1300);
      const enabled = await api<{ gaps?: Array<{ gapThrough: number }> }>(
        `/v1/notification-subscribers/${subscriberId}/enable`,
        { method: 'POST', body: authorization },
      );
      expect(enabled.status).toBe(200);
      gap = enabled.body.gaps?.[0];
      if (gap === undefined) {
        const again = await api(`/v1/notification-subscribers/${subscriberId}/disable`, {
          method: 'POST',
          body: authorization,
        });
        expect(again.status).toBe(200);
      }
    }
    expect(gap).toBeDefined();
    if (gap === undefined) throw new Error('retention did not produce a gap');

    const resync = await api(`/v1/notification-subscribers/${subscriberId}/resync`, {
      method: 'POST',
      body: {
        personaId,
        expectedGapThrough: gap.gapThrough,
        ...authorization,
      },
    });
    expect(resync.status).toBe(200);

    expect(
      (
        await sendStimulus({
          personaId,
          adapterId,
          source,
          capability,
          ref: 'gap-3',
        })
      ).status,
    ).toBe(202);

    const invalidation = await probe.waitFor('projection_invalidation', 15_000);
    expect(invalidation['personaId']).toBe(personaId);
    expect(invalidation['reason']).toBe('gap');
  }, 30_000);

  it('triggers a real 1013 through the authenticated-slot limit (server_busy)', async () => {
    const daemon = await startDevelopmentDaemon();
    const personaId = await createPersona('SH-012 E1 Slots');

    const holders: V2Probe[] = [];
    for (let index = 0; index < 32; index += 1) {
      const probe = await openV2({
        token: daemon.token,
        personaIds: [personaId],
        waitForSnapshot: false,
      });
      probes.push(probe);
      holders.push(probe);
      // The API server's token bucket has capacity 20 / refill 2 per second.
      // Pace upgrades so this fixture tests the authenticated-slot limit, not
      // the HTTP 429 upgrade rate limit.
      await sleep(400);
    }
    expect(holders).toHaveLength(32);

    // Give the upgrade bucket one token for the deliberate overflow attempt.
    await sleep(800);
    const overflow = await openRawV2();
    const closed = waitSessionClose(overflow);
    overflow.send(
      JSON.stringify({
        type: 'auth',
        token: daemon.token,
        subscription: { personaIds: [personaId] },
      }),
    );
    const close = await closed;
    expect(close.code).toBe(1013);
    expect(close.reason).toBe('server_busy');
  }, 30_000);
});
