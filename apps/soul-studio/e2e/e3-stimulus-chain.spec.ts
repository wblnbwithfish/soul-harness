import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { test, expect, type Page } from '@playwright/test';

import { E2E_BASE_URL, E2E_DAEMON_URL, E2E_WS_URL, readE2EState } from './state';

const state = readE2EState();
const ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const CLI_HELPER = join(ROOT, 'apps', 'soul-cli', 'test', 'helpers', 'send-cli.mjs');
const MOCK_HELPER = join(ROOT, 'apps', 'soul-cli', 'test', 'helpers', 'send-mock.mjs');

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
      await new Promise((resolveWait) => setTimeout(resolveWait, 650));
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

interface ChildResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

function runNode(args: readonly string[], env: NodeJS.ProcessEnv): Promise<ChildResult> {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(process.execPath, [...args], {
      cwd: ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    const timer = setTimeout(() => {
      child.kill();
      rejectRun(new Error('E3 child process timed out'));
    }, 20_000);
    child.once('error', (error) => {
      clearTimeout(timer);
      rejectRun(error);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      resolveRun({ code, stdout, stderr });
    });
  });
}

function assertNoLeak(text: string, secret: string, label: string): void {
  if (text.includes(secret)) throw new Error(`${label} leaked a restricted value`);
}

function parseAck(result: ChildResult): { httpStatus: number; eventId: string; status: string } {
  if (result.code !== 0) {
    throw new Error(`child failed (${String(result.code)}): ${result.stderr.slice(0, 500)}`);
  }
  const line = result.stdout.trim().split(/\r?\n/u).at(-1) ?? '';
  const parsed = JSON.parse(line) as { httpStatus?: unknown; eventId?: unknown; status?: unknown };
  expect(typeof parsed.httpStatus).toBe('number');
  expect(typeof parsed.eventId).toBe('string');
  expect(typeof parsed.status).toBe('string');
  return {
    httpStatus: parsed.httpStatus as number,
    eventId: parsed.eventId as string,
    status: parsed.status as string,
  };
}

async function sendViaCli(input: {
  readonly capability: string;
  readonly personaId: string;
  readonly adapterId: string;
  readonly source: string;
  readonly ref: string;
  readonly marker: string;
}): Promise<{ httpStatus: number; eventId: string; status: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'sh012-e3-cli-'));
  try {
    const inputPath = join(dir, 'stimulus.json');
    writeFileSync(
      inputPath,
      JSON.stringify({
        schema: 'soul.stimulus.input.v1',
        personaId: input.personaId,
        adapterId: input.adapterId,
        source: input.source,
        adapterEventRef: input.ref,
        payload: { kind: 'text.plain', version: 1, text: input.marker },
      }),
    );
    const result = await runNode(
      [
        '--experimental-strip-types',
        '--no-warnings',
        CLI_HELPER,
        'adapter',
        'send',
        '--input',
        inputPath,
        '--endpoint',
        `${E2E_DAEMON_URL}/v1/stimuli`,
      ],
      { ...process.env, SOUL_ADAPTER_CAPABILITY: input.capability },
    );
    assertNoLeak(result.stdout, input.capability, 'CLI stdout');
    assertNoLeak(result.stderr, input.capability, 'CLI stderr');
    assertNoLeak(result.stdout, input.marker, 'CLI stdout');
    assertNoLeak(result.stderr, input.marker, 'CLI stderr');
    return parseAck(result);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function sendViaMock(input: {
  readonly capability: string;
  readonly personaId: string;
  readonly adapterId: string;
  readonly source: string;
  readonly ref: string;
  readonly marker: string;
}): Promise<{ httpStatus: number; eventId: string; status: string }> {
  const result = await runNode(
    [
      MOCK_HELPER,
      `${E2E_DAEMON_URL}/v1/stimuli`,
      input.personaId,
      input.adapterId,
      input.source,
      input.ref,
    ],
    { ...process.env, SOUL_ADAPTER_CAPABILITY: input.capability, E3_BODY_MARKER: input.marker },
  );
  assertNoLeak(result.stdout, input.capability, 'Mock stdout');
  assertNoLeak(result.stderr, input.capability, 'Mock stderr');
  assertNoLeak(result.stdout, input.marker, 'Mock stdout');
  assertNoLeak(result.stderr, input.marker, 'Mock stderr');
  return parseAck(result);
}

interface Probe {
  readonly messages: Array<Record<string, unknown>>;
  waitFor(
    predicate: (message: Record<string, unknown>) => boolean,
    timeoutMs?: number,
  ): Promise<Record<string, unknown>>;
  close(): void;
}

async function openProbe(): Promise<Probe> {
  const socket = new WebSocket(E2E_WS_URL, ['soul.ws.v2']);
  const messages: Array<Record<string, unknown>> = [];
  socket.addEventListener('message', (event) => {
    if (typeof event.data !== 'string') return;
    messages.push(JSON.parse(event.data) as Record<string, unknown>);
  });
  await new Promise<void>((resolveOpen, rejectOpen) => {
    const timer = setTimeout(() => rejectOpen(new Error('E3 probe open timeout')), 10_000);
    socket.addEventListener(
      'open',
      () => {
        clearTimeout(timer);
        resolveOpen();
      },
      { once: true },
    );
    socket.addEventListener(
      'error',
      () => {
        clearTimeout(timer);
        rejectOpen(new Error('E3 probe error'));
      },
      { once: true },
    );
  });
  socket.send(JSON.stringify({ type: 'auth', token: state.token }));
  const waitFor = async (
    predicate: (message: Record<string, unknown>) => boolean,
    timeoutMs = 15_000,
  ): Promise<Record<string, unknown>> => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = messages.find(predicate);
      if (found !== undefined) return found;
      if (Date.now() > deadline) throw new Error('E3 probe message timeout');
      await new Promise((resolveWait) => setTimeout(resolveWait, 50));
    }
  };
  await waitFor((message) => message['type'] === 'hello');
  await waitFor((message) => message['type'] === 'snapshot_complete');
  return {
    messages,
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

async function expectV2Rows(page: Page): Promise<void> {
  await expect(page.locator('.v2-badge')).toContainText('实时', { timeout: 20_000 });
  for (const personaId of [state.uiPersonaId, state.protocolPersonaId]) {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const row = page.locator('tr', { hasText: personaId });
      if ((await row.count()) > 0) break;
      const refresh = page.getByRole('button', { name: '刷新', exact: true });
      if (await refresh.isVisible().catch(() => false)) {
        await refresh.click().catch(() => undefined);
      }
      await page.waitForTimeout(1_200);
    }
    await expect(page.locator('tr', { hasText: personaId })).toContainText('已校准');
  }
  expect(page.url().includes(state.token)).toBe(false);
  expect(new URL(page.url()).search).toBe('');
}

