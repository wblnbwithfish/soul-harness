/**
 * R1-C.1 R1 C-04 crash child.
 *
 * Loads the freshly compiled production persistence entry point, opens the
 * real SQLite store, enters production `withWrite`, calls production
 * `forgetPersonaRecordsInTx`, verifies the uncommitted in-transaction state and
 * writes a single marker line on stdout. It then blocks inside the transaction
 * callback so the parent can force-kill the process before COMMIT.
 */

import { writeSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const [distEntry, dbFile, personaId, nowArg] = process.argv.slice(2);
if (!distEntry || !dbFile || !personaId || !nowArg) {
  process.stderr.write('R1C1_CHILD_FAIL missing arguments\n');
  process.exit(64);
}
const expectedNow = Number(nowArg);

function fail(stage, error) {
  const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.stderr.write(`R1C1_CHILD_FAIL ${stage}: ${detail}\n`);
  process.exit(5);
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(`inside-transaction assertion failed: ${message}`);
  }
}

let store;
try {
  const persistence = await import(pathToFileURL(distEntry).href);
  const { openStore, withWrite, forgetPersonaRecordsInTx } = persistence;
  assert(typeof openStore === 'function', 'production openStore missing');
  assert(typeof withWrite === 'function', 'production withWrite missing');
  assert(
    typeof forgetPersonaRecordsInTx === 'function',
    'production forgetPersonaRecordsInTx missing',
  );

  store = openStore({ file: dbFile });

  withWrite(store, (tx) => {
    const result = forgetPersonaRecordsInTx(tx, {
      personaId,
      now: expectedNow,
      reasonCode: 'crash_probe',
    });
    assert(result !== null, 'forgetPersonaRecordsInTx returned null');

    const count = (sql, ...params) => Number(tx.prepare(sql).get(...params).count);
    const nodeCount = count(
      'SELECT COUNT(*) AS count FROM memory_nodes WHERE persona_id = ?',
      personaId,
    );
    const fragmentCount = count(
      'SELECT COUNT(*) AS count FROM memory_fragments WHERE persona_id = ?',
      personaId,
    );
    const edgeCount = count(
      'SELECT COUNT(*) AS count FROM memory_edges WHERE persona_id = ?',
      personaId,
    );
    const activationCount = count(
      'SELECT COUNT(*) AS count FROM activation_states WHERE persona_id = ?',
      personaId,
    );
    const tombstones = tx
      .prepare(
        `SELECT node_id, erase_epoch, erased_at, reason_code
           FROM erasure_tombstones WHERE persona_id = ? ORDER BY node_id ASC`,
      )
      .all(personaId)
      .map((row) => ({ ...row }));
    const ledgerStates = tx
      .prepare(
        `SELECT key_pointer, state, destruction_origin, updated_at
           FROM memory_key_ledger WHERE persona_id = ? ORDER BY key_pointer ASC`,
      )
      .all(personaId)
      .map((row) => ({ ...row }));
    const aftercareRows = tx
      .prepare(
        `SELECT erase_epoch, steps_pending, created_at, updated_at
           FROM memory_forget_aftercare WHERE persona_id = ? ORDER BY erase_epoch ASC`,
      )
      .all(personaId)
      .map((row) => ({ ...row }));
    const persona = {
      ...tx.prepare('SELECT epoch, version, updated_at FROM personas WHERE id = ?').get(personaId),
    };

    assert(result.epoch === 2, 'result.epoch');
    assert(result.eraseEpoch === 2, 'result.eraseEpoch');
    assert(result.version === 1, 'result.version');
    assert(result.deletedNodes === 2, 'result.deletedNodes');
    assert(result.deletedFragments === 2, 'result.deletedFragments');
    assert(result.deletedEdges === 1, 'result.deletedEdges');
    assert(result.clearedActivationStates === 2, 'result.clearedActivationStates');
    assert(result.tombstonesWritten === 2, 'result.tombstonesWritten');
    assert(Array.isArray(result.retiredKeyPointers), 'result.retiredKeyPointers');
    assert(result.retiredKeyPointers.length === 4, 'result.retiredKeyPointers length');
    assert(new Set(result.retiredKeyPointers).size === 4, 'result.retiredKeyPointers unique');

    assert(nodeCount === 0 && fragmentCount === 0, 'content rows deleted in tx');
    assert(edgeCount === 0 && activationCount === 0, 'edges/activation cleared in tx');
    assert(
      tombstones.length === 2 &&
        tombstones.every(
          (row) =>
            Number(row.erase_epoch) === 2 &&
            Number(row.erased_at) === expectedNow &&
            row.reason_code === 'crash_probe',
        ),
      'tombstones visible in tx',
    );
    const pending = ledgerStates.filter(
      (row) =>
        row.state === 'pending_destroy' &&
        row.destruction_origin === 'content' &&
        Number(row.updated_at) === expectedNow,
    );
    assert(ledgerStates.length === 4 && pending.length === 4, 'ledger pending_destroy in tx');
    assert(
      aftercareRows.length === 1 &&
        Number(aftercareRows[0].erase_epoch) === 2 &&
        aftercareRows[0].steps_pending === 'checkpoint' &&
        Number(aftercareRows[0].created_at) === expectedNow &&
        Number(aftercareRows[0].updated_at) === expectedNow,
      'checkpoint aftercare row visible in tx',
    );
    assert(
      Number(persona.epoch) === 2 &&
        Number(persona.version) === 1 &&
        Number(persona.updated_at) === expectedNow,
      'persona epoch/version/updated_at in tx',
    );

    writeSync(
      1,
      `${JSON.stringify({
        type: 'forget_in_tx_before_commit',
        result,
        insideTx: {
          nodeCount,
          fragmentCount,
          edgeCount,
          activationCount,
          tombstones: tombstones.length,
          pendingDestroyedPointers: pending.map((row) => row.key_pointer).sort(),
          aftercareRows,
          persona,
        },
      })}\n`,
    );

    // Keep the write transaction open and never return from this callback so
    // production withWrite cannot commit. The parent kills this process after
    // receiving the marker above; the timeout path is a test failure.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60_000);
    throw new Error('parent did not force-kill before the commit window timed out');
  });

  throw new Error('production withWrite returned unexpectedly (transaction committed)');
} catch (error) {
  fail('child', error);
} finally {
  try {
    store?.close();
  } catch {
    // Process is terminating; the open transaction must remain uncommitted.
  }
}
