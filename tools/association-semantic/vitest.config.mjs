// Default suite never imports model dependencies or calls a running daemon.
import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: { include: ['offline.test.mjs', 'contrast.test.mjs'], fileParallelism: false },
});
