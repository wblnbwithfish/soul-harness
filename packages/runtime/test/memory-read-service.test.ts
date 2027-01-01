import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Ajv } from 'ajv';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  EPHEMERAL_KEYWORD,
  memoryReadResponseSchema,
  type MemoryEdgeId,
  type MemoryFragmentId,
  type MemoryNodeId,
  type PersonaId,
} from '@soul-harness/contracts';
import {
  createMemoryGraphService,
  createMemoryKeyProvider,
  type KeyProvider,
  type MemoryGraphService,
} from '@soul-harness/memory-graph';
import {
  createRepositories,
  forgetPersonaRecordsInTx,
  migrate,
  openStore,
  withRead,
  withWrite,
  type Store,
} from '@soul-harness/persistence';

import {
  beginObservedConsolidation,
  openMemoryAssociation,
  createAssociationReadService,
  createMemoryReadService,
  isMemoryReadError,
  type MemoryReadService,
} from '../src/index.js';

const BODY = '01JQ8Z3K5M7P9R2T4V6X8Z';
const PERSONA = `psn_${BODY}P001` as PersonaId;
const OTHER_PERSONA = `psn_${BODY}P002` as PersonaId;
const NODE_1 = `mem_${BODY}A001` as MemoryNodeId;
const NODE_2 = `mem_${BODY}A002` as MemoryNodeId;
const NODE_3 = `mem_${BODY}A003` as MemoryNodeId;
const NODE_B = `mem_${BODY}B001` as MemoryNodeId;
const FRAG_1 = `frg_${BODY}F001` as MemoryFragmentId;
const FRAG_2 = `frg_${BODY}F002` as MemoryFragmentId;
const FRAG_3 = `frg_${BODY}F003` as MemoryFragmentId;
const EDGE_1 = `edg_${BODY}E001` as MemoryEdgeId;
const EDGE_2 = `edg_${BODY}E002` as MemoryEdgeId;
const KEY_1 = 'subjective:key-00000001';
const KEY_2 = 'subjective:key-00000002';
const KEY_3 = 'subjective:key-00000003';
const CANARY_1 = 'CANARYREADSERVICEONE';
const CANARY_2 = 'CANARYREADSERVICETWO';
const CANARY_3 = 'CANARYREADSERVICETHREE';

const ajv = new Ajv({ allErrors: false, strict: true });
ajv.addKeyword(EPHEMERAL_KEYWORD as unknown as Parameters<Ajv['addKeyword']>[0]);
const validateResponse = ajv.compile(
  memoryReadResponseSchema as unknown as Record<string, unknown>,
);

interface LogEntry {
  readonly level: string;
  readonly event: string;
  readonly fields: Readonly<Record<string, string | number | boolean | null>>;
}

interface Fixture {
  readonly dir: string;
  readonly store: Store;
  readonly service: MemoryGraphService;
  readonly keyProvider: KeyProvider;
  readonly readService: MemoryReadService;
  readonly logs: LogEntry[];
  readonly close: () => void;
}

function createFixture(options: { maxResponseBytes?: number } = {}): Fixture {
  const dir = mkdtempSync(join(tmpdir(), 'sh-memread-'));
  const store = openStore({ file: join(dir, 'soul.db') });
  migrate(store);
  const repos = createRepositories(store);
  const now = 1_800_000_000_000;
  repos.personas.insert({
    id: PERSONA,
    displayName: 'Persona A',
    state: 'RUNNING',
    createdAt: now,
    updatedAt: now,
  });
  repos.personas.insert({
    id: OTHER_PERSONA,
    displayName: 'Persona B',
    state: 'RUNNING',
    createdAt: now,
    updatedAt: now,
  });
  const keyProvider = createMemoryKeyProvider([
    { personaId: PERSONA, domain: 'subjective', keyPointer: KEY_1, key: randomBytes(32) },
    { personaId: PERSONA, domain: 'subjective', keyPointer: KEY_2, key: randomBytes(32) },
    { personaId: PERSONA, domain: 'subjective', keyPointer: KEY_3, key: randomBytes(32) },
    { personaId: OTHER_PERSONA, domain: 'subjective', keyPointer: KEY_1, key: randomBytes(32) },
  ]);
  const service = createMemoryGraphService({ store, keyProvider, now: () => now });
  const baseNode = {
    personaId: PERSONA,
    kind: 'Experience' as const,
    vividness: 0.5,
    accessibility: 0.4,
    stability: 0.6,
    salience: 0.7,
    subjectiveConfidence: 0.8,
  };
  service.createNode({ id: NODE_1, ...baseNode });
  service.createNode({ id: NODE_2, ...baseNode });
  service.createNode({ id: NODE_3, ...baseNode });
  service.createNode({ id: NODE_B, ...baseNode, personaId: OTHER_PERSONA });
  service.createFragment({
    id: FRAG_1,
    personaId: PERSONA,
    nodeId: NODE_1,
    ordinal: 0,
    content: { text: `alpha ${CANARY_1}`, keyPointer: KEY_1 },
  });
  service.createFragment({
    id: FRAG_2,
    personaId: PERSONA,
    nodeId: NODE_2,
    ordinal: 0,
    content: { text: `beta ${CANARY_2}`, keyPointer: KEY_2 },
  });
  service.createFragment({
    id: FRAG_3,
    personaId: PERSONA,
    nodeId: NODE_3,
    ordinal: 0,
    content: { text: `gamma ${CANARY_3}`, keyPointer: KEY_3 },
  });
  service.createEdge({
    id: EDGE_1,
    personaId: PERSONA,
    srcId: NODE_1,
    dstId: NODE_2,
    relation: 'Episodic',
    weight: 1,
    gain: 1,
    decay: 0,
    confidence: 1,
    directional: true,
  });
  service.createEdge({
    id: EDGE_2,
    personaId: PERSONA,
    srcId: NODE_2,
    dstId: NODE_3,
    relation: 'Episodic',
    weight: 1,
    gain: 1,
    decay: 0,
    confidence: 1,
    directional: true,
  });
  const logs: LogEntry[] = [];
  const logger = {
    debug: (event: string, fields: LogEntry['fields']) =>
      logs.push({ level: 'debug', event, fields }),
    info: (event: string, fields: LogEntry['fields']) =>
      logs.push({ level: 'info', event, fields }),
    warn: (event: string, fields: LogEntry['fields']) =>
      logs.push({ level: 'warn', event, fields }),
    error: (event: string, fields: LogEntry['fields']) =>
      logs.push({ level: 'error', event, fields }),
  };
  const readService = createMemoryReadService({
    store,
    memoryGraph: service,
    logger,
    now: () => now,
    ...(options.maxResponseBytes === undefined
      ? {}
      : { maxResponseBytes: options.maxResponseBytes }),
  });
  return {
    dir,
    store,
    service,
    keyProvider,
    readService,
    logs,
    close: () => {
      readService.dispose();
      keyProvider.destroyAll();
      store.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    },
  };
}

