/** Block only after SQLite has written both nodes and the progress row, or after COMMIT. */
import assert from 'node:assert/strict';
import { writeSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const [entry, file, personaId, phase] = process.argv.slice(2);
const url = pathToFileURL(entry);
const { createMemoryConsolidationRepository, openStore } = await import(url.href);
const { databaseOf } = await import(new URL('./db/store.js', url).href);
const store = openStore({ file });
const db = databaseOf(store);
const repo = createMemoryConsolidationRepository(store);

function hold(through, changed) {
  assert.equal(through, 200);
  assert.equal(changed, 2);
  writeSync(1, `${process.pid} ${phase}\n`);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30_000);
  throw new Error('test parent did not terminate the child at the barrier');
}

if (phase === 'in-transaction') {
  db.function('cycle_barrier', hold);
  db.exec(`CREATE TEMP TRIGGER cycle_barrier AFTER INSERT ON memory_consolidation_watermarks
    BEGIN
      SELECT cycle_barrier(NEW.through_ms, (SELECT count(*) FROM memory_nodes
        WHERE persona_id = NEW.persona_id AND state_version = 1 AND accessibility = 0.4));
    END`);
}

const snapshot = repo.snapshot(personaId);
assert.equal(snapshot.status, 'ready');
const result = repo.commit({
  personaId,
  expectedEpoch: snapshot.epoch,
  expectedVersion: snapshot.version,
  startMs: 100,
  endMs: 200,
  changes: snapshot.nodes.map((node) => ({ ...node, accessibility: 0.4, stability: 0.9 })),
});
assert.equal(phase, 'committed');
assert.equal(result.status, 'committed');
hold(repo.snapshot(personaId).throughMs, result.updated);
