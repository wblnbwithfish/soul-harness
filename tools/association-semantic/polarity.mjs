/** Local, bounded cues for short Chinese text. A contradiction can veto a
 * suggestion; a shared predicate by itself is never a retrieval score.
 */
export function clauses(text) {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\t \u3000]+/gu, '')
    .replace(/(\d),(?=\d{3}(?:,|\D|$))/gu, '$1')
    .split(/[，,。!！？?；;：:、\n]+|(?<!\d)\.|\.(?!\d)/u)
    .filter(Boolean);
}

// Work back from the predicate, without carrying "没" over another clause.
// Keep scope narrow: an unrecognised construction should not flip the sign.
export function negated(before) {
  let end = before.slice(-24);
  let negative = false;
  for (let i = 0; i < 4; i++) {
    const match =
      /(并不是|并非|不是|不再|并没有|没有|没能|并未|从未|未曾|无法|不能|未能|不曾|没|未|不|暂停|停止|中断)(?:能够|继续|成功|再次|直接|按时|如期|顺利|重新|再|去|在|能|被|曾|会|有|敢)?$/u.exec(
        end,
      );
    if (!match) break;
    negative = !negative;
    end = end.slice(0, match.index);
  }
  return negative;
}

// Each family has its own sign. In particular, a postponed event need not
// be cancelled, and not seeing someone need not mean that a show was cancelled.
const predicates = [
  [
    'price',
    /上涨|上调|涨价|提高|调高|升高|增加|变贵|加价|涨(?:了|到|至|租|$)/gu,
    /下跌|降低|下调|调低|下降|降价|减少|变便宜|降(?:了|到|至|租|$)/gu,
  ],
  [
    'meeting',
    /见到|见面|见了面|见上面|碰面|碰到|会面|相见|见着|见过|遇到|碰了面/gu,
    /见不到|见不着|爽约|失约/gu,
  ],
  ['availability', /提供|供应|供给|发放|供餐|供水|供电/gu, /停供|停水|停电|断水|断电/gu],
  [
    'business',
    /营业|开门|开着门|开了门|开放|开张|开业|开启|开馆|打开/gu,
    /歇业|关门|关着门|关了门|停业|关闭|闭馆|关上|封闭/gu,
  ],
  [
    'function',
    /完好(?:无损)?|毫发无损|正常(?:运行|工作|使用|开机|启动|响应)|运转正常|完好如初/gu,
    /损坏|受损|破损|摔坏|坏了|故障|(?:无法|不能|未能|没能|没有|没|不)(?:再|正常)?(?:亮|开机|启动|工作|使用|响应)/gu,
  ],
  ['light', /开灯|点亮|亮(?:了|着|过|起来|$)/gu, /熄灯|关灯|熄灭|灭了/gu],
  [
    'schedule',
    /如期(?:举行|进行|举办)|照常|正常(?:举行|进行)|按计划|照旧/gu,
    /取消|停办|叫停|作废/gu,
  ],
  ['timing', /提前|提早/gu, /推迟|延期|延后|推后/gu],
  ['admission', /获批|批准|同意|接受|允许|赞成|许可/gu, /否决|拒绝|驳回|反对|禁止/gu],
  ['test', /通过|及格|合格|过关|考过|考上/gu, /落榜|挂科|落选|未过关|淘汰/gu],
  [
    'contest',
    /赢(?:下|得|了|过|$)|获胜|胜出|取胜|战胜|夺冠|击败|打败/gu,
    /输(?:掉|给|了|过|$)|败给|落败|失利|战败/gu,
  ],
  ['presence', /参加|出席|到场/gu, /缺席|缺勤/gu],
  ['delivery', /收到|接到|送达|送到/gu, /拒收|退回/gu],
  ['return', /归还|偿还|还钱|还清|还完|还上|还给|还了/gu, /拖欠/gu],
  ['restoration', /恢复|修好|修复|修复成功/gu, /中断|断开|断掉/gu],
  ['balance', /站稳|稳稳|稳当|平稳落地/gu, /发抖|颤抖|发颤|打颤|发软|哆嗦|在抖|站不稳/gu],
  ['outcome', /成功|办成/gu, /失败|没办成/gu],
  ['renewal', /续签|续租|续约/gu, /搬走|退租|退房|解约/gu],
  ['punctuality', /准时|准点|守时|按时到/gu, /迟到|晚到|晚点/gu],
  ['recall', /记得|记住|想得起/gu, /忘记|想不起/gu],
  ['preference', /喜欢|喜爱|爱上|爱吃|爱喝/gu, /讨厌|厌恶|反感/gu],
  ['trust', /信任|信赖/gu, /不信任|不信赖/gu],
  ['possession', /找回|找到|找着|寻回/gu, /遗失|弄丢|丢失|丢了|找不到|找不着/gu],
  ['sleep', /入睡|睡着/gu, /失眠|睡不着/gu],
  ['dispatch', /发货|发了货|(?:把|将)?(?:货物?|包裹)发出/gu, /停止发货/gu],
];

