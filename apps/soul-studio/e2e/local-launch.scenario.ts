/** Exercise the same launcher, HTTP server and startup file as start.bat, without opening a desktop window. */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { expect, test as base, type Page } from '@playwright/test';

import { E2E_BASE_URL, E2E_DAEMON_URL, E2E_WS_URL } from './state';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const LAUNCHER = join(ROOT, 'tools/serve-studio.js');
const KEY = 'soul.studio.session.token';

function launch(dataDir: string) {
  const windows = process.platform === 'win32';
  const child = spawn(
    windows ? 'cmd.exe' : process.execPath,
    windows ? ['/d', '/c', 'start.bat'] : [LAUNCHER, '--launch'],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        SOUL_DATA_DIR: dataDir,
        SOUL_LOG_LEVEL: 'info',
        SOUL_STUDIO_OPEN_BROWSER: '0',
      },
      stdio: 'pipe',
      windowsHide: true,
    },
  );
  const exited = once(child, 'exit');
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });
  child.stderr.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });
  return {
    async file() {
      let name = '';
      await expect
        .poll(() => {
          if (child.exitCode !== null) throw new Error('Launcher exited before login');
          name = readdirSync(dataDir).find((item) => item.startsWith('.studio-open-')) ?? '';
          return name.length > 0;
        })
        .toBe(true);
      return join(dataDir, name);
    },
    admin: () => readFileSync(join(dataDir, 'api.token'), 'utf8').trim(),
    reopen: () => child.stdin.write('\n'),
    output: () => output,
    async stop() {
      if (child.exitCode !== null) return;
      child.stdin.end('q\n');
      const timer = setTimeout(() => child.kill(), 10_000);
      try {
        const [code] = await exited;
        expect(code).toBe(0);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

async function openLaunchFile(page: Page, file: string): Promise<string> {
  const responses: string[] = [];
  page.on('response', (result) => {
    if (result.url().startsWith(E2E_DAEMON_URL)) {
      responses.push(
        result.request().method() + ' ' + new URL(result.url()).pathname + ' ' + result.status(),
      );
    }
  });
  await page.goto(pathToFileURL(file).href, { waitUntil: 'commit' });
  await expect(page).toHaveURL(E2E_BASE_URL + '/#/overview');
  await expect(page.getByRole('heading', { name: 'Daemon 状态' })).toBeVisible();
  await expect(page.getByText('ready', { exact: true }).or(page.getByRole('alert'))).toBeVisible();
  expect(await page.getByRole('alert').allTextContents(), responses.join(', ')).toEqual([]);
  await expect(page.getByText('ready', { exact: true })).toBeVisible();
  await expect(page.locator('meta[name=soul-studio-session]')).toHaveCount(0);
  expect(existsSync(file)).toBe(false);
  const token = await page.evaluate((key) => sessionStorage.getItem(key), KEY);
  if (token === null || !/^studio_[A-Za-z0-9_-]{43}$/u.test(token))
    throw new Error('No scoped session');
  return token;
}

async function status(
  token: string,
  path = '/v1/status',
  origin: string | null = E2E_BASE_URL,
): Promise<number> {
  const result = await fetch(E2E_DAEMON_URL + path, {
    headers: { authorization: 'Bearer ' + token, ...(origin === null ? {} : { origin }) },
  });
  await result.body?.cancel();
  return result.status;
}

const test = base.extend<{ local: ReturnType<typeof launch> }>({
  local: async ({ baseURL }, use) => {
    expect(baseURL).toBe(E2E_BASE_URL);
    const dir = mkdtempSync(join(tmpdir(), 'soul studio 本机-'));
    const local = launch(dir);
    try {
      await use(local);
    } finally {
      await local.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  },
});

test('one-click launch creates a Persona, survives reload and stays logged out on disconnect', async ({
  page,
  context,
  local,
}) => {
  const file = await local.file();
  const admin = local.admin();
  const html = readFileSync(file, 'utf8');
  const code = /name="code" value="([A-Za-z0-9_-]{43})"/u.exec(html)?.[1];
  if (!code || html.includes(admin)) throw new Error('Unsafe launch file');
  const urls: string[] = [];
  page.on('request', (request) => urls.push(request.url()));
  const other = await context.newPage();
  await other.goto('/');
  await expect(other.getByLabel('管理 Token')).toBeVisible();
  const token = await openLaunchFile(page, file);
  expect(await status(token)).toBe(200);
  await expect(page.locator('.v2-badge')).toContainText('暂无人格');
  await expect(page.locator('dt:has-text("启动时间") + dd')).toHaveText(/\d{4}/u);
  await page.getByRole('link', { name: '创建第一个人格' }).click();
  await page.getByLabel('新建 Persona').fill('本机验证');
  await page.getByRole('button', { name: '创建' }).click();
  await expect(page.getByRole('heading', { name: '本机验证' })).toBeVisible();
  await expect(page.locator('.v2-badge')).toContainText('实时');
  await page.reload();
  await expect(page.getByRole('heading', { name: '本机验证' })).toBeVisible();
  await expect(page.locator('.v2-badge')).toContainText('实时');

  expect(await page.evaluate(() => localStorage.length)).toBe(0);
  expect(await context.cookies()).toHaveLength(0);
  for (const secret of [admin, token, code]) {
    expect(urls.some((url) => url.includes(secret))).toBe(false);
    expect((await page.content()).includes(secret)).toBe(false);
    expect(local.output().includes(secret)).toBe(false);
  }

  const logout = page.waitForResponse(E2E_BASE_URL + '/local/disconnect');
  await page.getByRole('button', { name: '断开' }).click();
  expect((await logout).status()).toBe(204);
  expect(await status(token)).toBe(401);
  await page.reload();
  await expect(page.getByLabel('管理 Token')).toBeVisible();
});

// This function also runs in a browser tab. Do not close over test state.
async function deniesFirstFrame(probe: {
  protocol: string;
  url: string;
  token: string;
}): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(probe.url, probe.protocol);
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error('WS authentication timed out'));
    }, 5000);
    socket.onopen = () => socket.send(JSON.stringify({ type: 'auth', token: probe.token }));
    socket.onmessage = () => {
      socket.close();
      resolve(false);
    };
    socket.onclose = (event) => {
      clearTimeout(timer);
      resolve(event.code === 1008 && event.reason === 'unauthorized');
    };
  });
}

