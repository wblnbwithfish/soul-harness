/**
 * Offline synthetic replay. This script never opens a user DB. Only indices and
 * numeric frames are embedded in the HTML, never keys, vectors, or real IDs.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ASSOCIATION_LIMITS } from '@soul-harness/activation';
import { createMemoryGraphService, createMemoryKeyProvider } from '@soul-harness/memory-graph';
import { createRepositories, migrate, openStore } from '@soul-harness/persistence';
import { openMemoryAssociation } from '@soul-harness/runtime';

const points = [
  ['港口', 350, 191],
  ['潮声', 202, 125],
  ['渡轮', 503, 128],
  ['旧船票', 550, 292],
  ['安心', 175, 282],
  ['海风', 76, 191],
  ['雾笛', 355, 58],
  ['归途', 679, 179],
  ['明信片', 680, 331],
  ['夏日', 354, 351],
  ['石阶', 70, 343],
  ['海鸟', 110, 52],
  ['远行', 612, 55],
  ['老唱片', 444, 252],
  ['缆绳', 266, 253],
];
const links = [
  [0, 1, 0.97],
  [0, 2, 0.95],
  [0, 6, 0.72],
  [0, 14, 0.81],
  [0, 13, 0.78],
  [1, 5, 0.95],
  [1, 11, 0.8],
  [2, 7, 0.94],
  [2, 12, 0.83],
  [2, 6, 0.75],
  [4, 5, 0.96],
  [4, 10, 0.86],
  [4, 9, 0.71],
  [3, 8, 0.89],
  [3, 9, 0.84],
  [3, 7, 0.76],
  [6, 12, 0.83],
  [5, 4, 0.91],
  [7, 8, 0.98],
  [7, 3, 0.91],
  [9, 14, 0.88],
  [13, 3, 0.91],
  [14, 4, 0.83],
  [8, 3, 0.88],
  [10, 5, 0.83],
  [11, 6, 0.9],
  [12, 7, 0.94],
];
const personaId = 'psn_01JQ8Z3K5M7P9R2T4V6X8ZP001';
const id = (prefix, i) => prefix + '_' + String(i + 1).padStart(26, '0');
const ids = points.map((_, i) => id('mem', i));
const emotion = [0.55, -0.35, 0.52];
const context = { sourceImpression: 'direct', subjectiveTime: 'long_ago' };
const stepMs = 200;

function populate(store) {
  migrate(store);
  const repos = createRepositories(store);
  repos.personas.insert({
    id: personaId,
    displayName: 'sample',
    state: 'RUNNING',
    createdAt: 1,
    updatedAt: 1,
  });
  const graph = createMemoryGraphService({
    store,
    keyProvider: createMemoryKeyProvider([]),
    now: () => 1,
  });
  ids.forEach((nodeId, i) =>
    graph.createNode({
      id: nodeId,
      personaId,
      kind: i === 4 ? 'Emotion' : 'Experience',
      accessibility: 0.5,
      vividness: 0.6,
      stability: 0.6,
      salience: 0.5,
      subjectiveConfidence: 0.9,
      ...(i === 4
        ? {
            emotionJson: {
              schema: 'soul.memory.emotion.v1',
              vector: emotion,
              labels: ['positive'],
            },
          }
        : {}),
      ...(i === 3 ? context : {}),
    }),
  );
  links.forEach(([a, b, weight], i) =>
    graph.createEdge({
      id: id('edg', i),
      personaId,
      srcId: ids[a],
      dstId: ids[b],
      relation: a === 4 || b === 4 ? 'Emotional' : a === 0 ? 'Semantic' : 'Episodic',
      weight,
      gain: 1,
      confidence: 1,
      decay: 0,
      directional: true,
    }),
  );
  return graph.listNodes({ personaId }).map(({ nodeId, contentEpoch }) => ({
    nodeId,
    contentEpoch,
    vector: new Float32Array(nodeId === ids[0] ? [1, 0.14, 0] : [0, 0.1, 1]),
  }));
}

function run(store, candidates, mask) {
  const session = openMemoryAssociation({
    store,
    personaId,
    ...(mask & 8 ? { explorationSeed: 0x5a1738 } : {}),
  });
  assert.equal(session.status, 'ready');
  const cue = {
    ...(mask & 1
      ? {
          semantic: {
            personaId,
            baseEpoch: session.baseEpoch,
            query: new Float32Array([1, 0.1, 0]),
            candidates,
          },
        }
      : {}),
    ...(mask & 2 ? { emotion } : {}),
    ...(mask & 4 ? { context } : {}),
  };
  try {
    const frames = [];
    for (let i = 0; i <= 24; i++) {
      const f = session.step({ now: i * stepMs, ...(i === 0 ? cue : {}) });
      const levels = points.map(() => 0);
      for (const node of f.nodes)
        levels[ids.indexOf(node.nodeId)] = Math.round(node.activation * 1000);
      assert.equal(f.nodes.length, levels.filter(Boolean).length);
      assert.ok(f.edges.every((e) => ids.includes(e.srcId) && ids.includes(e.dstId)));
      assert.equal(
        f.idle,
        levels.every((x) => !x),
      );
      assert.ok(f.expansions <= ASSOCIATION_LIMITS.maxExpansions);
      assert.equal(f.budgetHit || f.truncatedNodes || f.truncatedCues, false);
      if (i === 0) {
        assert.deepEqual(f.foci.semantic, mask & 1 ? [ids[0]] : []);
        assert.deepEqual(f.foci.emotion, mask & 2 ? [ids[4]] : []);
        assert.deepEqual(f.foci.context, mask & 4 ? [ids[3]] : []);
      }
      frames.push({
        levels,
        paths: f.edges.map((e) => [ids.indexOf(e.srcId), ids.indexOf(e.dstId)]),
        extra: ids.indexOf(f.exploredNodeId),
        work: f.expansions,
      });
    }
    assert.ok(frames.at(-1).levels.every((x) => x === 0));
    return frames;
  } finally {
    session.dispose();
  }
}

function simulate() {
  const scratch = mkdtempSync(join(tmpdir(), 'sh015-replay-'));
  try {
    const file = join(scratch, 'sample.db');
    const writer = openStore({ file });
    let candidates;
    try {
      candidates = populate(writer);
    } finally {
      writer.close();
    }
    // Replay the committed graph in a fresh connection, without its writer or keys.
    const store = openStore({ file });
    try {
      const runs = Array.from({ length: 16 }, (_, mask) => run(store, candidates, mask));
      assert.deepEqual(runs[15], run(store, candidates, 15));
      assert.notEqual(runs[15][1].extra, -1);
      assert.equal(runs[7][1].extra, -1);
      assert.ok(runs[8].every((f) => f.paths.length === 0 && f.levels.every((x) => !x)));
      return {
        stepMs,
        points,
        links: links.map(([a, b]) => [a, b]),
        runs,
        maxExpansions: ASSOCIATION_LIMITS.maxExpansions,
      };
    } finally {
      store.close();
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
  }
}

function asset(name) {
  return readFileSync(new URL(name, import.meta.url), 'utf8');
}
let page = asset('./template.html');
for (const [marker, value] of [
  ['__SH015_DATA__', JSON.stringify(simulate()).replaceAll('<', '\\u003c')],
  ['/* SH015_STYLE */', asset('./replay.css')],
  ['/* SH015_SCRIPT */', asset('./replay.js')],
]) {
  assert.equal(page.split(marker).length, 2, marker);
  page = page.replace(marker, () => value);
}
const target = process.argv[2];
if (!target || (target !== '--check' && !target.endsWith('.html')))
  throw Error('Use --check or a new .html output path');
if (target !== '--check') writeFileSync(target, page, { flag: 'wx' });
console.log(
  'SH-015 replay verified: 16 cue/exploration combinations, 400 frames, deterministic replay and natural stop.',
);
