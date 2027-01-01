/** Generate only from the shipped synthetic questions. Recompute both policies
 * on the same cosines; never copy messages, labels or HTML from result files.
 */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { overlap } from './cases.mjs';
import { compare } from './diagnostic.mjs';
import { assess, policy } from './strengths.mjs';
import { previous } from './previous.mjs';
import { samples, resultPath } from './samples.mjs';
import { reasons } from './reasons.mjs';

const groups = {
  paraphrase: '普通改写',
  rephrase: '普通改写',
  direction: '方向关系',
  opposite: '含义相反',
  equivalent: '同义改写',
  mismatch: '人物、金额或动作不符',
  'same-negation': '否定改写',
  unknown: '无关问题',
};

function order(values) {
  return values.map((_, i) => i).sort((a, b) => values[b] - values[a] || a - b);
}

function verify(text, stories, record, omitted = null) {
  const { hits, reason, raw, elapsed } = record;
  const indices = stories.map((_, i) => i).filter((i) => i !== omitted);
  const passages = indices.map((i) => stories[i]);
  assert.ok(Number.isSafeInteger(elapsed) && elapsed >= 0);
  assert.ok(Array.isArray(raw) && raw.length === indices.length);
  const positions = (values) =>
    order(values)
      .filter((i) => values[i] >= policy.activation)
      .slice(0, 2)
      .map((i) => indices[i]);
  const result = assess(text, passages, raw);
  assert.equal(reason, result.reason);
  assert.ok(Object.hasOwn(reasons, reason));
  assert.deepEqual(hits, positions(result.scores));
  const before = positions(previous(text, passages, raw).scores);
  return { hits, before, elapsed, reason: reasons[reason] };
}

export function check(set, input) {
  const sample = samples.find((s) => s.set === set);
  assert.ok(sample);
  assert.equal(input.schema, 'sh015.s2.local.v1');
  assert.equal(input.set, set);
  assert.deepEqual(input.policy, policy);
  assert.ok(Array.isArray(input.rows) && input.rows.length === sample.trials.length);
  const { stories, trials, title } = sample;
  const summary = {};
  const rows = trials.map(([group, text, target], i) => {
    const record = input.rows[i];
    assert.equal(record.group, group);
    assert.equal(record.target, target);
    const current = verify(text, stories, record);
    const { hits } = current;
    const found = hits[0] ?? null;
    const correct = found === target;
    const stats = (summary[group] ??= { count: 0, correct: 0, abstained: 0 });
    stats.count++;
    if (correct) stats.correct++;
    if (found === null) stats.abstained++;
    const status =
      target === null
        ? correct
          ? 'quiet'
          : 'wrong'
        : correct
          ? 'hit'
          : found === null
            ? 'miss'
            : 'wrong';
    let without = null;
    if (target !== null) {
      without = verify(text, stories, record.without, target);
      // This encoder processes one passage at a time. Removing another one
      // cannot silently replace, reorder or rescore the remaining examples.
      assert.deepEqual(
        record.without.raw,
        record.raw.filter((_, j) => j !== target),
      );
    } else assert.equal(record.without, null);
    return {
      ...current,
      without,
      number: i + 1,
      group: groups[group],
      text,
      target,
      found,
      status,
      shared: target === null ? null : overlap(text, stories[target]),
      leaders: order(record.raw)
        .slice(0, 3)
        .map((index) => ({ index, similarity: record.raw[index].toFixed(3) })),
    };
  });
  assert.deepEqual(summary, input.summary);
  return { title, stories, rows };
}

export function render(results, whole, event) {
  const mood = compare(whole, event);
  assert.equal(results.length, samples.length);
  const all = samples.map(({ set }, i) => check(set, results[i]));
  const asset = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');
  return asset('./report.html')
    .replace('/* CSS */', () => asset('./report.css'))
    .replace('/* DATA */', () => JSON.stringify({ all, mood }).replaceAll('<', '\\u003c'))
    .replace('/* SCRIPT */', () => asset('./view.js'));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [input, output] = process.argv.slice(2);
  const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
  writeFileSync(
    output,
    render(
      samples.map(({ set }) => read(resultPath(input, set))),
      read(input + '.emotion.whole.json'),
      read(input + '.emotion.event.json'),
    ),
    { flag: 'wx' },
  );
}
