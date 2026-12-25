import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type {
  AdapterId,
  AttentionOutcome,
  EventId,
  PersonaId,
  SourceId,
} from '@soul-harness/contracts';
import { decrypt, createMemoryKeyProvider, type KeyProvider } from '@soul-harness/memory-graph';
import {
  createRepositories,
  migrate,
  openStore,
  withRead,
  withWrite,
  type Store,
} from '@soul-harness/persistence';
import { afterEach, describe, expect, it } from 'vitest';

import {
  MEMORY_BATCH_MAX_BYTES,
  MEMORY_ENCODE_TASK_KIND,
  MEMORY_FRAGMENT_MAX_BYTES,
  MemorySubmitError,
  createEncodeTaskHandler,
  createMemorySubmitter,
  createScheduler,
  type RuntimeLogFields,
  type RuntimeLogger,
  type TaskHandler,
} from '../src/index.js';

const ADAPTER = 'minecraft' as AdapterId;
const SOURCE = 'minecraft.chat' as SourceId;
const CANARY = 'CANARY-SH013-E5-MEMORY-TEXT-91f3c8';
const NOW = 5_000_000;
const TTL = 60_000;
const BODY = '01JQ8Z3K5M7P9R2T4V6X8Z';
const PERSONA = `psn_${BODY}0A10` as PersonaId;
const EVENT = `evt_${BODY}0A10` as EventId;

interface Fixture {
  readonly dir: string;
  readonly store: Store;
  readonly logs: Array<{
    readonly level: string;
    readonly event: string;
    readonly fields?: RuntimeLogFields;
  }>;
  readonly logger: RuntimeLogger;
  readonly keyProvider: KeyProvider;
  time: number;
}

const fixtures: Fixture[] = [];

function openFixture(): Fixture {
  const dir = mkdtempSync(join(tmpdir(), 'sh-e5-runtime-'));
  const store = openStore({ file: join(dir, 'soul.db') });
  migrate(store);
  const logs: Fixture['logs'] = [];
  const record =
    (level: string) =>
    (event: string, fields?: RuntimeLogFields): void => {
      logs.push(fields === undefined ? { level, event } : { level, event, fields });
    };
  const fixture: Fixture = {
    dir,
    store,
    logs,
    logger: {
      debug: record('debug'),
      info: record('info'),
      warn: record('warn'),
      error: record('error'),
    },
    keyProvider: createMemoryKeyProvider([]),
    time: NOW,
  };
  fixtures.push(fixture);
  return fixture;
}

afterEach(() => {
  while (fixtures.length > 0) {
    const fixture = fixtures.pop() as Fixture;
    fixture.keyProvider.destroyAll?.();
    fixture.store.close();
    rmSync(fixture.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
  }
});

function seedPersona(fixture: Fixture, personaId: PersonaId = PERSONA): void {
  createRepositories(fixture.store).personas.insert({
    id: personaId,
    displayName: 'E5',
    state: 'RUNNING',
    createdAt: 1,
    updatedAt: 1,
  });
}

function seedAcceptedEvent(
  fixture: Fixture,
  input: {
    readonly eventId?: EventId;
    readonly personaId?: PersonaId;
    readonly attention?: AttentionOutcome | null;
    readonly receivedAt?: number;
  } = {},
): EventId {
  const repos = createRepositories(fixture.store);
  const eventId = input.eventId ?? EVENT;
  const personaId = input.personaId ?? PERSONA;
  const receivedAt = input.receivedAt ?? NOW - 1_000;
  const admissionEpoch = repos.personas.getById(personaId)?.epoch ?? 1;
  repos.events.commitP1Envelope({
    id: eventId,
    personaId,
    source: SOURCE,
    adapterId: ADAPTER,
    adapterEventRef: 'stim-e5-1',
    receivedAt,
    updatedAt: receivedAt,
    admissionEpoch,
    outcome: { status: 'accepted' },
  });
  if (input.attention !== null) {
    repos.events.setAttentionOutcome({
      id: eventId,
      personaId,
      outcome: input.attention ?? 'fully_aware',
      updatedAt: receivedAt + 1,
    });
  }
  return eventId;
}

function proposal(
  personaId: PersonaId = PERSONA,
  sourceEventId: EventId = EVENT,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    personaId,
    sourceEventId,
    baseVersion: 0,
    baseEpoch: 1,
    nodes: [
      {
        tempId: 'n1',
        kind: 'Experience',
        text: CANARY,
        sourceImpression: 'direct',
        subjectiveTime: 'recently',
        vividness: 0.9,
        accessibility: 0.8,
        stability: 0.7,
        salience: 0.6,
        subjectiveConfidence: 0.4,
      },
      { tempId: 'n2', kind: 'Concept' },
    ],
    edges: [
      {
        tempId: 'e1',
        fromTempId: 'n1',
        toTempId: 'n2',
        relation: 'Episodic',
        weight: 0.7,
        confidence: 0.8,
      },
    ],
    ...overrides,
  };
}

