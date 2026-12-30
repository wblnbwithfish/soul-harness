// These CLI tests consume built workspace exports. Keep them after build,
// independently of the root configuration for package and app sources.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { include: ['review.test.mjs'] },
});
