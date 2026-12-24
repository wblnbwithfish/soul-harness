/**
 * SH-013 E7.R1-A — Event forgetting-generation binding (runtime layer).
 *
 * Real SQLite files + independent connections. Admission/commit ordering is
 * driven deterministically through the ingress seams (`duringRead`), never via
 * mocks of the authoritative store.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  STIMULUS_INPUT_VERSION,
  type AdapterId,
  type EventId,
  type PersonaId,
  type SourceId,
} from '@soul-harness/contracts';
import { createMemoryKeyProvider, type KeyProvider } from '@soul-harness/memory-graph';
import {
  createRepositories,
  forgetPersonaRecordsInTx,
  migrate,
  openStore,
  withRead,
  withWrite,
  type Repositories,
  type Store,
} from '@soul-harness/persistence';
import { afterEach, describe, expect, it } from 'vitest';

import {
  MemorySubmitError,
  createMemorySubmitter,
  createStimulusIngress,
  recoverRuntime,
  type AcceptStimulusInput,
  type IngressPersistView,
  type IngressScheduler,
  type MemoryEncodeSubmitter,
  type RuntimeLogFields,
  type RuntimeLogger,
  type StimulusIngress,
} from '../src/index.js';

const ADAPTER = 'minecraft' as AdapterId;
const SOURCE = 'minecraft.chat' as SourceId;
const BODY = '01JQ8Z3K5M7P9R2T4V6X8Z';
const PERSONA = `psn_${BODY}0B10` as PersonaId;
const NOW = 5_000_000;
const INGRESS_TTL = 1_000;
const SUBMITTER_TTL = 60_000;

interface ManualTimer {
  delay: number;
  cancelled: boolean;
  fired: boolean;
  fire: () => void;
}

class ManualScheduler implements IngressScheduler {
  readonly timers: ManualTimer[] = [];

  schedule(delayMs: number, fire: () => void): { cancel(): void } {
    const timer: ManualTimer = {
      delay: delayMs,
      cancelled: false,
      fired: false,
      fire: () => {
        timer.fired = true;
        fire();
      },
    };
    this.timers.push(timer);
    return {
      cancel() {
        timer.cancelled = true;
      },
    };
  }
}

interface CapturedLog {
  readonly level: string;
  readonly event: string;
  readonly fields?: RuntimeLogFields;
}

interface Fixture {
  readonly dir: string;
  readonly file: string;
  readonly store: Store;
  readonly repos: Repositories;
  readonly logs: CapturedLog[];
  readonly logger: RuntimeLogger;
  readonly scheduler: ManualScheduler;
  readonly keyProvider: KeyProvider;
  time: number;
}

const fixtures: Fixture[] = [];

function openFixture(): Fixture {
  const dir = mkdtempSync(join(tmpdir(), 'sh-r1a-runtime-'));
  const file = join(dir, 'soul.db');
  const store = openStore({ file });
  migrate(store);
  const logs: CapturedLog[] = [];
  const record =
    (level: string) =>
    (event: string, fields?: RuntimeLogFields): void => {
      logs.push(fields === undefined ? { level, event } : { level, event, fields });
    };
  const fixture: Fixture = {
    dir,
    file,
    store,
    repos: createRepositories(store),
    logs,
    logger: {
      debug: record('debug'),
      info: record('info'),
      warn: record('warn'),
      error: record('error'),
    },
    scheduler: new ManualScheduler(),
    keyProvider: createMemoryKeyProvider([]),
    time: NOW,
  };
  fixture.repos.personas.insert({
    id: PERSONA,
    displayName: 'R1A',
    state: 'RUNNING',
    createdAt: 1,
    updatedAt: 1,
  });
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

/** Real forget primitive on an independent connection (forgets nodes + bumps epoch). */
function forgetOnSecondConnection(fixture: Fixture, at: number): void {
  const other = openStore({ file: fixture.file });
  try {
    withWrite(other, (tx) => {
      forgetPersonaRecordsInTx(tx, { personaId: PERSONA, now: at });
    });
  } finally {
    other.close();
  }
}

function ingress(
  fixture: Fixture,
  seams: { duringRead?: () => void; beforePersist?: (view: IngressPersistView) => void } = {},
): StimulusIngress {
  return createStimulusIngress({
    store: fixture.store,
    logger: fixture.logger,
    timers: fixture.scheduler,
    now: () => fixture.time,
    config: { queueCapacity: 8, bufferTtlMs: INGRESS_TTL, personaAdmissionCapacity: 8 },
    ...seams,
  });
}

