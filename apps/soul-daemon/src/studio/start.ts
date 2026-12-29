/** Combined local entry point. The standalone daemon never creates a browser session. */

import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

import { loadConfig } from '../config.js';
import { SoulDaemon } from '../daemon.js';
import { createLogger } from '../logger.js';
import { StudioLaunch } from './launch.js';

// Windows Server can still associate .html with IE, which cannot load the SPA.
// Respect a modern user choice without modifying system file associations.
const OPEN_WINDOWS = String.raw`
$ErrorActionPreference = 'Stop'
$choice = (Get-ItemProperty -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.html\UserChoice' -ErrorAction SilentlyContinue).ProgId
if (-not $choice) { $choice = (Get-ItemProperty -LiteralPath 'Registry::HKEY_CLASSES_ROOT\.html' -ErrorAction SilentlyContinue).'(default)' }
if (-not $choice -or $choice -match '^(htmlfile|IE\.)') {
  foreach ($dir in @([Environment]::GetFolderPath('ProgramFilesX86'), $env:ProgramFiles)) {
    foreach ($exe in @('Microsoft\Edge\Application\msedge.exe', 'Google\Chrome\Application\chrome.exe')) {
      $browser = Join-Path $dir $exe
      if (Test-Path -LiteralPath $browser -PathType Leaf) {
        Start-Process -FilePath $browser -ArgumentList $env:SOUL_STUDIO_URI
        exit 0
      }
    }
  }
}
Start-Process -FilePath $env:SOUL_STUDIO_PAGE
`;

function openBrowser(file: string): void {
  // Pass the local filename as data, never interpolate a path into a command.
  const failed = (error: Error | null): void => {
    if (error !== null)
      process.stderr.write('无法打开默认浏览器。请检查 HTML 文件关联，按回车重试。\n');
  };
  if (process.platform === 'win32') {
    const shell = join(
      process.env['SystemRoot'] ?? 'C:\\Windows',
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe',
    );
    execFile(
      shell,
      ['-NoProfile', '-NonInteractive', '-Command', OPEN_WINDOWS],
      {
        windowsHide: true,
        env: {
          ...process.env,
          PSModulePath: undefined,
          SOUL_STUDIO_PAGE: file,
          SOUL_STUDIO_URI: pathToFileURL(file).href,
        },
      },
      failed,
    );
  } else {
    execFile(process.platform === 'darwin' ? 'open' : 'xdg-open', [file], failed);
  }
}

export async function runLocalStudio(
  root: string,
  onReady: (login: StudioLaunch) => void,
  autoOpen: boolean,
): Promise<void> {
  const config = loadConfig({
    SOUL_DATA_DIR: join(root, 'data'),
    SOUL_TASK_MAX_ATTEMPTS: '3',
    SOUL_TASK_RETRY_BACKOFF_MS: '1000',
    SOUL_LOG_LEVEL: 'warn',
    ...process.env,
  });
  const login = new StudioLaunch(config.dataDir);
  const daemon = new SoulDaemon({
    config,
    logger: createLogger({ level: config.logLevel }),
    studioSession: login.session,
  });

  const stop = (): void => {
    login.close();
    void daemon.stop('requested').catch(() => undefined);
  };
  const open = (): void => {
    try {
      const file = login.prepare();
      if (autoOpen) openBrowser(file);
    } catch {
      process.stderr.write('无法创建本机启动页。请检查数据目录权限，按回车重试。\n');
    }
  };

  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  process.on('SIGHUP', stop);
  try {
    await daemon.start();
    onReady(login);
    process.stdout.write('Soul Studio 已就绪。按回车重新打开，输入 q 并回车停止服务。\n');
    const input = createInterface({ input: process.stdin, terminal: false });
    input.on('line', (line) => {
      if (line.trim() === '') open();
      if (line.trim().toLowerCase() === 'q') stop();
    });
    try {
      open();
      await daemon.whenStopped();
    } finally {
      input.close();
    }
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    process.off('SIGHUP', stop);
    login.close();
    await daemon.stop('requested');
  }
}
