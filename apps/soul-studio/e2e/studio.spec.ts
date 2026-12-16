import { randomBytes } from 'node:crypto';

import { test, expect, type Page } from '@playwright/test';

import { E2E_BASE_URL, E2E_WS_URL, readE2EState, type E2EState } from './state';

const state: E2EState = readE2EState();

interface WireMessage extends Record<string, unknown> {
  readonly type: string;
}

interface Probe {
  readonly socket: WebSocket;
  readonly messages: WireMessage[];
  waitFor(type: string, timeoutMs?: number): Promise<WireMessage>;
  waitForError(code: string, timeoutMs?: number): Promise<WireMessage>;
  send(value: unknown): void;
}

async function openProbe(): Promise<Probe> {
  const socket = new WebSocket(E2E_WS_URL, ['soul.ws.v2']);
  const messages: WireMessage[] = [];
  socket.addEventListener('message', (event) => {
    if (typeof event.data !== 'string') return;
    messages.push(JSON.parse(event.data) as WireMessage);
  });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('probe open timed out')), 10_000);
    socket.addEventListener('open', () => {
      clearTimeout(timer);
      resolve();
    });
    socket.addEventListener('error', () => {
      clearTimeout(timer);
      reject(new Error('probe socket error'));
    });
  });
  socket.send(JSON.stringify({ type: 'auth', token: state.token }));
  const waitFor = async (type: string, timeoutMs = 10_000): Promise<WireMessage> => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = messages.find((message) => message.type === type);
      if (found !== undefined) return found;
      if (Date.now() > deadline) throw new Error(`probe did not receive ${type}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
  const waitForError = async (code: string, timeoutMs = 10_000): Promise<WireMessage> => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = messages.find(
        (message) => message.type === 'error' && message['code'] === code,
      );
      if (found !== undefined) return found;
      if (Date.now() > deadline) throw new Error(`probe did not receive error ${code}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
  return {
    socket,
    messages,
    waitFor,
    waitForError,
    send(value) {
      socket.send(JSON.stringify(value));
    },
  };
}

async function createStimulus(ref: string): Promise<void> {
  const response = await fetch(`${E2E_BASE_URL.replace('18701', '18700')}/v1/stimuli`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${state.capability}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      schema: 'soul.stimulus.input.v1',
      personaId: state.protocolPersonaId,
      adapterId: state.adapterId,
      source: state.source,
      adapterEventRef: ref,
      requestNonce: randomBytes(16).toString('base64url'),
      payload: { kind: 'text.plain', version: 1, text: ref },
    }),
  });
  expect(response.status).toBe(202);
}

async function login(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByLabel('管理 Token').fill(state.token);
  await page.getByRole('button', { name: '连接' }).click();
  await expect(page.getByRole('heading', { name: 'Daemon 状态' })).toBeVisible();
}

test.describe.configure({ mode: 'serial' });

test('Studio UI calibrates and reconnects with a fresh Snapshot', async ({ page }) => {
  // Test-only wrapper: close the live Studio socket without changing production UI.
  await page.addInitScript(() => {
    const Native = window.WebSocket;
    const sockets = new Set<WebSocket>();
    class E2EWebSocket extends Native {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        sockets.add(this);
      }
    }
    Object.defineProperty(window, 'WebSocket', {
      configurable: true,
      writable: true,
      value: E2EWebSocket,
    });
    (window as unknown as { __closeE2EV2: () => void }).__closeE2EV2 = () => {
      for (const socket of sockets) {
        try {
          socket.close(4000, 'e2e_reconnect');
        } catch {
          // already closed
        }
      }
    };
  });
  await login(page);
  const badge = page.locator('.v2-badge');
  await expect(badge).toContainText('实时', { timeout: 15_000 });
  const uiRow = page.locator('tr', { hasText: state.uiPersonaId });
  await expect(uiRow).toContainText('已校准', { timeout: 10_000 });

  await page.evaluate(() => {
    (window as unknown as { __closeE2EV2: () => void }).__closeE2EV2();
  });
  await expect(badge).toContainText('重连中', { timeout: 15_000 });
  await expect(badge).toContainText('实时', { timeout: 20_000 });
  await expect(uiRow).toContainText('已校准');
});

test('real daemon first-frame auth, paged Snapshot, H+C6 and live push', async () => {
  const probe = await openProbe();
  try {
    const complete = await probe.waitFor('snapshot_complete');
    const hello = probe.messages.find((message) => message.type === 'hello');
    expect(hello).toMatchObject({ protocol: 'soul.ws.v2' });
    expect(probe.messages[0]?.type).toBe('hello');
    expect(probe.messages.some((message) => message.type === 'snapshot')).toBe(true);

    const pages = probe.messages.filter((message) => message.type === 'event_snapshot');
    expect(pages.length).toBeGreaterThanOrEqual(2);
    for (const page of pages) {
      expect(page['c6']).toMatchObject({ version: expect.any(Number), epoch: expect.any(Number) });
      expect((page['scope'] as { complete?: unknown }).complete).toBe(true);
      expect(typeof page['watermark']).toBe('number');
    }
    expect(complete['snapshotId']).toBeTruthy();
    expect((complete['personas'] as unknown[]).length).toBeGreaterThanOrEqual(2);

    await createStimulus('e2e-protocol-live-1');
    const live = await probe.waitFor('event_status');
    expect(live['personaId']).toBe(state.protocolPersonaId);
    expect(typeof live['sequence']).toBe('number');

    const uiPage = pages.find((page) => page['personaId'] === state.uiPersonaId);
    expect(uiPage).toBeDefined();
    const cursor = (uiPage?.['page'] as { cursor?: string } | undefined)?.cursor;
    expect(cursor).toBeTruthy();

    // A live snapshot has already consumed the initial staging. Take a fresh
    // full Pull, then reuse the old snapshotId/cursor to force stale_snapshot.
    probe.messages.length = 0;
    probe.send({ type: 'pull' });
    const refreshed = await probe.waitFor('snapshot_complete', 15_000);
    expect(refreshed['snapshotId']).toBeTruthy();
    probe.send({
      type: 'pull',
      snapshotId: complete['snapshotId'],
      cursor,
    });
    const stale = await probe.waitForError('stale_snapshot');
    expect(stale['code']).toBe('stale_snapshot');

    // Create enough extra active Events to exceed the test snapshot limit
    // regardless of whether E3 ran before this spec.
    for (let index = 0; index < 4; index += 1) {
      await createStimulus(`e2e-protocol-too-large-${index}`);
    }
    probe.messages.length = 0;
    probe.send({ type: 'pull' });
    const tooLarge = await probe.waitForError('snapshot_too_large');
    expect(tooLarge['type']).toBe('error');
    expect(tooLarge['code']).toBe('snapshot_too_large');
  } finally {
    probe.socket.close();
  }
});