function submitter(
  fixture: Fixture,
  options: {
    readonly ingress?: StimulusIngress;
    readonly isEventBuffered?: (personaId: PersonaId, eventId: EventId) => boolean;
  } = {},
): MemoryEncodeSubmitter {
  return createMemorySubmitter({
    store: fixture.store,
    logger: fixture.logger,
    keyProvider: fixture.keyProvider,
    bufferTtlMs: SUBMITTER_TTL,
    now: () => fixture.time,
    ...(options.ingress === undefined
      ? {}
      : {
          isEventBuffered: (personaId: PersonaId, eventId: EventId) =>
            options.ingress?.hasBuffered(personaId, eventId) ?? false,
        }),
    ...(options.isEventBuffered === undefined ? {} : { isEventBuffered: options.isEventBuffered }),
  });
}

function envelope(ref: string, extra: Record<string, unknown> = {}): AcceptStimulusInput {
  return {
    stimulus: {
      schema: STIMULUS_INPUT_VERSION,
      personaId: PERSONA,
      adapterId: ADAPTER,
      source: SOURCE,
      adapterEventRef: ref,
      requestNonce: 'NQ7xK2mR9tVb4Wc8',
      payload: { kind: 'mc.world', version: 1 },
      ...extra,
    },
  };
}

function proposal(
  eventId: EventId,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    personaId: PERSONA,
    sourceEventId: eventId,
    baseVersion: 0,
    baseEpoch: 1,
    nodes: [
      {
        tempId: 'n1',
        kind: 'Experience',
        text: 'r1a memory text',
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

function qualify(fixture: Fixture, eventId: EventId): void {
  fixture.repos.events.setAttentionOutcome({
    id: eventId,
    personaId: PERSONA,
    outcome: 'fully_aware',
    updatedAt: fixture.time,
  });
}

function count(fixture: Fixture, table: string): number {
  const row = withRead(fixture.store, (tx) =>
    tx.prepare(`SELECT count(*) AS n FROM ${table}`).get(),
  ) as { n: number } | undefined;
  return Number(row?.n ?? 0);
}

function eventEpoch(fixture: Fixture, eventId: EventId): number | null {
  const row = withRead(fixture.store, (tx) =>
    tx.prepare('SELECT accepted_epoch FROM events WHERE id = ?').get(eventId),
  ) as { accepted_epoch: number | null } | undefined;
  return row?.accepted_epoch ?? null;
}

function eventStatus(fixture: Fixture, eventId: EventId): string | null {
  const row = withRead(fixture.store, (tx) =>
    tx.prepare('SELECT status FROM events WHERE id = ?').get(eventId),
  ) as { status: string } | undefined;
  return row?.status ?? null;
}

async function eventOf(run: Promise<{ eventId: EventId | null }>): Promise<EventId> {
  const result = await run;
  if (result.eventId === null) {
    throw new Error('expected an event id');
  }
  return result.eventId;
}

async function expectStale(run: () => unknown): Promise<MemorySubmitError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof MemorySubmitError && error.code === 'memory_proposal_stale') {
      return error;
    }
    throw error;
  }
  throw new Error('expected memory_proposal_stale');
}