function submitterFor(
  fixture: Fixture,
  extra: Partial<Parameters<typeof createMemorySubmitter>[0]> = {},
) {
  return createMemorySubmitter({
    store: fixture.store,
    logger: fixture.logger,
    keyProvider: fixture.keyProvider,
    bufferTtlMs: TTL,
    now: () => fixture.time,
    ...extra,
  });
}

function repoCounts(store: Store): { nodes: number; fragments: number; edges: number } {
  return withRead(store, (tx) => {
    const count = (table: string): number =>
      Number((tx.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number }).c);
    return {
      nodes: count('memory_nodes'),
      fragments: count('memory_fragments'),
      edges: count('memory_edges'),
    };
  });
}

function expectSubmitError(run: () => unknown, code: string): void {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(MemorySubmitError);
    expect((error as MemorySubmitError).code).toBe(code);
    return;
  }
  throw new Error('expected submitter to reject');
}

function dumpAllFiles(dir: string): string {
  const chunks: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isFile()) {
      chunks.push(readFileSync(path).toString('latin1'));
    }
  }
  return chunks.join('\n');
}

describe('E5 memory submitter (real SQLite)', () => {
  it('T1/T7 core: validates, encrypts, commits nodes/fragments/edges and decrypts back', () => {
    const fixture = openFixture();
    seedPersona(fixture);
    seedAcceptedEvent(fixture);
    const committed: unknown[] = [];
    const submitter = submitterFor(fixture, {
      onCommitted: (meta) => {
        committed.push(meta);
      },
    });

    const result = submitter.submitProposal({ proposal: proposal(), boundPersonaId: PERSONA });
    expect(result.status).toBe('committed');
    expect(result.sourceEventId).toBe(EVENT);
    expect(result.nodeIds).toHaveLength(2);
    expect(result.edgeIds).toHaveLength(1);
    expect(result.fragmentIds).toHaveLength(1);
    expect(committed).toHaveLength(1);
    expect(repoCounts(fixture.store)).toEqual({ nodes: 2, fragments: 1, edges: 1 });

    const repos = createRepositories(fixture.store);
    const fragment = repos.memoryFragments.getById(PERSONA, result.fragmentIds[0]!);
    expect(fragment).not.toBeNull();
    expect(fragment?.keyId).toBe(`subjective:frg.${result.fragmentIds[0]}`);
    // The ciphertext blob never carries the plaintext marker.
    expect(Buffer.from(fragment!.contentEnc!).toString('utf8')).not.toContain(CANARY);

    const key = fixture.keyProvider.resolveKey({
      personaId: PERSONA,
      domain: 'subjective',
      keyPointer: fragment!.keyId!,
    });
    try {
      const plain = decrypt(fragment!.contentEnc!, key, {
        domain: 'subjective',
        personaId: PERSONA,
        entity: 'fragment',
        entityId: fragment!.id,
        field: 'content_enc',
      });
      expect(Buffer.from(plain).toString('utf8')).toBe(CANARY);
      plain.fill(0);
    } finally {
      key.fill(0);
    }

    const node1 = repos.memoryNodes.getById(PERSONA, result.nodeIds[0]!);
    expect(node1).toMatchObject({
      kind: 'Experience',
      sourceEventId: EVENT,
      vividness: 0.9,
      contentEpoch: 1,
      stateVersion: 0,
      lifecycle: 'ACTIVE',
      sourceGroup: null,
      causalRootId: null,
      payloadEnc: null,
      keyId: null,
    });
    const node2 = repos.memoryNodes.getById(PERSONA, result.nodeIds[1]!);
    expect(node2).toMatchObject({
      kind: 'Concept',
      vividness: 0.5,
      accessibility: 0.5,
      stability: 0.5,
      salience: 0.5,
      subjectiveConfidence: 0.5,
    });
    const edge = repos.memoryEdges.getById(PERSONA, result.edgeIds[0]!);
    expect(edge).toMatchObject({
      relation: 'Episodic',
      weight: 0.7,
      gain: 1,
      decay: 0.1,
      directional: true,
      confidence: 0.8,
      originGroup: null,
    });
    expect(repos.memoryEdges.getById).toBeTypeOf('function');
    expect(repos.memoryNodes.getById).toBeTypeOf('function');

    // No plaintext in logs or SQLite files.
    const logs = JSON.stringify(fixture.logs);
    expect(logs).not.toContain(CANARY);
    expect(dumpAllFiles(fixture.dir)).not.toContain(CANARY);
  });

  it('DP1 C-Fix: new node contentEpoch starts at 1 even when the persona forgetting epoch is higher', () => {
    const fixture = openFixture();
    seedPersona(fixture);
    withWrite(fixture.store, (tx) => {
      tx.prepare('UPDATE personas SET epoch = 2 WHERE id = ?').run(PERSONA);
    });
    seedAcceptedEvent(fixture);
    const submitter = submitterFor(fixture);

    const result = submitter.submitProposal({
      proposal: proposal(PERSONA, EVENT, { baseEpoch: 2 }),
      boundPersonaId: PERSONA,
    });
    expect(result.status).toBe('committed');
    const repos = createRepositories(fixture.store);
    expect(repos.personas.getById(PERSONA)?.epoch).toBe(2);
    for (const nodeId of result.nodeIds) {
      expect(repos.memoryNodes.getById(PERSONA, nodeId)?.contentEpoch).toBe(1);
    }
  });

  it('B2 (OD-9=A): every text fragment in a batch owns a distinct, exclusive key pointer', () => {
    const fixture = openFixture();
    seedPersona(fixture);
    seedAcceptedEvent(fixture);
    const submitter = submitterFor(fixture);
    const multi = proposal();
    const firstNode = multi['nodes'] as unknown as Array<Record<string, unknown>>;
    multi['nodes'] = [
      { ...firstNode[0], tempId: 'n1' },
      { ...firstNode[0], tempId: 'n2', kind: 'Concept', vividness: 0.5 },
    ];

    const result = submitter.submitProposal({
      proposal: multi as never,
      boundPersonaId: PERSONA,
    });
    expect(result.status).toBe('committed');
    expect(result.fragmentIds).toHaveLength(2);

    const repos = createRepositories(fixture.store);
    const pointers = result.fragmentIds.map(
      (id) => repos.memoryFragments.getById(PERSONA, id)?.keyId ?? null,
    );
    // Per-row pointer format is unchanged and every row owns its own pointer.
    expect(pointers[0]).toBe(`subjective:frg.${result.fragmentIds[0]}`);
    expect(pointers[1]).toBe(`subjective:frg.${result.fragmentIds[1]}`);
    expect(pointers[0]).not.toBe(pointers[1]);
    for (const id of result.fragmentIds) {
      expect(repos.memoryKeyLedger.getByPointer(PERSONA, `subjective:frg.${id}`)?.state).toBe(
        'active',
      );
    }
  });

  it('T1 idempotency: same event returns duplicate without new rows; same event another persona is independent', () => {
    const fixture = openFixture();
    const personaB = `psn_${BODY}0A20` as PersonaId;
    const eventB = `evt_${BODY}0A20` as EventId;
    seedPersona(fixture, PERSONA);
    seedPersona(fixture, personaB);
    seedAcceptedEvent(fixture, { eventId: EVENT, personaId: PERSONA });
    seedAcceptedEvent(fixture, { eventId: eventB, personaId: personaB });
    const submitter = submitterFor(fixture);

    const first = submitter.submitProposal({ proposal: proposal(), boundPersonaId: PERSONA });
    expect(first.status).toBe('committed');

    const second = submitter.submitProposal({
      proposal: proposal(PERSONA, EVENT, {
        nodes: [{ tempId: 'n9', kind: 'Experience', text: 'other text' }],
        edges: [],
      }),
      boundPersonaId: PERSONA,
    });
    expect(second).toEqual({
      status: 'duplicate',
      sourceEventId: EVENT,
      nodeIds: [...first.nodeIds].sort(),
      edgeIds: [],
      fragmentIds: [],
    });
    expect(repoCounts(fixture.store)).toEqual({ nodes: 2, fragments: 1, edges: 1 });

    const otherPersona = submitter.submitProposal({
      proposal: proposal(personaB, eventB, {
        nodes: [{ tempId: 'nb', kind: 'Event' }],
        edges: [],
      }),
      boundPersonaId: personaB,
    });
    expect(otherPersona.status).toBe('committed');
    expect(repoCounts(fixture.store)).toEqual({ nodes: 3, fragments: 1, edges: 1 });
  });

  it('T2/T11 guard: null/ignored/queued attention, TTL expiry, non-RUNNING and version/epoch stale write nothing', () => {
    const fixture = openFixture();
    seedPersona(fixture);
    seedAcceptedEvent(fixture, { attention: null });
    const submitter = submitterFor(fixture);

    expectSubmitError(
      () => submitter.submitProposal({ proposal: proposal(), boundPersonaId: PERSONA }),
      'memory_proposal_stale',
    );

    const repos = createRepositories(fixture.store);
    for (const outcome of ['ignored', 'queued'] as AttentionOutcome[]) {
      repos.events.setAttentionOutcome({
        id: EVENT,
        personaId: PERSONA,
        outcome,
        updatedAt: NOW,
      });
      expectSubmitError(
        () => submitter.submitProposal({ proposal: proposal(), boundPersonaId: PERSONA }),
        'memory_proposal_stale',
      );
    }
    // eligible outcome admits the proposal again
    repos.events.setAttentionOutcome({
      id: EVENT,
      personaId: PERSONA,
      outcome: 'partially_aware',
      updatedAt: NOW,
    });

    // TTL expired by clock
    fixture.time = NOW - 1_000 + TTL;
    expectSubmitError(
      () => submitter.submitProposal({ proposal: proposal(), boundPersonaId: PERSONA }),
      'memory_proposal_stale',
    );
    fixture.time = NOW;

    // H13: baseVersion / baseEpoch mismatch
    expectSubmitError(
      () =>
        submitter.submitProposal({
          proposal: proposal(PERSONA, EVENT, { baseVersion: 1 }),
          boundPersonaId: PERSONA,
        }),
      'memory_proposal_stale',
    );
    expectSubmitError(
      () =>
        submitter.submitProposal({
          proposal: proposal(PERSONA, EVENT, { baseEpoch: 2 }),
          boundPersonaId: PERSONA,
        }),
      'memory_proposal_stale',
    );

    // event already expired in the database
    repos.events.expireActive({
      id: EVENT,
      personaId: PERSONA,
      updatedAt: NOW + 1,
      reason: 'ttl_expired',
    });
    expectSubmitError(
      () => submitter.submitProposal({ proposal: proposal(), boundPersonaId: PERSONA }),
      'memory_proposal_stale',
    );
    expect(repoCounts(fixture.store)).toEqual({ nodes: 0, fragments: 0, edges: 0 });

    // persona no longer RUNNING
    const fixture2 = openFixture();
    seedPersona(fixture2);
    seedAcceptedEvent(fixture2);
    createRepositories(fixture2.store).personas.updateState({
      id: PERSONA,
      state: 'STOPPED',
      updatedAt: NOW,
    });
    expectSubmitError(
      () =>
        submitterFor(fixture2).submitProposal({ proposal: proposal(), boundPersonaId: PERSONA }),
      'memory_proposal_stale',
    );
    expect(repoCounts(fixture2.store)).toEqual({ nodes: 0, fragments: 0, edges: 0 });
  });

  it('T3 schema negatives reject the whole batch with no partial rows', () => {
    const fixture = openFixture();
    seedPersona(fixture);
    seedAcceptedEvent(fixture);
    const submitter = submitterFor(fixture);
    const reject = (value: unknown, code: string): void => {
      expectSubmitError(
        () => submitter.submitProposal({ proposal: value, boundPersonaId: PERSONA }),
        code,
      );
      expect(repoCounts(fixture.store)).toEqual({ nodes: 0, fragments: 0, edges: 0 });
    };

    // system-side field and content fingerprint are both rejected by strict schema
    reject(
      proposal(PERSONA, EVENT, {
        nodes: [{ tempId: 'n1', kind: 'Experience', nodeId: `mem_${BODY}0A11` }],
        edges: [],
      }),
      'schema_invalid',
    );
    reject(
      proposal(PERSONA, EVENT, {
        nodes: [{ tempId: 'n1', kind: 'Experience', contentHash: 'deadbeef' }],
        edges: [],
      }),
      'schema_invalid',
    );
    // unknown kind / relation
    reject(
      proposal(PERSONA, EVENT, { nodes: [{ tempId: 'n1', kind: 'Bogus' }], edges: [] }),
      'memory_kind_unregistered',
    );
    reject(
      proposal(PERSONA, EVENT, {
        nodes: [
          { tempId: 'n1', kind: 'Experience' },
          { tempId: 'n2', kind: 'Event' },
        ],
        edges: [{ tempId: 'e1', fromTempId: 'n1', toTempId: 'n2', relation: 'BogusRel' }],
      }),
      'memory_relation_unregistered',
    );
    // duplicate tempId / missing edge refs / self edge
    reject(
      proposal(PERSONA, EVENT, {
        nodes: [
          { tempId: 'n1', kind: 'Experience' },
          { tempId: 'n1', kind: 'Event' },
        ],
        edges: [],
      }),
      'schema_invalid',
    );
    reject(
      proposal(PERSONA, EVENT, {
        nodes: [{ tempId: 'n1', kind: 'Experience' }],
        edges: [{ tempId: 'e1', fromTempId: 'n1', toTempId: 'missing', relation: 'Episodic' }],
      }),
      'schema_invalid',
    );
    reject(
      proposal(PERSONA, EVENT, {
        nodes: [{ tempId: 'n1', kind: 'Experience' }],
        edges: [{ tempId: 'e1', fromTempId: 'n1', toTempId: 'n1', relation: 'Episodic' }],
      }),
      'schema_invalid',
    );
    // persona binding mismatch
    expectSubmitError(
      () =>
        submitter.submitProposal({
          proposal: proposal(),
          boundPersonaId: `psn_${BODY}0A99` as PersonaId,
        }),
      'untrusted_source',
    );

    // DP6 fragment over 8 KiB; batch over 32 KiB even when each fragment fits
    reject(
      proposal(PERSONA, EVENT, {
        nodes: [
          { tempId: 'n1', kind: 'Experience', text: 'a'.repeat(MEMORY_FRAGMENT_MAX_BYTES + 1) },
        ],
        edges: [],
      }),
      'schema_invalid',
    );
    const chunks = Array.from({ length: 5 }, () => 'b'.repeat(7_000));
    expect(chunks.reduce((sum, chunk) => sum + chunk.length, 0)).toBeGreaterThan(
      MEMORY_BATCH_MAX_BYTES,
    );
    reject(
      proposal(PERSONA, EVENT, {
        nodes: chunks.map((text, index) => ({ tempId: `n${index}`, kind: 'Experience', text })),
        edges: [],
      }),
      'schema_invalid',
    );
  });

  it('defaults: text undefined makes no fragment; empty text makes an empty ciphertext fragment', () => {
    const fixture = openFixture();
    seedPersona(fixture);
    seedAcceptedEvent(fixture);
    const submitter = submitterFor(fixture);

    const first = submitter.submitProposal({
      proposal: proposal(PERSONA, EVENT, {
        nodes: [{ tempId: 'n1', kind: 'Experience' }],
        edges: [],
      }),
      boundPersonaId: PERSONA,
    });
    expect(first.fragmentIds).toHaveLength(0);
    expect(repoCounts(fixture.store)).toEqual({ nodes: 1, fragments: 0, edges: 0 });

    const fixture2 = openFixture();
    seedPersona(fixture2);
    seedAcceptedEvent(fixture2);
    const submitter2 = submitterFor(fixture2);
    const second = submitter2.submitProposal({
      proposal: proposal(PERSONA, EVENT, {
        nodes: [{ tempId: 'n1', kind: 'Experience', text: '' }],
        edges: [],
      }),
      boundPersonaId: PERSONA,
    });
    expect(second.fragmentIds).toHaveLength(1);
    const fragment = createRepositories(fixture2.store).memoryFragments.getById(
      PERSONA,
      second.fragmentIds[0]!,
    );
    expect(fragment?.contentEnc?.byteLength).toBeGreaterThan(0);
    const key = fixture2.keyProvider.resolveKey({
      personaId: PERSONA,
      domain: 'subjective',
      keyPointer: fragment!.keyId!,
    });
    try {
      const plain = decrypt(fragment!.contentEnc!, key, {
        domain: 'subjective',
        personaId: PERSONA,
        entity: 'fragment',
        entityId: fragment!.id,
        field: 'content_enc',
      });
      expect(Buffer.from(plain).toString('utf8')).toBe('');
      plain.fill(0);
    } finally {
      key.fill(0);
    }
  });

  it('empty batch returns noop_empty and a missing TTL buffer makes the proposal stale', () => {
    const fixture = openFixture();
    seedPersona(fixture);
    seedAcceptedEvent(fixture);
    let buffered = false;
    const submitter = submitterFor(fixture, { isEventBuffered: () => buffered });
    expectSubmitError(
      () => submitter.submitProposal({ proposal: proposal(), boundPersonaId: PERSONA }),
      'memory_proposal_stale',
    );
    buffered = true;
    const empty = submitter.submitProposal({
      proposal: proposal(PERSONA, EVENT, { nodes: [], edges: [] }),
      boundPersonaId: PERSONA,
    });
    expect(empty).toEqual({
      status: 'noop_empty',
      sourceEventId: EVENT,
      nodeIds: [],
      edgeIds: [],
      fragmentIds: [],
    });
    expect(repoCounts(fixture.store)).toEqual({ nodes: 0, fragments: 0, edges: 0 });
  });

  it('waiter settles on commit, timeout, rejection, stale and cancellation', async () => {
    const fixture = openFixture();
    seedPersona(fixture);
    seedAcceptedEvent(fixture);
    const submitter = submitterFor(fixture);

    const waiter = submitter.waitForProposal({
      personaId: PERSONA,
      eventId: EVENT,
      timeoutMs: 5_000,
    });
    submitter.submitProposal({ proposal: proposal(), boundPersonaId: PERSONA });
    await expect(waiter).resolves.toBe('settled');

    // Already encoded resolves immediately without waiting.
    await expect(
      submitter.waitForProposal({ personaId: PERSONA, eventId: EVENT, timeoutMs: 5_000 }),
    ).resolves.toBe('settled');

    const fixture2 = openFixture();
    seedPersona(fixture2);
    seedAcceptedEvent(fixture2);
    const submitter2 = submitterFor(fixture2);
    await expect(
      submitter2.waitForProposal({ personaId: PERSONA, eventId: EVENT, timeoutMs: 15 }),
    ).resolves.toBe('timeout');

    const waitingStale = submitter2.waitForProposal({
      personaId: PERSONA,
      eventId: EVENT,
      timeoutMs: 5_000,
    });
    expectSubmitError(
      () =>
        submitter2.submitProposal({
          proposal: proposal(PERSONA, EVENT, { baseVersion: 9 }),
          boundPersonaId: PERSONA,
        }),
      'memory_proposal_stale',
    );
    await expect(waitingStale).resolves.toBe('stale');

    const waitingRejected = submitter2.waitForProposal({
      personaId: PERSONA,
      eventId: EVENT,
      timeoutMs: 5_000,
    });
    expectSubmitError(
      () =>
        submitter2.submitProposal({
          proposal: proposal(PERSONA, EVENT, {
            nodes: [{ tempId: 'n1', kind: 'Bogus' }],
            edges: [],
          }),
          boundPersonaId: PERSONA,
        }),
      'memory_kind_unregistered',
    );
    await expect(waitingRejected).resolves.toBe('rejected');

    const waitingCancelled = submitter2.waitForProposal({
      personaId: PERSONA,
      eventId: EVENT,
      timeoutMs: 5_000,
    });
    expect(submitter2.cancelWaitersForEvent(PERSONA, EVENT)).toBe(1);
    await expect(waitingCancelled).resolves.toBe('cancelled');
  });

  it('T10 handler retries on timeout and stops with bounded Scheduler attempts; expired TTL skips waiting', async () => {
    const fixture = openFixture();
    seedPersona(fixture);
    let handlerNow = Date.now();
    const receivedAt = handlerNow - 100;
    seedAcceptedEvent(fixture, { receivedAt });
    const submitter = submitterFor(fixture);
    const handler: TaskHandler = createEncodeTaskHandler({
      store: fixture.store,
      submitter,
      logger: fixture.logger,
      bufferTtlMs: TTL,
      waitTimeoutMs: 25,
      now: () => handlerNow,
    });
    const scheduler = createScheduler({
      store: fixture.store,
      logger: fixture.logger,
      policy: { maxAttempts: 2, retryBackoffMs: 10 },
      handlers: new Map([[MEMORY_ENCODE_TASK_KIND, handler]]),
      now: () => Date.now(),
      config: { maxConcurrentTotal: 4, perPersonaChannelConcurrency: 1 },
    });
    scheduler.start();
    try {
      const task = await scheduler.enqueueTask({
        personaId: PERSONA,
        kind: MEMORY_ENCODE_TASK_KIND,
        channel: 'external',
        payloadRefs: { eventId: EVENT },
      });
      const deadline = Date.now() + 3_000;
      let row: { state: string; attempt: number } | undefined;
      while (Date.now() < deadline) {
        row = withRead(fixture.store, (tx) =>
          tx.prepare('SELECT state, attempt FROM tasks WHERE id = ?').get(task.id),
        ) as { state: string; attempt: number } | undefined;
        if (row?.state === 'failed') {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(row).toMatchObject({ state: 'failed', attempt: 2 });
      // Event remains accepted: encode failure never rolls back the event pipeline.
      const event = createRepositories(fixture.store).events.getById({
        personaId: PERSONA,
        id: EVENT,
      });
      expect(event?.status).toBe('accepted');
      expect(repoCounts(fixture.store)).toEqual({ nodes: 0, fragments: 0, edges: 0 });
    } finally {
      await scheduler.stop();
    }

    // After TTL expiry the handler completes without waiting.
    handlerNow = receivedAt + TTL + 1;
    await expect(
      handler(
        {
          id: `tsk_${BODY}0A99` as never,
          personaId: PERSONA,
          kind: MEMORY_ENCODE_TASK_KIND,
          channel: 'external',
          state: 'running',
          priority: 0,
          runId: null,
          payloadJson: { eventId: EVENT },
          scheduledAt: null,
          startedAt: null,
          finishedAt: null,
          attempt: 1,
        },
        {
          runId: 'run-test' as never,
          logger: fixture.logger,
          signal: new AbortController().signal,
        },
      ),
    ).resolves.toBeUndefined();
  });
});
