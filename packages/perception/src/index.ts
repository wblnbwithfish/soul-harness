/**
 * @soul-harness/perception — SH-013 E5 minimal perception gate (DP2 = A, S6).
 *
 * What this package IS:
 *   - selective encoding decision driven by an injected attention gate
 *   - dynamic micro-batch window `min(30s, TTL/2)` strictly inside the event TTL
 *   - ports for the attention outcome write and the `stimulus.encode` task enqueue
 *   - `clearSession(personaId, sessionId)` service entry for session close
 *
 * What this package is NOT:
 *   - it does not store stimulus text, open SQLite, import persistence/runtime,
 *     or run a private queue
 *   - it does not hold a production session-close HTTP route
 */

import { isAttentionOutcome, isEventId, isPersonaId, isSessionId } from '@soul-harness/contracts';
import type {
  AdapterId,
  AttentionOutcome,
  EventId,
  PersonaId,
  SessionId,
  SourceId,
} from '@soul-harness/contracts';

/** Maximum micro-batch delay; the effective window is `min(this, TTL/2)`. */
export const ENCODE_WINDOW_MAX_MS = 30_000;

/** Encode task kind registered in the Daemon scheduler handler map. */
export const ENCODE_TASK_KIND = 'stimulus.encode';

/** Encode task priority (bounded task priority is 0 here; no private queue). */
export const ENCODE_TASK_PRIORITY = 0;

const ENCODING_OUTCOMES: readonly AttentionOutcome[] = [
  'partially_aware',
  'fully_aware',
  'forced_control',
];

export function isEncodeEligibleOutcome(outcome: unknown): boolean {
  return typeof outcome === 'string' && ENCODING_OUTCOMES.includes(outcome as AttentionOutcome);
}

export class PerceptionError extends Error {
  readonly code = 'perception_invalid_argument' as const;
  readonly field: string;

  constructor(field: string) {
    super('perception argument is invalid');
    this.name = 'PerceptionError';
    this.field = field;
  }
}

function invalid(field: string): never {
  throw new PerceptionError(field);
}

function assertSafeTimestamp(value: unknown, field: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    invalid(field);
  }
}

/**
 * Envelope metadata carried from the accepted stimulus. There is no text or
 * payload field by construction; the perception gate cannot read content.
 */
export interface AcceptedStimulusMeta {
  readonly personaId: PersonaId;
  readonly eventId: EventId;
  readonly sessionId: SessionId | null;
  readonly source: SourceId;
  readonly adapterId: AdapterId;
  readonly salience: number;
  readonly receivedAt: number;
  readonly occurredAt: number | null;
  readonly expiresAt: number;
}

export interface EncodeScheduleInput {
  readonly receivedAt: number;
  readonly expiresAt: number;
  readonly now: number;
}

export interface EncodeSchedule {
  readonly ttlMs: number;
  readonly windowMs: number;
  readonly scheduledAt: number;
  readonly expiresAt: number;
}

/**
 * DP4 = A: `scheduled_at = min(now + min(30s, TTL/2), expiresAt - 1)`.
 *
 * Uses the actual TTL (`expiresAt - receivedAt`), not a hard-coded default, and
 * is always strictly earlier than `expiresAt`.
 */
export function computeEncodeSchedule(input: EncodeScheduleInput): EncodeSchedule {
  if (typeof input !== 'object' || input === null) {
    invalid('input');
  }
  assertSafeTimestamp(input.receivedAt, 'receivedAt');
  assertSafeTimestamp(input.expiresAt, 'expiresAt');
  assertSafeTimestamp(input.now, 'now');
  if (input.expiresAt <= input.receivedAt) {
    invalid('expiresAt');
  }
  const ttlMs = input.expiresAt - input.receivedAt;
  const windowMs = Math.min(ENCODE_WINDOW_MAX_MS, Math.floor(ttlMs / 2));
  const latest = input.expiresAt - 1;
  const scheduledAt = Math.min(input.now + windowMs, latest);
  return Object.freeze({ ttlMs, windowMs, scheduledAt, expiresAt: input.expiresAt });
}

export interface WriteAttentionOutcomeInput {
  readonly personaId: PersonaId;
  readonly eventId: EventId;
  readonly outcome: AttentionOutcome;
  readonly at: number;
}

export interface EnqueueEncodeTaskInput {
  readonly personaId: PersonaId;
  readonly eventId: EventId;
  readonly scheduledAt: number;
  readonly priority: number;
}

export interface CloseSessionResourcesInput {
  readonly personaId: PersonaId;
  readonly sessionId: SessionId;
  readonly at: number;
}

export interface PerceptionPorts {
  /** Injected attention gate; only envelope metadata is passed. */
  evaluateAttention(meta: {
    readonly adapterId: AdapterId;
    readonly source: SourceId;
    readonly salience: number;
    readonly receivedAt: number;
    readonly occurredAt: number | null;
    readonly hasSession: boolean;
  }): AttentionOutcome;
  writeAttentionOutcome(input: WriteAttentionOutcomeInput): boolean;
  enqueueEncodeTask(input: EnqueueEncodeTaskInput): void;
  closeSessionResources(input: CloseSessionResourcesInput): void | Promise<void>;
}

