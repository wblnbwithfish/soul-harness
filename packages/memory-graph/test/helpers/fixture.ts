/**
 * Shared real-SQLite test fixture for memory-graph.
 *
 * Every test uses a real temp SQLite file migrated to 0009 and real injected
 * random 32-byte content keys. No real key files, no environment reads.
 */

import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type {
  ContentEpoch,
  EmotionJson,
  MemoryEdgeId,
  MemoryFragmentId,
  MemoryNodeId,
  PersonaId,
  StateVersion,
} from '@soul-harness/contracts';
import { createRepositories, migrate, openStore } from '@soul-harness/persistence';
import type { Repositories, Store } from '@soul-harness/persistence';

import { createMemoryGraphService, createMemoryKeyProvider } from '../../src/index.js';
import type {
  CreateMemoryNodeInput,
  KeySeed,
  MemoryGraphService,
  MemoryKeyProvider,
} from '../../src/index.js';

export const PERSONA_A = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC' as PersonaId;
export const PERSONA_B = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABD' as PersonaId;

export const KEY_1 = 'subjective:key-00000001';
export const KEY_2 = 'subjective:key-00000002';
export const KEY_3 = 'subjective:key-00000003';
export const KEY_4 = 'subjective:key-00000004';
export const KEY_5 = 'subjective:key-00000005';
export const KEY_6 = 'subjective:key-00000006';
export const KEY_B1 = 'subjective:key-00000011';
export const FACTUAL_KEY = 'factual:key-00000001';

export const NODE_1 = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AB1' as MemoryNodeId;
export const NODE_2 = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AB2' as MemoryNodeId;
export const NODE_3 = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AB3' as MemoryNodeId;
export const NODE_4 = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AB4' as MemoryNodeId;
export const NODE_5 = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AB5' as MemoryNodeId;
export const NODE_6 = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AB6' as MemoryNodeId;
export const NODE_IDS: readonly MemoryNodeId[] = [NODE_1, NODE_2, NODE_3, NODE_4, NODE_5, NODE_6];

export const FRAG_1 = 'frg_01JQ8Z3K5M7P9R2T4V6X8Z0AB1' as MemoryFragmentId;
export const FRAG_2 = 'frg_01JQ8Z3K5M7P9R2T4V6X8Z0AB2' as MemoryFragmentId;
export const FRAG_3 = 'frg_01JQ8Z3K5M7P9R2T4V6X8Z0AB3' as MemoryFragmentId;
export const FRAG_4 = 'frg_01JQ8Z3K5M7P9R2T4V6X8Z0AB4' as MemoryFragmentId;
export const FRAG_5 = 'frg_01JQ8Z3K5M7P9R2T4V6X8Z0AB5' as MemoryFragmentId;
export const FRAG_6 = 'frg_01JQ8Z3K5M7P9R2T4V6X8Z0AB6' as MemoryFragmentId;
export const FRAG_IDS: readonly MemoryFragmentId[] = [
  FRAG_1,
  FRAG_2,
  FRAG_3,
  FRAG_4,
  FRAG_5,
  FRAG_6,
];

export const EDGE_1 = 'edg_01JQ8Z3K5M7P9R2T4V6X8Z0AB1' as MemoryEdgeId;
export const EDGE_2 = 'edg_01JQ8Z3K5M7P9R2T4V6X8Z0AB2' as MemoryEdgeId;
export const EDGE_3 = 'edg_01JQ8Z3K5M7P9R2T4V6X8Z0AB3' as MemoryEdgeId;
export const EDGE_IDS: readonly MemoryEdgeId[] = [EDGE_1, EDGE_2, EDGE_3];

export const CLOCK = 1_731_700_000_000;

export const EMOTION: EmotionJson = {
  schema: 'soul.memory.emotion.v1',
  vector: [0.25, -0.5, 1],
  labels: ['positive', 'mixed'],
};

export interface Fixture {
  readonly dir: string;
  readonly store: Store;
  readonly repos: Repositories;
  readonly service: MemoryGraphService;
  readonly keyProvider: MemoryKeyProvider;
  readonly keys: {
    readonly keyCommon: Uint8Array;
    readonly keyA2: Uint8Array;
    readonly keyA3: Uint8Array;
    readonly keyA4: Uint8Array;
    readonly keyA5: Uint8Array;
    readonly keyA6: Uint8Array;
    readonly keyB1: Uint8Array;
  };
  readonly setNow: (value: number) => void;
  readonly close: () => void;
}

export function makeTempDir(prefix = 'sh-memgraph-'): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function removeTempDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}

export function createFixture(): Fixture {
  const dir = makeTempDir();
  const store = openStore({ file: join(dir, 'soul.db') });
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

  const keyCommon = randomBytes(32);
  const keyA2 = randomBytes(32);
  const keyA3 = randomBytes(32);
  const keyA4 = randomBytes(32);
  const keyA5 = randomBytes(32);
  const keyA6 = randomBytes(32);
  const keyB1 = randomBytes(32);

  const seeds: KeySeed[] = [
    { personaId: PERSONA_A, domain: 'subjective', keyPointer: KEY_1, key: keyCommon },
    { personaId: PERSONA_A, domain: 'subjective', keyPointer: KEY_2, key: keyA2 },
    { personaId: PERSONA_A, domain: 'subjective', keyPointer: KEY_3, key: keyA3 },
    { personaId: PERSONA_A, domain: 'subjective', keyPointer: KEY_4, key: keyA4 },
    { personaId: PERSONA_A, domain: 'subjective', keyPointer: KEY_5, key: keyA5 },
    { personaId: PERSONA_A, domain: 'subjective', keyPointer: KEY_6, key: keyA6 },
    { personaId: PERSONA_B, domain: 'subjective', keyPointer: KEY_1, key: keyCommon },
    { personaId: PERSONA_B, domain: 'subjective', keyPointer: KEY_B1, key: keyB1 },
    { personaId: PERSONA_A, domain: 'factual', keyPointer: FACTUAL_KEY, key: randomBytes(32) },
  ];
  const keyProvider = createMemoryKeyProvider(seeds);
  let currentNow = CLOCK;
  const service = createMemoryGraphService({
    store,
    keyProvider,
    now: () => currentNow,
  });

  return {
    dir,
    store,
    repos,
    service,
    keyProvider,
    keys: { keyCommon, keyA2, keyA3, keyA4, keyA5, keyA6, keyB1 },
    setNow: (value: number) => {
      currentNow = value;
    },
    close: () => {
      keyProvider.destroyAll();
      store.close();
      removeTempDir(dir);
    },
  };
}

export function baseNodeInput(
  overrides: Partial<CreateMemoryNodeInput> = {},
): CreateMemoryNodeInput {
  return {
    id: NODE_1,
    personaId: PERSONA_A,
    kind: 'Experience',
    vividness: 0.5,
    accessibility: 0.4,
    stability: 0.6,
    salience: 0.7,
    subjectiveConfidence: 0.8,
    ...overrides,
  };
}

export function defaultContentEpoch(): ContentEpoch {
  return 1 as ContentEpoch;
}

export function defaultStateVersion(): StateVersion {
  return 0 as StateVersion;
}
