/**
 * @soul-harness/memory-dynamics — SH-013 E7 forgetting transaction.
 *
 * What this package IS:
 *   - single-write-transaction orchestration of forgetting one persona's
 *     subjective memory graph (nodes/fragments/edges/activation_states),
 *     erasure_tombstones, persona epoch+1, key retirement and aftercare enqueue;
 *   - post-commit D3 orchestration (key -> derived -> checkpoint) with
 *     independent attempts, exact key destruction through the B1 ledger state
 *     machine and durable aftercare settlement;
 *   - synchronous derived-index invalidation port.
 *
 * What this package is NOT:
 *   - no rendering, no dreams, no Archive/Action, no production key hosting;
 *   - no direct SQL or DatabaseSync access (all writes go through persistence);
 *   - no sleep-consolidation behavior until its specification is frozen.
 */

import { randomUUID } from 'node:crypto';

import { isPersonaId, type PersonaId } from '@soul-harness/contracts';
import type { KeyProvider } from '@soul-harness/memory-graph';
import {
  createMemoryForgetAftercareRepository,
  forgetPersonaRecordsInTx,
  isPersistenceError,
  walCheckpointTruncate,
  withWrite,
  type Store,
  type WalCheckpointResult,
} from '@soul-harness/persistence';

import { MemoryDynamicsError } from './errors.js';
import {
  createAftercareWorker,
  createKeyLedgerWorker,
  type AftercareWorker,
  type ExactKeyDestructionReport,
  type KeyLedgerWorker,
  type MemoryMaintenanceLogger,
} from './maintenance.js';

const MAX_REASON_CODE_LENGTH = 200;

export interface DerivedIndexInvalidator {
  readonly name?: string;
  invalidatePersona(personaId: PersonaId): void;
}

