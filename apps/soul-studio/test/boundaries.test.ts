import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const APP = resolve(fileURLToPath(new URL('..', import.meta.url)));

function sourceFiles(): string[] {
  const result: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/\.(ts|tsx)$/u.test(entry.name)) result.push(path);
    }
  };
  walk(join(APP, 'src'));
  return result;
}

describe('Studio E1 boundaries', () => {
  it('has no production dependency on Daemon, Runtime, Persistence or adapter-sdk', () => {
    const pkg = JSON.parse(readFileSync(join(APP, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
    };
    const workspaceDeps = Object.keys(pkg.dependencies ?? {}).filter((name) =>
      name.startsWith('@soul-harness/'),
    );
    expect(workspaceDeps).toStrictEqual(['@soul-harness/contracts']);
    const source = sourceFiles()
      .map((file) => readFileSync(file, 'utf8'))
      .join('\n');
    expect(source).not.toMatch(/node:sqlite|@soul-harness\/(persistence|runtime|adapter-sdk)/u);
    expect(source).not.toMatch(/archive_records|archive_decisions|archive_conflict_records/u);
  });

  it('does not open WebSocket, innerHTML, cookies or localStorage in E1', () => {
    const source = sourceFiles()
      .map((file) => readFileSync(file, 'utf8'))
      .join('\n');
    expect(source).not.toMatch(/new\s+WebSocket/u);
    expect(source).not.toMatch(/dangerouslySetInnerHTML/u);
    expect(source).not.toMatch(/document\.cookie/u);
    expect(source).not.toMatch(/localStorage\s*\./u);
    expect(source).not.toMatch(/[?&]token=/u);
  });
});
