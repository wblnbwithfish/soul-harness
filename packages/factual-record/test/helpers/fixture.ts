/**
 * Shared real-SQLite fixture for factual-record tests.
 *
 * Real temp SQLite file migrated to the latest schema, real injected random
 * 32-byte keys, real memory-graph AEAD. No mocks on authoritative paths.
 */

import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { PersonaId } from '@soul-harness/contracts';
import { createMemoryKeyProvider } from '@soul-harness/memory-graph';
import type { MemoryKeyProvider } from '@soul-harness/memory-graph';
import { createRepositories, migrate, openStore } from '@soul-harness/persistence';
import type { Repositories, Store } from '@soul-harness/persistence';

import {
  createFactualRecordServiceInternal,
  type FactualRecordLogger,
  type FactualRecordService,
  type FactualRecordTestSeams,
} from '../../src/service/factual-record-service.js';
import { createFactualRecordService } from '../../src/index.js';

export const PERSONA_A = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC' as PersonaId;
export const PERSONA_B = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABD' as PersonaId;

export const KEY_A = 'factual:key-00000001';
export const KEY_A2 = 'factual:key-00000003';
export const KEY_B = 'factual:key-00000002';
export const KEY_A_NEW = 'factual:key-00000004';
export const KEY_A_COPY = 'factual:key-00000005';

export const CANARY = 'CANARY-FACTUAL-7f3a9c21-SECRET';
export const CLOCK = 1_731_700_000_000;
export const CALLER = 'cli';

export interface FactualFixture {
  readonly dir: string;
  readonly dbFile: string;
  readonly store: Store;
  readonly repos: Repositories;
  readonly keyProvider: MemoryKeyProvider;
  readonly keys: { readonly keyA: Buffer; readonly keyB: Buffer };
  readonly setNow: (value: number) => void;
  readonly now: () => number;
  readonly createService: (options?: {
    readonly seams?: FactualRecordTestSeams;
    readonly logger?: FactualRecordLogger;
    readonly viaPublicEntry?: boolean;
  }) => FactualRecordService;
  readonly enableMode2: (personaId: PersonaId, at?: number) => void;
  readonly rawBytesContain: (needle: string) => boolean;
  readonly close: () => void;
}

export function makeTempDir(prefix = 'sh-factual-'): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function createFixture(): FactualFixture {
  const dir = makeTempDir();
  const dbFile = join(dir, 'soul.db');
  const store = openStore({ file: dbFile });
  migrate(store);
  const repos = createRepositories(store);
  repos.personas.insert({
    id: PERSONA_A,
    displayName: 'Persona A',
    state: 'RUNNING',
    createdAt: CLOCK,
    updatedAt: CLOCK,
  });
  repos.personas.insert({
    id: PERSONA_B,
    displayName: 'Persona B',
    state: 'RUNNING',
    createdAt: CLOCK,
    updatedAt: CLOCK,
  });

  const keyA = randomBytes(32);
  const keyB = randomBytes(32);
  const keyACopy = randomBytes(32);
  const keyProvider = createMemoryKeyProvider([
    { personaId: PERSONA_A, domain: 'factual', keyPointer: KEY_A, key: keyA },
    // B2 (OD-9=A): a second persona-A pointer so multi-row fixtures can give
    // every row its own pointer while still resolving a real key.
    { personaId: PERSONA_A, domain: 'factual', keyPointer: KEY_A_COPY, key: keyACopy },
    { personaId: PERSONA_B, domain: 'factual', keyPointer: KEY_B, key: keyB },
  ]);

  let currentNow = CLOCK;

  const enableMode2 = (personaId: PersonaId, at = CLOCK): void => {
    const persona = repos.personas.getById(personaId);
    if (persona === null) throw new Error('missing persona');
    if (persona.securityMode === 'complete_record') return;
    const updated = repos.personas.compareAndSetSecurityMode({
      id: personaId,
      expectedMode: persona.securityMode,
      expectedVersion: persona.version,
      nextMode: 'complete_record',
      updatedAt: at,
    });
    if (updated === null) throw new Error('could not enable mode 2');
  };

  const createService: FactualFixture['createService'] = (options) => {
    const baseOptions = {
      store,
      keyProvider,
      now: () => currentNow,
      ...(options?.logger === undefined ? {} : { logger: options.logger }),
    };
    if (options?.viaPublicEntry === true) {
      return createFactualRecordService(baseOptions);
    }
    return createFactualRecordServiceInternal(baseOptions, options?.seams ?? {});
  };

  return {
    dir,
    dbFile,
    store,
    repos,
    keyProvider,
    keys: { keyA, keyB },
    setNow: (value: number) => {
      currentNow = value;
    },
    now: () => currentNow,
    createService,
    enableMode2,
    rawBytesContain: (needle: string) => {
      const target = Buffer.from(needle, 'utf8');
      for (const file of [dbFile, `${dbFile}-wal`, `${dbFile}-shm`]) {
        if (!existsSync(file)) continue;
        const bytes = readFileSync(file);
        if (bytes.includes(target)) return true;
      }
      return false;
    },
    close: () => {
      keyProvider.destroyAll();
      store.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    },
  };
}
