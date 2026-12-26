/**
 * SH-013 E7.R1-B1 key-ownership and aftercare maintenance workers.
 *
 * Scope: ledger reclaim/destruction protocol, fenced failure recovery,
 * structured health/log exposure, and the aftercare lease/backoff/D3 protocol.
 * Daemon wiring of forget orchestration and startup reconciliation belongs to
 * R1-C; this module only provides the workers and the shared claim path.
 */

import { randomUUID } from 'node:crypto';

import type { PersonaId } from '@soul-harness/contracts';
import type { KeyProvider } from '@soul-harness/memory-graph';
import type {
  AftercareRow,
  AftercareStep,
  AftercareStepsPending,
  KeyLedgerTraceInfo,
  MemoryForgetAftercareRepository,
  MemoryKeyLedgerRepository,
  MemoryKeyLedgerRow,
  Store,
  WalCheckpointResult,
} from '@soul-harness/persistence';
import {
  AFTERCARE_BACKOFF_BASE_MS,
  AFTERCARE_BACKOFF_MAX_MS,
  AFTERCARE_DEFAULT_LEASE_MS,
  AFTERCARE_STEP_ORDER,
  createMemoryForgetAftercareRepository,
  createMemoryKeyLedgerRepository,
} from '@soul-harness/persistence';

import { MemoryDynamicsError } from './errors.js';

export interface MaintenanceLogFields {
  readonly [key: string]: string | number | boolean | null;
}

export interface MemoryMaintenanceLogger {
  info(event: string, fields?: MaintenanceLogFields): void;
  warn(event: string, fields?: MaintenanceLogFields): void;
  error(event: string, fields?: MaintenanceLogFields): void;
}

export interface KeyLedgerHealthAlert {
  readonly personaId: string;
  readonly keyPointer: string;
  readonly state: string;
  readonly attempts: number;
  readonly lastErrorCode: string | null;
  readonly reason: string;
}

export interface KeyLedgerHealth {
  readonly counts: Readonly<Record<string, number>>;
  readonly longTermFailures: readonly KeyLedgerHealthAlert[];
  readonly blockedStaged: readonly KeyLedgerHealthAlert[];
}

export interface KeyLedgerWorkerOptions {
  readonly store: Store;
  readonly keyProvider: Pick<KeyProvider, 'invalidate'>;
  readonly now?: () => number;
  readonly workerId?: string;
  readonly claimLeaseMs?: number;
  readonly maxItemsPerRun?: number;
  readonly attemptsAlertThreshold?: number;
  readonly trace?: (event: string, info?: KeyLedgerTraceInfo) => void;
  readonly logger?: MemoryMaintenanceLogger;
}

export interface KeyLedgerWorkerReport {
  readonly reclaimedOrphans: number;
  readonly orphanDestroyed: number;
  readonly contentDestroyed: number;
  readonly failed: number;
  readonly lostFencing: number;
  readonly blockedStaged: number;
}

export interface ExactKeyDestructionInput {
  readonly personaId: PersonaId;
  readonly keyPointers: readonly string[];
}

export interface ExactKeyDestructionFailure {
  readonly keyPointer: string;
  readonly errorCode: string;
}

export interface ExactKeyDestructionReport {
  /** Distinct target pointers processed in this call. */
  readonly targets: number;
  /** Target pointers verified `destroyed` after this call. */
  readonly destroyed: number;
  /** Pointers the provider actually removed in this call (absent = 0). */
  readonly invalidated: number;
  /** Target pointers not verified `destroyed` (never reported as success). */
  readonly incomplete: number;
  /** Complete failure set with stable internal error codes. */
  readonly failures: readonly ExactKeyDestructionFailure[];
  readonly succeeded: boolean;
}

function safeLog(
  logger: MemoryMaintenanceLogger | undefined,
  level: keyof MemoryMaintenanceLogger,
  event: string,
  fields: MaintenanceLogFields,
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

function readNow(clock: () => number): number {
  const value = clock();
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new MemoryDynamicsError('memory_dynamics_invalid_argument', undefined, {
      details: { field: 'now' },
    });
  }
  return value;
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
  return 'invalidate_failed';
}

export interface KeyLedgerWorker {
  runOnce(): KeyLedgerWorkerReport;
  /** Exact post-commit destruction of one persona's retired content keys. */
  destroyExact(input: ExactKeyDestructionInput): ExactKeyDestructionReport;
  health(): KeyLedgerHealth;
}

