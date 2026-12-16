#!/usr/bin/env node
/**
 * SH-012 E1 evidence pack (test-only; not part of the daemon build).
 *
 * Captures: exact git SHA, porcelain status, environment, commands with full
 * (redacted) stdout/stderr, and an M8 `git bundle --all` snapshot with SHA256.
 *
 * Usage:
 *   node apps/soul-daemon/test/evidence/evidence-pack.mjs --out <dir> \
 *     --baseline <sha> --with-e2e
 *
 * The output directory should be outside the repository so the evidence pack
 * itself does not appear in `git status --porcelain`.
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { arch, platform, release } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '../../../..');

function usage() {
  process.stdout.write(
    [
      'Usage: node apps/soul-daemon/test/evidence/evidence-pack.mjs --out <dir> [options]',
      '',
      'Options:',
      '  --out <dir>            required; evidence output directory (prefer outside repo)',
      '  --batch <label>        evidence batch label (default: SH-012 E1)',
      '  --baseline <sha>       expected HEAD; mismatch is recorded and exits 2',
      '  --command <shell>      add a command (repeatable); overrides default commands',
      '  --with-e2e             add the Studio real-Daemon E2E command',
      '  --secret-file <path>   add a token file; its content is redacted from output',
      '  --secret-env <NAME>    add an env var name (repeatable) to redact',
      '  --no-bundle            skip the M8 git bundle snapshot',
      '  --help',
      '',
      'Default commands: pnpm run check',
      '  with --with-e2e:  pnpm --filter @soul-harness/soul-studio run test:e2e',
      '',
    ].join('\n'),
  );
}

function parseArgs(argv) {
  const options = {
    out: null,
    batch: 'SH-012 E1',
    baseline: null,
    commands: [],
    withE2e: false,
    secretFiles: [],
    secretEnv: [],
    noBundle: false,
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = () => {
      index += 1;
      if (index >= argv.length) throw new Error(`${arg} needs a value`);
      return argv[index];
    };
    if (arg === '--out') options.out = next();
    else if (arg === '--batch') options.batch = next();
    else if (arg === '--baseline') options.baseline = next();
    else if (arg === '--command') options.commands.push(next());
    else if (arg === '--with-e2e') options.withE2e = true;
    else if (arg === '--secret-file') options.secretFiles.push(next());
    else if (arg === '--secret-env') options.secretEnv.push(next());
    else if (arg === '--no-bundle') options.noBundle = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  return options;
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 128 * 1024 * 1024,
    ...options,
  });
  return {
    status: result.status,
    signal: result.signal,
    error: result.error === undefined ? null : String(result.error),
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

function runShell(command) {
  const shell =
    process.platform === 'win32'
      ? [process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', command]]
      : ['/bin/sh', ['-c', command]];
  return run(shell[0], shell[1]);
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function fileSha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function readSecretFiles(paths) {
  const values = [];
  for (const path of paths) {
    if (!existsSync(path)) throw new Error(`secret file does not exist: ${path}`);
    const value = readFileSync(path, 'utf8').trim();
    if (value.length > 0) values.push(value);
  }
  return values;
}

function collectSecrets(options) {
  const values = new Set();
  for (const [name, value] of Object.entries(process.env)) {
    if (
      typeof value === 'string' &&
      value.length >= 8 &&
      /(TOKEN|SECRET|PASSWORD|CAPABILITY)/i.test(name)
    ) {
      values.add(value);
    }
  }
  for (const name of options.secretEnv) {
    const value = process.env[name];
    if (typeof value === 'string' && value.length >= 8) values.add(value);
  }
  for (const value of readSecretFiles(options.secretFiles)) values.add(value);
  return [...values];
}

function makeRedactor(secrets) {
  let replacements = 0;
  const replaceExact = (text) => {
    let output = text;
    for (const secret of secrets) {
      if (secret.length < 8) continue;
      const parts = output.split(secret);
      if (parts.length > 1) {
        replacements += parts.length - 1;
        output = parts.join('[REDACTED]');
      }
    }
    return output;
  };
  const redact = (text) => {
    let output = replaceExact(text);
    const patterns = [
      [/(Authorization:\s*Bearer\s+)[^\s"']+/gi, '$1[REDACTED]'],
      [/(["']?authorization["']?\s*[:=]\s*["']?Bearer\s+)[^"'\s,}]+/gi, '$1[REDACTED]'],
      [
        /((?:access_token|token|capability|password)["']?\s*[:=]\s*["']?)([^"'\s,&}]+)/gi,
        (match, prefix, value) => {
          if (value.length < 8 || value === '[REDACTED]') return match;
          replacements += 1;
          return `${prefix}[REDACTED]`;
        },
      ],
      [
        /[?&](?:access_token|private_token|token)=[^&\s]+/gi,
        (match) => {
          replacements += 1;
          return match.replace(/=.*$/, '=[REDACTED]');
        },
      ],
      [
        /\b(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|e1_x{20,}|e2e_x{20,})\b/g,
        () => {
          replacements += 1;
          return '[REDACTED]';
        },
      ],
    ];
    for (const [pattern, replacement] of patterns) {
      output = output.replace(pattern, replacement);
    }
    return output;
  };
  return { redact, replacements: () => replacements };
}

function git(args) {
  return run('git', ['-C', REPO_ROOT, ...args]);
}

function writeText(path, text) {
  writeFileSync(path, text, 'utf8');
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    usage();
    return 0;
  }
  if (options.out === null) throw new Error('--out <dir> is required');

  const outDir = resolve(options.out);
  mkdirSync(outDir, { recursive: true });
  const redactor = makeRedactor(collectSecrets(options));
  const startedAt = new Date().toISOString();
  const headResult = git(['rev-parse', 'HEAD']);
  const head = headResult.stdout.trim();
  if (headResult.status !== 0 || head.length === 0) {
    throw new Error(`git rev-parse HEAD failed: ${headResult.stderr}`);
  }
  const statusResult = git(['status', '--porcelain']);
  const branchResult = git(['branch', '--show-current']);

  const commands =
    options.commands.length > 0
      ? options.commands
      : [
          'pnpm run check',
          ...(options.withE2e ? ['pnpm --filter @soul-harness/soul-studio run test:e2e'] : []),
        ];

  const commandRecords = [];
  for (let index = 0; index < commands.length; index += 1) {
    const command = commands[index];
    const name = `${String(index + 1).padStart(2, '0')}`;
    const stdoutPath = join(outDir, `${name}.stdout.txt`);
    const stderrPath = join(outDir, `${name}.stderr.txt`);
    process.stdout.write(`[evidence] ${command}\n`);
    const commandStartedAt = new Date().toISOString();
    const result = runShell(command);
    const stdout = redactor.redact(result.stdout);
    const stderr = redactor.redact(result.stderr);
    writeText(stdoutPath, stdout);
    writeText(stderrPath, stderr);
    const record = {
      index: index + 1,
      command: redactor.redact(command),
      startedAt: commandStartedAt,
      exitCode: result.status,
      signal: result.signal,
      error: result.error,
      stdout: { file: `${name}.stdout.txt`, sha256: sha256(stdout) },
      stderr: { file: `${name}.stderr.txt`, sha256: sha256(stderr) },
    };
    commandRecords.push(record);
    process.stdout.write(`[evidence] exit=${result.status}\n`);
    if (result.status !== 0) break;
  }

  let snapshot = null;
  if (!options.noBundle) {
    const bundlePath = join(outDir, 'snapshot.bundle');
    const bundle = git(['bundle', 'create', bundlePath, '--all']);
    writeText(
      join(outDir, 'snapshot.bundle.create.txt'),
      redactor.redact(bundle.stdout + bundle.stderr),
    );
    if (bundle.status !== 0) {
      throw new Error(`git bundle create failed: ${bundle.stderr || bundle.stdout}`);
    }
    const verify = git(['bundle', 'verify', bundlePath]);
    const verifyText = redactor.redact(verify.stdout + verify.stderr);
    writeText(join(outDir, 'snapshot.bundle.verify.txt'), verifyText);
    snapshot = {
      file: 'snapshot.bundle',
      bytes: readFileSync(bundlePath).length,
      sha256: fileSha256(bundlePath),
      verifyExitCode: verify.status,
      verifyOutput: 'snapshot.bundle.verify.txt',
    };
  }

  const statusAfter = git(['status', '--porcelain']);
  const finishedAt = new Date().toISOString();
  const baselineMatch = options.baseline === null ? null : options.baseline === head;
  const manifest = {
    schema: 'sh012-evidence-pack/v1',
    batch: options.batch,
    startedAt,
    finishedAt,
    repository: {
      head,
      branch: branchResult.stdout.trim(),
      baseline: options.baseline,
      baselineMatch,
      statusPorcelainBefore: redactor.redact(statusResult.stdout),
      statusPorcelainAfter: redactor.redact(statusAfter.stdout),
    },
    environment: {
      platform: platform(),
      release: release(),
      arch: arch(),
      node: process.version,
      pnpm: runShell('pnpm --version').stdout.trim(),
    },
    commands: commandRecords,
    snapshot,
    redaction: {
      secretValueCount: collectSecrets(options).length,
      replacementCount: redactor.replacements(),
    },
    limits: {
      evidenceIsSelfReport: true,
      independentRerunRequired: true,
      tokenValuesNeverWritten: true,
    },
  };
  writeText(join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  process.stdout.write(`[evidence] manifest: ${join(outDir, 'manifest.json')}\n`);
  if (baselineMatch === false) {
    process.stderr.write(
      `[evidence] baseline mismatch: expected ${options.baseline}, got ${head}\n`,
    );
    return 2;
  }
  if (commandRecords.some((record) => record.exitCode !== 0)) return 1;
  if (snapshot !== null && snapshot.verifyExitCode !== 0) return 1;
  return 0;
}

try {
  process.exitCode = main();
} catch (error) {
  process.stderr.write(`[evidence] ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
