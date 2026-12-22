import type {
  AdapterId,
  AttentionOutcome,
  EventId,
  PersonaId,
  SessionId,
  SourceId,
} from '@soul-harness/contracts';
import { describe, expect, it } from 'vitest';

import {
  ENCODE_TASK_KIND,
  ENCODE_TASK_PRIORITY,
  ENCODE_WINDOW_MAX_MS,
  PerceptionError,
  computeEncodeSchedule,
  createPerceptionService,
  isEncodeEligibleOutcome,
} from '../src/index.js';
import type {
  AcceptedStimulusMeta,
  CloseSessionResourcesInput,
  EnqueueEncodeTaskInput,
  PerceptionPorts,
  WriteAttentionOutcomeInput,
} from '../src/index.js';

const BODY = '01JQ8Z3K5M7P9R2T4V6X8Z';
const PERSONA = `psn_${BODY}0F10` as PersonaId;
const EVENT = `evt_${BODY}0F10` as EventId;
const SESSION = `ses_${BODY}0F10` as SessionId;
const ADAPTER = 'minecraft' as AdapterId;
const SOURCE = 'minecraft.chat' as SourceId;

function meta(overrides: Partial<AcceptedStimulusMeta> = {}): AcceptedStimulusMeta {
  return {
    personaId: PERSONA,
    eventId: EVENT,
    sessionId: SESSION,
    source: SOURCE,
    adapterId: ADAPTER,
    salience: 0,
    receivedAt: 1_000,
    occurredAt: null,
    expiresAt: 61_000,
    ...overrides,
  };
}

function ports(overrides: Partial<PerceptionPorts> = {}): {
  ports: PerceptionPorts;
  writes: WriteAttentionOutcomeInput[];
  tasks: EnqueueEncodeTaskInput[];
  closes: CloseSessionResourcesInput[];
} {
  const writes: WriteAttentionOutcomeInput[] = [];
  const tasks: EnqueueEncodeTaskInput[] = [];
  const closes: CloseSessionResourcesInput[] = [];
  const created: PerceptionPorts = {
    evaluateAttention: () => 'partially_aware',
    writeAttentionOutcome: (input) => {
      writes.push(input);
      return true;
    },
    enqueueEncodeTask: (input) => {
      tasks.push(input);
    },
    closeSessionResources: (input) => {
      closes.push(input);
    },
    ...overrides,
  };
  return { ports: created, writes, tasks, closes };
}

describe('micro-batch window (DP4=A)', () => {
  it('uses min(30s, TTL/2) from the actual TTL', () => {
    const sixty = computeEncodeSchedule({ receivedAt: 1_000, expiresAt: 61_000, now: 1_000 });
    expect(sixty.windowMs).toBe(30_000);
    expect(sixty.scheduledAt).toBe(31_000);
    expect(sixty.scheduledAt).toBeLessThan(sixty.expiresAt);

    const twenty = computeEncodeSchedule({ receivedAt: 1_000, expiresAt: 21_000, now: 1_000 });
    expect(twenty.windowMs).toBe(10_000);
    expect(twenty.scheduledAt).toBe(11_000);

    const odd = computeEncodeSchedule({ receivedAt: 1_000, expiresAt: 11_001, now: 1_000 });
    expect(odd.windowMs).toBe(5_000);
    expect(odd.scheduledAt).toBe(6_000);
  });

  it('clamps to expiresAt - 1 and stays strictly inside TTL near the deadline', () => {
    const near = computeEncodeSchedule({ receivedAt: 1_000, expiresAt: 61_000, now: 60_500 });
    expect(near.scheduledAt).toBe(60_999);
    expect(near.scheduledAt).toBeLessThan(near.expiresAt);

    const tiny = computeEncodeSchedule({ receivedAt: 1_000, expiresAt: 1_001, now: 1_000 });
    expect(tiny.windowMs).toBe(0);
    expect(tiny.scheduledAt).toBe(1_000);
    expect(tiny.scheduledAt).toBeLessThan(1_001);
    expect(ENCODE_WINDOW_MAX_MS).toBe(30_000);
  });

  it('rejects malformed windows', () => {
    expect(() =>
      computeEncodeSchedule({ receivedAt: 1_000, expiresAt: 1_000, now: 1_000 }),
    ).toThrow(PerceptionError);
    expect(() => computeEncodeSchedule({ receivedAt: -1, expiresAt: 1_000, now: 1_000 })).toThrow(
      PerceptionError,
    );
  });
});

