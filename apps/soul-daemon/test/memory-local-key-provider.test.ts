/** Real vault files, DPAPI on Windows, and an independent SQLite connection. */
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { type PersonaId } from '@soul-harness/contracts';
import { expect, it, onTestFinished } from 'vitest';

import { loadConfig } from '../src/config.js';
import { SoulDaemon } from '../src/daemon.js';
import { createLocalKeyProvider } from '../src/memory-key-provider.js';
import {
  createRecordingLogger,
  makeTempDir,
  removeTempDir,
  TEST_POLICY_ENV,
} from './helpers/harness.js';

const a = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC' as PersonaId;
const b = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABD' as PersonaId;
const first = {
  personaId: a,
  domain: 'subjective',
  keyPointer: 'subjective:key-00000001',
} as const;
const fact = { personaId: a, domain: 'factual', keyPointer: 'factual:key-00000001' } as const;
const unavailable = { code: 'memory_vault_unavailable' };
const revoked = { code: 'memory_key_invalidated' };

function fixture() {
  const parent = makeTempDir('vault-');
  const data = join(parent, 'data');
  mkdirSync(data, { mode: 0o700 });
  const dir = data + '.memory-keys';
  const marker = join(data, '.memory-vault-id');
  const file = join(dir, 'envelopes.sqlite');
  const root = join(dir, 'root.key');
  const keys = createLocalKeyProvider(data);
  onTestFinished(() => {
    keys.destroyAll();
    removeTempDir(parent);
  });
  keys.open();
  return { keys, dir, marker, data, file, root };
}

it('keeps independent keys across restart and permanently retires the exact pointer or scope', () => {
  const { keys, file, root, dir, marker } = fixture();
  expect(existsSync(dir)).toBe(false);
  expect(() => keys.resolveKey(first)).toThrowError(
    expect.objectContaining({ code: 'memory_key_not_found' }),
  );
  expect(() => keys.injectKey({ ...first, key: randomBytes(31) })).toThrow();
  expect(() => keys.injectKey({ ...first, domain: 'factual', key: randomBytes(32) })).toThrow();
  expect(existsSync(dir)).toBe(false);

  const other = { ...first, personaId: b };
  const more = { ...fact, keyPointer: 'factual:key-00000002' };
  const keep = randomBytes(32);
  const destroy = randomBytes(32);
  const original = Buffer.from(destroy);
  keys.injectKey({ ...first, key: destroy });
  destroy.fill(0);
  expect(() => keys.resolveKey(other)).toThrowError(
    expect.objectContaining({ code: 'memory_key_scope_mismatch' }),
  );
  expect(() => keys.injectKey({ ...first, key: keep })).toThrow();
  keys.injectKey({ ...other, key: keep });
  keys.injectKey({ ...fact, key: randomBytes(32) });
  keys.injectKey({ ...more, key: randomBytes(32) });
  keys.resolveKey(first).fill(0);
  keys.destroyAll();
  expect(() => keys.invalidate(first)).toThrowError(expect.objectContaining(unavailable));
  for (const path of [file, root, marker]) {
    const bytes = readFileSync(path);
    for (const secret of [original, keep, Buffer.from(first.keyPointer), Buffer.from(a)]) {
      expect(bytes.includes(secret)).toBe(false);
    }
    if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600);
  }
  if (process.platform === 'win32') expect(statSync(root).size).toBeGreaterThan(32);
  else expect(statSync(dir).mode & 0o777).toBe(0o700);

  keys.open();
  expect(keys.resolveKey(first)).toEqual(original);
  expect(keys.resolveKey(other)).toEqual(keep);
  expect(keys.invalidateDomain(fact)).toBe(2);
  expect(keys.invalidateDomain(fact)).toBe(0);
  expect(keys.resolveKey(first)).toEqual(original);
  expect(keys.invalidate(first)).toBe(true);
  expect(keys.invalidate(first)).toBe(false);
  keys.destroyAll();
  keys.open();
  for (const old of [first, fact, more]) {
    expect(() => keys.resolveKey(old)).toThrowError(expect.objectContaining(revoked));
    expect(() => keys.injectKey({ ...old, key: original })).toThrowError(
      expect.objectContaining(revoked),
    );
  }
  const fresh = { ...fact, keyPointer: 'factual:key-00000003' };
  keys.injectKey({ ...fresh, key: original });
  expect(keys.resolveKey(fresh)).toEqual(original);
  expect(keys.resolveKey(other)).toEqual(keep);
}, 30_000);

it('rejects transplanted envelopes and never settles a failed destruction as absent', () => {
  const { keys, file } = fixture();
  const next = { ...first, keyPointer: 'subjective:key-00000002' };
  keys.injectKey({ ...first, key: randomBytes(32) });
  keys.injectKey({ ...next, key: randomBytes(32) });
  const db = new DatabaseSync(file);
  try {
    db.exec('BEGIN IMMEDIATE');
    expect(() => keys.invalidate(first)).toThrowError(expect.objectContaining(unavailable));
    expect(() => keys.invalidateDomain(first)).toThrowError(expect.objectContaining(unavailable));
    db.exec('ROLLBACK');
    expect(keys.resolveKey(first)).toHaveLength(32);
    db.exec(
      'UPDATE envelopes SET wrapped = (SELECT wrapped FROM envelopes WHERE rowid = 2) WHERE rowid = 1',
    );
    expect(() => keys.resolveKey(first)).toThrowError(expect.objectContaining(unavailable));
    expect(keys.resolveKey(next)).toHaveLength(32);
  } finally {
    db.close();
  }
}, 30_000);

it('fails boot before serving a mismatched vault and never replaces an incomplete pair', async () => {
  const { keys, data, root, file, marker, dir } = fixture();
  keys.injectKey({ ...first, key: randomBytes(32) });
  keys.destroyAll();
  for (const target of [dir, root, file, marker]) {
    renameSync(target, target + '.held');
    expect(() => keys.open()).toThrowError(expect.objectContaining(unavailable));
    expect(existsSync(target)).toBe(false);
    renameSync(target + '.held', target);
  }
  linkSync(root, root + '.linked');
  expect(() => keys.open()).toThrowError(expect.objectContaining(unavailable));
  const saved = readFileSync(root);
  renameSync(root, root + '.held');
  writeFileSync(root, saved, { mode: 0o600, flag: 'wx' });
  if (process.platform !== 'win32') {
    chmodSync(root, 0o644);
    expect(() => keys.open()).toThrowError(expect.objectContaining(unavailable));
    chmodSync(root, 0o600);
  }
  keys.open();
  keys.destroyAll();
  const original = readFileSync(marker);
  writeFileSync(marker, randomBytes(32));
  const { logger, records } = createRecordingLogger();
  const config = loadConfig({ SOUL_DATA_DIR: data, ...TEST_POLICY_ENV }, process.cwd());
  const daemon = new SoulDaemon({ config, logger });
  await expect(daemon.start()).rejects.toMatchObject(unavailable);
  expect(daemon.status.lockHeld).toBe(false);
  expect(existsSync(join(data, 'soul.db'))).toBe(false);
  expect(JSON.stringify(records)).not.toContain('root.key');
  writeFileSync(marker, original);
  writeFileSync(root, randomBytes(32));
  expect(() => keys.open()).toThrowError(expect.objectContaining(unavailable));
}, 30_000);
