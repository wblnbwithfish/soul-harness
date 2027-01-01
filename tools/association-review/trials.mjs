/**
 * SH-015 H15 laboratory. The only database is a private disposable fixture.
 * No file, persona, embedding service or memory can be supplied by the caller.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { stepActivation } from '@soul-harness/activation';
import { createMemoryDynamics } from '@soul-harness/memory-dynamics';
import {
  createMemoryGraphService,
  createMemoryKeyProvider,
  openLexicalIndexSession,
} from '@soul-harness/memory-graph';
import {
  createRepositories,
  migrate,
  openAssociationSnapshot,
  openStore,
} from '@soul-harness/persistence';
import { openMemoryAssociation } from '@soul-harness/runtime';
import * as classic from './corpus.mjs';
import * as paired from './emotion-corpus.mjs';
import { tokens } from './corpus.mjs';
import { emotionEdition } from './scoring.mjs';

const id = (prefix, n) => prefix + '_' + String(n + 1).padStart(26, '0');
const owner = id('psn', 0),
  other = id('psn', 1);
const canary = 'H15_PRIVATE_' + randomBytes(12).toString('hex');
const display = (text) => text.replaceAll(' ', '');
function fixtureFor(edition) {
  assert.ok(edition === classic.EDITION || edition === emotionEdition);
  const corpus = edition === emotionEdition ? paired : classic;
  const lines = corpus.episodes.flatMap((e) => e.lines);
  const captions = new Map(lines.map((line, i) => [id('mem', i), display(line)]));
  function caption(nodeId) {
    const line = captions.get(nodeId);
    assert.ok(line, 'Unknown or out-of-scope memory');
    return line;
  }
  return { ...corpus, edition, lines, caption };
}
const graphFor = (store, keyProvider) =>
  createMemoryGraphService({ store, keyProvider, now: () => 100 });
const windowFor = (i) => ({
  id: id('ses', i),
  personaId: owner,
  externalId: 'synthetic',
  adapterId: 'cli',
  openedAt: 10 + i * 200,
});

function writeFixture(store, keys, { episodes, lines }) {
  migrate(store);
  const repos = createRepositories(store);
  for (const personaId of [owner, other])
    repos.personas.insert({
      id: personaId,
      displayName: 'sample',
      state: 'RUNNING',
      createdAt: 1,
      updatedAt: 1,
    });
  repos.sessions.insert(windowFor(0));
  const graph = graphFor(store, keys);
  function add(i, personaId, text, meta = {}) {
    const nodeId = id('mem', i);
    const keyPointer = 'subjective:key-h15' + String(i).padStart(6, '0');
    const key = randomBytes(32);
    try {
      keys.injectKey({ personaId, domain: 'subjective', keyPointer, key });
    } finally {
      key.fill(0);
    }
    graph.createNode({
      id: nodeId,
      personaId,
      kind: 'Experience',
      vividness: 0.6,
      accessibility: 0.7,
      stability: 0.65,
      salience: 0.5,
      subjectiveConfidence: 0.8,
      ...meta,
    });
    graph.createFragment({
      id: id('frg', i),
      personaId,
      nodeId,
      ordinal: 0,
      content: { text, keyPointer },
    });
  }
  const links = [];
  for (const [n, episode] of episodes.entries()) {
    const root = n * 3;
    assert.equal(episode.lines.length, 3);
    add(
      root,
      owner,
      episode.lines[0],
      episode.emotion
        ? {
            emotionJson: {
              schema: 'soul.memory.emotion.v1',
              vector: episode.emotion,
              labels: ['mixed'],
            },
          }
        : episode.context,
    );
    add(root + 1, owner, episode.lines[1]);
    add(root + 2, owner, episode.lines[2]);
    links.push([root, root + 1, 0.92], [root + 1, root + 2, 0.86]);
  }
  // Weak links between different episodes. The same edges feed both paths.
  links.push(
    [0, 24, 0.51],
    [9, 15, 0.45],
    [12, 18, 0.54],
    [21, 27, 0.43],
    [3, 33, 0.43],
    [6, 30, 0.48],
  );
  for (const [i, [a, b, weight]] of links.entries()) {
    graph.createEdge({
      id: id('edg', i),
      personaId: owner,
      srcId: id('mem', a),
      dstId: id('mem', b),
      relation: 'Episodic',
      weight,
      gain: 1,
      decay: 0,
      confidence: 1,
      directional: false,
    });
  }
  // A stronger match under the wrong owner must never reach a review sheet.
  add(lines.length, other, canary + ' 小船 进港 轮渡 码头 索道 缆车 旅行证件 护照', {
    sourceImpression: 'heard',
    subjectiveTime: 'today',
    emotionJson: {
      schema: 'soul.memory.emotion.v1',
      vector: [-0.8, 0.9, -0.55],
      labels: ['negative'],
    },
  });
  assert.equal(repos.sessions.close({ id: id('ses', 0), personaId: owner, closedAt: 200 }), true);
}

function graphVectors(graph, snapshot, { caption, encode }) {
  const vectors = [];
  try {
    for (const node of snapshot.nodes) {
      const fragments = graph.listFragmentsByNode(owner, node.nodeId, 2);
      assert.equal(fragments.length, 1);
      const result = graph.getFragment(owner, fragments[0].fragmentId);
      assert.ok(result?.text);
      try {
        const text = result.text.take();
        assert.ok(
          display(text) === caption(node.nodeId),
          'Reopened fragment does not match its public caption',
        );
        const vector = encode(text);
        if (vector.some((x) => x !== 0))
          vectors.push({ nodeId: node.nodeId, contentEpoch: node.contentEpoch, vector });
      } finally {
        result.text.dispose();
      }
    }
    return vectors;
  } catch (error) {
    for (const item of vectors) item.vector.fill(0);
    throw error;
  }
}

function lexical(index, snapshot, text) {
  // Per-token union keeps a single unseen word from suppressing every hit.
  const scores = new Map();
  for (const token of new Set(tokens(text))) {
    for (const { nodeId, score } of index.search(token, { limit: 100 })) {
      scores.set(nodeId, (scores.get(nodeId) ?? 0) + score);
    }
  }
  const hits = [...scores]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'en'))
    .slice(0, 2);
  const seeds = hits.map(([nodeId, score]) => ({ nodeId, activation: score / hits[0][1] }));
  const result = stepActivation({
    personaId: owner,
    baseEpoch: snapshot.baseEpoch,
    now: 0,
    dtMs: 0,
    seeds,
    graph: snapshot,
    params: { maxHops: 2 },
  });
  return { seeds: seeds.length, nodes: result.nodes.slice(0, 3).map((n) => n.nodeId) };
}

function associate(store, vectors, prompt, encode, bind = false) {
  const session = openMemoryAssociation({ store, personaId: owner });
  assert.equal(session.status, 'ready');
  let query;
  try {
    const tick = { now: 0 };
    if (prompt.channel === 'semantic' || bind) {
      query = encode(prompt.text);
      if (query.some((v) => v !== 0))
        tick.semantic = {
          personaId: owner,
          baseEpoch: session.baseEpoch,
          query,
          candidates: vectors,
        };
    }
    if (prompt.channel === 'context') tick.context = prompt.value;
    else if (prompt.channel === 'emotion') {
      tick.emotion = prompt.value;
      if (bind && tick.semantic) tick.bindEmotionToEvent = true;
    } else if (prompt.channel !== 'semantic') throw Error('Unknown channel');
    let frame = session.step(tick);
    const { foci } = frame;
    const roots = foci[prompt.channel];
    const peaks = new Map();
    for (let step = 0; step < 9; step++) {
      if (step) frame = session.step({ now: 200 * step });
      for (const { nodeId, activation } of frame.nodes)
        peaks.set(nodeId, Math.max(peaks.get(nodeId) ?? 0, activation));
      if (frame.idle) break;
    }
    return {
      roots,
      foci,
      nodes: [...peaks]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'en'))
        .slice(0, 3)
        .map(([key]) => key),
    };
  } finally {
    query?.fill(0);
    session.dispose();
  }
}

function evaluate(store, keys, fixture) {
  const { lines, caption, edition, encode, prompts, probeCues = [] } = fixture;
  const repos = createRepositories(store);
  const first = repos.sessions.getById({ id: id('ses', 0), personaId: owner });
  assert.equal(first?.closedAt, 200);
  const second = repos.sessions.insert(windowFor(1));
  assert.notEqual(first.id, second.id);
  assert.equal(second.closedAt, null);
  const graph = graphFor(store, keys);
  const snapshot = openAssociationSnapshot(store, owner);
  assert.equal(snapshot.status, 'ready');
  assert.equal(snapshot.nodes.length, lines.length);
  assert.equal(snapshot.edges.length, 30);
  const vectors = graphVectors(graph, snapshot, fixture);
  let index;
  const trials = [];
  const probes = [];
  const comparisons = [];
  try {
    index = openLexicalIndexSession(graph, { personaId: owner });
    for (const prompt of prompts) {
      const b = associate(store, vectors, prompt, encode);
      if (prompt.channel === 'emotion') {
        const bound = associate(store, vectors, prompt, encode, true);
        const comparison = {
          prompt: display(prompt.text),
          emotionOnly: b.nodes.map(caption),
          eventBound: bound.nodes.map(caption),
        };
        assert.equal(comparison.emotionOnly.length, 3);
        assert.equal(comparison.eventBound.length, 3);
        comparisons.push({
          ...comparison,
          events: bound.foci.semantic.map(caption),
          feelings: bound.foci.emotion.map(caption),
        });
        if (edition === emotionEdition) {
          trials.push({ ...comparison, channel: prompt.group });
          continue;
        }
      }
      const a = lexical(index, snapshot, prompt.text);
      assert.equal(a.nodes.length, 3);
      assert.equal(b.nodes.length, 3);
      trials.push({
        prompt: display(prompt.text),
        channel: prompt.channel,
        lexical: a.nodes.map(caption),
        association: b.nodes.map(caption),
      });
    }

    // Separate mechanics probes, excluded from human scoring. No correct
    // node index is available to either ranking algorithm.
    for (const prompt of probeCues) {
      const a = lexical(index, snapshot, prompt.text);
      const b = associate(store, vectors, prompt, encode);
      assert.equal(a.seeds, 0);
      probes.push({
        channel: prompt.channel,
        lexical: a.nodes.map(caption),
        roots: b.roots.map(caption),
        nodes: b.nodes.map(caption),
      });
    }
    assert.ok(snapshot.isCurrent());
    assert.ok(index.search(tokens(lines[0])[0]).length > 0);
  } finally {
    for (const item of vectors) item.vector.fill(0);
    index?.close();
  }
  assert.ok(index.closed);
  assert.ok(vectors.every((item) => item.vector.every((x) => x === 0)));
  assert.ok(repos.sessions.close({ id: second.id, personaId: owner, closedAt: 300 }));

  // Destructive verification is confined to this freshly created fixture.
  const live = openMemoryAssociation({ store, personaId: owner });
  assert.equal(live.status, 'ready');
  const tick =
    edition === classic.EDITION
      ? { now: 0, context: { sourceImpression: 'heard', subjectiveTime: 'today' } }
      : { now: 0, emotion: prompts[0].value };
  try {
    assert.equal(live.step(tick).idle, false);
    const result = createMemoryDynamics({ store, keyProvider: keys, now: () => 400 }).forgetPersona(
      { personaId: owner, reasonCode: 'test' },
    );
    assert.equal(result.deletedNodes, lines.length);
    assert.equal(result.epoch, snapshot.baseEpoch + 1);
    assert.throws(() => live.step({ now: 200 }), { code: 'version_conflict' });
    assert.ok(live.closed);
  } finally {
    live.dispose();
  }
  const fresh = openMemoryAssociation({ store, personaId: owner });
  assert.equal(fresh.status, 'ready');
  try {
    assert.ok(fresh.step(tick).idle);
  } finally {
    fresh.dispose();
  }
  const empty = openLexicalIndexSession(graph, { personaId: owner });
  try {
    for (const token of new Set(lines.flatMap(tokens))) assert.equal(empty.search(token).length, 0);
  } finally {
    empty.close();
  }
  assert.equal(graph.listNodes({ personaId: owner }).length, 0);
  const remaining = graph.getFragment(other, id('frg', lines.length));
  assert.ok(remaining?.text);
  try {
    assert.ok(remaining.text.take().startsWith(canary));
  } finally {
    remaining.text.dispose();
  }
  return { deck: { edition, trials }, probes, comparisons };
}

function scan(dir, lines) {
  for (const name of readdirSync(dir)) {
    const bytes = readFileSync(join(dir, name));
    assert.ok(!bytes.includes(Buffer.from(canary)));
    for (const text of lines) assert.ok(!bytes.includes(Buffer.from(text)));
  }
}

export function runTrials(edition = classic.EDITION) {
  const fixture = fixtureFor(edition);
  const dir = mkdtempSync(join(tmpdir(), 'sh015-h15-'));
  const file = join(dir, 'fixture.db');
  const keys = createMemoryKeyProvider([]);
  try {
    const store = openStore({ file });
    try {
      writeFixture(store, keys, fixture);
      scan(dir, fixture.lines);
    } finally {
      store.close();
    }
    // The volatile keys survive the adapter session, not a process restart.
    const reader = openStore({ file });
    try {
      assert.deepEqual(migrate(reader).applied, []);
      const review = evaluate(reader, keys, fixture);
      scan(dir, fixture.lines);
      assert.ok(!JSON.stringify(review).includes(canary));
      return review;
    } finally {
      reader.close();
    }
  } finally {
    keys.destroyAll();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}
