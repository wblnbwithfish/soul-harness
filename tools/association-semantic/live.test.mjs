/** Explicit local verification only. Example labels never enter scoring.
 * Each positive also gets a new authorized window with its target absent.
 */
import { writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { isAbsolute } from 'node:path';
import { expect, test } from 'vitest';
import { audit, cue, lines } from './diagnostic.mjs';
import { episodes, prompts } from '../association-review/emotion-corpus.mjs';
import { semanticFixture } from '../../apps/soul-daemon/test/helpers/semantic.ts';
import { overlap } from './cases.mjs';
import { samples, resultPath } from './samples.mjs';
import { cosines, localScorer } from './scorer.mjs';
import { policy, assess, acceptAssociationHit } from './strengths.mjs';

const home = process.env.SH015_ENCODER_HOME;
const destination = process.env.SH015_RESULTS;
const selection = { seedMode: 'baseline' };

test.each(samples)(
  'P4 S2 Chinese retrieval through the bounded two-read API ($set)',
  async ({ set, stories, trials }) => {
    if (!home || !isAbsolute(home))
      throw new Error('Set SH015_ENCODER_HOME to the trusted offline installation.');
    if (destination && !isAbsolute(destination))
      throw new Error('Use an absolute path for the new report.');
    const { admit, verify } = await semanticFixture([...stories, ...trials.map((t) => t[1])]);
    const { client, personaId, graph } = await admit('s2-live', stories);
    const ids = stories.map((s) => graph.fragments.find((f) => f.text === s).nodeId);
    const rows = [];
    const receipts = [];
    async function run(text, omit = null) {
      const available = stories.filter((_, i) => i !== omit);
      const window =
        omit === null
          ? selection
          : { seedMode: 'explicit', seedNodeIds: ids.filter((_, i) => i !== omit) };
      const started = performance.now();
      let raw;
      const score = async (query, passages, signal) => {
        expect(query).toBe(text);
        expect([...passages].sort()).toEqual([...available].sort());
        const values = await cosines(home, query, passages, signal);
        raw = available.map((story) => values[passages.indexOf(story)]);
        return assess(query, passages, values).scores;
      };
      const result = (
        await client.associate(
          { personaId, selection: window, text },
          Object.assign(score, { acceptAssociationHit }),
        )
      ).take();
      receipts.push(result.receipt);
      const elapsed = Math.round(performance.now() - started);
      expect(raw).toHaveLength(available.length);
      expect(result.hits.every((h) => h.semantic && !h.emotion && available.includes(h.text))).toBe(
        true,
      );
      expect(result.truncated).toBe(false);
      const hits = result.hits.map((h) => stories.indexOf(h.text));
      const { scores: supplied, reason } = assess(text, available, raw);
      expect(hits).toHaveLength(supplied.filter((s) => s >= policy.activation).length);
      for (const hit of result.hits)
        expect(hit.activation).toBeCloseTo(supplied[available.indexOf(hit.text)], 5);
      return { hits, reason, elapsed, raw };
    }
    for (const [group, text, target] of trials) {
      const primary = await run(text);
      if (set === 'initial' && target !== null) expect(overlap(text, stories[target])).toBe(0);
      const without = target === null ? null : await run(text, target);
      rows.push({ group, target, ...primary, without });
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
    console.log(
      JSON.stringify({
        set,
        summary,
        removed: rows.filter((r) => r.without).length,
        remaining: rows.filter((r) => r.without?.hits.length).length,
      }),
    );
    if (destination)
      writeFileSync(
        resultPath(destination, set),
        JSON.stringify({ schema: 'sh015.s2.local.v1', set, policy, summary, rows }, null, 2) + '\n',
        { flag: 'wx' },
      );
    // Guard both recall and abstention. A correct first hit must not hide a
    // contradictory second one, including when only the wrong direction exists.
    for (const row of rows) {
      if (row.group === 'direction') {
        expect(row.hits).toEqual([row.target]);
        expect(row.without.hits).toEqual([]);
      }
      if (['opposite', 'mismatch'].includes(row.group)) expect(row.hits).toEqual([]);
    }
    if (summary.unknown)
      expect(summary.unknown.abstained).toBeGreaterThanOrEqual(summary.unknown.count - 1);
    const positives = rows.filter((r) => r.target !== null);
    expect(positives.filter((r) => r.hits[0] === r.target).length).toBeGreaterThanOrEqual(
      positives.length - 1,
    );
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
        await client.associate(
          { personaId, selection, text, emotion: value },
          Object.assign(score, { acceptAssociationHit }),
        )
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

// A zero semantic score alone does not exclude an emotional focus or a
// neighbour. Exercise the public client with and without the local veto.
test.each([
  {
    label: 'actor',
    query: '姐姐把旧相机赠给了我。',
    same: '姐姐送给我一台旧相机。',
    reverse: '我送给姐姐一台旧相机。',
    detail: '一起试机时，镜头盖掉进了草丛。',
  },
  {
    label: 'named sender',
    query: '苏敏没有给我发照片。',
    same: '苏敏没把照片发给我。',
    reverse: '我没给苏敏发照片。',
    detail: '我那天在挑相纸。',
  },
  {
    label: 'question about a teacher',
    query: '你还记得顾妍是田松的老师吗？',
    same: '田松是顾妍的学生。',
    reverse: '田松是顾妍的老师。',
    detail: '教室里有两块黑板。',
  },
  {
    label: 'yes-no question about a loan',
    query: '小齐是不是把折叠椅借给了老范？',
    same: '小齐把露营用的折叠椅借给了老范。',
    reverse: '老范把露营用的折叠椅借给了小齐。',
    detail: '帐篷外面有一盏灯。',
  },
  {
    label: 'message recipient in a question',
    query: '顾宁有没有给我发照片？',
    same: '顾宁把照片发给了我。',
    reverse: '我发给顾宁照片。',
    detail: '那天的天空很蓝。',
  },
  {
    label: 'outcome',
    query: '上个月的演讲比赛并没有取消。',
    // Keep a strong equivalent in the graph. A distant alternative is
    // intentionally not promoted when a conflicting passage leads.
    same: '上个月的演讲比赛没有取消。',
    reverse: '上个月的演讲比赛取消了。',
    detail: '主席台上有一束花。',
  },
])(
  'a conflicting $label is never reintroduced by edges or emotional activation',
  async ({ query, same, reverse, detail }) => {
    const { admit, verify } = await semanticFixture([query, same, reverse, detail]);
    const stories = [same, reverse, detail];
    const vector = [0.7, 0.6, 0.5];
    const { client, personaId, graph } = await admit(
      's2-paths',
      stories,
      ['n1', 'n2'].map((id, i) => ({
        tempId: 'path' + i,
        fromTempId: 'n0',
        toTempId: id,
        relation: 'Causal',
        weight: 1,
        confidence: 1,
      })),
      [undefined, { schema: 'soul.memory.emotion.v1', vector, labels: [] }],
    );
    const local = localScorer(home);
    const receipts = [];
    async function call(story, emotion, filter) {
      const nodeId = graph.fragments.find((f) => f.text === story).nodeId;
      const input = {
        personaId,
        text: query,
        selection: { seedMode: 'explicit', seedNodeIds: [nodeId] },
        ...(emotion ? { emotion } : {}),
      };
      const callback = filter
        ? local
        : async (text, passages, signal) => {
            const scores = await local(text, passages, signal);
            expect(passages).toContain(story);
            // The conflicting text cannot have a semantic score, whether
            // encountered in prepare or only during graph expansion.
            const i = passages.indexOf(reverse);
            if (i >= 0) expect(scores[i]).toBe(0);
            if (story === same)
              expect(scores[passages.indexOf(same)]).toBeGreaterThanOrEqual(policy.activation);
            return scores;
          };
      const result = (await client.associate(input, callback)).take();
      receipts.push(result.receipt);
      return result;
    }
    const spread = await call(same, undefined, false);
    expect(spread.hits.some((h) => h.text === reverse && !h.semantic && !h.emotion)).toBe(true);
    const filtered = await call(same, undefined, true);
    expect(filtered.hits.map((h) => h.text)).toEqual([same, detail]);
    expect(filtered.truncated).toBe(true);
    const echo = await call(reverse, vector, false);
    expect(echo.hits.some((h) => h.text === reverse && h.emotion && !h.semantic)).toBe(true);
    const empty = await call(reverse, vector, true);
    expect(empty.hits).toEqual([]);
    expect(empty.truncated).toBe(true);
    await verify(...receipts);
  },
);

// Keep the first, more distant reformulation too. The explicit start node
// has two neighbours in this E6 window. None should become a semantic seed.
test('a conflicting leader cannot promote a distant reformulation into graph spread', async () => {
  const text = '上个月的演讲比赛并没有取消。';
  const same = '上个月的演讲比赛照常举行了。';
  const reverse = '上个月的演讲比赛取消了。';
  const detail = '主席台上有一束花。';
  const stories = [same, reverse, detail];
  const { admit, verify } = await semanticFixture([text, ...stories]);
  const { client, personaId, graph } = await admit(
    's2-distance',
    stories,
    ['n1', 'n2'].map((id, i) => ({
      tempId: 'path' + i,
      fromTempId: 'n0',
      toTempId: id,
      relation: 'Causal',
      weight: 1,
      confidence: 1,
    })),
  );
  const id = graph.fragments.find((f) => f.text === same).nodeId;
  let batch, raw;
  const score = async (query, passages, signal) => {
    batch = [...passages];
    raw = await cosines(home, query, passages, signal);
    return assess(query, passages, raw).scores;
  };
  // Deliberately omit the final veto to check the scoring stage alone.
  const result = (
    await client.associate(
      { personaId, text, selection: { seedMode: 'explicit', seedNodeIds: [id] } },
      score,
    )
  ).take();
  await verify(result.receipt);
  expect(batch).toContain(same);
  expect(batch).toContain(reverse);
  expect(raw[batch.indexOf(reverse)] - raw[batch.indexOf(same)]).toBeGreaterThan(
    policy.maxCorrection,
  );
  expect(result.hits).toEqual([]);
});
