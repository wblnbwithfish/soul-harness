// Only an explicit command opts into CPU inference and an isolated test daemon.
import { defineConfig } from 'vitest/config';
export default defineConfig({
  // Up to 50 consecutive independent cold starts per set including
  // omissions. This changes the suite budget only, not the SDK deadline.
  test: { include: ['live.test.mjs'], fileParallelism: false, testTimeout: 600000 },
});