export interface MemoryDynamicsOptions {
  readonly store: Store;
  /** Exact-pointer key destruction only; domain-wide invalidation is forbidden. */
  readonly keyProvider: Pick<KeyProvider, 'invalidate'>;
  readonly now?: () => number;
  readonly derivedIndexes?: readonly DerivedIndexInvalidator[];
  /** Optional metadata-only maintenance logger; failures never alter outcomes. */
  readonly logger?: MemoryMaintenanceLogger;
  readonly workerId?: string;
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

function errorCodeOf(error: unknown): string {
  if (
    typeof error === 'object' &&
    error !== null &&
    typeof (error as { code?: unknown }).code === 'string' &&
    /^[a-z][a-z0-9_]{1,63}$/u.test((error as { code: string }).code)
  ) {
    return (error as { code: string }).code;
  }
  return 'internal_error';
}

function safeLog(
  logger: MemoryMaintenanceLogger | undefined,
  level: keyof MemoryMaintenanceLogger,
  event: string,
  fields: Record<string, string | number | boolean | null>,
): void {
  if (logger === undefined) {
    return;
  }
  try {
    logger[level](event, fields);
  } catch {
    // Diagnostics must never alter the maintenance outcome.
  }
}

export function createMemoryDynamics(options: MemoryDynamicsOptions): MemoryDynamicsService {
  if (typeof options !== 'object' || options === null) {
    invalidArgument('options');
  }
  if (typeof options.keyProvider !== 'object' || options.keyProvider === null) {
    invalidArgument('keyProvider');
  }
  if (typeof options.keyProvider.invalidate !== 'function') {
    invalidArgument('keyProvider');
  }
  if (options.now !== undefined && typeof options.now !== 'function') {
    invalidArgument('now');
  }
  if (
    options.logger !== undefined &&
    (typeof options.logger !== 'object' ||
      options.logger === null ||
      typeof options.logger.info !== 'function' ||
      typeof options.logger.warn !== 'function' ||
      typeof options.logger.error !== 'function')
  ) {
    invalidArgument('logger');
  }
  if (
    options.workerId !== undefined &&
    (typeof options.workerId !== 'string' ||
      options.workerId.length === 0 ||
      options.workerId.length > 200)
  ) {
    invalidArgument('workerId');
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
  const logger = options.logger;

  // Runtime workers share the exact B1 claim/lease/fencing protocols. The
  // immediate post-commit path and later recovery use the same repositories
  // and state transitions; only the candidate selection is narrowed.
  const workerBase = options.workerId ?? `memory-dynamics:${randomUUID()}`;
  const keyLedgerWorker: KeyLedgerWorker = createKeyLedgerWorker({
    store,
    keyProvider,
    now: clock,
    workerId: `${workerBase}:key`,
    ...(logger === undefined ? {} : { logger }),
  });
  const aftercareWorker: AftercareWorker = createAftercareWorker({
    store,
    now: clock,
    workerId: `${workerBase}:aftercare`,
    hooks: {
      checkpoint: () => walCheckpointTruncate(store),
    },
    ...(logger === undefined ? {} : { logger }),
  });
  const aftercareRepo = createMemoryForgetAftercareRepository(store, { now: clock });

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
        // Ledger inconsistency, persistence failures and unexpected transaction
        // errors are internal failures, never request-argument errors.
        throw new MemoryDynamicsError(
          'memory_dynamics_transaction_failed',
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

      // The forget transaction is committed. Post-commit steps run outside any
      // SQLite transaction, in D3 order: key -> derived -> checkpoint. Each
      // step is attempted independently; one failure never blocks the next.

      // ---- Step 1: exact key destruction (key ledger worker protocol) ----
      let keyReport: ExactKeyDestructionReport;
      try {
        keyReport = keyLedgerWorker.destroyExact({
          personaId: txResult.personaId,
          keyPointers: txResult.retiredKeyPointers,
        });
      } catch (error) {
        keyReport = {
          targets: txResult.retiredKeyPointers.length,
          destroyed: 0,
          invalidated: 0,
          incomplete: txResult.retiredKeyPointers.length,
          failures: txResult.retiredKeyPointers.map((keyPointer) => ({
            keyPointer,
            errorCode: errorCodeOf(error),
          })),
          succeeded: false,
        };
      }
      const keyFailed = !keyReport.succeeded;

      // ---- Step 2: derived index invalidation (each invalidator independent) ----
      let derivedOk = 0;
      const derivedFailures: { readonly name: string; readonly errorCode: string }[] = [];
      let derivedStatus: 'not_applicable' | 'ok' | 'failed';
      if (derivedIndexes.length === 0) {
        derivedStatus = 'not_applicable';
      } else {
        for (const invalidator of derivedIndexes) {
          try {
            invalidator.invalidatePersona(txResult.personaId);
            derivedOk += 1;
          } catch (error) {
            derivedFailures.push({
              name: invalidator.name ?? 'derived',
              errorCode: errorCodeOf(error),
            });
          }
        }
        derivedStatus = derivedFailures.length === 0 ? 'ok' : 'failed';
      }
      const derivedFailed = derivedStatus === 'failed';

      // ---- Step 3: exact aftercare claim + checkpoint + durable settlement ----
      let checkpointResult: WalCheckpointResult | null = null;
      let checkpointStatus: 'ok' | 'failed' = 'failed';
      let checkpointErrorCode: string | null = null;
      let aftercareOutcome = 'not_claimed';
      let aftercareClaimGeneration: number | null = null;
      try {
        const processed = aftercareWorker.processExact({
          personaId: txResult.personaId,
          eraseEpoch: txResult.eraseEpoch,
        });
        aftercareOutcome = processed.outcome;
        aftercareClaimGeneration = processed.claimGeneration;
        if (processed.claimed) {
          const checkpointStep = processed.steps.find((step) => step.step === 'checkpoint');
          if (
            processed.outcome === 'completed' &&
            checkpointStep?.status === 'ok' &&
            processed.checkpointSettled &&
            processed.checkpointResult !== null
          ) {
            checkpointStatus = 'ok';
            checkpointResult = processed.checkpointResult;
          } else if (checkpointStep?.status === 'failed') {
            checkpointErrorCode = checkpointStep.errorCode ?? 'checkpoint_failed';
          } else if (processed.outcome === 'lost_fencing') {
            checkpointErrorCode = 'aftercare_claim_lost';
          } else {
            checkpointErrorCode = 'checkpoint_settlement_failed';
          }
        } else {
          // Exact claim refused: never borrow another task's result. Distinguish
          // an anomalous missing row from a valid lease/backoff held elsewhere.
          let rowExists = false;
          try {
            rowExists = aftercareRepo.get(txResult.personaId, txResult.eraseEpoch) !== null;
          } catch {
            rowExists = false;
          }
          checkpointErrorCode = rowExists ? 'aftercare_claim_unavailable' : 'aftercare_row_missing';
        }
      } catch (error) {
        checkpointErrorCode = errorCodeOf(error);
      }
      const checkpointFailed = checkpointStatus !== 'ok';

      const failedSteps: string[] = [];
      if (keyFailed) failedSteps.push('key');
      if (derivedFailed) failedSteps.push('derived');
      if (checkpointFailed) failedSteps.push('checkpoint');
      const failedStepsSummary = failedSteps.join(',');
      safeLog(logger, failedSteps.length === 0 ? 'info' : 'error', 'memory_forget_post_commit', {
        personaId: txResult.personaId,
        eraseEpoch: txResult.eraseEpoch,
        keyTargets: keyReport.targets,
        keyDestroyed: keyReport.destroyed,
        keyInvalidated: keyReport.invalidated,
        keyIncomplete: keyReport.incomplete,
        keyFailureCount: keyReport.failures.length,
        derivedStatus,
        derivedOk,
        derivedFailureCount: derivedFailures.length,
        checkpointStatus,
        checkpointErrorCode,
        aftercareOutcome,
        aftercareClaimGeneration,
        failedSteps: failedStepsSummary,
      });

      if (failedSteps.length > 0) {
        const details = { failedSteps: failedStepsSummary };
        if (keyFailed) {
          throw new MemoryDynamicsError(
            'memory_dynamics_key_invalidation_failed',
            'exact key destruction failed after forget commit',
            { details },
          );
        }
        if (derivedFailed) {
          throw new MemoryDynamicsError(
            'memory_dynamics_derived_invalidation_failed',
            'derived index invalidation failed after forget commit',
            { details },
          );
        }
        throw new MemoryDynamicsError(
          'memory_dynamics_checkpoint_failed',
          'wal_checkpoint(TRUNCATE) failed after forget commit',
          { details },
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
        checkpoint: checkpointResult as WalCheckpointResult,
        invalidatedKeys: keyReport.invalidated,
        invalidatedDerivedIndexes: derivedOk,
      };
    },
  };
}
