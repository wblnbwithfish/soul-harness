/** Own both fixed ports for this suite. Do not start Vite or the shared test daemon. */
import { defineConfig } from '@playwright/test';

import { shared } from './playwright.config';

export default defineConfig({
  ...shared,
  testMatch: '**/local-launch.scenario.ts',
});
