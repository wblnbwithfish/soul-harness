/**
 * Trusted, caller-driven SH-015 association. No implicit timer, write,
 * fragment access, or shared state with the stateless E6 read path.
 */
import {
  createAssociationSession,
  type AssociationOptions,
  type AssociationSession,
  type AssociationTick,
  type AssociationFrame,
} from '@soul-harness/activation';
import type { PersonaId, PersonaEpoch } from '@soul-harness/contracts';
import { openAssociationSnapshot, type Store } from '@soul-harness/persistence';
import { RuntimeError } from '../errors.js';

export interface MemoryAssociationOptions extends AssociationOptions {
  readonly store: Store;
  readonly personaId: PersonaId;
}

export interface MemoryAssociation extends AssociationSession {
  readonly status: 'ready';
  readonly personaId: PersonaId;
  readonly baseEpoch: PersonaEpoch;
  readonly baseVersion: number;
}

export type OpenAssociationResult =
  MemoryAssociation | { readonly status: 'not_running' | 'over_limit' | 'stale' };

export function openMemoryAssociation(options: MemoryAssociationOptions): OpenAssociationResult {
  const { store, personaId, explorationSeed } = options;
  const snapshot = openAssociationSnapshot(store, personaId);
  if (snapshot.status !== 'ready') return snapshot;
  return sessionForProjection(snapshot, explorationSeed);
}

export type ReadyProjection = Extract<
  ReturnType<typeof openAssociationSnapshot>,
  { status: 'ready' }
>;

// Reuse the same committed projection for context validation and propagation.
export function sessionForProjection(
  snapshot: ReadyProjection,
  explorationSeed?: number,
): MemoryAssociation {
  const { personaId } = snapshot;
  const engine = createAssociationSession(
    snapshot,
    explorationSeed === undefined ? {} : { explorationSeed },
  );
  let current: (() => boolean) | undefined = snapshot.isCurrent;
  let busy = false;
  function dispose(): void {
    current = undefined;
    engine.dispose();
  }
  function check(): void {
    try {
      if (!current?.()) throw new RuntimeError('version_conflict', 'association snapshot expired');
    } catch (error) {
      dispose();
      throw error;
    }
  }
  return {
    status: 'ready',
    personaId,
    baseEpoch: snapshot.baseEpoch,
    baseVersion: snapshot.baseVersion,
    get closed() {
      return engine.closed;
    },
    step(tick: AssociationTick): AssociationFrame {
      if (busy || engine.closed)
        throw new RuntimeError('closed', 'association session unavailable');
      busy = true;
      try {
        check();
        const frame = engine.step(tick);
        // Another connection may have committed a forget during computation.
        // Never publish any part of a frame that failed the final fence.
        check();
        return frame;
      } finally {
        busy = false;
      }
    },
    dispose,
  };
}
