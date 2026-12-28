/** Compile the production repository for crash probes, independently of any existing dist. */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

const PERSISTENCE_ROOT = resolve(import.meta.dirname, '..', '..');
const REPO_ROOT = resolve(PERSISTENCE_ROOT, '..', '..');

export function buildPersistenceForCrashChild(): {
  readonly entry: string;
  readonly cleanup: () => void;
} {
  const tsc = join(REPO_ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
  const contractsDist = join(REPO_ROOT, 'packages', 'contracts', 'dist', 'index.js');
  if (!existsSync(contractsDist)) {
    execFileSync(
      process.execPath,
      [tsc, '-p', join(REPO_ROOT, 'packages', 'contracts', 'tsconfig.build.json')],
      { cwd: REPO_ROOT, stdio: 'ignore' },
    );
  }
  const outDir = mkdtempSync(join(PERSISTENCE_ROOT, '.persistence-crash-build-'));
  const cleanup = (): void => {
    rmSync(outDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  };
  try {
    execFileSync(
      process.execPath,
      [tsc, '-p', join(PERSISTENCE_ROOT, 'tsconfig.build.json'), '--outDir', outDir],
      { cwd: REPO_ROOT, stdio: 'ignore' },
    );
    const entry = join(outDir, 'index.js');
    if (!existsSync(entry)) {
      throw new Error('persistence build did not produce index.js for crash child');
    }
    return { entry, cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}
