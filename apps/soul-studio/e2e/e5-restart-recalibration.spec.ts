import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { test, expect, type Page } from '@playwright/test';

import { E2E_DAEMON_URL, E2E_STATE_PATH, readE2EState, type E2EState } from './state';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const DAEMON_ENTRY = join(ROOT, 'apps', 'soul-daemon', 'dist', 'main.js');

async function login(page: Page, token: string): Promise<void> {
  await page.goto('/');
  const connect = page.getByRole('button', { name: '连接' });
  if (await connect.isVisible().catch(() => false)) {
    await page.getByLabel('管理 Token').fill(token);
    await connect.click();
  }
  await expect(page.getByRole('heading', { name: 'Daemon 状态' })).toBeVisible();
}

async function waitDown(): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      await fetch(`${E2E_DAEMON_URL}/v1/health/ready`);
    } catch {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('old daemon did not exit');
}

async function waitReady(): Promise<void> {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    try {
      const response = await fetch(`${E2E_DAEMON_URL}/v1/health/ready`);
      if (response.ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error('restarted daemon did not become ready');
}

function restartDaemon(state: E2EState): number {
  const child = spawn(process.execPath, [DAEMON_ENTRY], {
    cwd: ROOT,
    env: {
      ...process.env,
      SOUL_DATA_DIR: state.dataDir,
      SOUL_LOG_LEVEL: 'error',
      SOUL_TASK_MAX_ATTEMPTS: '3',
      SOUL_TASK_RETRY_BACKOFF_MS: '1000',
      SOUL_NOTIFICATION_V2_PAGE_SIZE: '1',
      SOUL_NOTIFICATION_V2_MAX_ITEMS_PER_SNAPSHOT: '5',
      SOUL_NOTIFICATION_V2_DISCONNECT_GRACE_MS: '3000',
    },
    stdio: 'ignore',
  });
  if (child.pid === undefined) throw new Error('restarted daemon has no pid');
  writeFileSync(E2E_STATE_PATH, `${JSON.stringify({ ...state, pid: child.pid })}\n`, {
    mode: 0o600,
  });
  return child.pid;
}

async function expectCalibrated(page: Page, state: E2EState): Promise<void> {
  await expect(page.locator('.v2-badge')).toContainText('实时', { timeout: 20_000 });
  await expect(page.locator('tr', { hasText: state.uiPersonaId })).toContainText('已校准', {
    timeout: 15_000,
  });
  await expect(page.locator('tr', { hasText: state.protocolPersonaId })).toContainText('已校准', {
    timeout: 15_000,
  });
}

test('M3: daemon restart preserves data and Studio recalibrates', async ({ page }) => {
  const state = readE2EState();

  await login(page, state.token);
  await expectCalibrated(page, state);

  process.kill(state.pid, 'SIGKILL');
  await waitDown();
  const newPid = restartDaemon(state);
  expect(newPid).not.toBe(state.pid);
  await waitReady();

  await page.reload();
  await login(page, state.token);
  await expectCalibrated(page, state);

  const reopened = readE2EState();
  expect(reopened.pid).toBe(newPid);
  expect(reopened.token).toBe(state.token);
  expect(reopened.uiPersonaId).toBe(state.uiPersonaId);
  expect(reopened.protocolPersonaId).toBe(state.protocolPersonaId);
  expect(reopened.dataDir).toBe(state.dataDir);
  expect(page.url().includes(state.token)).toBe(false);
  expect(E2E_DAEMON_URL.includes(state.token)).toBe(false);

  // Let the restarted daemon's API token bucket refill before the following
  // Studio specs submit their own stimuli.
  await page.waitForTimeout(8_000);
});