function events(parts) {
  const out = new Map();
  for (const part of parts) {
    for (const [key, yes, no] of predicates) {
      for (const [sign, pattern] of [
        [1, yes],
        [-1, no],
      ]) {
        for (const hit of part.matchAll(pattern)) {
          let before = part.slice(0, hit.index);
          // A short prepositional phrase or action can sit between a
          // negator and its result. Never cross a sentence boundary.
          if (key === 'meeting' && !negated(before))
            before = before.replace(/(?:跟|同|和|与)[\p{Script=Han}]{1,6}$/u, '');
          if (key === 'outcome')
            before = before.replace(/(?:支付|付款|提交|报名|申请|登录|注册|转账)$/u, '');
          const value = negated(before) ? -sign : sign;
          const prior = out.get(key);
          // Do not guess which of two conflicting clauses the caller meant.
          out.set(key, prior === undefined || prior === value ? value : 0);
        }
      }
    }
  }
  return out;
}

// Retain the S1 guard for verbs not in any family. It is intentionally
// local to a direct negator followed by a short shared predicate.
function denials(parts) {
  const phrases = new Set();
  for (const part of parts) {
    for (const match of part.matchAll(
      /(?:没有|没能|不再|并未|从未|未曾|没|未|不)([\p{Script=Han}]{2}|[\p{Script=Han}]$)/gu,
    )) {
      if (!negated(part.slice(0, match.index))) phrases.add(match[1]);
    }
  }
  return phrases;
}

export function polarity(parts) {
  const predicatesOnly = parts.map((p) => p.replace(/归还|偿还/gu, '还'));
  return { parts: predicatesOnly, events: events(parts), denials: denials(predicatesOnly) };
}

function affirmed(left, right, roleMatched) {
  for (const phrase of left.denials) {
    if (right.denials.has(phrase)) continue;
    // A preposition followed by the first character of a name is not a
    // predicate. In a directed match, the verb's sign was checked already.
    if (roleMatched && /^[给被把向对将从跟]/u.test(phrase)) continue;
    if (
      /^[和跟与]/u.test(phrase) &&
      left.events.get('meeting') === -1 &&
      right.events.get('meeting') === -1
    )
      continue;
    const single = Array.from(phrase).length === 1;
    for (const part of right.parts) {
      const index = part.indexOf(phrase);
      if (index < 0 || negated(part.slice(0, index))) continue;
      if (
        single &&
        /^[涨降]$/u.test(phrase) &&
        negated(part.slice(0, index).replace(/[上下升降]$/u, ''))
      )
        continue;
      if (!single || /^(?:了|过|着|$)/u.test(part.slice(index + phrase.length))) return true;
    }
  }
  return false;
}

// Matching the same sign alone (two unrelated events both "cancelled")
// must not promote a runner-up. Require an additional shared topic there.
function topics(parts) {
  const grams = new Set();
  for (const part of parts) {
    let content = part;
    for (const [, yes, no] of predicates) content = content.replace(yes, ' ').replace(no, ' ');
    for (const word of content
      .replaceAll('的', '')
      .split(
        /(?:现在|已经|从未|没有|不再|并未|昨天|今天|明天|上周|下周|我们|他们|她们|你们|这个|那个|非常|十分|特别|一直|真的|其实|总是|仍然|[ 了的也没不还很太挺更最])/u,
      )) {
      // Shared attitude phrases and intensifiers are not a topic.
      // A short modifier may be omitted in a paraphrase.
      for (let i = 1; i < word.length; i++) {
        grams.add(word.slice(i - 1, i + 1));
        if (i > 1) grams.add(word[i - 2] + word[i]);
      }
    }
  }
  return grams;
}

export function comparePolarity(a, b, alignedRole) {
  if (affirmed(a, b, alignedRole) || affirmed(b, a, alignedRole)) return 'negation';
  let aligned = false;
  for (const [key, sign] of a.events) {
    const other = b.events.get(key);
    if (other === undefined) continue;
    // "A lost to B" and "B beat A" agree after role normalization.
    if (key === 'contest' && alignedRole === 'contest' && sign && other) continue;
    if (!sign || sign !== other) return 'opposite';
    aligned = true;
  }
  if (aligned) {
    const left = topics(a.parts);
    for (const gram of topics(b.parts)) if (left.has(gram)) return 'aligned';
  }
  return 'unknown';
}
