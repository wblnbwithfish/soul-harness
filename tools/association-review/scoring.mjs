/** Shared by the offline module and the optional Node results reader. No I/O. */
export const methods = ['lexical', 'association'];
export const channels = ['semantic', 'emotion', 'context'];
export const emotionEdition = 'sh015-h15-emotion-1';
export function rubric(edition) {
  if (edition === emotionEdition)
    return {
      methods: ['emotionOnly', 'eventBound'],
      channels: ['joint', 'split', 'control'],
      names: { emotionOnly: '仅情绪', eventBound: '事件加情绪' },
      sections: { all: '全部线索', joint: '共同命中', split: '分开命中', control: '干扰对照' },
      prefix: 'H15E-',
    };
  check(edition === 'sh015-h15-1');
  return {
    methods,
    channels,
    names: { lexical: '词法两跳', association: '持续联想' },
    sections: { all: '全部线索', semantic: '语义', emotion: '情绪', context: '情境' },
    prefix: 'H15-',
  };
}
export const dimensions = [
  { id: 'match', title: '更贴合线索', choices: ['A 组', 'B 组', '相当', '都不贴合'] },
  { id: 'breadth', title: '有用的延伸更多', choices: ['A 组', 'B 组', '相当', '都没有'] },
  { id: 'drift', title: '明显跑题', choices: ['A 组', 'B 组', '两组都有', '都没有'] },
];

function check(ok) {
  if (!ok) throw Error('评分文件无效、版本不符或尚未完成。');
}

function exact(row, keys) {
  check(row !== null && typeof row === 'object' && !Array.isArray(row));
  check(Object.keys(row).length === keys.length && keys.every((k) => Object.hasOwn(row, k)));
}

// Fisher-Yates within each cue family. Each method is A for two of four
// prompts, so always choosing the same side cannot give either an advantage.
export function allocate(trials, random = Math.random, edition = 'sh015-h15-1') {
  const { channels, methods } = rubric(edition);
  const sides = Array(trials.length);
  for (const channel of channels) {
    const group = trials
      .map((trial, i) => (trial.channel === channel ? i : -1))
      .filter((i) => i >= 0);
    check(group.length === 4);
    for (let i = group.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [group[i], group[j]] = [group[j], group[i]];
    }
    group.forEach((i, k) => {
      sides[i] = methods[k % 2];
    });
  }
  check(trials.length === 12);
  return sides;
}

export function answered(votes) {
  return dimensions.every(
    ({ id }) => Number.isInteger(votes[id]) && votes[id] >= 0 && votes[id] < 4,
  );
}

export function summarize(deck, ballots) {
  check(Array.isArray(ballots) && ballots.length > 0 && ballots.length <= 100);
  const { channels, methods } = rubric(deck.edition);
  const ids = new Set();
  const counts = () => ({ [methods[0]]: 0, [methods[1]]: 0, both: 0, neither: 0 });
  const results = Object.fromEntries(
    ['all', ...channels].map((kind) => [
      kind,
      Object.fromEntries(dimensions.map(({ id }) => [id, counts()])),
    ]),
  );
  for (const ballot of ballots) {
    exact(ballot, ['edition', 'deckId', 'ballotId', 'rows']);
    check(ballot.edition === deck.edition && ballot.deckId === deck.deckId);
    check(
      typeof ballot.ballotId === 'string' &&
        /^[a-f0-9]{32}$/u.test(ballot.ballotId) &&
        !ids.has(ballot.ballotId),
    );
    ids.add(ballot.ballotId);
    check(Array.isArray(ballot.rows) && ballot.rows.length === deck.trials.length);
    const leftCount = Object.fromEntries(channels.map((k) => [k, 0]));
    for (const [i, row] of ballot.rows.entries()) {
      exact(row, ['number', 'a', 'match', 'breadth', 'drift']);
      check(row.number === i + 1 && methods.includes(row.a) && answered(row));
      const channel = deck.trials[i].channel;
      check(channels.includes(channel));
      if (row.a === methods[0]) leftCount[channel]++;
      const b = methods.find((method) => method !== row.a);
      for (const { id } of dimensions) {
        const option = [row.a, b, 'both', 'neither'][row[id]];
        results.all[id][option]++;
        results[channel][id][option]++;
      }
    }
    check(channels.every((k) => leftCount[k] === 2));
  }
  return { ballots: ballots.length, results };
}
