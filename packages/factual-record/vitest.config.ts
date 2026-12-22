/**
 * Package-level Vitest configuration (mirrors the other workspace packages).
 */

import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // Real SQLite + real AES-GCM tests can exceed the default 5s on busy CI hosts.
    testTimeout: 15_000,
  },
});
