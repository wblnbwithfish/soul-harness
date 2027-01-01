/** Only the acceptance harness creates an isolated test daemon and throw-away keys. */
import { createMemoryKeyProvider } from '@soul-harness/memory-graph';
import { expect, onTestFinished } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { SoulDaemon } from '../../src/daemon.js';
import { memoryApi } from './adapter-memory.js';
import { createRecordingLogger, makeTempDir, removeTempDir, TEST_POLICY_ENV } from './harness.js';

export async function semanticFixture(
  secrets: readonly string[],
  options: { smallBucket?: boolean; overlap?: boolean } = {},
) {
  const current = 'S1-真实接入-测试事件';
  const history = 'S1-独立历史载荷';
  const dir = makeTempDir('sh-s1-');
  const config = loadConfig(
    {
      SOUL_DATA_DIR: dir,
      ...TEST_POLICY_ENV,
      ...(options.overlap ? { SOUL_ADAPTER_ROTATION_OVERLAP_MS: '60000' } : {}),
      ...(options.smallBucket
        ? { SOUL_MEMORY_READ_RATE_BURST: '3', SOUL_MEMORY_READ_RATE_PER_SECOND: '1' }
        : {}),
    },
    process.cwd(),
  );
  const provider = createMemoryKeyProvider([]);
  const { logger, records } = createRecordingLogger();
  const daemon = new SoulDaemon({ config, keyProvider: provider, logger });
  onTestFinished(async () => {
    try {
      await daemon.stop('s1-cleanup');
    } finally {
      provider.destroyAll();
      removeTempDir(dir);
    }
  });
  expect((await daemon.start()).phase).toBe('RUNNING');
  const api = memoryApi(dir, current, history, [...secrets, current, history]);
  async function verify(...extra: string[]) {
    api.verifyDisk();
    await daemon.stop('s1-finished');
    api.verifyDisk();
    const logs = JSON.stringify(records);
    expect(logs).toContain('memory_read_completed');
    api.verifyDiagnostics(logs);
    for (const value of extra) expect(logs.includes(value)).toBe(false);
  }
  return { ...api, verify };
}
