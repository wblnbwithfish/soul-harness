/**
 * SH-013 E7C. This is a trusted, process-local observation window, not a wire
 * command. Only complete windows may change subjective numeric metadata.
 */
import {
  isMemoryNodeId,
  isPersonaId,
  type MemoryNodeId,
  type PersonaId,
} from '@soul-harness/contracts';
import {
  createMemoryConsolidationRepository,
  MAX_CONSOLIDATION_NODES,
  type ConsolidationCommitResult,
  type ConsolidationNode,
  type Store,
} from '@soul-harness/persistence';

import { MemoryDynamicsError } from './errors.js';

export interface ConsolidationPolicy {
  readonly recallTrigger: 'activated' | 'rendered';
  readonly cycleMs: number;
  readonly halfLifeMs: number;
  readonly stabilityGain: number;
  readonly accessibilityGain: number;
  readonly fadingThreshold: number;
}

export const DEFAULT_CONSOLIDATION_POLICY: ConsolidationPolicy = Object.freeze({
  recallTrigger: 'rendered',
  cycleMs: 86_400_000,
  halfLifeMs: 604_800_000,
  stabilityGain: 0.1,
  accessibilityGain: 0.1,
  fadingThreshold: 0.2,
});

export interface ConsolidationOptions {
  readonly store: Store;
  readonly personaId: PersonaId;
  readonly policy?: Partial<ConsolidationPolicy>;
  readonly now?: () => number;
}

export interface ConsolidationRecall {
  readonly personaId: PersonaId;
  readonly baseEpoch: number;
  readonly baseVersion: number;
  readonly trigger: ConsolidationPolicy['recallTrigger'];
  readonly nodeIds: readonly MemoryNodeId[];
}

export type ConsolidationResult =
  ConsolidationCommitResult | { readonly status: 'not_due' | 'incomplete' | 'closed' };

export interface ConsolidationWindow {
  readonly status: 'ready';
  readonly personaId: PersonaId;
  readonly baseEpoch: number;
  readonly baseVersion: number;
  readonly startMs: number;
  readonly endMs: number;
  readonly recallTrigger: ConsolidationPolicy['recallTrigger'];
  /** The caller must report only signals from this window's trusted observer. */
  record(signal: ConsolidationRecall): boolean;
  finish(observationsComplete: boolean): ConsolidationResult;
  cancel(): void;
}

export type OpenConsolidationResult =
  ConsolidationWindow | { readonly status: 'not_running' | 'over_limit' | 'overlap' };

function invalid(): never {
  throw new MemoryDynamicsError('memory_dynamics_invalid_argument');
}

function resolvePolicy(overrides: Partial<ConsolidationPolicy> = {}): ConsolidationPolicy {
  if (typeof overrides !== 'object' || overrides === null || Array.isArray(overrides)) invalid();
  const policy = { ...DEFAULT_CONSOLIDATION_POLICY, ...overrides };
  if (
    Object.keys(policy).some((key) => !Object.hasOwn(DEFAULT_CONSOLIDATION_POLICY, key)) ||
    (policy.recallTrigger !== 'activated' && policy.recallTrigger !== 'rendered') ||
    !Number.isSafeInteger(policy.cycleMs) ||
    policy.cycleMs <= 0 ||
    !Number.isSafeInteger(policy.halfLifeMs) ||
    policy.halfLifeMs <= 0
  )
    invalid();
  for (const value of [policy.stabilityGain, policy.accessibilityGain, policy.fadingThreshold]) {
    if (!Number.isFinite(value) || value < 0 || value > 1) invalid();
  }
  return policy;
}

function readTime(clock: () => number, previous: number): number {
  let now: number;
  try {
    now = clock();
  } catch {
    return invalid();
  }
  if (!Number.isSafeInteger(now) || now < previous) invalid();
  return now;
}