describe('R1-A admission epoch binding (A-01/A-02/A-02b/A-10/A-16)', () => {
  it('A-01/A-02b: normal acceptance persists epoch 1 and encodes', async () => {
    const fixture = openFixture();
    const bus = ingress(fixture);
    const eventId = await eventOf(bus.acceptStimulus(envelope('a01')));
    expect(fixture.repos.events.getById({ personaId: PERSONA, id: eventId })?.acceptedEpoch).toBe(
      1,
    );
    expect(eventEpoch(fixture, eventId)).toBe(1);

    qualify(fixture, eventId);
    const result = submitter(fixture, { ingress: bus }).submitProposal({
      proposal: proposal(eventId),
      boundPersonaId: PERSONA,
    });
    expect(result.status).toBe('committed');
    expect(count(fixture, 'memory_nodes')).toBe(2);
  });

  it('A-02/A-10: forget commits while admission is in flight; old admission is rejected', async () => {
    const fixture = openFixture();
    let forgotten = false;
    const bus = ingress(fixture, {
      duringRead: () => {
        if (forgotten) return;
        forgotten = true;
        forgetOnSecondConnection(fixture, fixture.time + 10);
      },
    });

    await expect(bus.acceptStimulus(envelope('a02'))).rejects.toMatchObject({
      name: 'RuntimeError',
      code: 'version_conflict',
    });
    expect(forgotten).toBe(true);
    expect(count(fixture, 'events')).toBe(0);
    expect(fixture.repos.personas.getById(PERSONA)?.epoch).toBe(2);

    // Internal reason logged with persona id and both epoch values, no body.
    const log = fixture.logs.find((entry) => entry.event === 'ingress.epoch_conflict');
    expect(log?.level).toBe('warn');
    expect(log?.fields).toMatchObject({ personaId: PERSONA, admissionEpoch: 1, commitEpoch: 2 });
    expect(JSON.stringify(log)).not.toContain('mc.world');
    expect(JSON.stringify(log)).not.toContain('NQ7xK2mR9tVb');
  });

  it('A-02/A-10: accept committed before forget keeps its epoch and cannot resurrect later', async () => {
    const fixture = openFixture();
    const bus = ingress(fixture);
    const eventId = await eventOf(bus.acceptStimulus(envelope('a10')));
    expect(eventEpoch(fixture, eventId)).toBe(1);

    forgetOnSecondConnection(fixture, fixture.time + 10);
    expect(fixture.repos.personas.getById(PERSONA)?.epoch).toBe(2);
    expect(eventEpoch(fixture, eventId)).toBe(1);
    expect(fixture.repos.events.getById({ personaId: PERSONA, id: eventId })?.acceptedEpoch).toBe(
      1,
    );

    qualify(fixture, eventId);
    const writer = submitter(fixture, { ingress: bus });
    await expectStale(() =>
      writer.submitProposal({
        proposal: proposal(eventId, { baseVersion: 1, baseEpoch: 2 }),
        boundPersonaId: PERSONA,
      }),
    );
    expect(count(fixture, 'memory_nodes')).toBe(0);
  });

  it('A-02: forgot-first leaves a clean slate for a fresh admission to use epoch 2 (A-09)', async () => {
    const fixture = openFixture();
    forgetOnSecondConnection(fixture, fixture.time);
    const bus = ingress(fixture);
    const eventId = await eventOf(bus.acceptStimulus(envelope('a09')));
    expect(eventEpoch(fixture, eventId)).toBe(2);
    qualify(fixture, eventId);
    const result = submitter(fixture, { ingress: bus }).submitProposal({
      proposal: proposal(eventId, { baseVersion: 1, baseEpoch: 2 }),
      boundPersonaId: PERSONA,
    });
    expect(result.status).toBe('committed');
  });
});

