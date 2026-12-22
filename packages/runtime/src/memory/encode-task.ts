/**
 * SH-013 E5 `stimulus.encode` scheduler handler (D5, DP4=A).
 *
 * The handler does not call an adapter itself. It waits (bounded by the
 * remaining event TTL and the per-attempt wait) for the external adapter's
 * `POST /v1/memory/propose` to settle through the submitter's in-memory
 * waiters. Success / duplicate / stale / cancelled all complete the task;
 * timeout or a rejected proposal throws so the existing Scheduler applies its
 * bounded retry policy. After TTL expiry the handler completes without
 * waiting, so retries inherently stop.
 *
 * No text or proposal content is logged or placed in the task payload.
 */

import { isAttentionOutcome, isEventId, isPersonaId } from '@soul-harness/contracts';
import type { EventId, PersonaId } from '@soul-harness/contracts';
import { createRepositories, type EventRow, type Store } from '@soul-harness/persistence';

import { readClock } from '../clock.js';
import type { RuntimeLogger } from '../persona/lifecycle.js';
import type { TaskHandler, TaskHandlerContext } from '../scheduler/scheduler.js';
import {
  MEMORY_ENCODE_ATTEMPT_WAIT_MS,
  MEMORY_ENCODE_ATTENTION_OUTCOMES,
  MEMORY_ENCODE_TASK_KIND,
} from './constants.js';
import type { MemoryEncodeSubmitter } from './submitter.js';

export interface EncodeTaskHandlerOptions {
  readonly store: Store;
  readonly submitter: Pick<MemoryEncodeSubmitter, 'waitForProposal'>;
  readonly logger: RuntimeLogger;
  readonly bufferTtlMs: number;
  /** Optional per-source TTL override; defaults to `bufferTtlMs`. */
  readonly ttlMsForSource?: (source: EventRow['source']) => number;
  /** Test/assembly seam; default `MEMORY_ENCODE_ATTEMPT_WAIT_MS` (30s). */
  readonly waitTimeoutMs?: number;
  readonly now?: () => number;
}

function safeLog(
  logger: RuntimeLogger,
  level: 'debug' | 'info' | 'warn' | 'error',
  event: string,
  fields: Readonly<Record<string, string | number | boolean | null>>,
): void {
  try {
    logger[level](event, fields);
  } catch {
    // Diagnostics never alter task settlement.
  }
}

function attentionAllowsEncoding(value: unknown): boolean {
  return (
    isAttentionOutcome(value) &&
    (MEMORY_ENCODE_ATTENTION_OUTCOMES as readonly string[]).includes(value)
  );
}

export function createEncodeTaskHandler(options: EncodeTaskHandlerOptions): TaskHandler {
  if (typeof options !== 'object' || options === null) {
    throw new Error('encode task handler options must be an object');
  }
  if (!Number.isSafeInteger(options.bufferTtlMs) || options.bufferTtlMs < 1) {
    throw new Error('bufferTtlMs must be a positive safe integer');
  }
  const waitTimeoutMs = options.waitTimeoutMs ?? MEMORY_ENCODE_ATTEMPT_WAIT_MS;
  if (!Number.isSafeInteger(waitTimeoutMs) || waitTimeoutMs < 1) {
    throw new Error('waitTimeoutMs must be a positive safe integer');
  }
  const repos = createRepositories(options.store);
  const clock = options.now ?? Date.now;

  return async function handleStimulusEncode(
    task: Parameters<TaskHandler>[0],
    _context: TaskHandlerContext,
  ): Promise<void> {
    if (task.kind !== MEMORY_ENCODE_TASK_KIND) {
      return;
    }
    const rawEventId = task.payloadJson?.['eventId'];
    if (!isEventId(rawEventId) || !isPersonaId(task.personaId)) {
      safeLog(options.logger, 'warn', 'memory_encode_task_invalid_payload', {
        taskId: task.id,
        personaId: task.personaId,
      });
      return;
    }
    const eventId: EventId = rawEventId;
    const personaId: PersonaId = task.personaId;

    let now: number;
    try {
      now = readClock(clock);
    } catch {
      throw new Error('memory encode task clock failed');
    }

    const event = repos.events.getById({ personaId, id: eventId });
    if (event === null) {
      safeLog(options.logger, 'info', 'memory_encode_task_skipped', {
        taskId: task.id,
        personaId,
        eventId,
        reason: 'event_missing',
      });
      return;
    }
    if (event.status !== 'accepted') {
      safeLog(options.logger, 'info', 'memory_encode_task_skipped', {
        taskId: task.id,
        personaId,
        eventId,
        reason: 'event_not_accepted',
      });
      return;
    }
    if (event.archiveState !== 'none') {
      safeLog(options.logger, 'info', 'memory_encode_task_skipped', {
        taskId: task.id,
        personaId,
        eventId,
        reason: 'archive_not_none',
      });
      return;
    }
    if (!attentionAllowsEncoding(event.attentionOutcome)) {
      safeLog(options.logger, 'info', 'memory_encode_task_skipped', {
        taskId: task.id,
        personaId,
        eventId,
        reason: 'attention_ineligible',
      });
      return;
    }

    let ttlMs = options.bufferTtlMs;
    if (options.ttlMsForSource !== undefined) {
      const override = options.ttlMsForSource(event.source);
      if (!Number.isSafeInteger(override) || override < 1) {
        throw new Error('memory encode task ttl configuration is invalid');
      }
      ttlMs = override;
    }
    const remaining = event.receivedAt + ttlMs - now;
    if (remaining <= 0) {
      safeLog(options.logger, 'info', 'memory_encode_task_skipped', {
        taskId: task.id,
        personaId,
        eventId,
        reason: 'ttl_expired',
      });
      return;
    }

    const waitMs = Math.min(remaining, waitTimeoutMs);
    safeLog(options.logger, 'debug', 'memory_encode_task_waiting', {
      taskId: task.id,
      personaId,
      eventId,
      attempt: task.attempt,
      waitMs,
    });

    const outcome = await options.submitter.waitForProposal({
      personaId,
      eventId,
      timeoutMs: waitMs,
    });

    if (outcome === 'settled' || outcome === 'stale' || outcome === 'cancelled') {
      safeLog(options.logger, 'info', 'memory_encode_task_settled', {
        taskId: task.id,
        personaId,
        eventId,
        attempt: task.attempt,
        outcome,
      });
      return;
    }

    safeLog(options.logger, 'warn', 'memory_encode_task_retry', {
      taskId: task.id,
      personaId,
      eventId,
      attempt: task.attempt,
      outcome,
    });
    throw new Error('memory encode attempt did not receive a proposal in time');
  };
}
