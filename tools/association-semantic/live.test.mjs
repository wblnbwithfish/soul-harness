/** Optional, repeatable verification with the SDK, real loopback and a pinned CPU encoder.
 * Only generated examples may appear in this fixture. Save offsets, never real memory identifiers.
 */
import { writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { isAbsolute } from 'node:path';
import { expect, test } from 'vitest';
import { audit, cue, lines } from './diagnostic.mjs';
import { episodes, prompts } from '../association-review/emotion-corpus.mjs';
import { semanticFixture } from '../../apps/soul-daemon/test/helpers/semantic.ts';
import {
  stories as firstStories,
  trials as firstTrials,
  challenge,
  confirmation,
  overlap,
} from './cases.mjs';
import { cosines, localScorer } from './scorer.mjs';
import { policy, assess } from './strengths.mjs';

const home = process.env.SH015_ENCODER_HOME;
const destination = process.env.SH015_RESULTS;
const selection = { seedMode: 'baseline' };

test.each([
  { set: 'initial', stories: firstStories, trials: firstTrials },
  { set: 'challenge', ...challenge },
  { set: 'confirmation', ...confirmation },
])(
  'P4 S1 Chinese retrieval through the bounded two-read API ($set)',
  async ({ set, stories, trials }) => {
    if (!home || !isAbsolute(home))
      throw new Error('Set SH015_ENCODER_HOME to the trusted offline installation.');
    if (destination && !isAbsolute(destination))
      throw new Error('Use an absolute path for the new report.');
    const { admit, verify } = await semanticFixture([...stories, ...trials.map((t) => t[1])]);
    const { client, personaId } = await admit('s1-live', stories);
    const rows = [];
    const receipts = [];
    for (const [group, text, target] of trials) {
      const started = performance.now();
      let raw;
      const result = (
        await client.associate({ personaId, selection, text }, async (query, passages, signal) => {
          expect([...passages].sort()).toEqual([...stories].sort());
          const scores = await cosines(home, query, passages, signal);
          raw = stories.map((story) => scores[passages.indexOf(story)]);
          return assess(query, passages, scores).scores;
        })
      ).take();
      receipts.push(result.receipt);
      const elapsed = Math.round(performance.now() - started);
      expect(raw).toHaveLength(stories.length);
      expect(result.hits.every((h) => h.semantic && !h.emotion && stories.includes(h.text))).toBe(
        true,
      );
      expect(result.truncated).toBe(false);
      const hits = result.hits.map((h) => stories.indexOf(h.text));
      const { scores: supplied, reason } = assess(text, stories, raw);
      expect(hits).toHaveLength(supplied.filter((s) => s >= policy.activation).length);
      for (const [index, hit] of result.hits.entries())
        expect(hit.activation).toBeCloseTo(supplied[hits[index]], 5);
      if (set === 'initial' && target !== null) expect(overlap(text, stories[target])).toBe(0);
      rows.push({ group, target, hits, reason, elapsed, raw });
    }
    await verify(...receipts);
    const summary = {};
    for (const group of new Set(rows.map((r) => r.group))) {
      const subset = rows.filter((r) => r.group === group);
      summary[group] = {
        count: subset.length,
        correct: subset.filter((r) => (r.hits[0] ?? null) === r.target).length,
        abstained: subset.filter((r) => !r.hits.length).length,
      };
    }
    console.log(JSON.stringify(summary));
    if (destination)
      writeFileSync(
        set === 'initial' ? destination : destination + '.' + set + '.json',
        JSON.stringify({ schema: 'sh015.s1.local.v3', set, policy, summary, rows }, null, 2) + '\n',
        { flag: 'wx' },
      );
    // Sanity gates only. Explicitly retain all mistakes and abstentions in the report.
    const positives = summary[set === 'initial' ? 'paraphrase' : 'rephrase'];
    expect(positives.correct).toBeGreaterThanOrEqual(positives.count - 1);
    expect(summary.unknown.abstained).toBeGreaterThanOrEqual(summary.unknown.count - 1);
    expect(summary.direction.abstained + summary.direction.correct).toBe(summary.direction.count);
    expect(summary.opposite.abstained).toBeGreaterThanOrEqual(summary.opposite.count / 2);
  },
);

test('the reference callback runs without an oracle and distinguishes weakly separated alternatives', async () => {
  const samples = [
    '每天清晨我都带着小狗沿河散步。',
    '昨晚错过地铁，最后是坐出租车回家的。',
    '银行卡落在自动取款机里了。',
    '下雨天我忘了带伞，躲在便利店里等天晴。',
    '站台只剩最后一辆公交，我冲过去好歹赶上了。',
    '发烧那天，医生让我在家卧床休息。',
    '我的吉他有一根弦断了。',
  ];
  const q = '琴上的钢丝崩开了';
  const ambiguous = '总算搭上了夜里的末班车';
  const { admit, verify } = await semanticFixture([...samples, q, ambiguous]);
  const { client, personaId } = await admit('s1-example', samples);
  const score = localScorer(home);
  const found = (await client.associate({ personaId, selection, text: q }, score)).take();
  expect(found.hits.map((h) => h.text)).toEqual([samples[6]]);
  const unsure = (await client.associate({ personaId, selection, text: ambiguous }, score)).take();
  expect(unsure.hits).toEqual([]);
  await verify(found.receipt, unsure.receipt);
});

// A separate diagnostic on the 12 event openers. No answer IDs, previous
// ballots, word groups or generated activation vectors go to the encoder.
test.each(['whole', 'event'])(
  'real scoring on the event openers from the E1 mood exercise (%s)',
  async (mode) => {
    const emotions = episodes.map((e) =>
      e.emotion ? { schema: 'soul.memory.emotion.v1', vector: e.emotion, labels: [] } : undefined,
    );
    // Only these authored inputs separate scene and reaction at a comma.
    // Never split arbitrary caller text or inspect the expected memory.
    const queries = prompts.map((p) => cue(mode, p));
    const { admit, verify } = await semanticFixture([...lines, ...queries]);
    const { client, personaId } = await admit('s1-mood', lines, [], emotions);
    const results = [],
      receipts = [];
    for (const [i, { group, value }] of prompts.entries()) {
      const text = queries[i];
      let raw, reason;
      const score = async (query, passages, signal) => {
        expect([...passages].sort()).toEqual([...lines].sort());
        const values = await cosines(home, query, passages, signal);
        raw = lines.map((line) => values[passages.indexOf(line)]);
        const decision = assess(query, passages, values);
        reason = decision.reason;
        return decision.scores;
      };
      const result = (
        await client.associate({ personaId, selection, text, emotion: value }, score)
      ).take();
      receipts.push(result.receipt);
      expect(result.hits.every((h) => lines.includes(h.text))).toBe(true);
      expect(result.hits.some((h) => h.emotion)).toBe(true);
      results.push({
        group,
        raw,
        reason,
        hits: result.hits.map((h) => ({
          index: lines.indexOf(h.text),
          semantic: h.semantic,
          emotion: h.emotion,
        })),
      });
    }
    await verify(...receipts);
    // Targets are defined by the scenario descriptions, applied only after all decisions.
    const result = audit(mode, results);
    if (destination)
      writeFileSync(
        destination + '.emotion.' + mode + '.json',
        JSON.stringify(result, null, 2) + '\n',
        { flag: 'wx' },
      );
    console.log('Separate E1 opener diagnostic', JSON.stringify(result.counts));
    expect(result.counts.joint).toBe(4);
    expect(result.counts.split).toBeGreaterThanOrEqual(mode === 'event' ? 3 : 1);
    expect(result.counts.control).toBeGreaterThanOrEqual(3);
  },
);
