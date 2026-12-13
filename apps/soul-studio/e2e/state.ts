import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const E2E_BASE_URL = 'http://127.0.0.1:18701';
export const E2E_WS_URL = 'ws://127.0.0.1:18700/v1/ws';
export const E2E_DAEMON_URL = 'http://127.0.0.1:18700';

export const E2E_STATE_PATH = join(tmpdir(), 'sh011-studio-e2e-state.json');

export interface E2EState {
  readonly token: string;
  readonly pid: number;
  readonly dataDir: string;
  readonly uiPersonaId: string;
  readonly uiPersonaName: string;
  readonly protocolPersonaId: string;
  readonly protocolPersonaName: string;
  readonly adapterId: string;
  readonly source: string;
  readonly capability: string;
}

export function readE2EState(): E2EState {
  return JSON.parse(readFileSync(E2E_STATE_PATH, 'utf8')) as E2EState;
}
