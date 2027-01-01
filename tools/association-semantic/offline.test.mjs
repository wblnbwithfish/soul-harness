/** Always offline. Exercise thresholds, failed installs, privacy and report integrity without ONNX. */
import assert from 'node:assert/strict';
import { prompts } from '../association-review/emotion-corpus.mjs';
import { audit, compare, lines } from './diagnostic.mjs';
import { test } from 'vitest';
import { files, verify } from './assets.mjs';
import { trials, stories, challenge, confirmation, overlap } from './cases.mjs';
import { samples, resultPath } from './samples.mjs';
import { check, render } from './report.mjs';
import { localScorer } from './scorer.mjs';
import { assess, policy, strengths } from './strengths.mjs';

test('only calibrated finite values reach the activation threshold', () => {
  for (const invalid of [[NaN], [Infinity], [-1.01], [1.01], Array(33).fill(0), [null], ['1']]) {
    assert.throws(() => strengths(invalid));
  }
  assert.deepEqual(strengths([]), []);
  assert.deepEqual(strengths([-0.6, 0.49]), [0, 0]);
  assert.deepEqual(strengths([0.5, 0]), [0.7, 0]);
  assert.deepEqual(strengths([1]), [1]);
  assert.deepEqual(strengths([0.59, 0.58]), [0, 0]);
  assert.deepEqual(strengths([0.88, 0.82]), [0, 0]);
  assert.ok(strengths([0.95, 0.7]).every((n) => n >= 0.7));
});

test('competing evidence does not depend on insertion order or promote a contradictory runner-up', () => {
  const samples = ['会议延期到周五', '周五的会议照常进行'];
  const q = '会议没有延期';
  assert.deepEqual(assess(q, samples, [0.85, 0.7]), { scores: [0, 0], reason: 'negation' });
  assert.equal(assess(q, samples.slice().reverse(), [0.7, 0.85]).reason, 'negation');
  assert.equal(assess(q, ['会议并未延期'], [0.88]).reason, 'retrieved');
  assert.equal(assess('灯没有亮。', ['灯亮了。'], [0.8]).reason, 'negation');
  assert.equal(assess('灯没亮。', ['灯没有亮。'], [0.8]).reason, 'retrieved');
  assert.equal(assess('相近线索', samples, [0.82, 0.84]).reason, 'competing');
  assert.deepEqual(assess(samples[1], samples, [0.99, 1]).scores, [0, 1]);
  assert.throws(() => assess(q, [], [1]));
});

test('missing or damaged assets never trigger downloads, expose input or retain an aborted worker', async () => {
  assert.throws(() => verify(files[1], Buffer.alloc(files[1].bytes)));
  assert.throws(() => verify(files[0], Buffer.alloc(23)));
  const local = localScorer(process.cwd());
  const query = 'sensitive input';
  const ctl = new globalThis.AbortController();
  const failure = { message: 'local encoder unavailable' };
  assert.deepEqual(await local(query, [], ctl.signal), []);
  await assert.rejects(local(query, ['private'], ctl.signal), failure);
  await assert.rejects(local(query, Array(33).fill('passage'), ctl.signal), failure);
  await assert.rejects(local(query, ['雨'.repeat(342)], ctl.signal), failure);
  await assert.rejects(local(query, Array(17).fill('x'.repeat(1024)), ctl.signal), failure);
  const interrupted = local(query, ['private'], ctl.signal);
  ctl.abort();
  await assert.rejects(interrupted, failure);
  await assert.rejects(local(query, ['private'], ctl.signal), failure);
});

test('synthetic split has stable identifiers and no shared bigram on the initial positive pairs', () => {
  const seen = new Set();
  for (const data of [{ trials, stories }, challenge, confirmation]) {
    assert.equal(new Set(data.stories).size, data.stories.length);
    for (const [, text, target] of data.trials) {
      assert.equal(seen.has(text), false);
      seen.add(text);
      if (target === null) continue;
      assert.ok(data.stories[target]);
      if (data.trials === trials) assert.equal(overlap(text, stories[target]), 0);
    }
  }
  assert.equal(seen.size, 68);
});

function empty(set, sample) {
  const summary = {};
  const rows = sample.trials.map(([group, , target]) => {
    const entry = (summary[group] ??= { count: 0, correct: 0, abstained: 0 });
    entry.count++;
    entry.abstained++;
    if (target === null) entry.correct++;
    return {
      group,
      target,
      hits: [],
      elapsed: 1,
      reason: 'below',
      raw: sample.stories.map(() => 0),
      without:
        target === null
          ? null
          : { hits: [], reason: 'below', elapsed: 1, raw: sample.stories.slice(1).map(() => 0) },
    };
  });
  return { schema: 'sh015.s2.local.v1', set, summary, policy, rows };
}

test('report rechecks every hit and totals and never trusts additional text from the results file', () => {
  const initial = empty('initial', { stories, trials });
  const extra = empty('challenge', challenge);
  const last = empty('confirmation', confirmation);
  initial.rows[0].private = 'not-in-the-report';
  const blank = (mode) =>
    audit(
      mode,
      prompts.map((p) => ({
        group: p.group,
        reason: 'below',
        raw: lines.map(() => 0),
        hits: [{ index: 4, semantic: false, emotion: true }],
      })),
    );
  const whole = blank('whole'),
    event = blank('event');
  const sets = [initial, extra, last, ...samples.slice(3).map((s) => empty(s.set, s))];
  const html = render(sets, whole, event);
  event.rows[0].correct = true;
  assert.throws(() => compare(whole, event));
  assert.doesNotMatch(html, /not-in-the-report|https?:\/\/|\/\* (?:DATA|CSS|SCRIPT) \*\//);
  assert.ok(html.includes(stories[0]));
  extra.rows[0].hits = [2];
  assert.throws(() => check('challenge', extra));
  initial.summary.paraphrase.correct++;
  assert.throws(() => check('initial', initial));
  last.rows.pop();
  assert.throws(() => check('confirmation', last));
});

test('locks both views of each question to the exact set, participant and score order', () => {
  const seen = new Set();
  let removed = 0,
    direction = 0,
    opposite = 0;
  for (const s of samples) {
    const data = empty(s.set, s);
    const row = data.rows.find((r) => r.target !== null);
    assert.ok(s.stories.length <= 20);
    assert.equal(s.stories.length, new Set(s.stories).size);
    for (const [group, text, target] of s.trials) {
      assert.ok(!seen.has(text));
      seen.add(text);
      if (target !== null) {
        assert.ok(s.stories[target]);
        removed++;
      }
      if (group === 'direction') direction++;
      if (group === 'opposite') opposite++;
    }
    assert.equal(check(s.set, data).rows.length, s.trials.length);
    row.without.raw[0] = 0.1;
    assert.throws(() => check(s.set, data));
    row.without.raw[0] = 0;
    row.without.hits = [row.target];
    assert.throws(() => check(s.set, data));
    row.without.hits = [];
    row.without.reason = 'retrieved';
    assert.throws(() => check(s.set, data));
    row.without.reason = 'below';
    row.without.elapsed = NaN;
    assert.throws(() => check(s.set, data));
    row.without.elapsed = 2;
    data.set = 'forged';
    assert.throws(() => check(s.set, data));
  }
  assert.deepEqual([seen.size, removed, direction, opposite], [188, 111, 46, 44]);
  assert.throws(() => resultPath('out', '../other'));
  assert.throws(() => check('wrong', {}));
});
