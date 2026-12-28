/**
 * SH-013 E7C. Runtime brackets a single, explicitly observed interval.
 * No daemon timer, implicit writes on read, or plaintext capture in receipts.
 */
import type { MemoryNodeId, MemoryReadResponse } from '@soul-harness/contracts';
import {
  openConsolidationWindow,
  type ConsolidationOptions,
  type ConsolidationResult,
  type ConsolidationWindow,
  type OpenConsolidationResult,
} from '@soul-harness/memory-dynamics';
import { MAX_CONSOLIDATION_NODES } from '@soul-harness/persistence';

import { RuntimeError } from '../errors.js';
import { MemoryReadError } from './read-errors.js';
import type { MemoryReadService, ReadMemoryInput } from './read-service.js';

export interface ObservedConsolidationOptions extends ConsolidationOptions {
  readonly reader: Pick<MemoryReadService, 'read'>;
}

export interface ObservedMemoryRead {
  readonly response: MemoryReadResponse;
  /** Report once, including [] if nothing was rendered. Absent for activation-only windows. */
  readonly rendered?: (ids: readonly MemoryNodeId[]) => boolean;
}

export interface ObservedConsolidation extends Pick<
  ConsolidationWindow,
  'status' | 'personaId' | 'baseEpoch' | 'baseVersion' | 'startMs' | 'endMs' | 'recallTrigger'
> {
  read(input: ReadMemoryInput): ObservedMemoryRead;
  finish(observationsComplete: boolean): ConsolidationResult;
  cancel(): void;
}

export type BeginConsolidationResult =
  Exclude<OpenConsolidationResult, ConsolidationWindow> | ObservedConsolidation;

const MAX_PENDING_READS = 64;

function closedError(): RuntimeError {
  return new RuntimeError('closed', 'consolidation observation is unavailable');
}

export function beginObservedConsolidation(
  options: ObservedConsolidationOptions,
): BeginConsolidationResult {
  const { reader } = options;
  if (!reader || typeof reader.read !== 'function') {
    throw new RuntimeError('invalid_argument', 'a bound subjective memory reader is required');
  }
  const opened = openConsolidationWindow(options);
  if (opened.status !== 'ready') return opened;
  const cycle = opened;
  const { personaId, baseEpoch, baseVersion, startMs, endMs, recallTrigger } = cycle;
  const pending = new Map<symbol, ReadonlySet<MemoryNodeId>>();
  let pendingIds = 0;
  let closed = false;
  let busy = false;

  function cancel(): void {
    closed = true;
    pending.clear();
    pendingIds = 0;
    cycle.cancel();
  }

  // This closure retains a token, never the response or its ephemeral fragments.
  function receipt(token: symbol): (ids: readonly MemoryNodeId[]) => boolean {
    return (ids) => {
      const allowed = pending.get(token);
      if (closed || busy || !allowed) return false;
      busy = true;
      try {
        if (!Array.isArray(ids)) throw closedError();
        const count = ids.length;
        if (!Number.isSafeInteger(count) || count < 0 || count > MAX_CONSOLIDATION_NODES)
          throw closedError();
        const selected: MemoryNodeId[] = [];
        for (let i = 0; i < count; i++) {
          const id: MemoryNodeId = ids[i];
          if (!allowed.has(id)) throw closedError();
          selected.push(id);
        }
        pending.delete(token);
        pendingIds -= allowed.size;
        if (
          !cycle.record({
            personaId,
            baseEpoch,
            baseVersion,
            trigger: 'rendered',
            nodeIds: selected,
          })
        ) {
          throw closedError();
        }
        return true;
      } catch {
        cancel();
        return false;
      } finally {
        busy = false;
      }
    };
  }

  return {
    status: 'ready',
    personaId,
    baseEpoch,
    baseVersion,
    startMs,
    endMs,
    recallTrigger,
    cancel,
    read(input) {
      if (closed || busy) throw closedError();
      busy = true;
      try {
        if (input.boundPersonaId !== personaId) throw new MemoryReadError('untrusted_source');
        const response = reader.read({ boundPersonaId: personaId, body: input.body });
        const { activeSet } = response;
        if (
          closed ||
          activeSet.personaId !== personaId ||
          activeSet.baseEpoch !== baseEpoch ||
          response.baseVersion !== baseVersion
        )
          throw closedError();

        const nodeIds = activeSet.nodes.map((node) => node.nodeId);
        if (
          !cycle.record({
            personaId,
            baseEpoch,
            baseVersion,
            trigger: recallTrigger,
            nodeIds: recallTrigger === 'activated' ? nodeIds : [],
          })
        )
          throw closedError();
        if (recallTrigger === 'activated') return { response };

        // Bound in-flight renderer state even when a caller drops its receipts.
        if (
          pending.size >= MAX_PENDING_READS ||
          pendingIds + nodeIds.length > MAX_CONSOLIDATION_NODES
        ) {
          throw closedError();
        }
        const token = Symbol();
        const allowed = new Set(nodeIds);
        pending.set(token, allowed);
        pendingIds += allowed.size;
        return { response, rendered: receipt(token) };
      } catch (error) {
        cancel();
        if (error instanceof MemoryReadError) throw error;
        throw closedError();
      } finally {
        busy = false;
      }
    },
    finish(observationsComplete) {
      if (closed || busy) return { status: 'closed' };
      busy = true;
      try {
        const result = cycle.finish(observationsComplete === true && pending.size === 0);
        if (result.status !== 'not_due') cancel();
        return result;
      } catch (error) {
        cancel();
        throw error;
      } finally {
        busy = false;
      }
    },
  };
}