let fx: Fixture;

beforeEach(() => {
  fx = createFixture();
});

afterEach(() => {
  fx.close();
});

function errorCode(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    expect(isMemoryReadError(error)).toBe(true);
    return (error as { code: string }).code;
  }
  throw new Error('expected error');
}

describe('SH-013 E6 runtime read service', () => {
  it('returns a schema-valid active subgraph with decrypted fragments only for active nodes', () => {
    const response = fx.readService.read({
      body: { personaId: PERSONA, seedNodeIds: [NODE_1] },
      boundPersonaId: PERSONA,
    });
    expect(validateResponse(response)).toBe(true);
    expect(response.baseVersion).toBe(0);
    expect(response.truncated).toBe(false);
    expect(response.fragmentBudget).toEqual({
      maxFragments: 256,
      maxBytes: 256 * 1024,
      returnedFragments: 3,
      returnedBytes:
        Buffer.byteLength(`alpha ${CANARY_1}`, 'utf8') +
        Buffer.byteLength(`beta ${CANARY_2}`, 'utf8') +
        Buffer.byteLength(`gamma ${CANARY_3}`, 'utf8'),
      truncated: false,
    });
    expect(response.activeSet.personaId).toBe(PERSONA);
    expect(response.activeSet.baseEpoch).toBe(1);
    expect(response.activeSet.nodes.map((node) => node.nodeId)).toEqual([NODE_1, NODE_2, NODE_3]);
    expect(response.activeSet.nodes.map((node) => node.activation)).toEqual([1, 0.5, 0.25]);
    expect(response.activeSet.edges.map((edge) => edge.edgeId)).toEqual([EDGE_1, EDGE_2]);
    expect(response.activeSet.fragments.map((fragment) => fragment.fragmentId)).toEqual([
      FRAG_1,
      FRAG_2,
      FRAG_3,
    ]);
    expect(response.activeSet.fragments.map((fragment) => fragment.text)).toEqual([
      `alpha ${CANARY_1}`,
      `beta ${CANARY_2}`,
      `gamma ${CANARY_3}`,
    ]);
    expect(Object.keys(response.activeSet.nodes[0] ?? {}).sort()).toEqual([
      'activation',
      'emotionJson',
      'kind',
      'nodeId',
      'sourceImpression',
      'subjectiveTime',
    ]);
    expect(Object.keys(response.activeSet.edges[0] ?? {}).sort()).toEqual([
      'activation',
      'dstId',
      'edgeId',
      'relation',
      'srcId',
    ]);
    expect(Object.keys(response.activeSet.fragments[0] ?? {}).sort()).toEqual([
      'fragmentId',
      'nodeId',
      'ordinal',
      'text',
    ]);
    expect(JSON.stringify(response)).not.toContain('key-000000');

    // EphemeralText is per-read, not a consumed shared cache: a second read works.
    const second = fx.readService.read({
      body: { personaId: PERSONA, seedNodeIds: [NODE_1] },
      boundPersonaId: PERSONA,
    });
    expect(second).toEqual(response);

    // Logs contain metadata only, never fragment plaintext or canaries.
    const logText = JSON.stringify(fx.logs);
    expect(logText).not.toContain(CANARY_1);
    expect(logText).not.toContain(CANARY_2);
    expect(logText).not.toContain('alpha');
    expect(logText).not.toContain(KEY_1);
    expect(fx.logs.some((entry) => entry.event === 'memory_read_completed')).toBe(true);
  });

  it('validates request schema, persona binding and returns empty active set in default explicit mode', () => {
    expect(
      errorCode(() =>
        fx.readService.read({
          body: { personaId: PERSONA, extra: true },
          boundPersonaId: PERSONA,
        }),
      ),
    ).toBe('schema_invalid');
    expect(
      errorCode(() =>
        fx.readService.read({
          body: { personaId: PERSONA, seedMode: 'auto' },
          boundPersonaId: PERSONA,
        }),
      ),
    ).toBe('schema_invalid');
    expect(
      errorCode(() =>
        fx.readService.read({
          body: { personaId: PERSONA, limit: 129 },
          boundPersonaId: PERSONA,
        }),
      ),
    ).toBe('schema_invalid');
    expect(
      errorCode(() =>
        fx.readService.read({
          body: { personaId: PERSONA, seedNodeIds: [NODE_1, NODE_1] },
          boundPersonaId: PERSONA,
        }),
      ),
    ).toBe('schema_invalid');
    expect(
      errorCode(() =>
        fx.readService.read({ body: { personaId: PERSONA }, boundPersonaId: OTHER_PERSONA }),
      ),
    ).toBe('untrusted_source');
    expect(
      errorCode(() =>
        fx.readService.read({
          body: { personaId: OTHER_PERSONA },
          boundPersonaId: PERSONA,
        }),
      ),
    ).toBe('untrusted_source');
    expect(
      errorCode(() =>
        fx.readService.read({
          body: { personaId: `psn_${BODY}X999` },
          boundPersonaId: `psn_${BODY}X999` as PersonaId,
        }),
      ),
    ).toBe('untrusted_source');

    const noSeeds = fx.readService.read({
      body: { personaId: PERSONA },
      boundPersonaId: PERSONA,
    });
    expect(validateResponse(noSeeds)).toBe(true);
    expect(noSeeds.activeSet.nodes).toEqual([]);
    expect(noSeeds.activeSet.edges).toEqual([]);
    expect(noSeeds.activeSet.fragments).toEqual([]);
    expect(noSeeds.activeSet.baseEpoch).toBe(1);
    expect(noSeeds.truncated).toBe(false);
    expect(noSeeds.fragmentBudget).toEqual({
      maxFragments: 256,
      maxBytes: 256 * 1024,
      returnedFragments: 0,
      returnedBytes: 0,
      truncated: false,
    });
    expect(
      fx.readService.read({
        body: { personaId: PERSONA, seedMode: 'explicit' },
        boundPersonaId: PERSONA,
      }),
    ).toEqual(noSeeds);
    expect(fx.readService.read({ body: { personaId: PERSONA }, boundPersonaId: PERSONA })).toEqual(
      noSeeds,
    );

    const invalidSeedsOnly = fx.readService.read({
      body: { personaId: PERSONA, seedNodeIds: [NODE_B, `mem_${BODY}A999`] },
      boundPersonaId: PERSONA,
    });
    expect(validateResponse(invalidSeedsOnly)).toBe(true);
    expect(invalidSeedsOnly).toEqual(noSeeds);
    expect(JSON.stringify(invalidSeedsOnly)).not.toContain(NODE_B);
  });

  it('uses deterministic baseline seeds only when the adapter opts in with seedMode baseline', () => {
    const baselineRead = fx.readService.read({
      body: { personaId: PERSONA, seedMode: 'baseline' },
      boundPersonaId: PERSONA,
    });
    expect(validateResponse(baselineRead)).toBe(true);
    expect([...baselineRead.activeSet.nodes.map((node) => node.nodeId)].sort()).toEqual([
      NODE_1,
      NODE_2,
      NODE_3,
    ]);
    expect(baselineRead.activeSet.nodes.every((node) => node.activation >= 1)).toBe(true);
    expect([...baselineRead.activeSet.edges.map((edge) => edge.edgeId)].sort()).toEqual([
      EDGE_1,
      EDGE_2,
    ]);
    expect(
      [...baselineRead.activeSet.fragments.map((fragment) => fragment.fragmentId)].sort(),
    ).toEqual([FRAG_1, FRAG_2, FRAG_3]);
    expect(baselineRead.truncated).toBe(false);
    expect(baselineRead.fragmentBudget?.returnedFragments).toBe(3);

    const baselineIgnoresExplicitSeeds = fx.readService.read({
      body: { personaId: PERSONA, seedMode: 'baseline', seedNodeIds: [NODE_B] },
      boundPersonaId: PERSONA,
    });
    expect(validateResponse(baselineIgnoresExplicitSeeds)).toBe(true);
    expect(baselineIgnoresExplicitSeeds.activeSet).toEqual(baselineRead.activeSet);
    expect(JSON.stringify(baselineIgnoresExplicitSeeds)).not.toContain(NODE_B);
  });

  it('selects baseline seeds deterministically by accessibility*salience then vividness/updatedAt/nodeId', () => {
    withWrite(fx.store, (tx) => {
      const update = tx.prepare(
        'UPDATE memory_nodes SET accessibility = ?, salience = ?, vividness = ?, updated_at = ? WHERE id = ?',
      );
      update.run(0.2, 0.2, 0.9, 10, NODE_1);
      update.run(0.5, 0.5, 0.8, 20, NODE_2);
      update.run(0.9, 0.9, 0.1, 30, NODE_3);
    });
    const service = createMemoryReadService({
      store: fx.store,
      memoryGraph: fx.service,
      activationDefaults: { maxSeeds: 1 },
    });
    try {
      const response = service.read({
        body: { personaId: PERSONA, seedMode: 'baseline' },
        boundPersonaId: PERSONA,
      });
      expect(validateResponse(response)).toBe(true);
      expect(response.activeSet.nodes.map((node) => node.nodeId)).toEqual([NODE_3]);
      expect(response.activeSet.nodes.map((node) => node.activation)).toEqual([1]);
      expect(response.activeSet.fragments.map((fragment) => fragment.fragmentId)).toEqual([FRAG_3]);
      expect(response.truncated).toBe(true);
      expect(response.fragmentBudget?.truncated).toBe(false);
    } finally {
      service.dispose();
    }
  });

  it('enforces subgraph limit and response byte budget deterministically', () => {
    const limited = fx.readService.read({
      body: { personaId: PERSONA, seedNodeIds: [NODE_1], limit: 2 },
      boundPersonaId: PERSONA,
    });
    expect(limited.activeSet.nodes.map((node) => node.nodeId)).toEqual([NODE_1, NODE_2]);
    expect(limited.activeSet.edges.map((edge) => edge.edgeId)).toEqual([EDGE_1]);
    expect(limited.activeSet.fragments.map((fragment) => fragment.fragmentId)).toEqual([
      FRAG_1,
      FRAG_2,
    ]);

    const small = createFixture({ maxResponseBytes: 12 });
    try {
      const response = small.readService.read({
        body: { personaId: PERSONA, seedNodeIds: [NODE_1] },
        boundPersonaId: PERSONA,
      });
      expect(validateResponse(response)).toBe(true);
      expect(response.activeSet.fragments).toEqual([]);
      expect(response.activeSet.nodes.map((node) => node.nodeId)).toEqual([NODE_1, NODE_2, NODE_3]);
      expect(response.truncated).toBe(true);
      expect(response.fragmentBudget).toEqual({
        maxFragments: 256,
        maxBytes: 12,
        returnedFragments: 0,
        returnedBytes: 0,
        truncated: true,
      });
    } finally {
      small.close();
    }
  });

  it('repeated reads never write authoritative memory/activation tables or files', () => {
    const repos = createRepositories(fx.store);
    const before = {
      nodes: repos.memoryNodes.listPageByPersona({ personaId: PERSONA, limit: 500 }).length,
      fragments: repos.memoryFragments.listByNode(PERSONA, NODE_1, 500).length,
      edges: repos.memoryEdges.listPageByPersona({ personaId: PERSONA, limit: 500 }).length,
      personas: repos.personas.getById(PERSONA)?.version,
    };
    for (let i = 0; i < 100; i += 1) {
      fx.readService.read({
        body: { personaId: PERSONA, seedNodeIds: [NODE_1] },
        boundPersonaId: PERSONA,
      });
    }
    expect(repos.memoryNodes.listPageByPersona({ personaId: PERSONA, limit: 500 }).length).toBe(
      before.nodes,
    );
    expect(repos.memoryFragments.listByNode(PERSONA, NODE_1, 500).length).toBe(before.fragments);
    expect(repos.memoryEdges.listPageByPersona({ personaId: PERSONA, limit: 500 }).length).toBe(
      before.edges,
    );
    expect(repos.personas.getById(PERSONA)?.version).toBe(before.personas);
    const activationRows = withRead(fx.store, (db) =>
      db.prepare('SELECT COUNT(*) AS count FROM activation_states').get(),
    ) as { count: number } | undefined;
    expect(activationRows?.count ?? 0).toBe(0);
    const taskRows = withRead(fx.store, (db) =>
      db.prepare('SELECT COUNT(*) AS count FROM tasks').get(),
    ) as { count: number } | undefined;
    expect(taskRows?.count ?? 0).toBe(0);
  });

  it('discards stale epoch plaintext and retries bounded on version-only change', () => {
    const repos = createRepositories(fx.store);
    let bumpEpochOnce = true;
    let bumpVersionOnce = true;
    const wrapped = new Proxy(fx.service, {
      get(target, property, receiver) {
        if (property === 'listEdges') {
          return (...args: Parameters<MemoryGraphService['listEdges']>) => {
            const result = target.listEdges(...args);
            if (bumpEpochOnce) {
              bumpEpochOnce = false;
              withWrite(fx.store, (tx) => {
                tx.prepare('UPDATE personas SET epoch = 2, version = version + 1 WHERE id = ?').run(
                  PERSONA,
                );
              });
            }
            return result;
          };
        }
        if (property === 'listNodes') {
          return (...args: Parameters<MemoryGraphService['listNodes']>) => {
            const result = target.listNodes(...args);
            if (bumpVersionOnce) {
              bumpVersionOnce = false;
              withWrite(fx.store, (tx) => {
                tx.prepare('UPDATE personas SET version = version + 1 WHERE id = ?').run(PERSONA);
              });
            }
            return result;
          };
        }
        const value: unknown = Reflect.get(target, property, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const service = createMemoryReadService({ store: fx.store, memoryGraph: wrapped });
    try {
      const response = service.read({
        body: { personaId: PERSONA, seedNodeIds: [NODE_1] },
        boundPersonaId: PERSONA,
      });
      expect(response).toMatchObject({
        baseVersion: 2,
        activeSet: { personaId: PERSONA, baseEpoch: 2, nodes: [], edges: [], fragments: [] },
      });
      expect(JSON.stringify(response)).not.toContain(CANARY_1);
      expect(repos.personas.getById(PERSONA)?.epoch).toBe(2);
    } finally {
      service.dispose();
    }
  });

  it.each([1, 2])('rechecks the version after decryption (concurrent writes: %i)', (changes) => {
    const writer = openStore({ file: fx.store.file });
    try {
      const { personas } = createRepositories(writer);
      const before = personas.getById(PERSONA)!;
      const resolve = fx.keyProvider.resolveKey.bind(fx.keyProvider);
      let remaining = changes;
      fx.keyProvider.resolveKey = (input) => {
        if (input.keyPointer === KEY_1 && remaining > 0) {
          remaining--;
          personas.updateState({
            id: PERSONA,
            state: before.state,
            updatedAt: before.updatedAt + changes - remaining,
          });
        }
        return resolve(input);
      };
      const response = fx.readService.read({
        boundPersonaId: PERSONA,
        body: { personaId: PERSONA, seedNodeIds: [NODE_1], limit: 1 },
      });
      expect(validateResponse(response)).toBe(true);
      expect(response.baseVersion).toBe(before.version + changes);
      expect(response.activeSet.baseEpoch).toBe(before.epoch);
      expect(personas.getById(PERSONA)?.version).toBe(response.baseVersion);
      if (changes === 1) {
        expect(response.activeSet.fragments.map((row) => row.text)).toEqual([`alpha ${CANARY_1}`]);
      } else {
        expect(response.activeSet).toMatchObject({ nodes: [], edges: [], fragments: [] });
        expect(response.fragmentBudget).toMatchObject({ returnedBytes: 0, returnedFragments: 0 });
      }
      expect(JSON.stringify(fx.logs)).not.toContain(CANARY_1);
    } finally {
      writer.close();
    }
  });

  it('skips undecryptable fragments without failing or leaking canaries', () => {
    fx.keyProvider.invalidate({
      personaId: PERSONA,
      domain: 'subjective',
      keyPointer: KEY_1,
    });
    const response = fx.readService.read({
      body: { personaId: PERSONA, seedNodeIds: [NODE_1] },
      boundPersonaId: PERSONA,
    });
    expect(validateResponse(response)).toBe(true);
    // FRAG_1 uses KEY_1 (invalidated); FRAG_2/FRAG_3 (KEY_2/KEY_3) still decrypt.
    expect(response.activeSet.fragments.map((fragment) => fragment.fragmentId)).toEqual([
      FRAG_2,
      FRAG_3,
    ]);
    expect(response.activeSet.nodes.map((node) => node.nodeId)).toEqual([NODE_1, NODE_2, NODE_3]);
    expect(JSON.stringify(response)).not.toContain(CANARY_1);
    const skipped = fx.logs.filter((entry) => entry.event === 'memory_read_fragment_skipped');
    expect(skipped.length).toBeGreaterThan(0);
    expect(JSON.stringify(fx.logs)).not.toContain(CANARY_2);
    expect(JSON.stringify(fx.logs)).not.toContain('beta');
  });
});

describe('SH-013 E7C observation via the real E6 reader', () => {
  const request = { boundPersonaId: PERSONA, body: { personaId: PERSONA, seedNodeIds: [NODE_1] } };
  const time = { value: 1_800_000_000_010 };
  function open(recallTrigger: 'activated' | 'rendered' = 'rendered') {
    time.value = 1_800_000_000_010;
    const window = beginObservedConsolidation({
      reader: fx.readService,
      store: fx.store,
      personaId: PERSONA,
      policy: { cycleMs: 100, halfLifeMs: 100, recallTrigger },
      now: () => time.value,
    });
    if (window.status !== 'ready') throw new Error('test window unavailable');
    return window;
  }

  function metrics() {
    const repos = createRepositories(fx.store);
    return [NODE_1, NODE_2, NODE_3].map(
      (id) => repos.memoryNodes.getById(PERSONA, id)?.accessibility,
    );
  }

  it('only credits the rendered subset, once, and never writes at read or confirmation time', () => {
    const window = open();
    // A one-result cap still allows multiple seeds to propagate. Pin the seed budget itself.
    const topSeed = () => {
      const reader = createMemoryReadService({
        store: fx.store,
        memoryGraph: fx.service,
        activationDefaults: { maxSeeds: 1 },
      });
      try {
        return reader.read({
          boundPersonaId: PERSONA,
          body: { personaId: PERSONA, seedMode: 'baseline', limit: 1 },
        }).activeSet.nodes[0]?.nodeId;
      } finally {
        reader.dispose();
      }
    };
    expect(topSeed()).toBe(NODE_1);
    const before = fx.readService.read(request);
    const first = window.read(request);
    const second = window.read(request);
    expect(first.response).toEqual(before);
    expect(first.response.activeSet.fragments[0]?.text).toContain(CANARY_1);
    expect(second.rendered?.([NODE_2])).toBe(true);
    expect(first.rendered?.([NODE_2])).toBe(true);
    expect(first.rendered?.([NODE_1])).toBe(false);
    expect(window.finish(true).status).toBe('not_due');
    expect(metrics()).toEqual([0.4, 0.4, 0.4]);
    time.value = window.endMs;
    expect(window.finish(true)).toEqual({ status: 'committed', updated: 3, skipped: 0 });
    expect(metrics()).toEqual([0.2, 0.5, 0.2]);
    expect(topSeed()).toBe(NODE_2);
    expect(JSON.stringify({ window, logs: fx.logs })).not.toContain(CANARY_1);
    expect(() => window.read(request)).toThrowError(expect.objectContaining({ code: 'closed' }));
  });

  it('allows activation opt-in without treating a plain read outside the window as recall', () => {
    const window = open('activated');
    const read = window.read({ boundPersonaId: PERSONA, body: { ...request.body, limit: 1 } });
    expect(read.rendered).toBeUndefined();
    expect(read.response.activeSet.nodes.map((n) => n.nodeId)).toEqual([NODE_1]);
    fx.readService.read(request);
    time.value = window.endMs;
    expect(window.finish(true).status).toBe('committed');
    expect(metrics()).toEqual([0.5, 0.2, 0.2]);
  });

  it('accepts explicit non-rendering and keeps recall evidence separate from plaintext', () => {
    const window = open();
    const read = window.read(request);
    expect(read.rendered?.([])).toBe(true);
    time.value = window.endMs;
    expect(window.finish(true).status).toBe('committed');
    expect(metrics()).toEqual([0.2, 0.2, 0.2]);
  });

  it('does not silently decay when a renderer drops an acknowledgement', () => {
    const window = open();
    const read = window.read(request);
    time.value = window.endMs;
    expect(window.finish(true).status).toBe('incomplete');
    expect(read.rendered?.([NODE_1])).toBe(false);
    expect(window.finish(true).status).toBe('closed');
    expect(metrics()).toEqual([0.4, 0.4, 0.4]);
  });

  it.each([NODE_B, NODE_2])('rejects nodes outside the original limited result (%s)', (nodeId) => {
    const window = open();
    const read = window.read({ boundPersonaId: PERSONA, body: { ...request.body, limit: 1 } });
    expect(read.response.activeSet.nodes.map((n) => n.nodeId)).toEqual([NODE_1]);
    Object.assign(read.response.activeSet.nodes[0]!, { nodeId });
    expect(read.rendered?.([nodeId])).toBe(false);
    time.value = window.endMs;
    expect(window.finish(true).status).toBe('closed');
    expect(metrics()).toEqual([0.4, 0.4, 0.4]);
  });

  it('preserves reader authentication and rejects a different bound persona', () => {
    const first = open();
    expect(
      errorCode(() =>
        first.read({ boundPersonaId: OTHER_PERSONA, body: { personaId: OTHER_PERSONA } }),
      ),
    ).toBe('untrusted_source');
    const second = open();
    expect(
      errorCode(() => second.read({ boundPersonaId: PERSONA, body: { personaId: OTHER_PERSONA } })),
    ).toBe('untrusted_source');
    expect(first.finish(true).status).toBe('closed');
    expect(second.finish(true).status).toBe('closed');
  });

  it('invalidates an observation on control-plane version change before the next read', () => {
    const window = open();
    createRepositories(fx.store).personas.updateState({
      id: PERSONA,
      state: 'STOPPED',
      updatedAt: time.value,
    });
    expect(() => window.read(request)).toThrowError(expect.objectContaining({ code: 'closed' }));
    expect(window.finish(true).status).toBe('closed');
    expect(metrics()).toEqual([0.4, 0.4, 0.4]);
  });

  it('drops acknowledgements after the window, on cancel, and from an earlier window', () => {
    const first = open();
    const earlyRead = first.read(request);
    first.cancel();
    const second = open();
    expect(earlyRead.rendered?.([NODE_1])).toBe(false);
    const pending = second.read(request);
    time.value = second.endMs;
    expect(pending.rendered?.([NODE_1])).toBe(false);
    expect(second.finish(true).status).toBe('closed');
    expect(metrics()).toEqual([0.4, 0.4, 0.4]);
  });

  it('bounds unacknowledged observations and discards the window on exhaustion', () => {
    const window = open();
    for (let i = 0; i < 64; i++) window.read(request);
    expect(() => window.read(request)).toThrowError(expect.objectContaining({ code: 'closed' }));
    time.value = window.endMs;
    expect(window.finish(true).status).toBe('closed');
    expect(metrics()).toEqual([0.4, 0.4, 0.4]);
  });
});

describe('SH-015 trusted association on real subjective memory', () => {
  function open(personaId = PERSONA) {
    const session = openMemoryAssociation({ store: fx.store, personaId });
    if (session.status !== 'ready') throw new Error('expected running session');
    return session;
  }
  function cue(session: ReturnType<typeof open>, nodeId = NODE_1) {
    const { personaId, baseEpoch } = session;
    const node = fx.service.listNodes({ personaId }).find((n) => n.nodeId === nodeId)!;
    return {
      personaId,
      baseEpoch,
      query: new Float32Array([0, 1]),
      candidates: [{ nodeId, contentEpoch: node.contentEpoch, vector: new Float32Array([0, 1]) }],
    };
  }
  function changes() {
    return withRead(fx.store, (tx) => tx.prepare('SELECT total_changes() AS changes').get());
  }

  it('matches emotion, context and meaning without decryption, writes or E6 state leakage', () => {
    const [one, two] = fx.service.listNodes({ personaId: PERSONA });
    fx.service.updateNode({
      personaId: PERSONA,
      id: NODE_1,
      expectedStateVersion: one!.stateVersion,
      changes: {
        emotionJson: {
          schema: 'soul.memory.emotion.v1',
          vector: [0.2, -0.3, 1],
          labels: ['mixed'],
        },
      },
    });
    fx.service.updateNode({
      personaId: PERSONA,
      id: NODE_2,
      expectedStateVersion: two!.stateVersion,
      changes: { sourceImpression: 'heard', subjectiveTime: 'recently' },
    });
    const before = changes();
    const a = open(),
      b = open(),
      other = open(OTHER_PERSONA);
    // No KeyProvider or content handle is available to the session.
    fx.keyProvider.destroyAll?.();
    const frame = a.step({
      now: 0,
      semantic: cue(a, NODE_3),
      emotion: [0.2, -0.3, 1],
      context: { sourceImpression: 'heard', subjectiveTime: 'recently' },
    });
    expect(frame.foci).toStrictEqual({ semantic: [NODE_3], emotion: [NODE_1], context: [NODE_2] });
    expect(b.step({ now: 0 }).idle).toBe(true);
    expect(other.step({ now: 0, emotion: [0.2, -0.3, 1] }).idle).toBe(true);
    expect(() => other.step({ now: 100, semantic: cue(a) })).toThrow();
    expect(
      fx.readService.read({ body: { personaId: PERSONA }, boundPersonaId: PERSONA }).activeSet
        .nodes,
    ).toEqual([]);
    expect(JSON.stringify(frame)).not.toMatch(
      /CANARY|subjective:|emotionJson|vector|recently|sourceImpression|payload/i,
    );
    expect(changes()).toEqual(before);
    a.dispose();
    b.dispose();
    other.dispose();
  });

  it('binds an event to mood without reading fragments and fences both channels together', () => {
    const current = fx.service.listNodes({ personaId: PERSONA }).find((n) => n.nodeId === NODE_3)!;
    const emotion = [0.74, -0.42, 0.2] as const;
    fx.service.updateNode({
      personaId: PERSONA,
      id: NODE_3,
      expectedStateVersion: current.stateVersion,
      changes: {
        emotionJson: { schema: 'soul.memory.emotion.v1', vector: emotion, labels: ['mixed'] },
      },
    });
    const s = open();
    const other = open(OTHER_PERSONA);
    try {
      const semantic = cue(s);
      semantic.candidates[0]!.vector.set([0.6, 0.8]);
      const tick = { now: 0, semantic, emotion, bindEmotionToEvent: true };
      const before = changes();
      fx.keyProvider.destroyAll?.();
      expect(() => other.step(tick)).toThrow();
      expect(() =>
        s.step({
          ...tick,
          semantic: {
            ...semantic,
            baseEpoch: other.baseEpoch,
            candidates: cue(other, NODE_B).candidates,
          },
        }),
      ).toThrow();
      const start = s.step(tick);
      expect(start.nodes.map((n) => n.nodeId)).toEqual([NODE_1, NODE_3]);
      expect(start.foci).toEqual({ semantic: [NODE_1], emotion: [NODE_3], context: [] });
      const follow = s.step({ now: 200 });
      expect(follow.nodes.some((n) => n.nodeId === NODE_2)).toBe(true);
      expect(JSON.stringify([start, follow])).not.toMatch(
        /CANARY|subjective:|emotionJson|vector|query|payload/i,
      );
      expect(changes()).toEqual(before);
      withWrite(fx.store, (tx) =>
        forgetPersonaRecordsInTx(tx, { personaId: PERSONA, now: 1_800_000_002_000 }),
      );
      expect(() => s.step({ now: 400 })).toThrowError(
        expect.objectContaining({ code: 'version_conflict' }),
      );
      expect(s.closed).toBe(true);
      const fresh = open();
      try {
        expect(() => fresh.step(tick)).toThrow();
        expect(fresh.step({ now: 0, emotion }).idle).toBe(true);
      } finally {
        fresh.dispose();
      }
    } finally {
      s.dispose();
      other.dispose();
    }
  });

  it('keeps a wave through unrelated commits and rejects a local content replacement', () => {
    const a = open();
    a.step({ now: 0, semantic: cue(a) });
    const repos = createRepositories(fx.store);
    repos.personas.updateState({
      id: OTHER_PERSONA,
      state: 'STOPPED',
      updatedAt: 1_800_000_000_001,
    });
    expect(openMemoryAssociation({ store: fx.store, personaId: OTHER_PERSONA })).toEqual({
      status: 'not_running',
    });
    expect(a.step({ now: 100 }).edges.map((e) => e.edgeId)).toEqual([EDGE_1]);
    const row = repos.memoryNodes.getById(PERSONA, NODE_1)!;
    const keyPointer = 'subjective:replacement-001';
    fx.keyProvider.injectKey({
      personaId: PERSONA,
      domain: 'subjective',
      keyPointer,
      key: randomBytes(32),
    });
    expect(
      fx.service.replaceNodeContent({
        personaId: PERSONA,
        id: NODE_1,
        expectedStateVersion: row.stateVersion,
        expectedContentEpoch: row.contentEpoch,
        payload: { text: 'replacement canary', keyPointer },
      }),
    ).not.toBeNull();
    expect(() => a.step({ now: 200 })).toThrowError(
      expect.objectContaining({ code: 'version_conflict' }),
    );
    expect(a.closed).toBe(true);
    expect(open().step({ now: 210 }).idle).toBe(true);
  });

  it.each(['connection', 'process'])(
    'fences a forget from another %s during the step, including its final output',
    (writer) => {
      const file = join(fx.dir, 'soul.db');
      const second = writer === 'connection' ? openStore({ file }) : undefined;
      function commitForget() {
        if (second)
          return withWrite(second, (tx) =>
            forgetPersonaRecordsInTx(tx, { personaId: PERSONA, now: 1_800_000_001_000 }),
          )?.epoch;
        // The child uses the same built persistence package as the runtime.
        // Pass only the private test DB path and fixture persona as argv.
        const code = `
        import {openStore,withWrite,forgetPersonaRecordsInTx} from '@soul-harness/persistence';
        const store=openStore({file:process.argv[1]});
        try {
          const result=withWrite(store, tx=>forgetPersonaRecordsInTx(tx,{personaId:process.argv[2],now:1800000001000}));
          process.stdout.write(String(result?.epoch));
        } finally {store.close();}
      `;
        return Number(
          execFileSync(process.execPath, ['--input-type=module', '--eval', code, file, PERSONA], {
            encoding: 'utf8',
            cwd: join(import.meta.dirname, '..'),
            timeout: 10000,
            windowsHide: true,
          }),
        );
      }
      try {
        const a = open(),
          b = open(OTHER_PERSONA);
        const oldCue = cue(a);
        a.step({ now: 0, semantic: oldCue });
        b.step({ now: 0, semantic: cue(b, NODE_B) });
        let commits = 0;
        expect(() =>
          a.step({
            get now() {
              // The first fence has already run. A separate writer commits while
              // the numeric session samples its input, before returning its frame.
              expect(commitForget()).toBe(2);
              commits++;
              return 100;
            },
          }),
        ).toThrowError(expect.objectContaining({ code: 'version_conflict' }));
        expect(commits).toBe(1);
        expect(a.closed).toBe(true);
        expect(() => a.step({ now: 200 })).toThrowError(
          expect.objectContaining({ code: 'closed' }),
        );
        expect(b.step({ now: 100 }).nodes[0]?.nodeId).toBe(NODE_B);
        const fresh = open();
        expect(fresh.baseEpoch).toBe(2);
        expect(() => fresh.step({ now: 200, semantic: oldCue })).toThrow();
        expect(fresh.step({ now: 200 }).idle).toBe(true);
        const after = fx.readService.read({
          body: { personaId: PERSONA, seedNodeIds: [NODE_1] },
          boundPersonaId: PERSONA,
        });
        expect(after.activeSet.nodes).toEqual([]);
        expect(after.activeSet.fragments).toEqual([]);
        expect(JSON.stringify([fx.logs, after])).not.toContain(CANARY_1);
        fresh.dispose();
        b.dispose();
      } finally {
        second?.close();
      }
    },
    20000,
  );

  it('refuses uncommitted snapshots, closes on graph edits and on persona stop', () => {
    const a = open();
    expect(() => withWrite(fx.store, () => open())).toThrow();
    expect(() => withRead(fx.store, () => a.step({ now: 0 }))).toThrow();
    expect(a.closed).toBe(true);
    const b = open();
    b.step({ now: 0, semantic: cue(b) });
    fx.service.deleteEdge(PERSONA, EDGE_1);
    expect(() => b.step({ now: 100 })).toThrowError(
      expect.objectContaining({ code: 'version_conflict' }),
    );
    const c = open();
    createRepositories(fx.store).personas.updateState({
      id: PERSONA,
      state: 'STOPPED',
      updatedAt: 1_800_000_000_001,
    });
    expect(() => c.step({ now: 200 })).toThrowError(
      expect.objectContaining({ code: 'version_conflict' }),
    );
    expect(c.closed).toBe(true);
  });
});

describe('SH-015 two-phase semantic reads', () => {
  let clock = 0;
  const base = { personaId: PERSONA, selection: { seedMode: 'baseline' } };
  const prepare = { ...base, phase: 'prepare' };
  function bridge(reads = fx.readService) {
    clock = 0;
    const service = createAssociationReadService({ store: fx.store, reads, now: () => clock });
    function request(body: unknown, capabilityId = 'reader', boundPersonaId = PERSONA) {
      return service.read({ body, capabilityId, boundPersonaId });
    }
    function start(cap = 'reader') {
      const view = request(prepare, cap);
      if (view.phase !== 'prepared') throw Error('missing candidates');
      return {
        view,
        body: {
          ...base,
          phase: 'resolve',
          receipt: view.receipt,
          scores: view.candidates.map((c) => Number(c.nodeId === NODE_1)),
        },
      };
    }
    return { request, start, service };
  }
  function append(ordinal: number, text: string) {
    const id = ('frg_' + BODY + 'X' + String(ordinal).padStart(3, '0')) as MemoryFragmentId;
    const keyPointer = 'subjective:segment-' + String(ordinal).padStart(8, '0');
    fx.keyProvider.injectKey({
      personaId: PERSONA,
      domain: 'subjective',
      keyPointer,
      key: randomBytes(32),
    });
    fx.service.createFragment({
      id,
      personaId: PERSONA,
      nodeId: NODE_1,
      ordinal,
      content: { text, keyPointer },
    });
    return id;
  }

  it('returns the exact winning fragment and refuses to realign scores after an insertion', () => {
    const b = bridge();
    const old = b.start();
    const winning = append(1, 'second winning passage');
    expect(errorCode(() => b.request(old.body))).toBe('untrusted_source');
    append(2, '雨'.repeat(342));
    const current = b.start();
    expect(current.view.truncated).toBe(true);
    expect(current.view.candidates).toHaveLength(4);
    const scores = current.view.candidates.map((r) =>
      r.fragmentId === winning ? 0.91 : r.nodeId === NODE_1 ? 0.74 : 0,
    );
    const fresh = b.request({ ...current.body, scores });
    if (fresh.phase !== 'resolved') throw Error();
    expect(fresh.truncated).toBe(true);
    expect(fresh.hits[0]).toMatchObject({
      nodeId: NODE_1,
      fragmentId: winning,
      text: 'second winning passage',
      semantic: true,
    });
    expect(fresh.hits.filter((h) => h.nodeId === NODE_1)).toHaveLength(1);
    expect(JSON.stringify(fx.logs)).not.toContain('winning passage');
  });

  it.each([
    ['bytes', 1024, 18],
    ['rows', 10, 34],
  ] as const)('bounds candidate %s and gives each node a first slot', (_reason, size, count) => {
    for (let i = 1; i <= count; i++) append(i, 'x'.repeat(size));
    const { view } = bridge().start();
    expect(view.truncated).toBe(true);
    expect(new Set(view.candidates.slice(0, 3).map((r) => r.nodeId))).toEqual(
      new Set([NODE_1, NODE_2, NODE_3]),
    );
    expect(view.candidates).toHaveLength(size === 1024 ? 18 : 32);
    expect(
      view.candidates.reduce((sum, row) => sum + Buffer.byteLength(row.text), 0),
    ).toBeLessThanOrEqual(16384);
  });

  it('invalidates a prepared view when the node content epoch changes', () => {
    const b = bridge();
    const stale = b.start();
    const row = fx.service.listNodes({ personaId: PERSONA }).find((n) => n.nodeId === NODE_1)!;
    const keyPointer = 'subjective:s1-replacement';
    fx.keyProvider.injectKey({
      personaId: PERSONA,
      domain: 'subjective',
      keyPointer,
      key: randomBytes(32),
    });
    fx.service.replaceNodeContent({
      personaId: PERSONA,
      id: NODE_1,
      expectedStateVersion: row.stateVersion,
      expectedContentEpoch: row.contentEpoch,
      payload: { text: 'new version', keyPointer },
    });
    expect(errorCode(() => b.request(stale.body))).toBe('untrusted_source');
  });

  it('keeps the bridge read-only and joins strongest semantic roots to two real edges', () => {
    const b = bridge();
    const changes = () =>
      withRead(fx.store, (tx) => tx.prepare('SELECT total_changes() AS n').get());
    const before = changes();
    const { view, body } = b.start();
    expect(new Set(view.candidates.map((c) => c.nodeId))).toEqual(
      new Set([NODE_1, NODE_2, NODE_3]),
    );
    expect(view.candidates.every((c) => c.text.includes('CANARY'))).toBe(true);
    expect(() => b.request(body, 'different')).toThrowError(
      expect.objectContaining({ code: 'untrusted_source' }),
    );
    const result = b.request(body);
    if (result.phase !== 'resolved') throw Error();
    expect(result.hits.map((h) => h.nodeId)).toEqual([NODE_1, NODE_2, NODE_3]);
    expect(result.hits.map((h) => h.semantic)).toEqual([true, false, false]);
    expect(changes()).toEqual(before);
    expect(JSON.stringify([fx.logs, b.service])).not.toMatch(/CANARY|subjective:|scores/);
    expect(JSON.stringify(fx.logs)).not.toContain(view.receipt);
    expect(errorCode(() => b.request(body))).toBe('untrusted_source');
    b.service.dispose();
    expect(errorCode(() => b.request(prepare))).toBe('untrusted_source');
  });

  it('fences forgotten, replaced, unreadable and changed graphs and new plaintext during scoring', () => {
    const b = bridge();
    const v = b.start();
    const current = fx.service.listNodes({ personaId: PERSONA }).find((n) => n.nodeId === NODE_1)!;
    fx.service.updateNode({
      personaId: PERSONA,
      id: NODE_1,
      expectedStateVersion: current.stateVersion,
      changes: { salience: 0.57 },
    });
    expect(errorCode(() => b.request(v.body))).toBe('untrusted_source');
    const lost = b.start();
    fx.keyProvider.invalidate({ personaId: PERSONA, domain: 'subjective', keyPointer: KEY_1 });
    expect(errorCode(() => b.request(lost.body))).toBe('untrusted_source');
    const fresh = b.start();
    withWrite(fx.store, (tx) =>
      forgetPersonaRecordsInTx(tx, { personaId: PERSONA, now: 1_800_000_002_000 }),
    );
    expect(errorCode(() => b.request(fresh.body))).toBe('untrusted_source');
    const after = b.start();
    expect(after.view.candidates).toEqual([]);
    expect(b.request(after.body)).toMatchObject({
      phase: 'resolved',
      hits: [],
      baseEpoch: fresh.view.baseEpoch + 1,
    });
  });

  it('drops a result when a concurrent forget lands during final fragment delivery', () => {
    let count = 0;
    const b = bridge({
      dispose() {},
      read(input) {
        const result = fx.readService.read(input);
        if (++count === 3)
          withWrite(fx.store, (tx) =>
            forgetPersonaRecordsInTx(tx, { personaId: PERSONA, now: 1_800_000_002_000 }),
          );
        return result;
      },
    });
    const v = b.start();
    expect(errorCode(() => b.request(v.body))).toBe('untrusted_source');
    expect(count).toBe(3);
    expect(JSON.stringify(fx.logs)).not.toContain('CANARY');
  });

  it('rejects forged selectors, extra fields, mismatched score counts, stale handles and mixed owners', () => {
    const b = bridge();
    const first = b.start(),
      second = b.start();
    expect(errorCode(() => b.request(first.body))).toBe('untrusted_source');
    expect(errorCode(() => b.request(second.body, 'reader', OTHER_PERSONA))).toBe(
      'untrusted_source',
    );
    expect(errorCode(() => b.request({ ...second.body, query: CANARY_1 }))).toBe('schema_invalid');
    expect(errorCode(() => b.request({ ...second.body, scores: [] }))).toBe('schema_invalid');
    expect(errorCode(() => b.request(second.body))).toBe('untrusted_source');
    const v = b.start();
    expect(
      errorCode(() =>
        b.request({ ...v.body, selection: { seedMode: 'explicit', seedNodeIds: [NODE_1] } }),
      ),
    ).toBe('untrusted_source');
    const last = b.start();
    clock += 60_000;
    expect(errorCode(() => b.request(last.body))).toBe('untrusted_source');
  });

  it('keeps outstanding work bounded, lets unrelated owners progress and releases idle slots', () => {
    const b = bridge();
    for (let i = 0; i < 32; i++) b.start('key-' + i);
    expect(errorCode(() => b.request(prepare))).toBe('untrusted_source');
    const other = fx.service.listNodes({ personaId: OTHER_PERSONA })[0]!;
    const current = b.start('key-3');
    fx.service.updateNode({
      personaId: OTHER_PERSONA,
      id: NODE_B,
      expectedStateVersion: other.stateVersion,
      changes: { salience: 0.34 },
    });
    expect(b.request(current.body, 'key-3')).toMatchObject({ phase: 'resolved' });
    b.start('new');
    clock += 60_000;
    expect(b.start().view.phase).toBe('prepared');
  });
});
