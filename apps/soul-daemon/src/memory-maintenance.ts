/**
 * SH-013 E7.R1-C.5. Only the daemon owns this timer. The ledger and aftercare
 * repositories own eligibility, retry state and claim generations across boots.
 */
import {
  createAftercareWorker,
  createKeyLedgerWorker,
  type AftercareHealth,
  type AftercareWorkerReport,
  type KeyLedgerHealth,
  type KeyLedgerWorkerReport,
  type MemoryMaintenanceLogger,
  type MaintenanceLogFields,
} from '@soul-harness/memory-dynamics';
import type { KeyProvider } from '@soul-harness/memory-graph';
import { walCheckpointTruncate, type Store } from '@soul-harness/persistence';

const POLL_MS = 30_000;
const CATCH_UP_MS = 250;
const KEY_BATCH = 32;

// A one-shot callback scheduled for a later turn, returning its cancellation.
export type ScheduleMaintenance = (callback: () => void, delayMs: number) => () => void;

const scheduleTimer: ScheduleMaintenance = (callback, delayMs) => {
  const timer = setTimeout(callback, delayMs);
  timer.unref();
  return () => clearTimeout(timer);
};

export interface MaintenanceStatus {
  readonly runs: number;
  readonly scheduled: boolean;
  readonly errors: number;
  readonly keyLedger: KeyLedgerHealth | null;
  readonly aftercare: AftercareHealth | null;
  readonly keyReport: KeyLedgerWorkerReport | null;
  readonly aftercareReport: AftercareWorkerReport | null;
}

export interface DaemonMaintenance {
  start(): void;
  stop(): void;
  status(): MaintenanceStatus;
}

// Preserve the receiver and observe a rejection even from a void-typed sink.
export async function logMaintenance(
  logger: MemoryMaintenanceLogger,
  level: 'info' | 'error',
  event: string,
  fields: MaintenanceLogFields,
): Promise<void> {
  try {
    await logger[level](event, fields);
  } catch {
    // Diagnostics must not interrupt the other worker, rescheduling or cleanup.
  }
}

export function createDaemonMaintenance(options: {
  readonly store: Store;
  readonly keyProvider: KeyProvider;
  readonly logger: MemoryMaintenanceLogger;
  readonly now: () => number;
  readonly schedule?: ScheduleMaintenance;
}): DaemonMaintenance {
  const { store, keyProvider, logger, now, schedule = scheduleTimer } = options;
  const keys = createKeyLedgerWorker({
    store,
    keyProvider,
    logger,
    now,
    maxItemsPerRun: KEY_BATCH,
  });
  const aftercare = createAftercareWorker({
    store,
    logger,
    now,
    // A busy WAL checkpoint can wait for SQLite's busy timeout. Yield between
    // tasks. K-A has no persistent derived index and no domain-wide key hook.
    maxTasksPerRun: 1,
    hooks: { checkpoint: () => walCheckpointTruncate(store) },
  });

  let started = false;
  let stopped = false;
  let cancel: (() => void) | null = null;
  let runs = 0;
  let errors = 0;
  let keyLedger: KeyLedgerHealth | null = null;
  let aftercareHealth: AftercareHealth | null = null;
  let keyReport: KeyLedgerWorkerReport | null = null;
  let aftercareReport: AftercareWorkerReport | null = null;

  function attempt<T>(stage: string, work: () => T): T | null {
    try {
      return work();
    } catch {
      errors += 1;
      void logMaintenance(logger, 'error', 'memory_maintenance_failed', { stage, runs });
      return null;
    }
  }

  function arm(delayMs: number): void {
    if (stopped) return;
    cancel = attempt('schedule', () => schedule(run, delayMs));
  }

  function run(): void {
    if (stopped) return;
    cancel = null;
    runs += 1;
    // D3 remains ordered even if a worker or a health read throws. Never query
    // SQLite from status() or make readiness wait for recovery of this backlog.
    keyReport = attempt('key', () => keys.runOnce());
    aftercareReport = attempt('aftercare', () => aftercare.runOnce());
    keyLedger = attempt('key_health', () => keys.health());
    aftercareHealth = attempt('aftercare_health', () => aftercare.health());
    const counts = keyLedger?.counts;
    void logMaintenance(logger, 'info', 'memory_maintenance_run', {
      runs,
      pendingDestroy: counts?.['pending_destroy'] ?? null,
      destroying: counts?.['destroying'] ?? null,
      reclaiming: counts?.['reclaiming'] ?? null,
      staged: counts?.['staged'] ?? null,
      abandoned: counts?.['abandoned'] ?? null,
      aftercarePending: aftercareHealth?.total ?? null,
      keyFailureCount: keyReport?.failed ?? null,
      aftercareFailureCount: aftercareReport?.failed ?? null,
    });

    // Drain successful full batches promptly. Failed keys are immediately
    // claimable, so keep a normal polling gap on failure.
    const moreKeys =
      keyReport !== null && keyReport.orphanDestroyed + keyReport.contentDestroyed === KEY_BATCH;
    const moreCheckpoints = aftercareReport?.completed === 1 && (aftercareHealth?.total ?? 0) > 0;
    const healthy =
      keyReport?.failed === 0 &&
      keyReport.lostFencing === 0 &&
      aftercareReport?.failed === 0 &&
      aftercareReport.lostFencing === 0;
    arm(healthy && (moreKeys || moreCheckpoints) ? CATCH_UP_MS : POLL_MS);
  }

  return {
    start() {
      if (started || stopped) return;
      started = true;
      arm(0);
    },
    stop() {
      // Invalidate callbacks first, including a callback already queued when
      // cancellation fails. Both worker calls are synchronous.
      stopped = true;
      const clear = cancel;
      cancel = null;
      clear?.();
    },
    status() {
      return {
        runs,
        scheduled: cancel !== null,
        errors,
        keyLedger,
        aftercare: aftercareHealth,
        keyReport,
        aftercareReport,
      };
    },
  };
}
