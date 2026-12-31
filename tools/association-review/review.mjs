/* global document, Blob, allocate, dimensions, answered, summarize, rubric, emotionEdition */
// Inlined after scoring.mjs as a single module so file:// never needs imports.
const byId = (id) => document.getElementById(id);
const make = (tag, text) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
};
const deck = JSON.parse(byId('fixture').textContent);
const { methods: reviewMethods, names, sections, prefix } = rubric(deck.edition);
const sides = allocate(deck.trials, Math.random, deck.edition);
const votes = sides.map((a, i) => ({ number: i + 1, a }));
if (deck.edition === emotionEdition) {
  document.title = '情绪联想盲评 · Soul Harness H15';
  document.querySelector('h1').textContent = '情绪联想盲评';
  const info = document.querySelectorAll('#summary details p');
  info[0].textContent =
    '两种方法使用相同的合成记忆、情绪数值和传播步数。一种只用情绪，另一种还结合事件语义。三条结果都按历次激活峰值排序。';
  info[1].textContent =
    '共同命中时优先取同时符合情绪和事件的经历。分开命中时保留具体事件和一条情绪记忆。干扰题检验遇到生词、无关、模糊或矛盾线索时的回退。语义来自小型共现语料，情绪数值已给定。';
}
let index = 0;
let ballot;
byId('edition').textContent = deck.edition + ' · ' + deck.deckId.slice(0, 8);
byId('help').setAttribute('aria-controls', 'guide');
byId('help').setAttribute('aria-expanded', 'false');
byId('help').onclick = () => {
  const guide = byId('guide');
  guide.hidden = !guide.hidden;
  byId('help').setAttribute('aria-expanded', String(!guide.hidden));
};

const steps = votes.map(({ number }, i) => {
  const button = make('button', String(number).padStart(2, '0'));
  button.onclick = () => showQuestion(i);
  byId('steps').append(button);
  return button;
});

function update() {
  const done = votes.filter(answered).length;
  const complete = done === votes.length;
  byId('progress').textContent = ballot
    ? '评阅完成 · 已锁定'
    : '已完成 ' + done + ' / ' + votes.length;
  steps.forEach((button, i) => {
    const finished = answered(votes[i]);
    button.classList.toggle('done', finished);
    button.setAttribute('aria-current', String(i === index && !byId('exercise').hidden));
    button.setAttribute('aria-label', '第 ' + (i + 1) + ' 题，' + (finished ? '已完成' : '未完成'));
  });
  byId('back').disabled = index === 0;
  const next = byId('next');
  byId('results').hidden = !ballot;
  next.disabled = !answered(votes[index]) || Boolean(ballot && index === votes.length - 1);
  next.textContent = ballot
    ? '下一题 →'
    : complete
      ? '锁定并揭晓'
      : index === votes.length - 1
        ? '继续未完成题目 →'
        : '下一题 →';
  byId('hint').textContent = ballot
    ? '答案已锁定'
    : complete
      ? '揭晓后将无法修改'
      : '三项均需作答，可返回修改';
}

function card(trial, method, letter) {
  const article = make('article');
  const heading = make('h3');
  const badge = make('span', letter);
  badge.className = 'badge';
  heading.append(badge, ballot ? names[method] : '记忆组');
  const list = make('ol');
  for (const line of trial[method]) list.append(make('li', line));
  article.append(heading, list);
  return article;
}

function criterion({ id, title, choices }) {
  const group = make('div');
  group.setAttribute('role', 'radiogroup');
  const label = make('div', title);
  label.id = 'label-' + id;
  group.setAttribute('aria-labelledby', label.id);
  group.append(label);
  const row = votes[index];
  choices.forEach((choice, k) => {
    const option = make('label');
    const radio = make('input');
    radio.type = 'radio';
    radio.name = id;
    radio.value = String(k);
    radio.checked = row[id] === k;
    radio.disabled = Boolean(ballot);
    radio.onchange = () => {
      if (!ballot && radio.checked) {
        row[id] = k;
        update();
      }
    };
    option.append(radio, make('span', choice));
    group.append(option);
  });
  return group;
}

function showQuestion(i, focus = true) {
  index = i;
  const trial = deck.trials[i];
  byId('summary').hidden = true;
  byId('exercise').hidden = false;
  byId('question').textContent =
    '线索 ' + String(i + 1).padStart(2, '0') + (ballot ? ' · ' + sections[trial.channel] : '');
  byId('cue').textContent = trial.prompt;
  const left = sides[i];
  const right = reviewMethods.find((method) => method !== left);
  byId('pairs').replaceChildren(card(trial, left, 'A'), card(trial, right, 'B'));
  byId('criteria').replaceChildren(...dimensions.map(criterion));
  update();
  if (focus) byId('cue').focus();
}

function scoreTable(kind, results) {
  const section = make('section');
  section.className = 'score';
  const heading = make(
    'h3',
    sections[kind] +
      ' · ' +
      (kind === 'all' ? votes.length : deck.trials.filter((t) => t.channel === kind).length) +
      ' 题',
  );
  const table = make('table');
  table.setAttribute('aria-label', sections[kind] + '评分');
  const headers = table.createTHead().insertRow();
  for (const label of [
    '判断',
    ...reviewMethods.map((method) => names[method]),
    '相当或都有',
    '都没有',
  ]) {
    const th = make('th', label);
    th.scope = 'col';
    headers.append(th);
  }
  const body = table.createTBody();
  for (const { id, title } of dimensions) {
    const tr = body.insertRow();
    const th = make('th', { match: '更贴合', breadth: '延伸更多', drift: '明显跑题' }[id]);
    th.title = title;
    th.scope = 'row';
    tr.append(th);
    for (const key of [...reviewMethods, 'both', 'neither'])
      tr.insertCell().textContent = results[id][key];
  }
  section.append(heading, table);
  return section;
}

function showSummary() {
  if (!votes.every(answered)) return;
  if (!ballot) {
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
    const ballotId = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    const record = { edition: deck.edition, deckId: deck.deckId, ballotId, rows: votes };
    const { results } = summarize(deck, [record]);
    ballot = record;
    byId('tables').replaceChildren(
      ...Object.entries(results).map(([kind, result]) => scoreTable(kind, result)),
    );
    byId('criteria').replaceChildren();
  }
  byId('exercise').hidden = true;
  byId('summary').hidden = false;
  update();
  byId('resultTitle').focus();
}

byId('rating').onsubmit = (event) => event.preventDefault();
byId('back').onclick = () => showQuestion(index - 1);
byId('next').onclick = () => {
  if (!ballot && votes.every(answered)) showSummary();
  else showQuestion(index + 1 < votes.length ? index + 1 : votes.findIndex((v) => !answered(v)));
};
byId('results').onclick = showSummary;
byId('inspect').onclick = () => showQuestion(0);
byId('save').onclick = () => {
  if (!ballot) return;
  const file = new Blob([JSON.stringify(ballot) + '\n'], { type: 'application/json' });
  const link = make('a');
  link.download = prefix + ballot.ballotId + '.json';
  link.href = URL.createObjectURL(file);
  link.click();
  globalThis.setTimeout(() => URL.revokeObjectURL(link.href), 30000);
};
showQuestion(0, false);
