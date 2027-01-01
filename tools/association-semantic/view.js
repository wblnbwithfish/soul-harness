/* Local-only report. Display text and numbers, never evaluate a response. */
(() => {
  const doc = globalThis.document;
  const el = (id) => doc.getElementById(id);
  const { all, mood } = JSON.parse(el('dataset').textContent);
  const names = { hit: '首位命中', quiet: '正确留空', miss: '漏召', wrong: '误召' };
  const filters = { all: '全部', ...names };
  const create = (tag, text, css) => {
    const node = doc.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (css) node.className = css;
    return node;
  };
  const label = (id, value) => {
    el(id).textContent = value;
  };
  const questions = all.flatMap((s) => s.rows);
  const direction = questions.filter((r) => r.group === '方向关系');
  const opposite = questions.filter((r) => r.group === '含义相反');
  const removed = questions.filter((r) => r.without);
  const correct = (rows, key) => rows.filter((r) => (r[key][0] ?? null) === r.target).length;
  const blank = (rows, key) => rows.filter((r) => !r.without[key].length).length;
  const summary = (rows) =>
    '符合预设　S1 ' +
    correct(rows, 'before') +
    ' → S2 ' +
    correct(rows, 'hits') +
    ' / ' +
    rows.length;
  function highlight(title, rows, count) {
    const item = create('div');
    item.append(
      create('span', title),
      create('strong', count(rows, 'hits') + ' / ' + rows.length),
      create('small', 'S1　' + count(rows, 'before') + ' / ' + rows.length),
    );
    el('highlights').append(item);
  }
  highlight('方向选对', direction, correct);
  highlight('反义留空', opposite, correct);
  highlight('移除方向题目标后留空', direction, blank);
  label(
    'total',
    '全部 ' +
      questions.length +
      ' 题' +
      '　' +
      summary(questions) +
      '　·　另有 ' +
      removed.length +
      ' 次移除实验，其中 ' +
      (removed.length - blank(removed, 'hits')) +
      ' 次仍有其他建议',
  );
  let set = 0;
  let filter = 'all';
  let current = [];
  let index = 0;
  const choose = (next, scroll = false) => {
    index = next;
    const row = current[index];
    el('detail').hidden = !row;
    if (!row) return;
    const buttons = Array.from(el('rows').children);
    buttons.forEach((b, i) => b.setAttribute('aria-current', String(i === index)));
    if (scroll) {
      const box = el('rows');
      const b = buttons[index];
      box.scrollTop +=
        b.getBoundingClientRect().top -
        box.getBoundingClientRect().top -
        box.clientHeight / 2 +
        b.clientHeight / 2;
    }
    const stories = all[set].stories;
    label('question', row.text);
    label('group', '第 ' + row.number + ' 题 · ' + row.group);
    label('status', names[row.status]);
    el('status').className = row.status;
    const describe = (ids) => ids.map((i) => stories[i]).join('　') || '没有返回记忆';
    label('previous', describe(row.before));
    label('response', describe(row.hits));
    el('omission').hidden = !row.without;
    if (row.without) {
      label('without-before', 'S1　' + describe(row.without.before));
      label('without-after', 'S2　' + describe(row.without.hits));
      label('without-explain', row.without.reason);
      el('without-after').className = row.without.hits.length ? 'miss' : 'quiet';
    }
    label('reason', row.reason);
    label('expected', row.target === null ? '应当留空' : stories[row.target]);
    label(
      'shared',
      row.shared === null
        ? '未指定对应事件'
        : '查询和目标共有 ' + row.shared + ' 个不同的连续双字组合',
    );
    label(
      'change',
      row.status === 'wrong'
        ? '这条结果与预设目标不符。请核对主语、方向和否定词。'
        : row.status === 'miss'
          ? '有对应记忆，这次没有把它召回。'
          : '',
    );
    el('rank').replaceChildren(
      ...row.leaders.map(({ index, similarity }) => {
        const li = create('li');
        const meter = create('meter');
        meter.min = 0;
        meter.max = 1;
        meter.value = Math.max(0, Number(similarity));
        meter.setAttribute('aria-label', '余弦相似度 ' + similarity);
        li.append(create('span', stories[index]), create('strong', similarity), meter);
        return li;
      }),
    );
    label(
      'elapsed',
      '端到端用时 ' +
        (row.elapsed / 1000).toFixed(2) +
        ' 秒 · 本组含 ' +
        stories.length +
        ' 段记忆',
    );
    el('prev').disabled = index === 0;
    el('next').disabled = index === current.length - 1;
  };
  function list() {
    const rows = all[set].rows;
    const group = el('groups').value;
    const subset = el('subset').value;
    current = rows.filter((r) => {
      if ((filter !== 'all' && r.status !== filter) || (group && group !== r.group)) return false;
      if (subset === 'changed') return r.before.join() !== r.hits.join();
      if (subset === 'missing') return Boolean(r.without?.hits.length);
      return true;
    });
    for (const b of el('filters').children)
      b.setAttribute('aria-pressed', String(b.dataset.key === filter));
    label(
      'count',
      current.length
        ? '显示 ' + current.length + ' / ' + rows.length + ' 题'
        : '当前筛选下没有题目，可切换对比条件、题型或结果。',
    );
    el('rows').replaceChildren(
      ...current.map((r, i) => {
        const b = create('button');
        b.type = 'button';
        b.append(
          create('small', r.number + ' · ' + r.group),
          create('em', names[r.status], r.status),
          create('span', r.text),
        );
        b.onclick = () => choose(i);
        return b;
      }),
    );
    el('rows').scrollTop = 0;
    choose(0);
  }
  function activate(next) {
    set = next;
    filter = 'all';
    const rows = all[set].rows;
    el('subset').value = 'all';
    label('summary', summary(rows));
    label(
      'stage',
      set === all.length - 1
        ? '第二轮验证题，修正口语后复测'
        : set === all.length - 2
          ? '师生、亲属、上下级与态度'
          : '开发过程中已看过的题目',
    );
    const groups = ['', ...new Set(rows.map((r) => r.group))];
    el('groups').replaceChildren(
      ...groups.map((g) => {
        const item = create('option', g || '全部题型');
        item.value = g;
        return item;
      }),
    );
    Array.from(el('sets').children).forEach((b, i) =>
      b.setAttribute('aria-pressed', String(i === set)),
    );
    el('overview').replaceChildren(
      ...Object.entries(names).map(([key, title]) => {
        const c = create('div', undefined, 'stat ' + key);
        c.append(
          create('strong', rows.filter((r) => r.status === key).length),
          create('span', title),
        );
        return c;
      }),
    );
    list();
  }
  for (const [key, value] of Object.entries(filters)) {
    const b = create('button', value);
    b.dataset.key = key;
    b.type = 'button';
    b.onclick = () => {
      filter = key;
      list();
    };
    el('filters').append(b);
  }
  all.forEach(({ title, rows }, i) => {
    const b = create('button', title);
    b.append(create('small', rows.length));
    b.type = 'button';
    b.onclick = () => activate(i);
    el('sets').append(b);
  });
  el('subset').onchange = list;
  el('groups').onchange = list;
  el('prev').onclick = () => choose(index - 1, true);
  el('next').onclick = () => choose(index + 1, true);
  const labels = { joint: '共同命中', split: '分开命中', control: '只看情绪' };
  const total = (counts) => Object.values(counts).reduce((a, b) => a + b, 0);
  label(
    'contrast',
    '情绪对照 · 共 12 题　整句符合 ' +
      total(mood.whole) +
      ' 题，分开输入符合 ' +
      total(mood.event) +
      ' 题',
  );
  function outcome(title, entry) {
    const part = create('div', undefined, 'block');
    const mark = entry.correct ? '符合' : '不符';
    part.append(
      create('h3', title + ' · ' + mark, entry.correct ? 'hit' : 'wrong'),
      create('div', entry.focus.join('　') || '没有选中事件'),
      create('small', '情绪联想　' + entry.mood.join('　')),
    );
    return part;
  }
  for (const [key, name] of Object.entries(labels)) {
    el('contrasts').append(
      create('p', name + '　' + mood.whole[key] + '/4 → ' + mood.event[key] + '/4'),
    );
  }
  for (const [i, r] of mood.rows.entries()) {
    const box = create('details');
    const head = create('summary', String(i + 1) + ' · ' + labels[r.group] + '　' + r.text);
    box.append(
      head,
      create('p', '单独输入的事件　' + r.scene),
      create('p', '预设目标　' + (r.expected ?? '不选事件，保留情绪联想')),
      outcome('整句与情绪', r.whole),
      outcome('事件与情绪', r.event),
    );
    el('pairs').append(box);
  }
  activate(all.length - 1);
})();