async function waitForEventRow(page: Page, eventId: string): Promise<void> {
  // A refresh reloads personas + events (two API calls, each with a CORS
  // preflight). Retry slower than the token refill rate so a 429 cannot starve
  // the retry loop itself.
  for (let attempt = 0; attempt < 8; attempt += 1) {
    if ((await page.locator('tr', { hasText: eventId }).count()) > 0) return;
    await page.waitForTimeout(3_000);
    const refresh = page.getByRole('button', { name: '刷新', exact: true });
    if (await refresh.isVisible().catch(() => false)) {
      await refresh.click().catch(() => undefined);
    }
  }
  throw new Error(`Studio Events row not found: ${eventId}`);
}

test('M1: management adapter registration, CLI + Mock stimulus chain, WS v2 and Studio', async ({
  page,
}) => {
  const adapterId = 'e3-chain';
  const source = 'e3.chain';
  const cliPersonaId = state.protocolPersonaId;
  const mockPersonaId = state.uiPersonaId;
  const cliRef = `e3-cli-${Date.now()}`;
  const mockRef = `e3-mock-${Date.now()}`;
  const cliMarker = `e3-cli-body-${Date.now()}`;
  const mockMarker = `e3-mock-body-${Date.now()}`;

  // Register a new Adapter through the management API; use only its returned
  // capability for the two inbound paths.
  const registered = await daemonFetch<{ capability: string; adapter: { adapterId: string } }>(
    '/v1/adapters',
    {
      method: 'POST',
      body: {
        adapterId,
        sources: [source],
        personaIds: [cliPersonaId, mockPersonaId],
        actor: 'sh012-e3',
        reason: 'integration e2e',
      },
    },
  );
  expect(registered.status).toBe(201);
  expect(registered.body.adapter.adapterId).toBe(adapterId);
  const capability = registered.body.capability;
  expect(capability.length).toBeGreaterThan(0);

  const probe = await openProbe();
  try {
    const cli = await sendViaCli({
      capability,
      personaId: cliPersonaId,
      adapterId,
      source,
      ref: cliRef,
      marker: cliMarker,
    });
    expect(cli.httpStatus).toBe(202);
    expect(cli.status).toBe('accepted');
    const cliEventId = cli.eventId;

    const mock = await sendViaMock({
      capability,
      personaId: mockPersonaId,
      adapterId,
      source,
      ref: mockRef,
      marker: mockMarker,
    });
    expect(mock.httpStatus).toBe(202);
    expect(mock.status).toBe('accepted');
    const mockEventId = mock.eventId;

    for (const [eventId, personaId] of [
      [cliEventId, cliPersonaId],
      [mockEventId, mockPersonaId],
    ] as const) {
      const status = await probe.waitFor(
        (message) => message['type'] === 'event_status' && message['eventId'] === eventId,
      );
      expect(status['status']).toBe('accepted');
      expect(status['personaId']).toBe(personaId);
    }
    const wsText = JSON.stringify(probe.messages);
    assertNoLeak(wsText, cliMarker, 'WS messages');
    assertNoLeak(wsText, mockMarker, 'WS messages');

    const cliEvents = await daemonFetch<{ events: Array<{ id: string; status: string }> }>(
      `/v1/personas/${cliPersonaId}/events?limit=50`,
    );
    expect(cliEvents.status).toBe(200);
    expect(cliEvents.body.events.find((event) => event.id === cliEventId)?.status).toBe('accepted');
    expect(cliEvents.body.events.some((event) => event.id === mockEventId)).toBe(false);
    expect(cliEvents.text.includes(cliMarker)).toBe(false);

    const mockEvents = await daemonFetch<{ events: Array<{ id: string; status: string }> }>(
      `/v1/personas/${mockPersonaId}/events?limit=50`,
    );
    expect(mockEvents.status).toBe(200);
    expect(mockEvents.body.events.find((event) => event.id === mockEventId)?.status).toBe(
      'accepted',
    );
    expect(mockEvents.body.events.some((event) => event.id === cliEventId)).toBe(false);
    expect(mockEvents.text.includes(mockMarker)).toBe(false);

    const cliDetail = await daemonFetch<{
      event: { id: string; personaId?: string; status: string };
    }>(`/v1/personas/${cliPersonaId}/events/${cliEventId}`);
    expect(cliDetail.status).toBe(200);
    expect(cliDetail.body.event).toMatchObject({ id: cliEventId, status: 'accepted' });
    expect(cliDetail.text.includes(cliMarker)).toBe(false);

    const mockDetail = await daemonFetch<{
      event: { id: string; personaId?: string; status: string };
    }>(`/v1/personas/${mockPersonaId}/events/${mockEventId}`);
    expect(mockDetail.status).toBe(200);
    expect(mockDetail.body.event).toMatchObject({ id: mockEventId, status: 'accepted' });
    expect(mockDetail.text.includes(mockMarker)).toBe(false);

    // Real Studio: all three views must agree with the same real Daemon data.
    // Let the API token bucket refill after the pre-Studio HTTP probes; otherwise
    // the Studio WebSocket upgrade can be rate-limited and stay reconnecting.
    await new Promise((resolveWait) => setTimeout(resolveWait, 5_000));
    await login(page);
    await expectV2Rows(page);
    await page.getByRole('link', { name: 'Personas' }).click();
    await expect(page.locator('tr', { hasText: state.uiPersonaName })).toContainText(
      state.uiPersonaName,
    );
    await expect(page.locator('tr', { hasText: state.protocolPersonaName })).toContainText(
      state.protocolPersonaName,
    );

    await page.getByRole('link', { name: 'Events' }).click();
    await page.locator('#persona-select').selectOption(cliPersonaId);
    await waitForEventRow(page, cliEventId);
    await expect(page.locator('tr', { hasText: cliEventId })).toContainText('accepted');

    await page.locator('#persona-select').selectOption(mockPersonaId);
    await waitForEventRow(page, mockEventId);
    await expect(page.locator('tr', { hasText: mockEventId })).toContainText('accepted');

    await page
      .locator('tr', { hasText: mockEventId })
      .getByRole('button', { name: '查看' })
      .click();
    await expect(page.getByRole('heading', { name: mockEventId })).toBeVisible();
    await expect(page.locator('body')).toContainText('仅展示 Event 元数据');

    const bodyText = await page.locator('body').innerText();
    assertNoLeak(bodyText, cliMarker, 'Studio page');
    assertNoLeak(bodyText, mockMarker, 'Studio page');

    // No token/body release in the URLs used by the real browser/WS probes.
    expect(page.url().includes(state.token)).toBe(false);
    expect(E2E_BASE_URL.includes(state.token)).toBe(false);
    expect(E2E_WS_URL.includes(state.token)).toBe(false);

    // Let the API token bucket refill before the following Studio tests.
    await page.waitForTimeout(8_000);
  } finally {
    probe.close();
  }
});
