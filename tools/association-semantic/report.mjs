/** Recompute all rankings from known synthetic cases. Never render arbitrary HTML or caller text. */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { stories, trials, challenge, confirmation, overlap } from './cases.mjs';
import { compare } from './diagnostic.mjs';
import { assess, policy } from './strengths.mjs';

const groups = {
  paraphrase: '普通改写',
  rephrase: '普通改写',
  direction: '方向关系',
  opposite: '含义相反',
  'same-negation': '否定改写',
  unknown: '无关问题',
};
const reasons = {
  below: '相似度偏低',
  competing: '前两名太接近',
  negation: '同一短语有否定冲突',
  retrieved: '达到召回条件',
};
function order(values) {
  return values.map((_, i) => i).sort((a, b) => values[b] - values[a] || a - b);
}
function positions(values) {
  return order(values)
    .filter((i) => values[i] >= policy.activation)
    .slice(0, 2);
}

export function check(set, input) {
  const sample =
    set === 'initial' ? { stories, trials } : set === 'challenge' ? challenge : confirmation;
  assert.equal(input.schema, 'sh015.s1.local.v3');
  assert.equal(input.set, set);
  assert.deepEqual(input.policy, policy);
  assert.equal(input.rows.length, sample.trials.length);
  const summary = {};
  const rows = sample.trials.map(([group, text, target], i) => {
    const { hits, reason, raw, elapsed } = input.rows[i];
    assert.equal(input.rows[i].target, target);
    assert.equal(input.rows[i].group, group);
    assert.ok(Number.isSafeInteger(elapsed) && elapsed >= 0);
    assert.equal(raw.length, sample.stories.length);
    const result = assess(text, sample.stories, raw);
    assert.equal(reason, result.reason);
    assert.deepEqual(hits, positions(result.scores));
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
    return {
      number: i + 1,
      group: groups[group],
      text,
      target,
      found,
      hits,
      status,
      reason: reasons[reason],
      elapsed,
      shared: target === null ? null : overlap(text, sample.stories[target]),
      leaders: order(raw)
        .slice(0, 3)
        .map((index) => ({ index, similarity: raw[index].toFixed(3) })),
    };
  });
  assert.deepEqual(summary, input.summary);
  return { stories: sample.stories, rows };
}

export function render(initial, extra, holdout, whole, event) {
  const mood = compare(whole, event);
  const data = [
    check('initial', initial),
    check('challenge', extra),
    check('confirmation', holdout),
  ];
  const asset = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');
  return asset('./report.html')
    .replace('/* CSS */', () => asset('./report.css'))
    .replace('/* DATA */', () => JSON.stringify({ all: data, mood }).replaceAll('<', '\\u003c'))
    .replace('/* SCRIPT */', () => asset('./view.js'));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [input, output] = process.argv.slice(2);
  const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
  writeFileSync(
    output,
    render(
      read(input),
      read(input + '.challenge.json'),
      read(input + '.confirmation.json'),
      read(input + '.emotion.whole.json'),
      read(input + '.emotion.event.json'),
    ),
    { flag: 'wx' },
  );
}
