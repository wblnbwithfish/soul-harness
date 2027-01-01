/** Local encoder demonstration on a closed synthetic set. No daemon, files for input or saved history. */
import { createInterface } from 'node:readline';
import { samples } from './samples.mjs';
import { reasons } from './reasons.mjs';
import { cosines } from './scorer.mjs';
import { assess } from './strengths.mjs';

const home = process.env.SH015_ENCODER_HOME;
let group = samples.length - 1;
let hidden = -1;
const output = (line) => process.stdout.write(line + '\n');
function describe() {
  const { title, stories } = samples[group];
  output('\n第 ' + (group + 1) + ' 组 · ' + title + '，共 ' + stories.length + ' 段虚构记忆。');
  output(
    stories.map((t, i) => '  ' + (i + 1) + '. ' + (i === hidden ? '（已移除）' : t)).join('\n'),
  );
}
async function ask(text) {
  if (Buffer.byteLength(text) > 1024) {
    output('这句话太长了，请缩短到 1024 字节以内。');
    return;
  }
  const passages = samples[group].stories.filter((_, i) => i !== hidden);
  const raw = await cosines(home, text, passages, globalThis.AbortSignal.timeout(45000));
  const { scores, reason } = assess(text, passages, raw);
  const chosen = passages
    .map((_, i) => i)
    .filter((i) => scores[i] > 0)
    .sort((a, b) => scores[b] - scores[a] || a - b)
    .slice(0, 2);
  output(chosen.length ? '可能相关的记忆' : '没有推荐记忆');
  for (const i of chosen) output('  ' + passages[i]);
  output('  ' + reasons[reason]);
}

if (!home) {
  output('请先指定 SH015_ENCODER_HOME。');
  process.exitCode = 1;
} else {
  output('Soul Harness  ·  P4 / S2  人物关系试问');
  output('这里只试本地编码器与筛选规则，不连接你的记忆库，也不验证事实。');
  output('输入一句话，例如「老范从小齐手里借来露营椅」。');
  output('再输入 /hide 1，移除第一段并重问，看看是否会返回方向相反的第二段。');
  output('每次最多移除一段。/reset 恢复本组，/list 查看，/q 退出。请用虚构内容。');
  output('切换题库　' + samples.map(({ title }, i) => '/' + (i + 1) + ' ' + title).join('　'));
  describe();
  const lines = createInterface({
    input: process.stdin,
    output: process.stdout,
    historySize: 0,
    crlfDelay: Infinity,
  });
  try {
    if (process.stdin.isTTY && !lines.closed) lines.prompt();
    for await (const value of lines) {
      const text = value.trim();
      if (text === '/q') break;
      const next = /^\/[1-9]\d?$/u.test(text) ? Number(text.slice(1)) - 1 : -1;
      if (samples[next] || text === '/reset' || text === '/list') {
        if (samples[next]) group = next;
        if (text !== '/list') hidden = -1;
        describe();
      } else if (
        /^\/hide +[1-9]\d?$/u.test(text) &&
        Number(text.slice(6)) <= samples[group].stories.length
      ) {
        hidden = Number(text.slice(6)) - 1;
        output('本组仅移除第 ' + (hidden + 1) + ' 段。请重新提问，或输入 /reset 恢复。');
      } else if (text.startsWith('/')) output('请检查命令或编号。输入 /list 查看本组。');
      else if (text) await ask(text);
      if (process.stdin.isTTY && !lines.closed) lines.prompt();
    }
  } catch {
    output('本地编码器不可用，请检查离线文件和依赖。没有改用网络服务。');
    process.exitCode = 1;
  } finally {
    lines.close();
  }
}
