/** Shared scorer audit for a fixed, wholly synthetic E1 companion experiment.
 * Only the authored examples have an event/reaction boundary at the first comma.
 */
import assert from 'node:assert/strict';
import { episodes, prompts } from '../association-review/emotion-corpus.mjs';
import { assess } from './strengths.mjs';

export const lines = episodes.map((e) => e.lines[0]);
export function cue(mode, prompt) {
  return mode === 'event' ? prompt.text.split('，')[0] : prompt.text;
}

export function audit(mode, observed) {
  const targets = [0, 9, null, 11, null, 1, 10, 3, null, 2, null, 8];
  assert.ok(['whole', 'event'].includes(mode));
  assert.equal(observed.length, targets.length);
  const rows = observed.map(({ group, raw, reason, hits }, i) => {
    const prompt = prompts[i];
    assert.equal(group, prompt.group);
    const decision = assess(cue(mode, prompt), lines, raw);
    assert.equal(reason, decision.reason);
    assert.ok(Array.isArray(hits) && hits.length > 0 && hits.length <= 3);
    assert.ok(hits.some((h) => h.emotion));
    assert.equal(new Set(hits.map((h) => h.index)).size, hits.length);
    for (const { index, semantic, emotion } of hits) {
      assert.ok(Number.isInteger(index) && lines[index]);
      assert.equal(typeof semantic, 'boolean');
      assert.equal(typeof emotion, 'boolean');
      assert.ok(semantic || emotion);
      if (semantic) assert.ok(decision.scores[index] > 0);
      if (emotion) assert.ok(episodes[index].emotion);
    }
    const target = targets[i];
    const correct =
      target === null
        ? !hits.some((h) => h.semantic)
        : hits[0].index === target && hits[0].semantic;
    return { group, raw, reason, hits, target, correct };
  });
  const counts = Object.fromEntries(
    ['joint', 'split', 'control'].map((group) => [
      group,
      rows.filter((r) => r.group === group && r.correct).length,
    ]),
  );
  return { schema: 'sh015.s1.mood.v1', mode, counts, rows };
}

export function compare(whole, event) {
  for (const [mode, data] of [
    ['whole', whole],
    ['event', event],
  ])
    assert.deepEqual(data, audit(mode, data.rows));
  const view = (r) => ({
    correct: r.correct,
    focus: r.hits.filter((h) => h.semantic).map((h) => lines[h.index]),
    mood: r.hits.filter((h) => h.emotion).map((h) => lines[h.index]),
  });
  const rows = prompts.map((p, i) => ({
    text: p.text,
    scene: cue('event', p),
    group: p.group,
    expected: lines[whole.rows[i].target] ?? null,
    whole: view(whole.rows[i]),
    event: view(event.rows[i]),
  }));
  return { rows, whole: whole.counts, event: event.counts };
}
