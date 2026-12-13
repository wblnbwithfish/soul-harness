import { existsSync } from 'node:fs';

import { chromium, defineConfig } from '@playwright/test';

const channel =
  process.env['PLAYWRIGHT_CHANNEL'] ??
  (existsSync(chromium.executablePath()) ? undefined : 'chrome');

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  preserveOutput: 'never',
  globalSetup: './e2e/global-setup.ts',
  globalTeardown: './e2e/global-teardown.ts',
  use: {
    baseURL: 'http://127.0.0.1:18701',
    ...(channel === undefined ? {} : { channel: channel as 'chrome' }),
    trace: 'off',
    screenshot: 'off',
    video: 'off',
  },
  webServer: {
    command: 'pnpm exec vite preview --host 127.0.0.1 --port 18701 --strictPort',
    url: 'http://127.0.0.1:18701',
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