export function createKeyLedgerWorker(options: KeyLedgerWorkerOptions): KeyLedgerWorker {
  if (typeof options !== 'object' || options === null) {
    throw new MemoryDynamicsError('memory_dynamics_invalid_argument', undefined, {
      details: { field: 'options' },
    });
  }
  const clock = options.now ?? Date.now;
  const workerId = options.workerId ?? `key-ledger-worker:${randomUUID()}`;
  const leaseMs = options.claimLeaseMs;
  const maxItems = options.maxItemsPerRun ?? 100;
  const threshold = options.attemptsAlertThreshold ?? 5;
  const ledger: MemoryKeyLedgerRepository = createMemoryKeyLedgerRepository(options.store, {
    now: clock,
    ...(options.trace === undefined ? {} : { trace: options.trace as never }),
  });
  const keyProvider = options.keyProvider;
  const logger = options.logger;

  function destroyClaimed(
    personaId: string,
    keyPointer: string,
    claimGeneration: number,
    origin: 'orphan' | 'content',
  ): 'destroyed' | 'failed' | 'lost_fencing' {
    try {
      // I-K3: invalidate is idempotent; `false` (already absent) is success.
      keyProvider.invalidate({
        personaId: personaId as never,
        domain: 'subjective',
        keyPointer: keyPointer as never,
      });
    } catch (error) {
      const code = errorCodeOf(error);
      const failed =
        origin === 'orphan'
          ? ledger.failReclaiming({
              personaId: personaId as never,
              keyPointer,
              claimGeneration,
              workerId,
              errorCode: code,
            })
          : ledger.failDestroying({
              personaId: personaId as never,
              keyPointer,
              claimGeneration,
              workerId,
              errorCode: code,
            });
      safeLog(logger, 'error', 'memory_key_destroy_failed', {
        personaId,
        claimGeneration,
        origin,
        errorCode: code,
        fencedWriteAccepted: failed,
      });
      return 'failed';
    }
    const completed =
      origin === 'orphan'
        ? ledger.completeReclaiming({
            personaId: personaId as never,
            keyPointer,
            claimGeneration,
            workerId,
          })
        : ledger.completeDestroying({
            personaId: personaId as never,
            keyPointer,
            claimGeneration,
            workerId,
          });
    if (!completed) {
      safeLog(logger, 'warn', 'memory_key_destroy_lost_fencing', {
        personaId,
        claimGeneration,
        origin,
      });
      return 'lost_fencing';
    }
    safeLog(logger, 'info', 'memory_key_destroyed', {
      personaId,
      claimGeneration,
      origin,
    });
    return 'destroyed';
  }

  function scanHealth(): KeyLedgerHealth {
    const counts: Record<string, number> = ledger.countByState();
    const now = readNow(clock);
    const longTermFailures: KeyLedgerHealthAlert[] = [];
    const blockedStaged: KeyLedgerHealthAlert[] = [];
    for (const state of ['pending_destroy', 'destroying', 'reclaiming'] as const) {
      for (const row of ledger.listByState(state, 500)) {
        if (row.attemptCount >= threshold) {
          longTermFailures.push({
            personaId: row.personaId,
            keyPointer: row.keyPointer,
            state: row.state,
            attempts: row.attemptCount,
            lastErrorCode: row.lastErrorCode,
            reason: 'attempts_threshold_reached',
          });
        }
      }
    }
    for (const row of ledger.listByState('staged', 500)) {
      if (row.reservationExpiresAt !== null && row.reservationExpiresAt < now) {
        // Worker scans cannot see content references directly; if a staged row
        // is expired but still referenced, reclaim acquisition will refuse it.
        // Exposure happens on the worker's blocked counter and here when an
        // operator asks for health: re-checking is done by the next run.
        blockedStaged.push({
          personaId: row.personaId,
          keyPointer: row.keyPointer,
          state: row.state,
          attempts: row.attemptCount,
          lastErrorCode: row.lastErrorCode,
          reason: 'staged_lease_expired_pending_check',
        });
      }
    }
    return { counts, longTermFailures, blockedStaged };
  }

  function ledgerStateOf(personaId: string, keyPointer: string): string | null {
    try {
      return ledger.getByPointer(personaId as never, keyPointer)?.state ?? null;
    } catch {
      return null;
    }
  }

  function destroyExactTarget(
    personaId: string,
    keyPointer: string,
  ):
    | { status: 'destroyed'; invalidated: boolean }
    | { status: 'failed'; invalidated: boolean; errorCode: string } {
    let row: MemoryKeyLedgerRow | null;
    try {
      row = ledger.getByPointer(personaId as never, keyPointer);
    } catch (error) {
      return { status: 'failed', invalidated: false, errorCode: errorCodeOf(error) };
    }
    if (row === null) {
      return { status: 'failed', invalidated: false, errorCode: 'key_ledger_row_missing' };
    }
    if (row.state === 'destroyed') {
      return { status: 'destroyed', invalidated: false };
    }
    if (row.state !== 'pending_destroy' && row.state !== 'destroying') {
      return { status: 'failed', invalidated: false, errorCode: 'key_ledger_unexpected_state' };
    }
    let claimed: MemoryKeyLedgerRow | null;
    try {
      claimed = ledger.claimDestroy({
        workerId,
        ...(leaseMs === undefined ? {} : { leaseMs }),
        personaId: personaId as never,
        keyPointer,
      });
    } catch (error) {
      return { status: 'failed', invalidated: false, errorCode: errorCodeOf(error) };
    }
    if (claimed === null) {
      // Another worker may have completed this exact row; verify before
      // reporting a failure, but never infer success from global counts.
      if (ledgerStateOf(personaId, keyPointer) === 'destroyed') {
        return { status: 'destroyed', invalidated: false };
      }
      return { status: 'failed', invalidated: false, errorCode: 'key_claim_unavailable' };
    }
    let removed: boolean;
    try {
      // I-K3: exact-pointer invalidate is idempotent; `false` (already absent)
      // is still a successful destruction.
      removed = keyProvider.invalidate({
        personaId: personaId as never,
        domain: 'subjective',
        keyPointer: keyPointer as never,
      });
    } catch (error) {
      const code = errorCodeOf(error);
      let fenced: boolean;
      try {
        fenced = ledger.failDestroying({
          personaId: personaId as never,
          keyPointer,
          claimGeneration: claimed.claimGeneration,
          workerId,
          errorCode: code,
        });
      } catch {
        fenced = false;
      }
      safeLog(logger, 'error', 'memory_key_destroy_failed', {
        personaId,
        claimGeneration: claimed.claimGeneration,
        origin: 'content',
        errorCode: code,
        fencedWriteAccepted: fenced,
      });
      return { status: 'failed', invalidated: false, errorCode: code };
    }
    let completed: boolean;
    try {
      completed = ledger.completeDestroying({
        personaId: personaId as never,
        keyPointer,
        claimGeneration: claimed.claimGeneration,
        workerId,
      });
    } catch (error) {
      safeLog(logger, 'error', 'memory_key_destroy_settlement_failed', {
        personaId,
        claimGeneration: claimed.claimGeneration,
        origin: 'content',
        errorCode: errorCodeOf(error),
      });
      if (ledgerStateOf(personaId, keyPointer) === 'destroyed') {
        return { status: 'destroyed', invalidated: removed };
      }
      return { status: 'failed', invalidated: removed, errorCode: 'key_settlement_failed' };
    }
    if (!completed) {
      if (ledgerStateOf(personaId, keyPointer) === 'destroyed') {
        return { status: 'destroyed', invalidated: removed };
      }
      safeLog(logger, 'warn', 'memory_key_destroy_lost_fencing', {
        personaId,
        claimGeneration: claimed.claimGeneration,
        origin: 'content',
      });
      return { status: 'failed', invalidated: removed, errorCode: 'key_claim_lost' };
    }
    safeLog(logger, 'info', 'memory_key_destroyed', {
      personaId,
      claimGeneration: claimed.claimGeneration,
      origin: 'content',
    });
    return { status: 'destroyed', invalidated: removed };
  }

  return {
    destroyExact(input: ExactKeyDestructionInput): ExactKeyDestructionReport {
      if (typeof input !== 'object' || input === null || !Array.isArray(input.keyPointers)) {
        throw new MemoryDynamicsError('memory_dynamics_invalid_argument', undefined, {
          details: { field: 'keyPointers' },
        });
      }
      const pointers: string[] = [];
      const seen = new Set<string>();
      for (const pointer of input.keyPointers) {
        if (typeof pointer !== 'string') {
          throw new MemoryDynamicsError('memory_dynamics_invalid_argument', undefined, {
            details: { field: 'keyPointers' },
          });
        }
        if (!seen.has(pointer)) {
          seen.add(pointer);
          pointers.push(pointer);
        }
      }
      let destroyed = 0;
      let invalidated = 0;
      const failures: ExactKeyDestructionFailure[] = [];
      for (const keyPointer of pointers) {
        const outcome = destroyExactTarget(input.personaId, keyPointer);
        if (outcome.invalidated) {
          invalidated += 1;
        }
        if (outcome.status === 'destroyed') {
          destroyed += 1;
        } else {
          failures.push({ keyPointer, errorCode: outcome.errorCode });
        }
      }
      return {
        targets: pointers.length,
        destroyed,
        invalidated,
        incomplete: pointers.length - destroyed,
        failures,
        succeeded: destroyed === pointers.length,
      };
    },
    runOnce(): KeyLedgerWorkerReport {
      let reclaimedOrphans = 0;
      let orphanDestroyed = 0;
      let contentDestroyed = 0;
      let failed = 0;
      let lostFencing = 0;
      let blockedStaged = 0;
      let processed = 0;

      const canProcess = (): boolean => processed < maxItems;

      // 1. abandoned rows: explicit release; staged rows: only after lease expiry.
      for (const state of ['abandoned', 'staged'] as const) {
        if (!canProcess()) break;
        const rows = ledger.listByState(state, maxItems);
        for (const row of rows) {
          if (!canProcess()) break;
          const claimed = ledger.acquireOrphanReclaim({
            personaId: row.personaId,
            keyPointer: row.keyPointer,
            workerId,
            ...(leaseMs === undefined ? {} : { leaseMs }),
          });
          if (claimed === null) {
            if (state === 'staged') {
              const now = readNow(clock);
              if (row.reservationExpiresAt !== null && row.reservationExpiresAt < now) {
                blockedStaged += 1;
                safeLog(logger, 'warn', 'memory_key_orphan_reclaim_blocked', {
                  personaId: row.personaId,
                  state: row.state,
                  reason: 'durable_check_or_content_reference',
                });
              }
            }
            continue;
          }
          processed += 1;
          reclaimedOrphans += 1;
          const outcome = destroyClaimed(
            claimed.personaId,
            claimed.keyPointer,
            claimed.claimGeneration,
            'orphan',
          );
          if (outcome === 'destroyed') orphanDestroyed += 1;
          else if (outcome === 'failed') failed += 1;
          else lostFencing += 1;
        }
      }

      // 2. an already-claimed reclaiming lease that expired is taken over.
      while (canProcess()) {
        const claimed = ledger.claimReclaiming({
          workerId,
          ...(leaseMs === undefined ? {} : { leaseMs }),
        });
        if (claimed === null) break;
        processed += 1;
        const outcome = destroyClaimed(
          claimed.personaId,
          claimed.keyPointer,
          claimed.claimGeneration,
          'orphan',
        );
        if (outcome === 'destroyed') orphanDestroyed += 1;
        else if (outcome === 'failed') failed += 1;
        else lostFencing += 1;
      }

      // 3. content keys in pending_destroy / expired destroying.
      while (canProcess()) {
        const claimed = ledger.claimDestroy({
          workerId,
          ...(leaseMs === undefined ? {} : { leaseMs }),
        });
        if (claimed === null) break;
        processed += 1;
        const outcome = destroyClaimed(
          claimed.personaId,
          claimed.keyPointer,
          claimed.claimGeneration,
          'content',
        );
        if (outcome === 'destroyed') contentDestroyed += 1;
        else if (outcome === 'failed') {
          failed += 1;
          // Failure returns the row to pending_destroy (immediately claimable);
          // stop this run instead of hot-looping on the same row.
          break;
        } else {
          lostFencing += 1;
          break;
        }
      }

      const health = scanHealth();
      for (const alert of health.longTermFailures) {
        safeLog(logger, 'error', 'memory_key_long_term_failure', {
          personaId: alert.personaId,
          state: alert.state,
          attempts: alert.attempts,
          lastErrorCode: alert.lastErrorCode,
        });
      }
      return {
        reclaimedOrphans,
        orphanDestroyed,
        contentDestroyed,
        failed,
        lostFencing,
        blockedStaged,
      };
    },
    health(): KeyLedgerHealth {
      return scanHealth();
    },
  };
}