describe('perception gate', () => {
  it('writes attention outcome and enqueues an encode task only for eligible outcomes', () => {
    const eligible = ports();
    const service = createPerceptionService({ ports: eligible.ports, now: () => 1_000 });
    const result = service.handleAccepted(meta());
    expect(result).toEqual({
      outcome: 'partially_aware',
      attentionWritten: true,
      encodeScheduled: true,
      scheduledAt: 31_000,
    });
    expect(eligible.writes).toEqual([
      { personaId: PERSONA, eventId: EVENT, outcome: 'partially_aware', at: 1_000 },
    ]);
    expect(eligible.tasks).toEqual([
      {
        personaId: PERSONA,
        eventId: EVENT,
        scheduledAt: 31_000,
        priority: ENCODE_TASK_PRIORITY,
      },
    ]);
    expect(ENCODE_TASK_KIND).toBe('stimulus.encode');
  });

  it('records ignored/queued outcomes without scheduling an encode task', () => {
    for (const outcome of ['ignored', 'queued'] as AttentionOutcome[]) {
      const spy = ports({ evaluateAttention: () => outcome });
      const service = createPerceptionService({ ports: spy.ports, now: () => 1_000 });
      const result = service.handleAccepted(meta());
      expect(result).toMatchObject({ outcome, attentionWritten: true, encodeScheduled: false });
      expect(spy.tasks).toHaveLength(0);
    }
    expect(isEncodeEligibleOutcome('forced_control')).toBe(true);
    expect(isEncodeEligibleOutcome('queued')).toBe(false);
  });

  it('does not write when the event left accepted and does not throw when enqueue fails', () => {
    const missed = ports({ writeAttentionOutcome: () => false });
    const missedService = createPerceptionService({ ports: missed.ports, now: () => 1_000 });
    expect(missedService.handleAccepted(meta())).toMatchObject({
      attentionWritten: false,
      encodeScheduled: false,
      reason: 'event_not_accepted',
    });

    const failing = ports({
      enqueueEncodeTask: () => {
        throw new Error('scheduler unavailable');
      },
    });
    const failingService = createPerceptionService({ ports: failing.ports, now: () => 1_000 });
    expect(failingService.handleAccepted(meta())).toMatchObject({
      attentionWritten: true,
      encodeScheduled: false,
      enqueueFailed: true,
    });
  });

  it('skips side effects after the event TTL expired and validates ids', () => {
    const expired = ports();
    const service = createPerceptionService({ ports: expired.ports, now: () => 61_000 });
    expect(service.handleAccepted(meta())).toEqual({
      outcome: null,
      attentionWritten: false,
      encodeScheduled: false,
      reason: 'expired',
    });
    expect(expired.writes).toHaveLength(0);
    expect(expired.tasks).toHaveLength(0);
    expect(() => service.handleAccepted(meta({ personaId: 'bad' as PersonaId }))).toThrow(
      PerceptionError,
    );
  });

  it('exposes clearSession to close buffered session resources', async () => {
    const spy = ports();
    const service = createPerceptionService({ ports: spy.ports, now: () => 5_000 });
    await service.clearSession({ personaId: PERSONA, sessionId: SESSION });
    expect(spy.closes).toEqual([{ personaId: PERSONA, sessionId: SESSION, at: 5_000 }]);
    await expect(
      service.clearSession({ personaId: PERSONA, sessionId: 'bad' as SessionId }),
    ).rejects.toThrow(PerceptionError);
  });
});
