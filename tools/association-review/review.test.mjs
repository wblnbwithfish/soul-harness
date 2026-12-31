import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';

import { encode, episodes, probeCues, prompts, tokens } from './corpus.mjs';
import { buildDeck, generate, renderPage } from './generate.mjs';
import {
  episodes as newEpisodes,
  prompts as newPrompts,
  encode as newEncode,
} from './emotion-corpus.mjs';
import {
  allocate,
  answered,
  channels,
  dimensions,
  methods,
  summarize,
  emotionEdition,
  rubric,
} from './scoring.mjs';
import { tally } from './tally.mjs';
import { runTrials } from './trials.mjs';

const { deck: sample, probes, comparisons } = runTrials();
const deck = buildDeck();
const paired = runTrials(emotionEdition);
const emotionDeck = buildDeck(emotionEdition);
const clean = (line) => line.replaceAll(' ', '');
const caption = (n) => clean(episodes[n].lines[0]);
const control = (letter = 'a', subject = deck) => ({
  edition: subject.edition,
  deckId: subject.deckId,
  ballotId: letter.repeat(32),
  rows: allocate(subject.trials, () => 0.51, subject.edition).map((a, i) => ({
    number: i + 1,
    a,
    match: 0,
    breadth: 0,
    drift: 0,
  })),
});
const cli = (name, ...args) =>
  spawnSync(process.execPath, [fileURLToPath(new URL(name, import.meta.url)), ...args], {
    encoding: 'utf8',
    timeout: 30000,
  });

test('different adapter sessions over reopened SQLite reproduce the same human stimuli', () => {
  assert.deepEqual({ ...sample, deckId: deck.deckId }, deck);
  assert.match(deck.deckId, /^[0-9a-f]{64}$/u);
  assert.equal(deck.trials.length, 12);
  const allowed = new Set(episodes.flatMap((e) => e.lines.map(clean)));
  assert.equal(allowed.size, 36);
  for (const [i, trial] of deck.trials.entries()) {
    assert.deepEqual(Object.keys(trial).sort(), ['association', 'channel', 'lexical', 'prompt']);
    assert.equal(trial.prompt, clean(prompts[i].text));
    for (const method of methods) {
      assert.equal(new Set(trial[method]).size, 3);
      for (const line of trial[method]) assert.ok(allowed.has(line));
    }
  }
});

test('isolated cues have zero lexical hits and a channel-specific root, then spread', () => {
  assert.equal(probes.length, 16);
  const terms = new Set(episodes.flatMap((e) => e.lines.flatMap(tokens)));
  for (const cue of probeCues) assert.ok(tokens(cue.text).every((term) => !terms.has(term)));
  for (const [i, result] of probes.slice(0, 12).entries()) {
    assert.equal(result.channel, channels[Math.floor(i / 4)]);
    assert.deepEqual(result.lexical, []);
    assert.deepEqual(result.roots, [caption(i)]);
    assert.equal(result.nodes[0], caption(i));
    assert.ok(result.nodes.includes(clean(episodes[i].lines[1])));
  }
});

test('unrelated nonzero input, neutral emotion, an absent context and empty encoding stay idle', () => {
  const query = encode(probeCues[12].text);
  assert.ok(query.some((v) => v !== 0));
  for (const line of episodes.flatMap((episode) => episode.lines)) {
    assert.ok(encode(line).every((v, i) => v * query[i] === 0));
  }
  assert.ok(encode(probeCues[15].text).every((v) => v === 0));
  for (const [i, channel] of [...channels, 'semantic'].entries()) {
    assert.deepEqual(probes[i + 12], { channel, lexical: [], roots: [], nodes: [] });
  }
});

test('baseline can win a shared seed and recover a second hop', () => {
  const train = deck.trials[9];
  for (const method of methods) assert.equal(train[method][0], caption(3));
  const coat = deck.trials[0];
  assert.equal(coat.lexical[0], clean(episodes[5].lines[1]));
  const keys = tokens(prompts[1].text);
  assert.ok(keys.includes('钥匙'));
  assert.deepEqual(deck.trials[1].lexical, episodes[7].lines.map(clean).reverse());
});