export interface AftercareHooks {
  /** D3 step 1: key invalidation (caller supplies key-provider domain invalidation). */
  readonly invalidateKeys?: (personaId: string) => void;
  /** D3 step 2: persistent derived index invalidation. */
  readonly invalidateDerived?: (personaId: string) => void;
  /**
   * D3 step 3: WAL checkpoint. When the hook returns a real
   * `WalCheckpointResult`-shaped object it is preserved for the caller.
   */
  readonly checkpoint?: () => unknown;
}

export interface AftercareWorkerOptions {
  readonly store: Store;
  readonly hooks: AftercareHooks;
  readonly now?: () => number;
  readonly workerId?: string;
  readonly leaseMs?: number;
  readonly backoffBaseMs?: number;
  readonly backoffMaxMs?: number;
  readonly attemptsAlertThreshold?: number;
  readonly maxTasksPerRun?: number;
  readonly logger?: MemoryMaintenanceLogger;
}

export interface AftercareWorkerReport {
  readonly claimed: number;
  readonly completed: number;
  readonly failed: number;
  readonly lostFencing: number;
  readonly partiallyCleared: number;
}

export interface AftercareHealth {
  readonly total: number;
  readonly longTermFailures: readonly {
    readonly personaId: string;
    readonly eraseEpoch: number;
    readonly attempts: number;
    readonly lastErrorCode: string | null;
  }[];
}

