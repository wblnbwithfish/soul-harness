import { rmSync, readFileSync } from 'node:fs';

import { E2E_STATE_PATH, type E2EState } from './state';

export default async function globalTeardown(): Promise<void> {
  let state: E2EState | null = null;
  try {
    state = JSON.parse(readFileSync(E2E_STATE_PATH, 'utf8')) as E2EState;
  } catch {
    // No state file: nothing to tear down.
  }
  if (state !== null) {
    try {
      process.kill(state.pid, 'SIGTERM');
    } catch {
      // Already exited.
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
    rmSync(state.dataDir, { recursive: true, force: true });
  }
  rmSync(E2E_STATE_PATH, { force: true });
}
