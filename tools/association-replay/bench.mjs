/** Local, opt-in SH-015 SQLite timing. No network, model, daemon, or user data. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { ASSOCIATION_LIMITS as limits } from '@soul-harness/activation';
import { createRepositories, migrate, openStore, withWrite } from '@soul-harness/persistence';
import { openMemoryAssociation } from '@soul-harness/runtime';

const id = (prefix, i) => prefix + '_' + String(i + 1).padStart(26, '0');
const personaId = id('psn', 0),
  other = id('psn', 1);
const emotion = [0.25, -0.3, 0.7];
const vector = new Float32Array(limits.maxDimension).fill(0.25);
const candidates = Array.from({ length: limits.maxSemanticCandidates }, (_, i) => ({
  nodeId: id('mem', i * 3),
  contentEpoch: 1,
  vector,
}));
function populate(store) {
  migrate(store);
  const repos = createRepositories(store);
  for (const id of [personaId, other]) {
    repos.personas.insert({
      id,
      displayName: 'sample',
      state: 'RUNNING',
      createdAt: 1,
      updatedAt: 1,
    });
  }
  withWrite(store, (tx) => {
    const node = tx.prepare(`INSERT INTO memory_nodes(id,persona_id,kind,vividness,accessibility,
     stability,salience,subjective_confidence,content_epoch,state_version,lifecycle,created_at,updated_at,
     emotion_json,source_impression) VALUES(?,?,'Experience',1,1,1,1,1,1,0,'ACTIVE',1,1,?,?)`);
    const mood = JSON.stringify({
      schema: 'soul.memory.emotion.v1',
      vector: emotion,
      labels: ['mixed'],
    });
    for (let i = 0; i < limits.maxNodes; i++)
      node.run(id('mem', i), personaId, mood, i % 10 === 2 ? 'heard' : 'direct');
    const edge = tx.prepare(`INSERT INTO memory_edges(id,persona_id,src_id,dst_id,relation,
    weight,gain,decay,confidence,state_version) VALUES(?,?,?,?,'Semantic',.89,1,0,1,0)`);
    for (let i = 0; i < limits.maxEdges; i++) {
      const dst = (i + (i < limits.maxNodes ? 31 : 67)) % limits.maxNodes;
      edge.run(id('edg', i), personaId, id('mem', i % limits.maxNodes), id('mem', dst));
    }
  });
}
function summarize(samples) {
  samples.sort((a, b) => a - b);
  const at = (p) => Number(samples[Math.ceil(p * samples.length) - 1].toFixed(3));
  return { n: samples.length, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: at(1) };
}
function measure(store, writer) {
  const start = performance.now();
  const session = openMemoryAssociation({ store, personaId, explorationSeed: 1 });
  const openMs = Number((performance.now() - start).toFixed(3));
  assert.equal(session.status, 'ready');
  const cue = {
    emotion,
    context: { sourceImpression: 'heard' },
    semantic: { personaId, baseEpoch: session.baseEpoch, query: vector, candidates },
  };
  let now = 0;
  function sample(n, commit) {
    const samples = [];
    for (let i = 0; i < n; i++) {
      now += 50;
      if (commit)
        withWrite(writer, (tx) =>
          tx.prepare('UPDATE personas SET updated_at=? WHERE id=?').run(now, other),
        );
      const t = performance.now();
      const frame = session.step({ now, ...cue });
      samples.push(performance.now() - t);
      assert.ok(frame.nodes.length > 0 && frame.nodes.length <= limits.maxActive);
      assert.ok(frame.expansions <= limits.maxExpansions);
    }
    return summarize(samples);
  }
  try {
    sample(40, false);
    const stable = sample(500, false);
    sample(5, true);
    const otherCommit = sample(100, true);
    console.log(
      JSON.stringify({
        node: process.version,
        nodes: limits.maxNodes,
        edges: limits.maxEdges,
        stepMs: 50,
        openMs,
        stable,
        otherCommit,
      }),
    );
  } finally {
    session.dispose();
  }
}

const dir = mkdtempSync(join(tmpdir(), 'sh015-load-'));
try {
  const file = join(dir, 'fixture.db');
  const store = openStore({ file });
  try {
    populate(store);
    const writer = openStore({ file });
    try {
      measure(store, writer);
    } finally {
      writer.close();
    }
  } finally {
    store.close();
  }
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