test(
  'single-file HTML is reproducible, refuses overwrites and escapes script delimiters',
  { timeout: 30000 },
  ({ onTestFinished }) => {
    const dir = mkdtempSync(join(tmpdir(), 'h15-html-'));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
    const target = join(dir, 'review.html');
    const html = renderPage(deck);
    assert.doesNotMatch(
      html,
      /__STYLE__|__DECK__|__MODULE__|H15_PRIVATE_|subjective:key-|(?:mem|frg|psn|ses|edg)_\d{26}/u,
    );
    assert.doesNotMatch(
      html,
      /\b(?:fetch|localStorage|sessionStorage|indexedDB|XMLHttpRequest|WebSocket|sendBeacon)\b/u,
    );
    assert.match(html, /connect-src 'none'/u);
    const injected = '</script><img src=x>&$&';
    const escaped = renderPage({ ...deck, probe: injected });
    assert.ok(!escaped.includes(injected));
    const json = escaped.match(/id="fixture">\s*([^<]*)<\/script>/u)[1];
    assert.equal(JSON.parse(json).probe, injected);
    assert.equal(generate(target).deckId, deck.deckId);
    assert.throws(() => generate(target), { code: 'EEXIST' });
    assert.equal(readFileSync(target, 'utf8'), html);
    const check = cli('generate.mjs', '--check');
    assert.equal(check.status, 0, check.stderr);
    assert.ok(check.stdout.includes(deck.deckId));
    assert.equal(cli('generate.mjs', '--check', 'extra').status, 1);
  },
);

test('A-only voting is balanced within each channel, including extreme permutations', () => {
  for (const value of [0, 0.1, 0.51, 0.9999999]) {
    const vote = control();
    allocate(deck.trials, () => value).forEach((a, i) => {
      vote.rows[i].a = a;
    });
    const { results } = summarize(deck, [vote]);
    for (const { id } of dimensions) {
      assert.deepEqual(results.all[id], { lexical: 6, association: 6, both: 0, neither: 0 });
      for (const channel of channels)
        assert.deepEqual(results[channel][id], { lexical: 2, association: 2, both: 0, neither: 0 });
    }
  }
});

test('flipping both sides preserves the decisions and never turns drift into credit', () => {
  const one = control(),
    two = control('b');
  for (const [i, row] of one.rows.entries()) {
    row.match = Number(row.a === 'lexical');
    row.breadth = i % 2 === 0 ? 2 : 3;
    row.drift = 1 - row.match;
    two.rows[i] = {
      ...row,
      a: methods.find((m) => m !== row.a),
      match: 1 - row.match,
      drift: 1 - row.drift,
    };
  }
  assert.deepEqual(summarize(deck, [one]), summarize(deck, [two]));
  const {
    results: { all },
  } = summarize(deck, [one, two]);
  assert.deepEqual(all.match, { lexical: 0, association: 24, both: 0, neither: 0 });
  assert.deepEqual(all.breadth, { lexical: 0, association: 0, both: 12, neither: 12 });
  assert.deepEqual(all.drift, { lexical: 24, association: 0, both: 0, neither: 0 });
});

test('incomplete, mixed, unbalanced, malformed, extra-field and duplicate ballots fail closed', () => {
  assert.ok(!answered({ match: 0, breadth: 0 }));
  assert.ok(answered({ match: 0, breadth: 2, drift: 3 }));
  assert.throws(() => summarize(deck, []));
  assert.throws(() => summarize(deck, [control(), control()]));
  assert.throws(() => allocate(deck.trials.slice(1)));
  for (const change of [
    (b) => (b.edition += '-old'),
    (b) => (b.deckId = 'incorrect'),
    (b) => (b.ballotId = 'abc'),
    (b) => (b.raw = 'text'),
    (b) => b.rows.pop(),
    (b) => b.rows.reverse(),
    (b) => (b.rows[1].note = 'not allowed'),
    (b) => (b.rows[0].a = 'other'),
    (b) => (b.rows[0].number = '1'),
    (b) =>
      b.rows.forEach((r) => {
        r.a = 'lexical';
      }),
    (b) => (b.rows[0].match = -1),
    (b) => (b.rows[0].match = 4),
    (b) => (b.rows[0].breadth = 1.5),
    (b) => (b.rows[0].drift = '1'),
    (b) => (b.rows[1].drift = null),
    (b) => delete b.rows[0].match,
  ]) {
    const bad = control('b');
    change(bad);
    assert.throws(() => summarize(deck, [control(), bad]));
  }
});