describe('R1-A encode protection (A-03/A-04/A-05/A-11/A-12/A-14/A-15)', () => {
  it('A-03/A-05: forget before first encode makes old admission/baseEpoch stale', async () => {
    const fixture = openFixture();
    const bus = ingress(fixture);
    const eventId = await eventOf(bus.acceptStimulus(envelope('a03')));
    qualify(fixture, eventId);
    forgetOnSecondConnection(fixture, fixture.time + 5);
    const writer = submitter(fixture, { ingress: bus });

    await expectStale(() =>
      writer.submitProposal({
        proposal: proposal(eventId, { baseVersion: 0, baseEpoch: 1 }),
        boundPersonaId: PERSONA,
      }),
    );
    // Even with an updated outer baseEpoch, the event's accepted_epoch blocks it.
    await expectStale(() =>
      writer.submitProposal({
        proposal: proposal(eventId, { baseVersion: 1, baseEpoch: 2 }),
        boundPersonaId: PERSONA,
      }),
    );
    expect(count(fixture, 'memory_nodes')).toBe(0);
  });

  it('A-04/A-05/A-15: after encoding + forget, replay cannot resurrect any node', async () => {
    const fixture = openFixture();
    const bus = ingress(fixture);
    const eventId = await eventOf(bus.acceptStimulus(envelope('a04')));
    qualify(fixture, eventId);
    const writer = submitter(fixture, { ingress: bus });
    expect(
      writer.submitProposal({ proposal: proposal(eventId), boundPersonaId: PERSONA }).status,
    ).toBe('committed');
    expect(count(fixture, 'memory_nodes')).toBe(2);
    expect(count(fixture, 'memory_edges')).toBe(1);

    forgetOnSecondConnection(fixture, fixture.time + 5);
    expect(count(fixture, 'memory_nodes')).toBe(0);
    expect(count(fixture, 'memory_edges')).toBe(0);

    // Same event replay with old and new outer bases: both stale, nothing returns.
    await expectStale(() =>
      writer.submitProposal({
        proposal: proposal(eventId, { baseVersion: 0, baseEpoch: 1 }),
        boundPersonaId: PERSONA,
      }),
    );
    await expectStale(() =>
      writer.submitProposal({
        proposal: proposal(eventId, { baseVersion: 1, baseEpoch: 2 }),
        boundPersonaId: PERSONA,
      }),
    );
    expect(count(fixture, 'memory_nodes')).toBe(0);
    expect(count(fixture, 'memory_edges')).toBe(0);
  });

  it('A-11: forget inserted after the outer gate is still rejected inside the write transaction', async () => {
    const fixture = openFixture();
    const bus = ingress(fixture);
    const eventId = await eventOf(bus.acceptStimulus(envelope('a11')));
    qualify(fixture, eventId);
    let gatePassed = false;
    const writer = submitter(fixture, {
      ingress: bus,
      isEventBuffered: () => {
        gatePassed = true;
        // Outer persona/event checks already passed; forget commits before the batch write.
        forgetOnSecondConnection(fixture, fixture.time + 5);
        return true;
      },
    });

    await expectStale(() =>
      writer.submitProposal({ proposal: proposal(eventId), boundPersonaId: PERSONA }),
    );
    expect(gatePassed).toBe(true);
    expect(count(fixture, 'memory_nodes')).toBe(0);
  });

  it('A-12: tampered event accepted_epoch reaches the batch guard and is rejected', async () => {
    const fixture = openFixture();
    const bus = ingress(fixture);
    const eventId = await eventOf(bus.acceptStimulus(envelope('a12')));
    qualify(fixture, eventId);
    let tampered = false;
    const writer = submitter(fixture, {
      ingress: bus,
      isEventBuffered: () => {
        tampered = true;
        const other = openStore({ file: fixture.file });
        try {
          withWrite(other, (tx) => {
            tx.prepare('UPDATE events SET accepted_epoch = 2 WHERE id = ?').run(eventId);
          });
        } finally {
          other.close();
        }
        return true;
      },
    });

    await expectStale(() =>
      writer.submitProposal({ proposal: proposal(eventId), boundPersonaId: PERSONA }),
    );
    expect(tampered).toBe(true);
    expect(count(fixture, 'memory_nodes')).toBe(0);
  });

  it('A-14: legacy NULL accepted_epoch fails closed at the outer gate', async () => {
    const fixture = openFixture();
    const bus = ingress(fixture);
    const eventId = await eventOf(bus.acceptStimulus(envelope('a14')));
    qualify(fixture, eventId);
    withWrite(fixture.store, (tx) => {
      tx.prepare('UPDATE events SET accepted_epoch = NULL WHERE id = ?').run(eventId);
    });
    await expectStale(() =>
      submitter(fixture, { ingress: bus }).submitProposal({
        proposal: proposal(eventId),
        boundPersonaId: PERSONA,
      }),
    );
    expect(count(fixture, 'memory_nodes')).toBe(0);
  });
});

