/**
 * @soul-harness/memory-dynamics — SH-013 E7 forgetting transaction.
 *
 * What this package IS:
 *   - single-write-transaction orchestration of forgetting one persona's
 *     subjective memory graph (nodes/fragments/edges/activation_states),
 *     erasure_tombstones, persona epoch+1, followed by WAL truncation;
 *   - explicit key destruction via memory-graph KeyProvider.invalidateDomain;
 *   - synchronous derived-index invalidation port.
 *
 * What this package is NOT:
 *   - no rendering, no dreams, no Archive/Action, no production key hosting;
 *   - no direct SQL or DatabaseSync access (all writes go through persistence);
 *   - no sleep-consolidation behavior until its specification is frozen.
 */

import { isPersonaId, type PersonaId } from '@soul-harness/contracts';
import type { KeyProvider } from '@soul-harness/memory-graph';
import {
  forgetPersonaRecordsInTx,
  isPersistenceError,
  walCheckpointTruncate,
  withWrite,
  type Store,
  type WalCheckpointResult,
} from '@soul-harness/persistence';

import { MemoryDynamicsError } from './errors.js';

const MAX_REASON_CODE_LENGTH = 200;

export interface DerivedIndexInvalidator {
  readonly name?: string;
  invalidatePersona(personaId: PersonaId): void;
}

export interface MemoryDynamicsOptions {
  readonly store: Store;
  readonly keyProvider: Pick<KeyProvider, 'invalidateDomain'>;
  readonly now?: () => number;
  readonly derivedIndexes?: readonly DerivedIndexInvalidator[];
}

export interface ForgetPersonaInput {
  readonly personaId: PersonaId;
  readonly reasonCode?: string | null;
  readonly now?: number;
}

export interface ForgetPersonaResult {
  readonly personaId: PersonaId;
  readonly epoch: number;
  readonly version: number;
  readonly deletedNodes: number;
  readonly deletedFragments: number;
  readonly deletedEdges: number;
  readonly clearedActivationStates: number;
  readonly tombstonesWritten: number;
  readonly checkpoint: WalCheckpointResult;
  readonly invalidatedKeys: number;
  readonly invalidatedDerivedIndexes: number;
}

export interface MemoryDynamicsService {
  readonly forgetPersona: (input: ForgetPersonaInput) => ForgetPersonaResult;
}

function invalidArgument(field: string): never {
  throw new MemoryDynamicsError('memory_dynamics_invalid_argument', `invalid ${field}`, {
    details: { field },
  });
}

function readNow(clock: () => number): number {
  const value = clock();
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    !Number.isSafeInteger(value) ||
    value < 0
  ) {
    invalidArgument('now');
  }
  return value;
}

function validateReasonCode(value: unknown): asserts value is string | null | undefined {
  if (value === undefined || value === null) {
    return;
  }
  if (typeof value !== 'string' || value.length > MAX_REASON_CODE_LENGTH) {
    invalidArgument('reasonCode');
  }
}

export function createMemoryDynamics(options: MemoryDynamicsOptions): MemoryDynamicsService {
  if (typeof options !== 'object' || options === null) {
    invalidArgument('options');
  }
  if (typeof options.keyProvider !== 'object' || options.keyProvider === null) {
    invalidArgument('keyProvider');
  }
  if (typeof options.keyProvider.invalidateDomain !== 'function') {
    invalidArgument('keyProvider');
  }
  if (options.now !== undefined && typeof options.now !== 'function') {
    invalidArgument('now');
  }
  if (options.derivedIndexes !== undefined) {
    if (!Array.isArray(options.derivedIndexes)) {
      invalidArgument('derivedIndexes');
    }
    for (const invalidator of options.derivedIndexes) {
      if (
        typeof invalidator !== 'object' ||
        invalidator === null ||
        typeof invalidator.invalidatePersona !== 'function'
      ) {
        invalidArgument('derivedIndexes');
      }
    }
  }

  const store = options.store;
  const keyProvider = options.keyProvider;
  const clock = options.now ?? Date.now;
  const derivedIndexes = options.derivedIndexes ?? [];

  return {
    forgetPersona(input: ForgetPersonaInput): ForgetPersonaResult {
      if (typeof input !== 'object' || input === null) {
        invalidArgument('input');
      }
      if (!isPersonaId(input.personaId)) {
        invalidArgument('personaId');
      }
      validateReasonCode(input.reasonCode);
      const explicitNow = input.now;
      if (explicitNow !== undefined && (!Number.isSafeInteger(explicitNow) || explicitNow < 0)) {
        invalidArgument('now');
      }

      let txResult;
      const clockFailure: { hasError: boolean; error: unknown } = {
        hasError: false,
        error: undefined,
      };
      try {
        txResult = withWrite(store, (tx) => {
          // Default clock sampling happens only after BEGIN IMMEDIATE has
          // acquired the write lock and inside the synchronous callback; the
          // single sampled value feeds every write in the forget transaction.
          let now: number;
          if (explicitNow === undefined) {
            try {
              now = readNow(clock);
            } catch (error) {
              clockFailure.hasError = true;
              clockFailure.error = error;
              throw error;
            }
          } else {
            now = explicitNow;
          }
          return forgetPersonaRecordsInTx(tx, {
            personaId: input.personaId,
            now,
            reasonCode: input.reasonCode ?? null,
          });
        });
      } catch (error) {
        if (clockFailure.hasError && error === clockFailure.error) {
          throw error;
        }
        throw new MemoryDynamicsError(
          'memory_dynamics_invalid_argument',
          'forget transaction failed',
          {
            cause: error,
            ...(isPersistenceError(error) ? { details: { causeCode: error.code } } : {}),
          },
        );
      }
      if (txResult === null) {
        throw new MemoryDynamicsError('memory_dynamics_persona_not_found');
      }

      // SQL rows/tombstones/epoch are committed. Checkpoint must run outside the
      // transaction (SQLite requirement); key and derived invalidation follow
      // synchronously in the same call flow.
      let checkpoint: WalCheckpointResult;
      try {
        checkpoint = walCheckpointTruncate(store);
      } catch (error) {
        throw new MemoryDynamicsError(
          'memory_dynamics_checkpoint_failed',
          'wal_checkpoint(TRUNCATE) failed after forget commit',
          {
            cause: error,
            ...(isPersistenceError(error) ? { details: { causeCode: error.code } } : {}),
          },
        );
      }

      let invalidatedKeys: number;
      try {
        invalidatedKeys = keyProvider.invalidateDomain({
          personaId: input.personaId,
          domain: 'subjective',
        });
      } catch (error) {
        throw new MemoryDynamicsError(
          'memory_dynamics_key_invalidation_failed',
          'subjective key invalidation failed after forget commit',
          { cause: error },
        );
      }

      let invalidatedDerivedIndexes = 0;
      try {
        for (const invalidator of derivedIndexes) {
          invalidator.invalidatePersona(input.personaId);
          invalidatedDerivedIndexes += 1;
        }
      } catch (error) {
        throw new MemoryDynamicsError(
          'memory_dynamics_derived_invalidation_failed',
          'derived index invalidation failed after forget commit',
          { cause: error },
        );
      }

      return {
        personaId: txResult.personaId,
        epoch: txResult.epoch,
        version: txResult.version,
        deletedNodes: txResult.deletedNodes,
        deletedFragments: txResult.deletedFragments,
        deletedEdges: txResult.deletedEdges,
        clearedActivationStates: txResult.clearedActivationStates,
        tombstonesWritten: txResult.tombstonesWritten,
        checkpoint,
        invalidatedKeys,
        invalidatedDerivedIndexes,
      };
    },
  };
}