export interface ExactAftercareInput {
  readonly personaId: PersonaId;
  readonly eraseEpoch: number;
}

export interface AftercareStepOutcome {
  readonly step: 'key' | AftercareStep;
  readonly status: 'ok' | 'failed' | 'not_responsible' | 'not_pending';
  readonly errorCode: string | null;
}

export interface AftercareFailure {
  readonly step: 'key' | AftercareStep;
  readonly errorCode: string;
}

export interface ExactAftercareResult {
  readonly claimed: boolean;
  readonly personaId: PersonaId;
  readonly eraseEpoch: number;
  readonly claimGeneration: number | null;
  readonly outcome: 'completed' | 'failed' | 'lost_fencing' | 'not_claimed';
  readonly steps: readonly AftercareStepOutcome[];
  readonly checkpointResult: WalCheckpointResult | null;
  readonly checkpointSettled: boolean;
  readonly stepsCleared: number;
  readonly failures: readonly AftercareFailure[];
}

export interface AftercareWorker {
  runOnce(): AftercareWorkerReport;
  /** Exact claim + processing of one known `(personaId, eraseEpoch)` task. */
  processExact(input: ExactAftercareInput): ExactAftercareResult;
  health(): AftercareHealth;
}

function parseSteps(steps: AftercareStepsPending): readonly AftercareStep[] {
  const set = new Set(steps.split(','));
  return AFTERCARE_STEP_ORDER.filter((step) => set.has(step));
}

