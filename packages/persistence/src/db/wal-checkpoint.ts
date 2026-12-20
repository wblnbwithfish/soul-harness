/**
 * Explicit WAL truncation primitive (SH-013 E2 D6).
 *
 * Runs `PRAGMA wal_checkpoint(TRUNCATE)` outside any transaction. This is a
 * building block for the E7 forgetting flow; it does not implement forgetting
 * semantics itself. A busy checkpoint is reported as an error so callers can
 * never mistake a partial result for a successful truncation.
 */

import { PersistenceError } from '../errors.js';
import { assertStoreUsable, currentTransactionMode } from '../tx/coordinator.js';
import { classifyDatabaseError } from './classify.js';
import { oneRow } from './rows.js';
import { databaseOf, type Store } from './store.js';

export interface WalCheckpointResult {
  /** -1 when SQLite reports there is no WAL to check. */
  readonly logFrames: number;
  /** -1 when SQLite reports there is no WAL to check. */
  readonly checkpointedFrames: number;
}

interface RawCheckpointRow {
  readonly busy?: unknown;
  readonly log?: unknown;
  readonly checkpointed?: unknown;
}

export function walCheckpointTruncate(store: Store): WalCheckpointResult {
  assertStoreUsable(store);
  if (currentTransactionMode(store) !== 'idle') {
    throw new PersistenceError(
      'wal_checkpoint_in_transaction',
      'wal_checkpoint(TRUNCATE) must run outside any transaction or read scope',
    );
  }

  const db = databaseOf(store);
  try {
    const raw = oneRow<RawCheckpointRow>(db.prepare('PRAGMA wal_checkpoint(TRUNCATE)'));
    if (raw === undefined) {
      throw new PersistenceError('db_error', 'wal_checkpoint returned no result row', {
        details: { operation: 'wal checkpoint' },
      });
    }

    const busy = Number(raw.busy);
    const logFrames = Number(raw.log);
    const checkpointedFrames = Number(raw.checkpointed);
    if (
      !Number.isFinite(busy) ||
      !Number.isFinite(logFrames) ||
      !Number.isFinite(checkpointedFrames)
    ) {
      throw new PersistenceError('db_error', 'wal_checkpoint returned a malformed result row', {
        details: { operation: 'wal checkpoint' },
      });
    }
    if (busy !== 0) {
      throw new PersistenceError(
        'wal_checkpoint_busy',
        'wal_checkpoint(TRUNCATE) was blocked by another connection',
        { details: { busy, logFrames, checkpointedFrames } },
      );
    }

    return { logFrames, checkpointedFrames };
  } catch (error) {
    if (error instanceof PersistenceError) {
      throw error;
    }
    throw classifyDatabaseError(error, 'wal checkpoint');
  }
}