test(
  'optional local aggregation emits counts alone and never echoes input on failure',
  { timeout: 30000 },
  ({ onTestFinished }) => {
    const root = mkdtempSync(join(tmpdir(), 'h15-score-'));
    onTestFinished(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
    const files = ['a', 'b'].map((id) => {
      const file = join(root, id + '.json');
      writeFileSync(file, JSON.stringify(control(id)));
      return file;
    });
    const result = cli('tally.mjs', ...files);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {
      edition: deck.edition,
      deckId: deck.deckId,
      ...summarize(deck, [control(), control('b')]),
    });
    assert.ok(!result.stdout.includes(control().ballotId));
    assert.throws(() => tally([]));
    assert.throws(() => tally([files[0], files[0]]));
    assert.throws(() => tally(Array(101).fill(files[0])));
    assert.throws(() => tally([root]));
    const invalid = join(root, 'private-name.json');
    writeFileSync(invalid, 'sensitive-content');
    const failed = cli('tally.mjs', ...files, invalid);
    assert.equal(failed.status, 1);
    assert.equal(failed.stdout, '');
    assert.doesNotMatch(failed.stderr, /private-name|sensitive-content/u);
    for (const payload of [Buffer.from([0xff, 0xfe]), Buffer.alloc(65537)]) {
      writeFileSync(invalid, payload);
      assert.throws(() => tally([invalid]));
    }
  },
);

test('keeps the classic deck stable and recovers both the train and the relief in the extra pass', () => {
  assert.equal(deck.deckId, '26379bab6b39a0a14fbd5dd06b602d1410a8131c77035e1a1b9d3a94a5e3c692');
  assert.equal(comparisons.length, 4);
  for (const [i, c] of comparisons.entries()) {
    assert.deepEqual(c.emotionOnly, deck.trials[i * 3 + 1].association);
    if (i === 2) {
      // Keep the old third result in the classic deck. In the additional
      // bound pass a weak cross-episode link must not displace the team photo.
      assert.equal(c.emotionOnly[2], caption(4));
      assert.deepEqual(c.eventBound, episodes[6].lines.map(clean));
    } else if (i !== 1) assert.deepEqual(c.eventBound, c.emotionOnly);
  }
  const train = comparisons[1];
  assert.deepEqual(train.emotionOnly, episodes[5].lines.map(clean));
  assert.deepEqual(train.events, [caption(3)]);
  assert.deepEqual(train.feelings, [caption(5)]);
  assert.deepEqual(train.eventBound, [caption(3), caption(5), clean(episodes[3].lines[1])]);
});

