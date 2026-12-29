/** Local, single-daemon custody. Open only after acquiring the instance lock. */
import { spawnSync } from 'node:child_process';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  writeFileSync,
  type Stats,
} from 'node:fs';
import { dirname, join, parse } from 'node:path';

import { openEnvelopeStore, type EnvelopeStore } from '@soul-harness/persistence';

import { DaemonError } from './errors.js';

export interface MemoryVault {
  readonly root: Buffer;
  readonly store: EnvelopeStore;
  check(): void;
  close(): void;
}

export function unavailable(): never {
  throw new DaemonError('memory_vault_unavailable', 'local memory vault unavailable');
}

// CurrentUser DPAPI, invoked without a shell. Only binary pipes carry material.
// Never forward diagnostics, spawn errors, or command output to the logger.
function dpapi(operation: 'Protect' | 'Unprotect', input: Buffer): Buffer {
  const system = process.env['SystemRoot'];
  if (!system) unavailable();
  const executable = join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = `
    $ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName System.Security
    $buffer = New-Object IO.MemoryStream
    [Console]::OpenStandardInput().CopyTo($buffer)
    $bytes = [Security.Cryptography.ProtectedData]::${operation}(
      $buffer.ToArray(), $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)
    [Console]::OpenStandardOutput().Write($bytes, 0, $bytes.Length)
  `;
  const result = spawnSync(executable, ['-NoProfile', '-NonInteractive', '-Command', script], {
    input,
    windowsHide: true,
    timeout: 15_000,
    maxBuffer: 8192,
  });
  if (result.status !== 0 || !result.stdout?.length) {
    result.stdout?.fill(0);
    unavailable();
  }
  return result.stdout;
}

const windows = process.platform === 'win32';

function verify(info: Stats, directory: boolean): void {
  if (directory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1) unavailable();
  if (!windows && (info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0)) unavailable();
}

function checkPath(file: string, directory = false): Stats {
  const info = lstatSync(file);
  verify(info, directory);
  return info;
}

function readPrivate(file: string): Buffer {
  const info = checkPath(file);
  const fd = openSync(file, constants.O_RDONLY | (windows ? 0 : constants.O_NOFOLLOW));
  try {
    const current = fstatSync(fd);
    verify(current, false);
    if (current.ino !== info.ino || current.dev !== info.dev || current.size > 8192) unavailable();
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

function syncDirectory(dir: string): void {
  if (windows) return;
  const fd = openSync(dir, constants.O_RDONLY | constants.O_DIRECTORY);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function writeNew(file: string, bytes: Buffer): void {
  const fd = openSync(file, 'wx', 0o600);
  try {
    verify(fstatSync(fd), false);
    writeFileSync(fd, bytes);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  syncDirectory(dirname(file));
}

interface FreshRoot {
  readonly key: Buffer;
  readonly stored: Buffer;
}

// Do not start PowerShell on the first HTTP write. No files are created until
// the first actual injection, even when starting against a pre-D1 database.
export function prepareRoot(): FreshRoot {
  const key = randomBytes(32);
  try {
    return { key, stored: windows ? dpapi('Protect', key) : key };
  } catch {
    key.fill(0);
    unavailable();
  }
}

function readRoot(path: string): Buffer {
  const stored = readPrivate(path);
  return windows ? dpapi('Unprotect', stored) : stored;
}

function checkIdentity(path: string, original: Stats, immutable: boolean): void {
  const current = checkPath(path);
  if (
    current.dev !== original.dev ||
    current.ino !== original.ino ||
    (immutable && (current.size !== original.size || current.mtimeMs !== original.mtimeMs))
  )
    unavailable();
}

/** No vault on a legacy/empty install until the first injection. An incomplete
 * pair must never silently become a new vault, even after a failed first boot. */
export function openMemoryVault(dataDir: string, prepared?: FreshRoot): MemoryVault | undefined {
  let key: Buffer | undefined;
  let db: EnvelopeStore | undefined;
  try {
    const data = realpathSync.native(dataDir);
    if (data === parse(data).root) unavailable();
    const dir = data + '.memory-keys';
    const marker = join(data, '.memory-vault-id');
    const master = join(dir, 'root.key');
    const file = join(dir, 'envelopes.sqlite');
    const fresh = !lstatSync(dir, { throwIfNoEntry: false });
    if (fresh !== !lstatSync(marker, { throwIfNoEntry: false })) unavailable();
    if (!fresh && prepared) unavailable();
    if (fresh) {
      if (!prepared) return undefined;
      mkdirSync(dir, { mode: 0o700 });
      syncDirectory(dirname(dir));
    }
    checkPath(dir, true);
    if (prepared) writeNew(master, prepared.stored);
    const masterInfo = checkPath(master);
    key = prepared ? prepared.key : readRoot(master);
    const root = key;
    if (root.length !== 32) unavailable();
    if (fresh) writeNew(file, Buffer.alloc(0));
    const identity = checkPath(file);
    for (const suffix of ['-journal', '-wal', '-shm']) {
      const sidecar = lstatSync(file + suffix, { throwIfNoEntry: false });
      if (sidecar) verify(sidecar, false);
    }
    db = openEnvelopeStore(file, fresh ? randomBytes(32) : undefined);
    const store = db;
    const canary = createHmac('sha256', root)
      .update('soul.memory.vault.v1')
      .update(store.id)
      .digest();
    if (fresh) writeNew(marker, canary);
    if (!timingSafeEqual(readPrivate(marker), canary)) unavailable();
    const markerInfo = checkPath(marker);
    return {
      root,
      store,
      check() {
        checkPath(dir, true);
        checkIdentity(master, masterInfo, true);
        checkIdentity(marker, markerInfo, true);
        checkIdentity(file, identity, false);
      },
      close() {
        root.fill(0);
        store.close();
      },
    };
  } catch {
    key?.fill(0);
    try {
      db?.close();
    } catch {
      /* No driver diagnostics cross this boundary. */
    }
    unavailable();
  }
}
