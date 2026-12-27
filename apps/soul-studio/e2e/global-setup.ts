import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import { E2E_DAEMON_URL, E2E_STATE_PATH, type E2EState } from './state';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const DAEMON_ENTRY = join(ROOT, 'apps/soul-daemon/dist/main.js');
const TOKEN = `e2e_${'x'.repeat(39)}`;

let child: ChildProcess | null = null;

async function waitReady(): Promise<void> {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    try {
      const response = await fetch(`${E2E_DAEMON_URL}/v1/health/ready`);
      if (response.ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error('E2E daemon did not become ready');
}

async function api<T>(path: string, body: unknown, token = TOKEN): Promise<T> {
  const response = await fetch(`${E2E_DAEMON_URL}${path}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`E2E API ${path} failed with ${response.status}`);
  return (await response.json()) as T;
}

function killChild(): void {
  if (child === null) return;
  const pid = child.pid;
  child = null;
  if (pid === undefined) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    return;
  }
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    // Already gone.
  }
}

export default async function globalSetup(): Promise<void> {
  if (!existsSync(DAEMON_ENTRY)) {
    throw new Error(
      'E2E requires a built daemon; run pnpm --filter @soul-harness/soul-daemon run build',
    );
  }
  try {
    const already = await fetch(`${E2E_DAEMON_URL}/v1/health/ready`);
    if (already.ok) throw new Error('port 18700 is already serving a daemon');
  } catch (error) {
    if (error instanceof Error && error.message.includes('already serving')) throw error;
    // Connection refused is the expected clean start.
  }

  rmSync(E2E_STATE_PATH, { force: true });
  const dataDir = mkdtempSync(join(tmpdir(), 'sh011-studio-e2e-'));
  const tokenFile = join(dataDir, 'api.token');
  writeFileSync(tokenFile, `${TOKEN}\n`, { mode: 0o600 });
  chmodSync(tokenFile, 0o600);

  child = spawn(process.execPath, [DAEMON_ENTRY], {
    cwd: ROOT,
    env: {
      ...process.env,
      SOUL_DATA_DIR: dataDir,
      SOUL_LOG_LEVEL: 'error',
      SOUL_TASK_MAX_ATTEMPTS: '3',
      SOUL_TASK_RETRY_BACKOFF_MS: '1000',
      SOUL_NOTIFICATION_V2_PAGE_SIZE: '1',
      SOUL_NOTIFICATION_V2_MAX_ITEMS_PER_SNAPSHOT: '5',
      SOUL_NOTIFICATION_V2_DISCONNECT_GRACE_MS: '3000',
    },
    stdio: 'ignore',
  });

  try {
    await waitReady();
    const ui = await api<{ persona: { id: string } }>('/v1/personas', {
      displayName: 'E2E UI',
    });
    const protocol = await api<{ persona: { id: string } }>('/v1/personas', {
      displayName: 'E2E Protocol',
    });
    const adapterId = 'e2e';
    const source = 'e2e.chat';
    const issued = await api<{ capability: string }>('/v1/adapters', {
      adapterId,
      sources: [source],
      personaIds: [ui.persona.id, protocol.persona.id],
      actor: 'e2e',
      reason: 'acceptance',
    });

    for (let index = 0; index < 2; index += 1) {
      await api(
        '/v1/stimuli',
        {
          schema: 'soul.stimulus.input.v1',
          personaId: ui.persona.id,
          adapterId,
          source,
          adapterEventRef: `e2e-ui-${index}`,
          requestNonce: randomBytes(16).toString('base64url'),
          payload: { kind: 'text.plain', version: 1, text: `hello ${index}` },
        },
        issued.capability,
      );
    }

    const state: E2EState = {
      token: TOKEN,
      pid: child.pid ?? 0,
      dataDir,
      uiPersonaId: ui.persona.id,
      uiPersonaName: 'E2E UI',
      protocolPersonaId: protocol.persona.id,
      protocolPersonaName: 'E2E Protocol',
      adapterId,
      source,
      capability: issued.capability,
    };
    writeFileSync(E2E_STATE_PATH, `${JSON.stringify(state)}\n`, { mode: 0o600 });
    chmodSync(E2E_STATE_PATH, 0o600);

    // Setup shares the daemon's 20-token bucket with browser requests,
    // including CORS preflights and the WS upgrade. Restore the seed budget
    // independently of how quickly Playwright launches its first browser.
    const setupRequests = 1 + 2 + 1 + 2; // Ready, personas, adapter, stimuli.
    const refillPerSecond = 2;
    await delay((setupRequests * 1_000) / refillPerSecond);
  } catch (error) {
    killChild();
    rmSync(dataDir, { recursive: true, force: true });
    throw error;
  }
}
