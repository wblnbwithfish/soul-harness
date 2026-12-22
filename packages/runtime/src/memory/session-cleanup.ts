/**
 * SH-013 E5 session-close cleanup (S6 = C-A).
 *
 * Called from the perception `clearSession` path (via the Ingress optional
 * hook). It cancels queued/paused `stimulus.encode` tasks for the session's
 * events and resolves any in-flight proposal waiters; running tasks finish
 * without writing. No HTTP route and no production session-close entry are
 * added here.
 */

import { isEventId, isPersonaId, isSessionId, isTaskId } from '@soul-harness/contracts';
import type { EventId, PersonaId, SessionId, TaskId } from '@soul-harness/contracts';
import { MAX_LIST_LIMIT, createRepositories, type Store } from '@soul-harness/persistence';

import { readClock } from '../clock.js';
import type { RuntimeLogger } from '../persona/lifecycle.js';
import type { MemoryEncodeSubmitter } from './submitter.js';

const PAGE_SIZE = MAX_LIST_LIMIT;

export interface SessionCleanupOptions {
  readonly store: Store;
  readonly logger: RuntimeLogger;
  readonly submitter: Pick<MemoryEncodeSubmitter, 'cancelWaitersForEvent'>;
  readonly now?: () => number;
}

export interface CancelSessionInput {
  readonly personaId: PersonaId;
  readonly sessionId: SessionId;
  /** Extra event ids discovered by the Ingress close path. */
  readonly eventIds?: readonly EventId[];
}

export interface CancelSessionResult {
  readonly eventIds: readonly EventId[];
  readonly cancelledTaskIds: readonly TaskId[];
  readonly cancelledWaiterEventIds: readonly EventId[];
}

export interface MemoryEncodeSessionCleanup {
  cancelSession(input: CancelSessionInput): CancelSessionResult;
}

function safeLog(
  logger: RuntimeLogger,
  event: string,
  fields: Readonly<Record<string, string | number | boolean | null>>,
): void {
  try {
    logger.info(event, fields);
  } catch {
    // Diagnostics never alter cleanup.
  }
}

export function createMemoryEncodeSessionCleanup(
  options: SessionCleanupOptions,
): MemoryEncodeSessionCleanup {
  const repos = createRepositories(options.store);
  const clock = options.now ?? Date.now;

  function collectSessionEventIds(input: CancelSessionInput): Set<EventId> {
    const ids = new Set<EventId>();
    for (const eventId of input.eventIds ?? []) {
      if (isEventId(eventId)) {
        ids.add(eventId);
      }
    }
    for (const status of ['accepted', 'expired'] as const) {
      let afterId: EventId | undefined;
      for (;;) {
        const page = repos.events.listPageByPersonaStatus({
          personaId: input.personaId,
          status,
          limit: PAGE_SIZE,
          ...(afterId === undefined ? {} : { afterId }),
        });
        for (const row of page) {
          if (row.sessionId === input.sessionId) {
            ids.add(row.id);
          }
        }
        if (page.length < PAGE_SIZE) {
          break;
        }
        const last = page[page.length - 1];
        if (last === undefined) {
          break;
        }
        afterId = last.id;
      }
    }
    return ids;
  }

  function cancelSession(input: CancelSessionInput): CancelSessionResult {
    if (typeof input !== 'object' || input === null) {
      throw new Error('cancelSession input must be an object');
    }
    if (!isPersonaId(input.personaId)) {
      throw new Error('personaId must be a valid PersonaId');
    }
    if (!isSessionId(input.sessionId)) {
      throw new Error('sessionId must be a valid SessionId');
    }
    const at = readClock(clock);
    const eventIds = collectSessionEventIds(input);

    const cancelledWaiterEventIds: EventId[] = [];
    for (const eventId of eventIds) {
      if (options.submitter.cancelWaitersForEvent(input.personaId, eventId) > 0) {
        cancelledWaiterEventIds.push(eventId);
      }
    }

    const cancelledTaskIds: TaskId[] = [];
    for (const state of ['queued', 'paused'] as const) {
      let afterId: TaskId | undefined;
      for (;;) {
        const page = repos.tasks.listPageByPersonaState({
          personaId: input.personaId,
          state,
          limit: PAGE_SIZE,
          ...(afterId === undefined ? {} : { afterId }),
        });
        for (const task of page) {
          const rawEventId = task.payloadJson?.['eventId'];
          if (!isEventId(rawEventId) || !eventIds.has(rawEventId)) {
            continue;
          }
          const updated = repos.tasks.setTaskState({
            id: task.id,
            personaId: input.personaId,
            expectedState: state,
            nextState: 'cancelled',
            at,
          });
          if (updated !== null) {
            cancelledTaskIds.push(task.id);
          }
        }
        if (page.length < PAGE_SIZE) {
          break;
        }
        const last = page[page.length - 1];
        if (last === undefined || !isTaskId(last.id)) {
          break;
        }
        afterId = last.id;
      }
    }

    safeLog(options.logger, 'memory_encode_session_cleared', {
      personaId: input.personaId,
      sessionId: input.sessionId,
      eventCount: eventIds.size,
      cancelledTaskCount: cancelledTaskIds.length,
      cancelledWaiterCount: cancelledWaiterEventIds.length,
    });

    return {
      eventIds: [...eventIds],
      cancelledTaskIds,
      cancelledWaiterEventIds,
    };
  }

  return { cancelSession };
}
