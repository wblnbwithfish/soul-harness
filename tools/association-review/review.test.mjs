import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';

import { encode, episodes, probeCues, prompts, tokens } from './corpus.mjs';
import { buildDeck, generate, renderPage } from './generate.mjs';
import { allocate, answered, channels, dimensions, methods, summarize } from './scoring.mjs';
import { tally } from './tally.mjs';
import { runTrials } from './trials.mjs';

const { deck: sample, probes } = runTrials();
const deck = buildDeck();
const clean = (line) => line.replaceAll(' ', '');
const caption = (n) => clean(episodes[n].lines[0]);
const control = (letter = 'a') => ({
  edition: deck.edition,
  deckId: deck.deckId,
  ballotId: letter.repeat(32),
  rows: allocate(deck.trials, () => 0.51).map((a, i) => ({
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
