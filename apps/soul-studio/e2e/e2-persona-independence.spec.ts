import { test, expect, type Page } from '@playwright/test';

import { E2E_BASE_URL, E2E_DAEMON_URL, E2E_WS_URL, readE2EState } from './state';

const state = readE2EState();
const UNKNOWN_PERSONA = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC';

interface DaemonResult<T = Record<string, unknown>> {
  readonly status: number;
  readonly body: T;
  readonly text: string;
}

async function daemonFetch<T = Record<string, unknown>>(
  path: string,
  options: { readonly method?: string; readonly body?: unknown; readonly token?: string } = {},
): Promise<DaemonResult<T>> {
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetch(`${E2E_DAEMON_URL}${path}`, {
      method: options.method ?? 'GET',
      headers: {
        authorization: `Bearer ${options.token ?? state.token}`,
        ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    });
    const text = await response.text();
    if (response.status === 429 && attempt < 8) {
      // The real API server has a small token bucket; preserve the test's
      // real-network coverage while avoiding a self-inflicted 429 that would
      // starve the following Studio tests.
      await new Promise((resolve) => setTimeout(resolve, 650));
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

async function login(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByLabel('管理 Token').fill(state.token);
  await page.getByRole('button', { name: '连接' }).click();
  await expect(page.getByRole('heading', { name: 'Daemon 状态' })).toBeVisible();
}

async function expectStudioLive(page: Page): Promise<void> {
  await expect(page.locator('.v2-badge')).toContainText('实时', { timeout: 20_000 });
  // Overview issues three HTTP requests, each preceded by a CORS preflight.
  // Under the real API token bucket a newly opened Studio may briefly render a
  // network error; refresh after refill, without mocking the protocol.
  for (let attempt = 0; attempt < 10; attempt += 1) {
    if ((await page.locator('tr', { hasText: state.uiPersonaId }).count()) > 0) break;
    const refresh = page.getByRole('button', { name: '刷新', exact: true });
    if (await refresh.isVisible().catch(() => false)) {
      await refresh.click().catch(() => undefined);
    }
    await page.waitForTimeout(1_200);
  }
  await expect(page.locator('tr', { hasText: state.uiPersonaId })).toContainText('已校准');
  expect(page.url()).not.toContain(state.token);
  expect(new URL(page.url()).search).toBe('');
}

interface Probe {
  readonly socket: WebSocket;
  readonly messages: Array<Record<string, unknown>>;
  send(value: unknown): void;
  waitFor(type: string, timeoutMs?: number): Promise<Record<string, unknown>>;
  close(): void;
}

async function openProbe(): Promise<Probe> {
  const socket = new WebSocket(E2E_WS_URL, ['soul.ws.v2']);
  const messages: Array<Record<string, unknown>> = [];
  socket.addEventListener('message', (event) => {
    if (typeof event.data !== 'string') return;
    messages.push(JSON.parse(event.data) as Record<string, unknown>);
  });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('probe open timeout')), 10_000);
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
        reject(new Error('probe error'));
      },
      { once: true },
    );
  });
  socket.send(JSON.stringify({ type: 'auth', token: state.token }));
  const waitFor = async (type: string, timeoutMs = 15_000): Promise<Record<string, unknown>> => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = messages.find((message) => message['type'] === type);
      if (found !== undefined) return found;
      if (Date.now() > deadline) throw new Error(`probe did not receive ${type}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
  await waitFor('hello');
  await waitFor('snapshot_complete');
  return {
    socket,
    messages,
    send(value) {
      socket.send(JSON.stringify(value));
    },
    waitFor,
    close() {
      try {
        socket.close();
      } catch {
        // Already closed.
      }
    },
  };
}

test.describe.configure({ mode: 'serial' });

test('M2: real Daemon + Studio Persona create/list/get and lifecycle', async ({ page }) => {
  await login(page);
  await page.getByRole('link', { name: 'Personas' }).click();
  await expect(page.getByRole('heading', { name: '人格' })).toBeVisible();

  const displayName = `E2 Studio Persona ${Date.now()}`;
  await page.locator('#displayName').fill(displayName);
  await page.getByRole('button', { name: '创建', exact: true }).click();
  await expect(page.getByRole('heading', { name: displayName })).toBeVisible();

  // The newly created Persona is visible in Studio's Personas list.
  await page.getByRole('link', { name: 'Personas' }).click();
  await expect(page.locator('tr', { hasText: displayName })).toContainText(displayName);

  const listed = await daemonFetch<{
    personas: Array<{ id: string; displayName: string; state: string }>;
  }>('/v1/personas');
  expect(listed.status).toBe(200);
  const created = listed.body.personas.find((persona) => persona.displayName === displayName);
  expect(created).toBeDefined();
  if (created === undefined) throw new Error('Studio-created persona was not listed');
  const personaId = created.id;

  const got = await daemonFetch<{ persona: { id: string; displayName: string; state: string } }>(
    `/v1/personas/${personaId}`,
  );
  expect(got.status).toBe(200);
  expect(got.body.persona).toMatchObject({
    id: personaId,
    displayName,
    state: 'CREATED',
  });

  const transitions: Array<readonly [string, string]> = [
    ['start', 'RUNNING'],
    ['suspend', 'SUSPENDED'],
    ['resume', 'RUNNING'],
    ['stop', 'STOPPED'],
  ];
  for (const [action, expectedState] of transitions) {
    const transition = await daemonFetch<{ persona: { state: string } }>(
      `/v1/personas/${personaId}/${action}`,
      { method: 'POST' },
    );
    expect(transition.status, action).toBe(200);
    expect(transition.body.persona.state, action).toBe(expectedState);
  }

  const stoppedAgain = await daemonFetch<{ persona: { state: string } }>(
    `/v1/personas/${personaId}/stop`,
    { method: 'POST' },
  );
  expect(stoppedAgain.status).toBe(200);
  expect(stoppedAgain.body.persona.state).toBe('STOPPED');

  const invalidTransition = await daemonFetch<{ error: unknown }>(
    `/v1/personas/${personaId}/suspend`,
    { method: 'POST' },
  );
  expect(invalidTransition.status).toBe(409);
  expect(invalidTransition.body).toStrictEqual({
    error: { code: 'conflict', message: 'state conflict' },
  });

  const emptyName = await daemonFetch<{ error: unknown }>('/v1/personas', {
    method: 'POST',
    body: { displayName: '' },
  });
  expect(emptyName.status).toBe(400);
  expect(emptyName.body).toStrictEqual({
    error: { code: 'invalid_request', message: 'invalid request' },
  });

  const longName = await daemonFetch<{ error: unknown }>('/v1/personas', {
    method: 'POST',
    body: { displayName: 'x'.repeat(129) },
  });
  expect(longName.status).toBe(400);
  expect(longName.body).toStrictEqual({
    error: { code: 'invalid_request', message: 'invalid request' },
  });

  const unknown = await daemonFetch<{ error: unknown }>(`/v1/personas/${UNKNOWN_PERSONA}`);
  expect(unknown.status).toBe(404);
  expect(unknown.body).toStrictEqual({
    error: { code: 'not_found', message: 'resource not found' },
  });

  const unknownAction = await daemonFetch<{ error: unknown }>(
    `/v1/personas/${UNKNOWN_PERSONA}/start`,
    { method: 'POST' },
  );
  expect(unknownAction.status).toBe(404);
  expect(unknownAction.body).toStrictEqual({
    error: { code: 'not_found', message: 'resource not found' },
  });

  const status = await daemonFetch<{
    phase: string;
    capabilities: { taskDispatch: string };
    components: { scheduler: { handlerKinds: number; dispatchesTasks: boolean } };
  }>('/v1/status');
  expect(status.status).toBe(200);
  expect(status.body.phase).toBe('RUNNING');
  // SH-013 E5 registered stimulus.encode as the sole task handler.
  expect(status.body.components.scheduler.handlerKinds).toBe(1);
  expect(status.body.components.scheduler.dispatchesTasks).toBe(true);
  expect(status.body.capabilities.taskDispatch).toBe('available_stimulus_encode');

  // Let the API token bucket refill before the next real Studio test. This is
  // test pacing, not a startup delay or a protocol mock.
  await page.waitForTimeout(8_000);
});

test('M4: closing Studio context keeps the real Daemon RUNNING and probe responsive', async ({
  browser,
}) => {
  const first = await browser.newContext({ baseURL: E2E_BASE_URL });
  const page = await first.newPage();
  await login(page);
  await expectStudioLive(page);

  const before = await daemonFetch<{ phase: string; pid: number }>('/v1/status');
  expect(before.status).toBe(200);
  expect(before.body.phase).toBe('RUNNING');

  const probe = await openProbe();
  try {
    await first.close();
    await new Promise((resolve) => setTimeout(resolve, 3_000));

    const after = await daemonFetch<{ phase: string; pid: number }>('/v1/status');
    expect(after.status).toBe(200);
    expect(after.body.phase).toBe('RUNNING');
    expect(after.body.pid).toBe(before.body.pid);

    const list = await daemonFetch<{ personas: Array<{ id: string }> }>('/v1/personas');
    expect(list.status).toBe(200);
    expect(list.body.personas.length).toBeGreaterThan(0);

    probe.messages.length = 0;
    probe.send({ type: 'pull' });
    const refreshed = await probe.waitFor('snapshot_complete', 15_000);
    expect(refreshed['type']).toBe('snapshot_complete');

    const reopened = await browser.newContext({ baseURL: E2E_BASE_URL });
    const reopenedPage = await reopened.newPage();
    await login(reopenedPage);
    await expectStudioLive(reopenedPage);
    expect(E2E_BASE_URL).not.toContain(state.token);
    expect(E2E_WS_URL).not.toContain(state.token);
    await reopened.close();
    // Let the real API token bucket refill before the next Studio test. This is
    // test pacing, not a mock or a production change.
    await new Promise((resolve) => setTimeout(resolve, 8_000));
  } finally {
    probe.close();
  }
});
