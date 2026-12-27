import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type {
  ContentEpoch,
  MemoryFragmentId,
  MemoryNodeId,
  PersonaId,
  StateVersion,
} from '@soul-harness/contracts';
import {
  createMemoryGraphService,
  createMemoryKeyProvider,
  type MemoryGraphService,
  type MemoryKeyProvider,
} from '@soul-harness/memory-graph';
import {
  createMemoryForgetAftercareRepository,
  createMemoryKeyLedgerRepository,
  createRepositories,
  migrate,
  openStore,
  type MemoryForgetAftercareRepository,
  type MemoryKeyLedgerRepository,
  type Repositories,
  type Store,
} from '@soul-harness/persistence';

import {
  createMemoryDynamics,
  type DerivedIndexInvalidator,
  type MaintenanceLogFields,
  type MemoryDynamicsService,
  type MemoryMaintenanceLogger,
} from '../src/index.js';

export const PERSONA_A = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC' as PersonaId;
export const PERSONA_B = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABD' as PersonaId;
export const NODE_A1 = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AB1' as MemoryNodeId;
export const NODE_A2 = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AB2' as MemoryNodeId;
export const FRAG_A1 = 'frg_01JQ8Z3K5M7P9R2T4V6X8Z0AB1' as MemoryFragmentId;
export const KEY_A1 = 'subjective:key-00000001';
export const KEY_A2 = 'subjective:key-00000002';
export const KEY_A3 = 'subjective:key-00000003';
export const KEY_B1 = 'subjective:key-00000001';
export const FACTUAL_A = 'factual:key-00000001';
export const CLOCK = 1_731_700_000_000;
export const CANARY = 'R1C-CANARY-7f3a2b91';

export interface CapturedLog {
  readonly level: string;
  readonly event: string;
  readonly fields: MaintenanceLogFields;
}

export interface R1CFixture {
  readonly dir: string;
  readonly file: string;
  readonly store: Store;
  readonly repos: Repositories;
  readonly graph: MemoryGraphService;
  readonly keyProvider: MemoryKeyProvider;
  readonly ledger: MemoryKeyLedgerRepository;
  readonly aftercare: MemoryForgetAftercareRepository;
  readonly clock: { value: number };
  readonly logs: CapturedLog[];
  readonly logger: MemoryMaintenanceLogger;
  /** Runs a statement on a short-lived connection (fault-injection SQL). */
  readonly rawExec: (sql: string) => void;
  readonly rawRun: (sql: string, ...params: (string | number | null)[]) => number;
  readonly dynamics: (options?: {
    readonly derivedIndexes?: readonly DerivedIndexInvalidator[];
    readonly keyProvider?: Pick<MemoryKeyProvider, 'invalidate'>;
    readonly now?: () => number;
    readonly workerId?: string;
    readonly logger?: MemoryMaintenanceLogger;
  }) => MemoryDynamicsService;
  readonly close: () => void;
}