export interface PerceptionServiceOptions {
  readonly ports: PerceptionPorts;
  readonly now?: () => number;
}

export interface HandleAcceptedResult {
  readonly outcome: AttentionOutcome | null;
  readonly attentionWritten: boolean;
  readonly encodeScheduled: boolean;
  readonly scheduledAt?: number;
  readonly enqueueFailed?: boolean;
  readonly reason?: 'expired' | 'event_not_accepted';
}

export interface PerceptionService {
  handleAccepted(meta: AcceptedStimulusMeta): HandleAcceptedResult;
  /** Real service entry for session close (S6); no HTTP route is added. */
  clearSession(input: {
    readonly personaId: PersonaId;
    readonly sessionId: SessionId;
  }): Promise<void>;
}

function assertAcceptedMeta(meta: AcceptedStimulusMeta): void {
  if (typeof meta !== 'object' || meta === null) {
    invalid('meta');
  }
  if (!isPersonaId(meta.personaId)) {
    invalid('personaId');
  }
  if (!isEventId(meta.eventId)) {
    invalid('eventId');
  }
  if (meta.sessionId !== null && !isSessionId(meta.sessionId)) {
    invalid('sessionId');
  }
  if (typeof meta.source !== 'string' || meta.source.length === 0) {
    invalid('source');
  }
  if (typeof meta.adapterId !== 'string' || meta.adapterId.length === 0) {
    invalid('adapterId');
  }
  if (typeof meta.salience !== 'number' || !Number.isFinite(meta.salience)) {
    invalid('salience');
  }
  assertSafeTimestamp(meta.receivedAt, 'receivedAt');
  assertSafeTimestamp(meta.expiresAt, 'expiresAt');
  if (meta.expiresAt <= meta.receivedAt) {
    invalid('expiresAt');
  }
  if (meta.occurredAt !== null) {
    assertSafeTimestamp(meta.occurredAt, 'occurredAt');
  }
}

export function createPerceptionService(options: PerceptionServiceOptions): PerceptionService {
  if (
    typeof options !== 'object' ||
    options === null ||
    typeof options.ports !== 'object' ||
    options.ports === null
  ) {
    invalid('options');
  }
  const { ports } = options;
  const now = options.now ?? Date.now;

  return {
    handleAccepted(meta: AcceptedStimulusMeta): HandleAcceptedResult {
      assertAcceptedMeta(meta);
      const at = now();
      assertSafeTimestamp(at, 'now');
      if (at >= meta.expiresAt) {
        return {
          outcome: null,
          attentionWritten: false,
          encodeScheduled: false,
          reason: 'expired',
        };
      }

      const outcome = ports.evaluateAttention({
        adapterId: meta.adapterId,
        source: meta.source,
        salience: meta.salience,
        receivedAt: meta.receivedAt,
        occurredAt: meta.occurredAt,
        hasSession: meta.sessionId !== null,
      });
      if (!isAttentionOutcome(outcome) || outcome === 'not_evaluated') {
        invalid('outcome');
      }

      const written = ports.writeAttentionOutcome({
        personaId: meta.personaId,
        eventId: meta.eventId,
        outcome,
        at,
      });
      if (!written) {
        return {
          outcome,
          attentionWritten: false,
          encodeScheduled: false,
          reason: 'event_not_accepted',
        };
      }

      if (!isEncodeEligibleOutcome(outcome)) {
        return { outcome, attentionWritten: true, encodeScheduled: false };
      }

      const schedule = computeEncodeSchedule({
        receivedAt: meta.receivedAt,
        expiresAt: meta.expiresAt,
        now: at,
      });
      try {
        ports.enqueueEncodeTask({
          personaId: meta.personaId,
          eventId: meta.eventId,
          scheduledAt: schedule.scheduledAt,
          priority: ENCODE_TASK_PRIORITY,
        });
      } catch {
        return { outcome, attentionWritten: true, encodeScheduled: false, enqueueFailed: true };
      }
      return {
        outcome,
        attentionWritten: true,
        encodeScheduled: true,
        scheduledAt: schedule.scheduledAt,
      };
    },

    async clearSession(input: {
      readonly personaId: PersonaId;
      readonly sessionId: SessionId;
    }): Promise<void> {
      if (typeof input !== 'object' || input === null) {
        invalid('input');
      }
      if (!isPersonaId(input.personaId)) {
        invalid('personaId');
      }
      if (!isSessionId(input.sessionId)) {
        invalid('sessionId');
      }
      await ports.closeSessionResources({
        personaId: input.personaId,
        sessionId: input.sessionId,
        at: now(),
      });
    },
  };
}
