/**
 * Package-level Vitest configuration.
 *
 * Mirrors the other workspace packages: the repo root aggregates projects, so a
 * package-level config is required for running `vitest` from this directory.
 */

import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
  },
});