export function makeR1CFixture(options: { readonly busyTimeoutMs?: number } = {}): R1CFixture {
  const dir = mkdtempSync(join(tmpdir(), 'sh-r1c-'));
  const file = join(dir, 'soul.db');
  const store = openStore({
    file,
    ...(options.busyTimeoutMs === undefined ? {} : { busyTimeoutMs: options.busyTimeoutMs }),
  });
  migrate(store);
  const clock = { value: CLOCK };
  const repos = createRepositories(store, {}, { now: () => clock.value });
  for (const id of [PERSONA_A, PERSONA_B]) {
    repos.personas.insert({
      id,
      displayName: id,
      state: 'RUNNING',
      createdAt: CLOCK,
      updatedAt: CLOCK,
    });
  }
  const keyProvider = createMemoryKeyProvider([
    { personaId: PERSONA_A, domain: 'subjective', keyPointer: KEY_A1, key: randomBytes(32) },
    { personaId: PERSONA_A, domain: 'subjective', keyPointer: KEY_A2, key: randomBytes(32) },
    { personaId: PERSONA_A, domain: 'subjective', keyPointer: KEY_A3, key: randomBytes(32) },
    { personaId: PERSONA_B, domain: 'subjective', keyPointer: KEY_B1, key: randomBytes(32) },
    { personaId: PERSONA_A, domain: 'factual', keyPointer: FACTUAL_A, key: randomBytes(32) },
  ]);
  const graph = createMemoryGraphService({
    store,
    keyProvider,
    now: () => clock.value,
  });
  const ledger = createMemoryKeyLedgerRepository(store, { now: () => clock.value });
  const aftercare = createMemoryForgetAftercareRepository(store, { now: () => clock.value });
  const logs: CapturedLog[] = [];
  const logger: MemoryMaintenanceLogger = {
    info: (event, fields = {}) => logs.push({ level: 'info', event, fields }),
    warn: (event, fields = {}) => logs.push({ level: 'warn', event, fields }),
    error: (event, fields = {}) => logs.push({ level: 'error', event, fields }),
  };

  const fixture: R1CFixture = {
    dir,
    file,
    store,
    repos,
    graph,
    keyProvider,
    ledger,
    aftercare,
    clock,
    logs,
    logger,
    rawExec: (sql) => {
      const db = new DatabaseSync(file);
      try {
        db.exec('PRAGMA busy_timeout = 5000');
        db.exec(sql);
      } finally {
        db.close();
      }
    },
    rawRun: (sql, ...params) => {
      const db = new DatabaseSync(file);
      try {
        db.exec('PRAGMA busy_timeout = 5000');
        return Number(db.prepare(sql).run(...params).changes);
      } finally {
        db.close();
      }
    },
    dynamics: (options = {}) =>
      createMemoryDynamics({
        store,
        keyProvider: options.keyProvider ?? keyProvider,
        now: options.now ?? (() => clock.value),
        ...(options.derivedIndexes === undefined ? {} : { derivedIndexes: options.derivedIndexes }),
        ...(options.workerId === undefined ? {} : { workerId: options.workerId }),
        logger: options.logger ?? logger,
      }),
    close: () => {
      try {
        keyProvider.destroyAll();
      } catch {
        // already destroyed
      }
      try {
        store.close();
      } catch {
        // already closed
      }
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    },
  };
  return fixture;
}

export function seedPersonaA(fx: R1CFixture): void {
  fx.graph.createNode({
    id: NODE_A1,
    personaId: PERSONA_A,
    kind: 'Experience',
    vividness: 0.5,
    accessibility: 0.4,
    stability: 0.6,
    salience: 0.7,
    subjectiveConfidence: 0.8,
    payload: { text: `${CANARY}_node1`, keyPointer: KEY_A1 },
  });
  fx.graph.createNode({
    id: NODE_A2,
    personaId: PERSONA_A,
    kind: 'Experience',
    vividness: 0.5,
    accessibility: 0.4,
    stability: 0.6,
    salience: 0.7,
    subjectiveConfidence: 0.8,
    payload: { text: `${CANARY}_node2`, keyPointer: KEY_A2 },
  });
  fx.graph.createFragment({
    id: FRAG_A1,
    personaId: PERSONA_A,
    nodeId: NODE_A1,
    ordinal: 0,
    content: { text: `${CANARY}_fragment`, keyPointer: KEY_A3 },
  });
}

export function seedPersonaB(fx: R1CFixture): void {
  fx.graph.createNode({
    id: 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AB9' as MemoryNodeId,
    personaId: PERSONA_B,
    kind: 'Experience',
    vividness: 0.5,
    accessibility: 0.4,
    stability: 0.6,
    salience: 0.7,
    subjectiveConfidence: 0.8,
    payload: { text: 'persona-b-kept', keyPointer: KEY_B1 },
  });
}

export function insertUnkeyedNode(fx: R1CFixture, id: MemoryNodeId): void {
  fx.repos.memoryNodes.insert({
    id,
    personaId: PERSONA_A,
    sourceEventId: null,
    kind: 'EventMemory',
    payloadEnc: new Uint8Array([1, 2, 3]),
    keyId: null,
    vividness: 0.5,
    accessibility: 0.4,
    stability: 0.6,
    salience: 0.7,
    subjectiveConfidence: 0.8,
    sourceImpression: null,
    sourceGroup: null,
    causalRootId: null,
    emotionJson: null,
    subjectiveTime: null,
    contentEpoch: 1 as ContentEpoch,
    stateVersion: 0 as StateVersion,
    lifecycle: 'ACTIVE',
    createdAt: CLOCK,
    updatedAt: CLOCK,
  } as never);
}
