import { createMemoryKeyProvider, type KeyProvider } from '@soul-harness/memory-graph';

export type { KeyProvider };

/**
 * Fail-closed provider factory for Daemon assembly.
 *
 * Production Daemon defaults to this empty provider until E7/Daemon supplies
 * keys; it never reads files or environment variables. Tests may seed keys
 * through the shared `injectKey` method.
 */
export function createEmptyKeyProvider(): KeyProvider {
  return createMemoryKeyProvider([]);
}