function asCheckpointResult(value: unknown): WalCheckpointResult | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const candidate = value as { logFrames?: unknown; checkpointedFrames?: unknown };
  if (typeof candidate.logFrames !== 'number' || typeof candidate.checkpointedFrames !== 'number') {
    return null;
  }
  return { logFrames: candidate.logFrames, checkpointedFrames: candidate.checkpointedFrames };
}

export function createAftercareWorker(options: AftercareWorkerOptions): AftercareWorker {
  if (typeof options !== 'object' || options === null) {
    throw new MemoryDynamicsError('memory_dynamics_invalid_argument', undefined, {
      details: { field: 'options' },
    });
  }
  const clock = options.now ?? Date.now;
  const workerId = options.workerId ?? `aftercare-worker:${randomUUID()}`;
  const leaseMs = options.leaseMs ?? AFTERCARE_DEFAULT_LEASE_MS;
  const backoffBaseMs = options.backoffBaseMs ?? AFTERCARE_BACKOFF_BASE_MS;
  const backoffMaxMs = options.backoffMaxMs ?? AFTERCARE_BACKOFF_MAX_MS;
  const threshold = options.attemptsAlertThreshold ?? 5;
  const maxTasks = options.maxTasksPerRun ?? 100;
  const hooks = options.hooks;
  const logger = options.logger;
  const aftercare: MemoryForgetAftercareRepository = createMemoryForgetAftercareRepository(
    options.store,
    { now: clock },
  );
  const keyLedger = createMemoryKeyLedgerRepository(options.store);

  type D3StepName = 'key' | AftercareStep;
  interface D3StepResult {
    readonly step: D3StepName;
    readonly status: 'ok' | 'failed' | 'not_responsible' | 'not_pending';
    readonly errorCode: string | null;
  }

  function hasRecoverableKeyLedgerRows(personaId: string): boolean {
    // Key destruction failure recovery lives in the key ledger state machine;
    // aftercare only persists derived/checkpoint bits.
    return keyLedger
      .listByPersona(personaId as never, 500)
      .some(
        (entry) =>
          entry.state === 'pending_destroy' ||
          entry.state === 'destroying' ||
          entry.state === 'reclaiming',
      );
  }

  function failTask(
    row: AftercareRow,
    errorCode: string,
    report: { failed: number; lostFencing: number },
  ): void {
    const released = aftercare.fail({
      personaId: row.personaId,
      eraseEpoch: row.eraseEpoch,
      claimGeneration: row.claimGeneration,
      workerId,
      errorCode,
      backoffBaseMs,
      backoffMaxMs,
    });
    if (!released) {
      report.lostFencing += 1;
      safeLog(logger, 'warn', 'memory_aftercare_lost_fencing', {
        personaId: row.personaId,
        eraseEpoch: row.eraseEpoch,
        claimGeneration: row.claimGeneration,
      });
      return;
    }
    report.failed += 1;
    safeLog(logger, 'warn', 'memory_aftercare_step_failed', {
      personaId: row.personaId,
      eraseEpoch: row.eraseEpoch,
      errorCode,
    });
  }

  interface ProcessedOutcome {
    readonly outcome: 'completed' | 'failed' | 'lost_fencing';
    readonly stepsCleared: number;
    readonly steps: readonly D3StepResult[];
    readonly checkpointResult: WalCheckpointResult | null;
    readonly checkpointSettled: boolean;
    readonly failures: readonly AftercareFailure[];
  }

  function processClaimed(row: AftercareRow): ProcessedOutcome {
    const steps = parseSteps(row.stepsPending);
    const results: D3StepResult[] = [];
    let stepsCleared = 0;
    let checkpointResult: WalCheckpointResult | null = null;
    let checkpointSettled = false;
    let lostFencing = false;
    let settlementErrorCode: string | null = null;
    let settlementStep: D3StepName | null = null;
    let rowDeleted = false;

    const lose = (): void => {
      lostFencing = true;
      safeLog(logger, 'warn', 'memory_aftercare_lost_fencing', {
        personaId: row.personaId,
        eraseEpoch: row.eraseEpoch,
        claimGeneration: row.claimGeneration,
      });
    };

    // Worker-level renew: ownership is re-checked with the fenced CAS before
    // each external step and again after the external call returns, before any
    // ownership-dependent settlement. A failed renew abandons the old claim
    // without clearing, completing or failing the task.
    const renew = (): boolean => {
      try {
        return aftercare.renew({
          personaId: row.personaId,
          eraseEpoch: row.eraseEpoch,
          claimGeneration: row.claimGeneration,
          workerId,
        });
      } catch {
        return false;
      }
    };

    // D3 order: key invalidation -> derived invalidation -> WAL checkpoint.
    // §6.2: every step is attempted independently; one failure never skips the
    // remaining steps, and the complete failure set is logged.

    // Step 1: key invalidation. An omitted hook means this caller is not
    // responsible for the key step — it is explicitly recorded as
    // `not_responsible`, never as success. Failure recovery for keys is owned
    // by the key ledger state machine.
    let keyResult: D3StepResult;
    if (hooks.invalidateKeys === undefined) {
      keyResult = { step: 'key', status: 'not_responsible', errorCode: null };
      safeLog(logger, 'warn', 'memory_aftercare_key_step_not_responsible', {
        personaId: row.personaId,
        eraseEpoch: row.eraseEpoch,
      });
    } else if (!renew()) {
      lose();
      return {
        outcome: 'lost_fencing',
        stepsCleared,
        steps: results,
        checkpointResult,
        checkpointSettled,
        failures: [],
      };
    } else {
      try {
        hooks.invalidateKeys(row.personaId);
        keyResult = { step: 'key', status: 'ok', errorCode: null };
      } catch (error) {
        keyResult = { step: 'key', status: 'failed', errorCode: errorCodeOf(error) };
      }
      if (!renew()) {
        results.push(keyResult);
        lose();
        return {
          outcome: 'lost_fencing',
          stepsCleared,
          steps: results,
          checkpointResult,
          checkpointSettled,
          failures: [],
        };
      }
    }
    results.push(keyResult);

    const keyFailed = keyResult.status === 'failed';
    // Evaluate durable key recovery evidence before any persisted step is
    // cleared. If key failed and the ledger has no recoverable state row, the
    // aftercare task itself must not silently disappear when its persisted
    // steps succeed.
    const keyRecoveryInLedger = keyFailed && hasRecoverableKeyLedgerRows(row.personaId);
    if (keyFailed) {
      safeLog(logger, 'error', 'memory_aftercare_key_step_failed', {
        personaId: row.personaId,
        eraseEpoch: row.eraseEpoch,
        errorCode: keyResult.errorCode ?? 'key_invalidate_failed',
        keyRecovery: keyRecoveryInLedger ? 'ledger' : 'aftercare_retained',
      });
    }

    const completedSteps: AftercareStep[] = [];
    const failedSteps = new Set<AftercareStep>();

    for (const step of steps) {
      // Renew before each external step; a lost claim must not run further
      // ownership-dependent work.
      if (!renew()) {
        lose();
        break;
      }
      let stepResult: D3StepResult;
      try {
        if (step === 'derived') {
          if (hooks.invalidateDerived === undefined) {
            throw new MemoryDynamicsError('memory_dynamics_invalid_argument', undefined, {
              details: { field: 'hooks.invalidateDerived' },
            });
          }
          hooks.invalidateDerived(row.personaId);
        } else {
          if (hooks.checkpoint === undefined) {
            throw new MemoryDynamicsError('memory_dynamics_invalid_argument', undefined, {
              details: { field: 'hooks.checkpoint' },
            });
          }
          const checkpointReturn = asCheckpointResult(hooks.checkpoint());
          if (checkpointReturn !== null) {
            checkpointResult = checkpointReturn;
          }
        }
        stepResult = { step, status: 'ok', errorCode: null };
      } catch (error) {
        stepResult = { step, status: 'failed', errorCode: errorCodeOf(error) };
      }
      results.push(stepResult);

      // Renew after the external call returned and before settlement.
      if (!renew()) {
        lose();
        break;
      }

      if (stepResult.status !== 'ok') {
        failedSteps.add(step);
        // §6.2: attempt every pending step independently even after one fails.
        continue;
      }

      completedSteps.push(step);
      const remainingFromOriginal = steps.filter(
        (s) => failedSteps.has(s) || !completedSteps.includes(s),
      );
      if (remainingFromOriginal.length === 0 && failedSteps.size === 0) {
        if (keyFailed && !keyRecoveryInLedger) {
          // Do not delete the last recovery clue while key failure has no
          // durable ledger backing: retain this step bit and fail-release below.
          continue;
        }
        // Last step: direct fenced DELETE in the same transaction.
        try {
          const deleted = aftercare.complete({
            personaId: row.personaId,
            eraseEpoch: row.eraseEpoch,
            claimGeneration: row.claimGeneration,
            workerId,
          });
          if (!deleted) {
            lose();
            break;
          }
          rowDeleted = true;
          stepsCleared += 1;
          if (step === 'checkpoint') {
            checkpointSettled = true;
          }
        } catch (error) {
          settlementErrorCode = errorCodeOf(error);
          settlementStep = step;
          safeLog(logger, 'error', 'memory_aftercare_settlement_failed', {
            personaId: row.personaId,
            eraseEpoch: row.eraseEpoch,
            claimGeneration: row.claimGeneration,
            errorCode: settlementErrorCode,
          });
          break;
        }
      } else {
        try {
          const cleared = aftercare.clearStep({
            personaId: row.personaId,
            eraseEpoch: row.eraseEpoch,
            claimGeneration: row.claimGeneration,
            workerId,
            remainingSteps: remainingFromOriginal.join(',') as AftercareStepsPending,
          });
          if (!cleared) {
            lose();
            break;
          }
          stepsCleared += 1;
          if (step === 'checkpoint') {
            checkpointSettled = true;
          }
        } catch (error) {
          settlementErrorCode = errorCodeOf(error);
          settlementStep = step;
          safeLog(logger, 'error', 'memory_aftercare_settlement_failed', {
            personaId: row.personaId,
            eraseEpoch: row.eraseEpoch,
            claimGeneration: row.claimGeneration,
            errorCode: settlementErrorCode,
          });
          break;
        }
      }
    }

    const failures = results.filter((result) => result.status === 'failed');
    const failureList: AftercareFailure[] = failures.map((result) => ({
      step: result.step,
      errorCode: result.errorCode ?? 'unknown_error',
    }));
    const failedStepsSummary = failureList
      .map((result) => `${result.step}:${result.errorCode}`)
      .join(',');
    const byStep = (name: D3StepName): D3StepResult =>
      results.find((result) => result.step === name) ?? {
        step: name,
        status: 'not_pending',
        errorCode: null,
      };
    safeLog(logger, 'info', 'memory_aftercare_steps', {
      personaId: row.personaId,
      eraseEpoch: row.eraseEpoch,
      claimGeneration: row.claimGeneration,
      keyStatus: byStep('key').status,
      keyErrorCode: byStep('key').errorCode,
      derivedStatus: byStep('derived').status,
      derivedErrorCode: byStep('derived').errorCode,
      checkpointStatus: byStep('checkpoint').status,
      checkpointErrorCode: byStep('checkpoint').errorCode,
      failureCount: failures.length,
      failedSteps: failedStepsSummary,
      keyRecovery: keyFailed
        ? keyRecoveryInLedger
          ? 'ledger'
          : 'aftercare_retained'
        : keyResult.status === 'not_responsible'
          ? 'not_responsible'
          : 'not_needed',
    });

    const completeFailures: AftercareFailure[] =
      settlementErrorCode === null
        ? failureList
        : [
            ...failureList,
            { step: settlementStep ?? 'checkpoint', errorCode: settlementErrorCode },
          ];

    if (lostFencing) {
      return {
        outcome: 'lost_fencing',
        stepsCleared,
        steps: results,
        checkpointResult,
        checkpointSettled,
        failures: completeFailures,
      };
    }

    if (failures.length === 0 && settlementErrorCode === null) {
      return {
        outcome: 'completed',
        stepsCleared,
        steps: results,
        checkpointResult,
        checkpointSettled,
        failures: [],
      };
    }

    // Deterministic representative for the single persisted last_error_code:
    // key/derived take precedence over checkpoint (matches §6.2 mapping).
    const primaryError =
      keyResult.status === 'failed'
        ? (keyResult.errorCode ?? 'key_invalidate_failed')
        : (failures.find((result) => result.step === 'derived')?.errorCode ??
          failures[0]?.errorCode ??
          settlementErrorCode ??
          'aftercare_failed');

    if (rowDeleted) {
      // Persisted aftercare steps all succeeded and were deleted; the only
      // failure is the key step and its recovery clue is the key ledger row.
      // Report the task as failed for this run (not all-success), without
      // trying to fail-release a row that no longer exists.
      return {
        outcome: 'failed',
        stepsCleared,
        steps: results,
        checkpointResult,
        checkpointSettled,
        failures: completeFailures,
      };
    }

    const counter = { failed: 0, lostFencing: 0 };
    failTask(row, primaryError, counter);
    return {
      outcome: counter.lostFencing > 0 ? 'lost_fencing' : 'failed',
      stepsCleared,
      steps: results,
      checkpointResult,
      checkpointSettled,
      failures: completeFailures,
    };
  }

  const health = (): AftercareHealth => {
    const rows = aftercare.listAll(500);
    return {
      total: rows.length,
      longTermFailures: rows
        .filter((row) => row.attempts >= threshold)
        .map((row) => ({
          personaId: row.personaId,
          eraseEpoch: row.eraseEpoch,
          attempts: row.attempts,
          lastErrorCode: row.lastErrorCode,
        })),
    };
  };

  return {
    runOnce(): AftercareWorkerReport {
      let claimed = 0;
      let completed = 0;
      let failed = 0;
      let lostFencing = 0;
      const partiallyCleared = 0;
      for (let i = 0; i < maxTasks; i += 1) {
        const row = aftercare.claimNext({ workerId, leaseMs });
        if (row === null) break;
        const result = processClaimed(row);
        claimed += 1;
        if (result.outcome === 'completed') completed += 1;
        else if (result.outcome === 'failed') failed += 1;
        else lostFencing += 1;
      }
      const currentHealth = health();
      for (const alert of currentHealth.longTermFailures) {
        safeLog(logger, 'error', 'memory_aftercare_long_term_failure', {
          personaId: alert.personaId,
          eraseEpoch: alert.eraseEpoch,
          attempts: alert.attempts,
          lastErrorCode: alert.lastErrorCode,
        });
      }
      return { claimed, completed, failed, lostFencing, partiallyCleared };
    },
    processExact(input: ExactAftercareInput): ExactAftercareResult {
      if (typeof input !== 'object' || input === null) {
        throw new MemoryDynamicsError('memory_dynamics_invalid_argument', undefined, {
          details: { field: 'input' },
        });
      }
      const row = aftercare.claimExact({
        workerId,
        leaseMs,
        personaId: input.personaId,
        eraseEpoch: input.eraseEpoch,
      });
      if (row === null) {
        return {
          claimed: false,
          personaId: input.personaId,
          eraseEpoch: input.eraseEpoch,
          claimGeneration: null,
          outcome: 'not_claimed',
          steps: [],
          checkpointResult: null,
          checkpointSettled: false,
          stepsCleared: 0,
          failures: [],
        };
      }
      const processed = processClaimed(row);
      return {
        claimed: true,
        personaId: row.personaId,
        eraseEpoch: row.eraseEpoch,
        claimGeneration: row.claimGeneration,
        outcome: processed.outcome,
        steps: processed.steps,
        checkpointResult: processed.checkpointResult,
        checkpointSettled: processed.checkpointSettled,
        stepsCleared: processed.stepsCleared,
        failures: processed.failures,
      };
    },
    health,
  };
}

/**
 * Startup reconciliation entry point. It uses the exact same `claimNext`
 * predicate/backoff as the runtime aftercare worker. Callers can schedule it
 * without blocking readiness; this function itself performs one synchronous
 * pass (tests/direct callers) and the scheduled wrapper defers to the next
 * tick.
 */
export function runStartupReconciliation(options: AftercareWorkerOptions): AftercareWorkerReport {
  return createAftercareWorker(options).runOnce();
}

export function scheduleStartupReconciliation(
  options: AftercareWorkerOptions,
  schedule: (run: () => void) => void = (run) => {
    setTimeout(run, 0);
  },
): Promise<AftercareWorkerReport> {
  return new Promise((resolve, reject) => {
    schedule(() => {
      try {
        resolve(runStartupReconciliation(options));
      } catch (error) {
        reject(error);
      }
    });
  });
}

export { MemoryDynamicsError };