test('only the Studio Origin and its exact UI operations accept the session', async ({
  page,
  local,
}) => {
  const token = await openLaunchFile(page, await local.file());
  const admin = local.admin();
  expect(await status(token)).toBe(200);
  expect(await status(token, '/v1/status', null)).toBe(401);
  expect(await status(token, '/v1/status', E2E_DAEMON_URL)).toBe(401);
  expect(await status(token, '/v1/status', 'https://example.org')).toBe(403);
  expect(await status(admin, '/v1/status', null)).toBe(200);
  const denied = await fetch(E2E_DAEMON_URL + '/v1/adapters', {
    method: 'POST',
    headers: { origin: E2E_BASE_URL, authorization: 'Bearer ' + token },
  });
  expect(denied.status).toBe(401);
  const wrongOrigin = await fetch(E2E_BASE_URL + '/local/disconnect', {
    method: 'POST',
    headers: { origin: 'http://localhost:18701', authorization: 'Bearer ' + token },
  });
  expect(wrongOrigin.status).toBe(403);
  expect(await status(token)).toBe(200);
  expect(
    await page.evaluate(deniesFirstFrame, { protocol: 'soul.ws.v1', url: E2E_WS_URL, token }),
  ).toBe(true);
  expect(await deniesFirstFrame({ protocol: 'soul.ws.v2', url: E2E_WS_URL, token })).toBe(true);
});

test('reopening revokes existing HTTP and live WS access, restart forgets the replacement', async ({
  page,
  context,
}) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'soul restart-'));
  let local = launch(dataDir);
  try {
    const file = await local.file();
    const admin = local.admin();
    const created = await fetch(E2E_DAEMON_URL + '/v1/personas', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + admin, 'content-type': 'application/json' },
      body: JSON.stringify({ displayName: 'WS' }),
    });
    expect(created.status).toBe(201);
    const token = await openLaunchFile(page, file);
    await expect(page.locator('.v2-badge')).toContainText('实时');
    const other = await context.newPage();
    local.reopen();
    const next = await openLaunchFile(other, await local.file());
    await expect(page.getByText(/本机会话已失效/u)).toBeVisible();
    expect(await status(token)).toBe(401);
    expect(await status(next)).toBe(200);
    await other.close();
    await local.stop();
    local = launch(dataDir);
    await local.file();
    expect(await status(next)).toBe(401);
    expect(await status(admin)).toBe(200);
    await page.goto('/');
    await page.getByLabel('管理 Token').fill(admin);
    await page.getByRole('button', { name: '连接' }).click();
    await expect(page.getByText('ready', { exact: true })).toBeVisible();
    await expect(page.locator('.v2-badge')).toContainText('实时');
  } finally {
    await local.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

// Non-browser software can forge an Origin. Test the random proof, including
// two contenders with identical correct bodies, without exposing it in logs.
function submit(body: string, headers: Record<string, string> = {}): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request(
      E2E_BASE_URL + '/local/connect',
      {
        method: 'POST',
        headers: {
          origin: 'null',
          'sec-fetch-mode': 'navigate',
          'sec-fetch-dest': 'document',
          'content-type': 'application/x-www-form-urlencoded',
          'content-length': Buffer.byteLength(body),
          ...headers,
        },
      },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

test('rejects unsolicited, malformed, cross-site and replayed grants, only one contender wins', async ({
  local,
}) => {
  const file = await local.file();
  const html = readFileSync(file, 'utf8');
  const code = /name="code" value="([A-Za-z0-9_-]{43})"/u.exec(html)?.[1];
  if (!code) throw new Error('Missing one-time code');
  const body = 'code=' + code;
  expect((await fetch(E2E_BASE_URL + '/local/connect')).status).toBe(404);
  expect((await fetch(E2E_BASE_URL + '/local/connect', { method: 'OPTIONS' })).status).toBe(405);
  expect(await submit('code=' + 'x'.repeat(43))).toBe(403);
  expect(await submit(body + 'extra')).toBe(403);
  expect(await submit(body, { host: 'localhost:18701' })).toBe(403);
  expect(await submit(body, { origin: 'https://example.org' })).toBe(403);
  expect(await submit(body, { 'sec-fetch-dest': 'iframe' })).toBe(403);
  expect(await submit(body, { 'sec-fetch-mode': 'cors' })).toBe(403);
  expect(await submit(body, { 'content-type': 'text/plain' })).toBe(403);
  const races = await Promise.all([submit(body), submit(body)]);
  expect(races.sort()).toEqual([200, 403]);
  expect(await submit(body)).toBe(403);
  expect(existsSync(file)).toBe(false);
  expect(local.output().includes(code)).toBe(false);
});
