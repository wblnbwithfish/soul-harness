// Only an explicit command opts into CPU inference and an isolated test daemon.
import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: { include: ['live.test.mjs'], fileParallelism: false, testTimeout: 300000 },
});