test('unseen event words recover a joint focus or an event, a feeling and an event detail', () => {
  assert.deepEqual({ ...paired.deck, deckId: emotionDeck.deckId }, emotionDeck);
  assert.equal(emotionDeck.trials.length, 12);
  const terms = new Set(newEpisodes.flatMap((e) => e.lines.flatMap(tokens)));
  const allowed = new Set(newEpisodes.flatMap((e) => e.lines.map(clean)));
  assert.equal(allowed.size, 36);
  // The oracle only lives in this test. It never reaches the trial runner.
  const targets = [0, 9, null, 11, null, 1, 10, 3, null, 2, null, 8];
  const splitMoods = [4, 5, 6, 7];
  for (const [i, index] of targets.entries()) {
    const trial = emotionDeck.trials[i];
    const { events, feelings, ...display } = paired.comparisons[i];
    assert.deepEqual(trial, { ...display, channel: newPrompts[i].group });
    for (const method of rubric(emotionEdition).methods) {
      assert.equal(new Set(trial[method]).size, 3);
      for (const line of trial[method]) assert.ok(allowed.has(line));
    }
    if (index === null) {
      assert.equal(trial.channel, 'control');
      assert.deepEqual(events, []);
      assert.deepEqual(trial.eventBound, trial.emotionOnly);
      continue;
    }
    assert.ok(tokens(newPrompts[i].text).every((t) => !terms.has(t)));
    const [root, detail] = newEpisodes[index].lines.map(clean);
    assert.deepEqual(events, [root]);
    assert.notEqual(trial.emotionOnly[0], root);
    assert.equal(trial.eventBound[0], root);
    if (index >= 8) {
      assert.equal(trial.channel, 'joint');
      assert.deepEqual(feelings, [root]);
      assert.deepEqual(trial.eventBound, newEpisodes[index].lines.map(clean));
    } else {
      assert.equal(trial.channel, 'split');
      const feeling = clean(newEpisodes[splitMoods[index]].lines[0]);
      assert.deepEqual(feelings, [feeling]);
      assert.deepEqual(trial.eventBound, [root, feeling, detail]);
    }
  }
});

test('controls actually include an empty encoding, a high tie, a nonempty orthogonal vector and a conflict', () => {
  const [empty, tie, unrelated, conflict] = newPrompts.filter((p) => p.group === 'control');
  const norm = (v) => Math.hypot(...v);
  const scores = (prompt) => {
    const q = newEncode(prompt.text);
    return newEpisodes.map((e) => {
      const v = newEncode(e.lines[0]);
      return q.reduce((s, x, i) => s + x * v[i], 0) / (norm(q) * norm(v));
    });
  };
  assert.equal(norm(newEncode(empty.text)), 0);
  const tied = scores(tie);
  assert.equal(tied[0], tied[3]);
  assert.equal(tied.filter((s) => s >= 0.7).length, 2);
  assert.ok(norm(newEncode(unrelated.text)) > 0);
  assert.ok(scores(unrelated).every((x) => x === 0));
  assert.equal(scores(conflict)[5], 1);
  assert.ok(newEpisodes[5].emotion[0] * conflict.value[0] < 0);
});

test(
  'the separate emotion CLI round trips, balances each family and rejects mixed ballots',
  { timeout: 30000 },
  ({ onTestFinished }) => {
    const dir = mkdtempSync(join(tmpdir(), 'h15-emotion-'));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
    const html = join(dir, 'emotion.html');
    const generated = cli('generate.mjs', '--emotion', html);
    assert.equal(generated.status, 0, generated.stderr);
    assert.equal(readFileSync(html, 'utf8'), renderPage(emotionDeck));
    assert.equal(
      emotionDeck.deckId,
      '7e0274eb2a4c55409226ecbf1369acb2c51a09607dbfed748350625b02df775d',
    );
    const vote = control('b', emotionDeck);
    const file = join(dir, 'paired.json');
    const classic = join(dir, 'classic.json');
    writeFileSync(file, JSON.stringify(vote));
    writeFileSync(classic, JSON.stringify(control()));
    const counts = tally([file]);
    assert.equal(counts.edition, emotionEdition);
    assert.equal(counts.deckId, emotionDeck.deckId);
    for (const kind of rubric(emotionEdition).channels)
      for (const { id } of dimensions)
        assert.deepEqual(counts.results[kind][id], {
          emotionOnly: 2,
          eventBound: 2,
          both: 0,
          neither: 0,
        });
    assert.throws(() => tally([classic, file]));
    assert.throws(() => tally([file, classic]));
    vote.rows[0].a = 'lexical';
    assert.throws(() => summarize(emotionDeck, [vote]));
    assert.throws(() => buildDeck('unknown'));
  },
);