function planChanges(
  nodes: ReadonlyMap<MemoryNodeId, ConsolidationNode>,
  recalled: ReadonlySet<MemoryNodeId>,
  policy: ConsolidationPolicy,
): ConsolidationNode[] {
  const factor = 2 ** (-policy.cycleMs / policy.halfLifeMs);
  const changes: ConsolidationNode[] = [];
  for (const node of nodes.values()) {
    const seen = recalled.has(node.nodeId);
    const accessibility = seen
      ? Math.min(1, node.accessibility + policy.accessibilityGain)
      : node.accessibility * factor;
    const stability = seen ? Math.min(1, node.stability + policy.stabilityGain) : node.stability;
    const lifecycle = !seen && accessibility < policy.fadingThreshold ? 'FADING' : 'ACTIVE';
    if (
      accessibility !== node.accessibility ||
      stability !== node.stability ||
      lifecycle !== node.lifecycle
    ) {
      changes.push({ ...node, accessibility, stability, lifecycle });
    }
  }
  return changes;
}

function runTransaction<T>(work: () => T): T {
  try {
    return work();
  } catch {
    // Do not surface SQLite errors, caller data or identifiers to observers.
    throw new MemoryDynamicsError('memory_dynamics_transaction_failed');
  }
}

export function openConsolidationWindow(options: ConsolidationOptions): OpenConsolidationResult {
  const { store, personaId, now = Date.now } = options;
  if (!isPersonaId(personaId) || typeof now !== 'function') invalid();
  const policy = resolvePolicy(options.policy);
  const repo = createMemoryConsolidationRepository(store);
  const snapshot = runTransaction(() => repo.snapshot(personaId));
  if (snapshot.status !== 'ready') return snapshot;
  const { epoch, version, throughMs } = snapshot;
  const nodes = new Map(snapshot.nodes.map((node) => [node.nodeId, node]));
  const recalled = new Set<MemoryNodeId>();
  const startMs = readTime(now, 0);
  if (throughMs !== null && startMs < throughMs) return { status: 'overlap' };
  const endMs = startMs + policy.cycleMs;
  if (!Number.isSafeInteger(endMs)) invalid();

  let lastMs = startMs;
  let closed = false;
  let busy = false;

  function cancel(): void {
    closed = true;
    nodes.clear();
    recalled.clear();
  }

  return {
    status: 'ready',
    personaId,
    baseEpoch: epoch,
    baseVersion: version,
    startMs,
    endMs,
    recallTrigger: policy.recallTrigger,
    cancel,
    record(signal) {
      if (closed || busy) return false;
      busy = true;
      try {
        const { personaId: owner, baseEpoch, baseVersion, trigger, nodeIds } = signal;
        if (
          owner !== personaId ||
          baseEpoch !== epoch ||
          baseVersion !== version ||
          trigger !== policy.recallTrigger ||
          !Array.isArray(nodeIds)
        ) {
          cancel();
          return false;
        }
        const count = nodeIds.length;
        if (!Number.isSafeInteger(count) || count < 0 || count > MAX_CONSOLIDATION_NODES) invalid();
        lastMs = readTime(now, lastMs);
        if (closed || lastMs >= endMs) return false;
        for (let i = 0; i < count; i++) {
          const id: unknown = nodeIds[i];
          if (!isMemoryNodeId(id)) invalid();
          if (nodes.has(id)) recalled.add(id);
        }
        return !closed;
      } catch {
        cancel();
        return invalid();
      } finally {
        busy = false;
      }
    },
    finish(observationsComplete) {
      if (closed || busy) return { status: 'closed' };
      if (observationsComplete !== true) {
        cancel();
        return { status: 'incomplete' };
      }
      busy = true;
      try {
        lastMs = readTime(now, lastMs);
        if (closed) return { status: 'closed' };
        if (lastMs < endMs) return { status: 'not_due' };
        const changes = planChanges(nodes, recalled, policy);
        cancel();
        return runTransaction(() =>
          repo.commit({
            personaId,
            expectedEpoch: epoch,
            expectedVersion: version,
            startMs,
            endMs,
            changes,
          }),
        );
      } catch (error) {
        cancel();
        throw error;
      } finally {
        busy = false;
      }
    },
  };
}