describe('R1-A duplicate delivery, TTL and restart (A-06/A-07/A-08/A-13)', () => {
  it('A-06: duplicate delivery before forget keeps one event and its epoch', async () => {
    const fixture = openFixture();
    const bus = ingress(fixture);
    const first = await bus.acceptStimulus(envelope('a06'));
    const second = await bus.acceptStimulus(envelope('a06'));
    expect(second.outcome).toBe('duplicate');
    expect(second.eventId).toBe(first.eventId);
    expect(count(fixture, 'events')).toBe(1);
    expect(eventEpoch(fixture, first.eventId as EventId)).toBe(1);
  });

  it('A-07: duplicate delivery within TTL after forget cannot refresh epoch', async () => {
    const fixture = openFixture();
    const bus = ingress(fixture);
    const first = await bus.acceptStimulus(envelope('a07'));
    expect(eventEpoch(fixture, first.eventId as EventId)).toBe(1);

    forgetOnSecondConnection(fixture, fixture.time + 10);
    fixture.time += 20; // still within the 1000ms ingress TTL
    const duplicate = await bus.acceptStimulus(envelope('a07'));
    expect(duplicate.outcome).toBe('duplicate');
    expect(duplicate.eventId).toBe(first.eventId);
    expect(count(fixture, 'events')).toBe(1);
    expect(eventEpoch(fixture, first.eventId as EventId)).toBe(1);
  });

  it('A-08: duplicate delivery after TTL expiry does not re-enter a valid buffer', async () => {
    const fixture = openFixture();
    const bus = ingress(fixture);
    const first = await bus.acceptStimulus(envelope('a08'));
    const eventId = first.eventId as EventId;
    expect(eventEpoch(fixture, eventId)).toBe(1);

    fixture.time += INGRESS_TTL + 1;
    const closed = await bus.evictExpired();
    expect(closed).toEqual([{ eventId, personaId: PERSONA, reason: 'ttl_expired' }]);
    expect(eventStatus(fixture, eventId)).toBe('expired');
    expect(bus.hasBuffered(PERSONA, eventId)).toBe(false);

    const duplicate = await bus.acceptStimulus(envelope('a08'));
    expect(duplicate.outcome).toBe('duplicate');
    expect(duplicate.eventId).toBe(eventId);
    expect(count(fixture, 'events')).toBe(1);
    expect(eventStatus(fixture, eventId)).toBe('expired');
    expect(bus.hasBuffered(PERSONA, eventId)).toBe(false);
    expect(eventEpoch(fixture, eventId)).toBe(1);
  });

  it('A-13: real startup recovery expires the accepted event as buffer_lost and preserves epochs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sh-r1a-restart-'));
    const file = join(dir, 'soul.db');
    const store1 = openStore({ file });
    migrate(store1);
    const repos1 = createRepositories(store1);
    repos1.personas.insert({
      id: PERSONA,
      displayName: 'Restart',
      state: 'RUNNING',
      createdAt: 1,
      updatedAt: 1,
    });
    const logs: CapturedLog[] = [];
    const record =
      (level: string) =>
      (event: string, fields?: RuntimeLogFields): void => {
        logs.push(fields === undefined ? { level, event } : { level, event, fields });
      };
    const logger: RuntimeLogger = {
      debug: record('debug'),
      info: record('info'),
      warn: record('warn'),
      error: record('error'),
    };
    let time = NOW;
    const bus1 = createStimulusIngress({
      store: store1,
      logger,
      timers: new ManualScheduler(),
      now: () => time,
      config: { queueCapacity: 4, bufferTtlMs: INGRESS_TTL, personaAdmissionCapacity: 4 },
    });
    const eventId = await eventOf(bus1.acceptStimulus(envelope('a13')));
    const beforePersona = repos1.personas.getById(PERSONA);
    expect(beforePersona?.epoch).toBe(1);
    expect(repos1.events.getById({ personaId: PERSONA, id: eventId })?.acceptedEpoch).toBe(1);

    // Simulate process exit: in-memory ingress buffer is gone, only SQLite remains.
    bus1.close();
    store1.close();

    const store2 = openStore({ file });
    const keyProvider = createMemoryKeyProvider([]);
    try {
      const repos2 = createRepositories(store2);
      time += INGRESS_TTL + 10; // recovery runs after a restart, well past any TTL
      const report = await recoverRuntime({
        store: store2,
        logger,
        policy: { maxAttempts: 3, retryBackoffMs: 1000 },
        now: () => time,
      });
      expect(report.events.expired).toBe(1);
      expect(report.incomplete).toBeNull();

      const recovered = repos2.events.getById({ personaId: PERSONA, id: eventId });
      expect(recovered).toMatchObject({
        status: 'expired',
        statusReason: 'buffer_lost',
        acceptedEpoch: 1,
      });
      const afterPersona = repos2.personas.getById(PERSONA);
      expect(afterPersona?.epoch).toBe(1);
      expect(afterPersona?.version).toBe(beforePersona?.version);

      // A later memory proposal for the recovered event uses the existing stale path
      // and writes no memory rows at all.
      const writer = createMemorySubmitter({
        store: store2,
        logger,
        keyProvider,
        bufferTtlMs: SUBMITTER_TTL,
        now: () => time,
      });
      await expectStale(() =>
        writer.submitProposal({ proposal: proposal(eventId), boundPersonaId: PERSONA }),
      );
      for (const table of ['memory_nodes', 'memory_fragments', 'memory_edges']) {
        const row = withRead(store2, (tx) =>
          tx.prepare(`SELECT count(*) AS n FROM ${table}`).get(),
        ) as { n: number } | undefined;
        expect(Number(row?.n ?? 0)).toBe(0);
      }
      expect(recovered?.acceptedEpoch).toBe(1);
    } finally {
      keyProvider.destroyAll?.();
      store2.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
    }
  });
});
