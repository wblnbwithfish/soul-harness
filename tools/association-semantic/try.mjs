/** Local encoder demonstration on a closed synthetic set. No daemon, files for input or saved history. */
import { createInterface } from 'node:readline';
import { stories, challenge, confirmation } from './cases.mjs';
import { cosines } from './scorer.mjs';
import { assess } from './strengths.mjs';

const home = process.env.SH015_ENCODER_HOME;
const sets = [stories, challenge.stories, confirmation.stories];
let group = 2;
const output = (line) => process.stdout.write(line + '\n');
function describe() {
  output('\n第 ' + (group + 1) + ' 组，共 ' + sets[group].length + ' 段虚构记忆。');
  output(sets[group].map((t, i) => '  ' + (i + 1) + '. ' + t).join('\n'));
}
const notes = {
  below: '没有足够相近的记忆。',
  competing: '前两段太接近，无法可靠区分。',
  negation: '发现直接否定冲突，先不推荐。',
};
async function ask(text) {
  if (Buffer.byteLength(text) > 1024) {
    output('这句话太长了，请缩短到 1024 字节以内。');
    return;
  }
  const passages = sets[group];
  const raw = await cosines(home, text, passages, globalThis.AbortSignal.timeout(45000));
  const { scores, reason } = assess(text, passages, raw);
  const order = passages.map((_, i) => i).sort((a, b) => raw[b] - raw[a] || a - b);
  if (reason === 'retrieved') {
    const chosen = order.filter((i) => scores[i] > 0).slice(0, 2);
    output('可能相关的记忆');
    for (const i of chosen) output('  ' + passages[i]);
  } else output(notes[reason]);
  output('原始相似度最高的两项，仅供比较');
  for (const i of order.slice(0, 2)) output('  ' + raw[i].toFixed(3) + '   ' + passages[i]);
}

if (!home) {
  output('请先指定 SH015_ENCODER_HOME。');
  process.exitCode = 1;
} else {
  output('Soul Harness  ·  P4  语义试问');
  output('这里只试本地编码器与筛选规则，不连接你的记忆库，也不验证事实。');
  output('输入一句话，例如「不小心弄丢了以前拍的那批老相片」。');
  output('输入 /1、/2 或 /3 换组，/list 查看本组，/q 退出。请使用虚构内容。');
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
      if (/^\/[123]$/u.test(text) || text === '/list') {
        if (text !== '/list') group = Number(text.slice(1)) - 1;
        describe();
      } else if (text) await ask(text);
      if (process.stdin.isTTY && !lines.closed) lines.prompt();
    }
  } catch {
    output('本地编码器不可用，请检查离线文件和依赖。没有改用网络服务。');
    process.exitCode = 1;
  } finally {
    lines.close();
  }
}
