/* global document, matchMedia, clearInterval, setInterval */
const byId = (id) => document.getElementById(id);
const { points, links, runs, stepMs, maxExpansions } = JSON.parse(byId('data').textContent);
const timeline = byId('timeline').querySelector('input');
const small = matchMedia('(max-width:600px)');
const last = runs[0].length - 1;
const timeLabel = (i) => ((i * stepMs) / 1000).toFixed(1) + ' s';
byId('end').textContent = timeLabel(last);
timeline.max = last;
const roots = {
  0: ['var(--teal)', '语义向量与「港口」相近。'],
  4: ['var(--amber)', '情绪向量与「安心」相近。'],
  3: ['var(--violet)', '「旧船票」符合很久以前的直接经历。'],
};
let mask = 15,
  step = 1,
  selected = 1,
  timer;
const network = byId('network');
function svg(parent, tag, attrs) {
  const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, value] of Object.entries(attrs)) element.setAttribute(name, value);
  parent.append(element);
  return element;
}
function selectNode(i) {
  selected = i;
  render();
}
const key = (a, b) => Math.min(a, b) + '-' + Math.max(a, b);
const wires = new Map();
for (const [a, b] of links) {
  const id = key(a, b);
  if (!wires.has(id)) wires.set(id, { a, b, element: svg(network, 'path', { class: 'link' }) });
}
const dots = points.map(([label], i) => {
  const g = svg(network, 'g', { role: 'button', tabindex: 0, class: 'node' });
  const halo = svg(g, 'circle', { class: 'halo', fill: 'currentColor', opacity: 0.14 });
  svg(g, 'circle', { class: 'ring', r: 20 });
  const dot = svg(g, 'circle', { class: 'dot', stroke: 'currentColor', 'stroke-width': 1.5 });
  svg(g, 'text', { y: 37 }).textContent = label;
  g.onclick = () => selectNode(i);
  g.onkeydown = (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      selectNode(i);
    }
  };
  return { g, halo, dot };
});
function place() {
  const portrait = small.matches;
  network.setAttribute('viewBox', portrait ? '0 0 410 625' : '0 0 758 410');
  const coords = points.map(([, x, y]) => (portrait ? [410 - y, x * 0.83] : [x, y]));
  dots.forEach(({ g }, i) => g.setAttribute('transform', 'translate(' + coords[i] + ')'));
  return coords;
}
let coords = place();
function historyAt(frames) {
  // The synthetic graph has a single initial pulse. Each retained path is
  // reconstructed from the accepted transmissions, never from adjacency.
  const paths = frames[0].levels.map((v, i) => (v ? { trail: [i], start: 0 } : undefined));
  const used = new Map();
  for (let at = 1; at <= step; at++) {
    const frame = frames[at];
    for (const [a, b] of frame.paths) {
      const path = { trail: paths[a].trail.concat(b), start: at, extra: frame.extra === b };
      paths[b] = path;
      used.set(key(a, b), { a, b, path });
    }
  }
  return { paths, used };
}
const colorFor = (path) => (path ? roots[path.trail[0]][0] : '#65797d');
function drawMap(frame, paths, used) {
  const trace = paths[selected]?.trail ?? [];
  const highlighted = new Set(trace.slice(1).map((b, i) => key(trace[i], b)));
  for (const [id, wire] of wires) {
    const { element } = wire;
    const { a, b, path } = used.get(id) ?? wire;
    element.setAttribute('d', 'M' + coords[a] + 'L' + coords[b]);
    element.setAttribute(
      'class',
      'link' +
        (path ? ' used' : '') +
        (path?.start === step ? ' now' : '') +
        (highlighted.has(id) ? ' trace' : ''),
    );
    element.style.stroke = path ? (path.extra ? 'var(--rose)' : colorFor(path)) : '';
  }
  dots.forEach(({ g, halo, dot }, i) => {
    const v = frame.levels[i] / 1000;
    g.style.color = v ? colorFor(paths[i]) : colorFor();
    g.setAttribute('class', 'node' + (v ? ' lit' : '') + (frame.extra === i ? ' extra' : ''));
    g.setAttribute('aria-label', points[i][0] + '，强度 ' + v.toFixed(3));
    g.setAttribute('aria-pressed', i === selected);
    halo.setAttribute('r', v ? 11 + v * 16 : 0);
    dot.setAttribute('fill', v ? 'currentColor' : 'white');
    dot.setAttribute('r', v ? 5 + v * 8 : 5);
  });
}
function drawCurve(frames, stroke) {
  const values = frames.map((f, i) => [
    4 + (252 * i) / last,
    71 - (64 * f.levels[selected]) / 1000,
  ]);
  const [x, y] = values[step];
  const d = 'M' + values.join('L');
  byId('line').setAttribute('d', d);
  byId('line').setAttribute('stroke', stroke);
  byId('area').setAttribute('d', d + 'L256 71H4Z');
  byId('area').setAttribute('fill', stroke);
  byId('marker').setAttribute('d', 'M' + x + ' 3V76');
  byId('marker').setAttribute('stroke', stroke);
  byId('position').setAttribute('cx', x);
  byId('position').setAttribute('cy', y);
  byId('position').setAttribute('fill', stroke);
}
function describe(path, v) {
  if (!path) {
    if (!(mask & 7)) return '未注入线索。随机探索需要已有的传播路径。';
    return '截至当前帧，还没有线索或传播到达这个节点。';
  }
  if (!v) return '强度已低于保留阈值 0.050，节点退出激活。';
  if (path.start === 0) return roots[selected][1];
  const origin = points[path.trail.at(-2)][0];
  return (
    timeLabel(path.start) +
    ' 时' +
    (path.extra ? '随机探索选中' : '收到') +
    '来自「' +
    origin +
    '」的传播。'
  );
}
function drawDetails(frames, frame, path) {
  const v = frame.levels[selected] / 1000;
  const color = colorFor(path);
  byId('name').textContent = points[selected][0];
  byId('value').textContent = v.toFixed(3);
  byId('value').style.color = color;
  byId('explanation').textContent = describe(path, v);
  byId('total').textContent = frame.paths.length;
  byId('work').textContent = frame.work + ' / ' + maxExpansions;
  const list = byId('path');
  list.replaceChildren();
  if (path)
    path.trail.forEach((i, j) => {
      if (j) list.append('→');
      const button = document.createElement('button');
      button.textContent = points[i][0];
      button.onclick = () => {
        selectNode(i);
        dots[i].g.focus({ preventScroll: true });
      };
      list.append(button);
    });
  else list.textContent = '暂无路径';
  drawCurve(frames, color);
}
function render() {
  const frames = runs[mask];
  const frame = frames[step];
  const { paths, used } = historyAt(frames);
  const count = frame.levels.filter(Boolean).length;
  byId('phase').textContent = !(mask & 7)
    ? '等待线索'
    : !count
      ? '已静息'
      : step === 0
        ? '线索注入'
        : frame.paths.length
          ? '联想扩散'
          : '自然衰减';
  byId('count').textContent = count + ' / ' + points.length + ' 个节点激活';
  drawMap(frame, paths, used);
  drawDetails(frames, frame, paths[selected]);
  byId('prev').disabled = step === 0;
  byId('next').disabled = step === last;
  byId('action').textContent = timer ? '暂停' : step === last ? '重播' : '播放';
  byId('icon').setAttribute('d', timer ? 'M4 3h4v14H4zM12 3h4v14h-4z' : 'M4 2v16l14-8z');
  timeline.value = step;
  timeline.setAttribute('aria-valuetext', timeLabel(step));
  byId('clock').textContent = timeLabel(step) + ' / ' + timeLabel(last);
}
function pause() {
  clearInterval(timer);
  timer = undefined;
}
function seek(i) {
  pause();
  step = i;
  render();
}
function play() {
  pause();
  if (step === last) step = 0;
  timer = setInterval(
    () => {
      if (++step === last) pause();
      render();
    },
    stepMs / Number(byId('speed').value),
  );
  render();
}
document.querySelectorAll('.cue').forEach((button) => {
  const bit = Number(button.dataset.bit);
  button.onclick = () => {
    mask ^= bit;
    button.setAttribute('aria-pressed', Boolean(mask & bit));
    seek(step);
  };
});
byId('play').onclick = () => (timer ? seek(step) : play());
byId('prev').onclick = () => seek(step - 1);
byId('next').onclick = () => seek(step + 1);
byId('speed').onchange = () => {
  if (timer) play();
};
timeline.oninput = () => seek(Number(timeline.value));
small.onchange = () => {
  coords = place();
  render();
};
document.onvisibilitychange = () => {
  if (document.hidden) seek(step);
};
render();
