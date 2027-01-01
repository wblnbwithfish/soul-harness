/** Short descriptions of a single transfer or directed interaction. No
 * names, query fragments, ids or scores from the evaluation corpus live here.
 * Represent credit in one direction (lender -> borrower) even for repayments.
 */
import { negated } from './polarity.mjs';

const relative =
  /^(?:[我他她]的?)?(姐姐|妹妹|哥哥|弟弟|爸爸|妈妈|父亲|母亲|姥姥|奶奶|外婆|爷爷|外公|姑姑|舅舅|叔叔|阿姨|表哥|表弟|表姐|表妹|堂哥|堂弟|堂姐|堂妹|同事|同学|同桌|同伴|室友|好友|朋友|邻居|同屋|同僚|伙伴|队友|老板|老师|学生|教练|同乡|店主|房东|客户|妻子|丈夫|女儿|儿子|姐|妹|哥|弟|爸|妈)/u;
const title =
  /^([\p{Script=Han}])(?:同学|老师|师傅|先生|女士|经理|师兄|师姐|医生|教授|主任|阿姨|叔叔)/u;
const nickname = /^(?:小|老|阿)(?!了|师|板|家|人|友|时|说|心|店|姐|哥|弟|妹)[\p{Script=Han}]/u;
const pronoun = /^(?:我们|你们|他们|她们|本人|自己|我|你|他|她|您|甲|乙|丙|丁|[a-z]{2,24})/u;
const prefix =
  /^(?:去年|今年|上月|上个月|上周|上星期|上次|前天|昨天|今天|昨晚|当晚|前几天|刚才|之前|当时|后来|当年|以前|上回|那晚|那年|早上|晚上|下午|周[一二三四五六日天]|星期[一二三四五六日天]|那天|有次|有一次|其实|原来|记得|听说|是|已经|刚刚|又|也|还|了|过|给|的|由|被|把|将|向|跟|从|对|找|就|曾经|曾|终于|请|让|收过|收到)/u;
const surname =
  /^[赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦许何吕张孔曹严华金魏陶姜谢邹苏潘范彭郎鲁韦马苗方俞任袁柳唐薛雷贺倪汤罗郝安常傅齐康余顾孟黄萧尹姚邓林高夏蔡田胡刘郭徐董付叶梁江程石杜段廖曾钟熊丁谭陆汪戴宋卢白贾肖]/u;

// A recipient can be followed immediately by the object of 发给. Use
// this boundary only after the messaging verb, never to infer a subject.
const messageObject =
  /^(?:照片|相片|合照|图片|消息|信息|短信|邮件|文件|附件|链接|地址|视频|名片|通知)(?:了|吗|呢)?$/u;

// Prefer explicit pronouns, kinship and appellations. A plain personal
// name needs a boundary, so objects and verbs are not consumed as names.
function participant(value, recipient = false) {
  let rest = value;
  for (let k = 0; k < 6; k++) {
    const next = rest.replace(prefix, '');
    if (next === rest) break;
    rest = next;
  }
  const kin = relative.exec(rest);
  const respect = title.exec(rest);
  const token = kin?.[0] ?? respect?.[0] ?? nickname.exec(rest)?.[0] ?? pronoun.exec(rest)?.[0];
  if (token) {
    const family = kin?.[1];
    const id = family
      ? (token.match(/^[他她]/u)?.[0] ?? '') + (family.length === 1 ? family + family : family)
      : token;
    return { id, tail: rest.slice(token.length) };
  }
  if (surname.test(rest)) {
    const token = /^[\p{Script=Han}]{2,3}/u.exec(rest)?.[0];
    if (token) {
      const letters = Array.from(token);
      for (let n = 2; n <= letters.length; n++) {
        const id = letters.slice(0, n).join('');
        const tail = rest.slice(id.length);
        if (
          !tail ||
          nameBoundary.test(tail) ||
          directStart.test(tail) ||
          transaction.test(tail) ||
          (recipient && messageObject.test(tail))
        )
          return { id, tail };
      }
    }
  }
}

function samePerson(left, right) {
  if (left === right) return true;
  // A surname plus title may describe a nickname, but never equate
  // two distinct nicknames or people merely sharing a family name.
  const alias = (a, b) => /^小.$/u.test(a) && b === a.slice(1) + '同学';
  return alias(left, right) || alias(right, left);
}

function amount(text) {
  const m =
    /(?<![0-9.])([0-9]{1,9}(?:\.[0-9]{1,2})?|[零〇一二两三四五六七八九十百千万]{1,12})(?:元|块|圆)/u.exec(
      text,
    );
  if (!m) return undefined;
  if (/^\d/u.test(m[1])) return Number(m[1]);
  let n = 0,
    t = 0,
    section = 0;
  for (const c of m[1].replaceAll('两', '二').replaceAll('〇', '零')) {
    const digit = '零一二三四五六七八九'.indexOf(c);
    if (digit >= 0) t = digit;
    else if (c === '万') {
      section += (n + t || 1) * 10000;
      n = t = 0;
    } else {
      n += (t || 1) * 10 ** ' 十百千'.indexOf(c);
      t = 0;
    }
  }
  return section + n + t;
}

// A later settlement describes a previous loan, not a second loan.
function debtState(text) {
  if (
    /(?:没(?:有)?|尚未|仍未|还未|未)(?:能|把.{1,10})?(?:还|归还|拿回|还清|收回)|(?:还|仍|仍然|一直)欠|未结清/u.test(
      text,
    )
  )
    return 'open';
  if (/(?:不再|不|没有)欠|还清|还完|还上|结清|偿清|归还|全还了|还给|还了/u.test(text))
    return 'settled';
  if (/欠/u.test(text)) return 'open';
}

function kindOf(v) {
  if (/^(?:借|欠|贷)/u.test(v)) return 'loan';
  if (/^(?:还|归还|偿还)/u.test(v)) return 'repay';
  if (/^(?:卖|买|转卖|转给|让给|转让|出售|购买)/u.test(v)) return 'transfer';
  if (/^(?:送|赠|转赠)/u.test(v)) return 'gift';
  if (v.startsWith('发')) return 'message';
  if (/^(?:寄|邮寄)/u.test(v)) return 'mail';
  if (/^(?:交|递|传)/u.test(v)) return 'handoff';
  if (/^(?:邀请|邀|请)/u.test(v)) return 'invite';
  if (/^(?:帮|协助)/u.test(v)) return 'help';
  if (/^(?:付|支付|转|汇)/u.test(v)) return 'pay';
  if (/^(?:教|指导)/u.test(v)) return 'teach';
  if (/^(?:喜欢|喜爱|爱上|讨厌|厌恶|反感)/u.test(v)) return 'like';
  if (/^(?:信任|信赖)/u.test(v)) return 'trust';
  if (/^(?:道歉|致歉|赔礼)/u.test(v)) return 'apology';
  if (/^(?:原谅|宽恕)/u.test(v)) return 'forgive';
  if (/^(?:打(?!败)|来电|致电|联系)/u.test(v)) return 'call';
  if (/^(?:感谢|谢谢)/u.test(v)) return 'thank';
  if (/^(?:赢|战胜|击败|打败|输给|败给)/u.test(v)) return 'contest';
}

const direct =
  /借给|借出给|借了|欠|归还给|还给|还了|偿还|转卖给|卖给|转给|转让给|让给|转赠给|发给|发送给|送给|赠送给|赠给|赠与|送了|送|寄给|邮寄给|交给|递给|传给|邀请|邀|请|帮助|帮|协助|支付给|付给|转账给|汇给|教给|指导|教|喜欢|喜爱|爱上|讨厌|厌恶|反感|信任|信赖|致电|联系|感谢|谢谢|原谅|宽恕|赢了|赢过|战胜|击败|打败|输给|败给|给/gu;
const received = /收到|收下|接到|拿到|获赠|得到|获得|接受|受|被/u;
const transaction =
  /^(?:(?:那|这)(?:里|儿|边)|手(?:里|上|中)|处|的|给我|给他|给她|曾经|已经|刚|又|直接|亲自|低价|高价|当面|重新|特意|很|太|特别|非常|十分|最|一直|了|所|没(?:有)?|并未|不)*(借|买|购买|收到|拿到|得到|赠|送|寄|邮寄|归还|偿还|还|转赠|转让|转给|转账|转|发|卖|出售|交|递|传|帮|邀|支付|汇|打(?:了|过)?(?:一?[个通]|来的|来|的)?电话|打来|来电|道歉|致歉|赔礼|原谅|联系|教|感谢|喜欢|喜爱|讨厌|厌恶|反感|信任|信赖)/u;

// Reuse the action grammars for name boundaries. Otherwise a sender may
// be recognised in "A 发给 B" but missed in "B 给 A 发", so a reverse
// neighbour with a full name could re-enter after graph propagation.
const directStart = new RegExp('^(?:' + direct.source + ')', 'u');
const nameBoundary =
  /^(?:把|将|没|不|从未|并未|未|的|了|也|在|向|赢|输|刚|曾|已经|从|取|修|写|做|拿|收|归|被|受|接|去|道|致|打|替|问|跟|对|手[里中上]|那里|这儿|处|所|关于|有关|就|针对|为|因|[一两二三四五六七八九十百0-9])/u;

// Normalize only explicitly named relationships, in either grammatical
// order ("A is B's teacher" / "B's teacher is A"). A corresponding term
// on the other end does not imply a family member's gender.
const relations = new Map();
for (const [kind, primary, secondary] of [
  ['teaching', ['老师', '教师', '导师'], ['学生', '学员']],
  ['apprenticeship', ['师傅', '师父'], ['徒弟']],
  ['supervision', ['上级', '上司', '领导'], ['下级', '下属', '部下']],
  ['parenthood', ['爸爸', '父亲', '妈妈', '母亲'], ['孩子', '儿子', '女儿']],
  ['siblings', ['哥哥', '姐姐'], ['弟弟', '妹妹']],
]) {
  for (const term of primary) relations.set(term, { kind, inverse: false });
  for (const term of secondary) relations.set(term, { kind, inverse: true });
}
function nominal(part) {
  const statement = /^(.{1,24}?)(不是|并非|是)(.{1,24}?)(?:了|吗|呢)?$/u.exec(part);
  if (!statement) return;
  const [, left, verb, right] = statement;
  const [description, person] =
    relations.has(right.slice(right.lastIndexOf('的') + 1)) && right.includes('的')
      ? [right, left]
      : [left, right];
  const boundary = description.lastIndexOf('的');
  if (boundary <= 0) return;
  const term = description.slice(boundary + 1);
  const relation = relations.get(term);
  if (!relation) return;
  const owner = participant(description.slice(0, boundary));
  const other = participant(person.replace(/(?:原来|以前|现在|曾经|一直|并)$/u, ''));
  if (!owner || !other || owner.tail || other.tail || owner.id === other.id) return;
  const { kind, inverse } = relation;
  const [from, to] = inverse ? [owner.id, other.id] : [other.id, owner.id];
  const family = /^(?:爸爸|父亲|儿子|哥哥|弟弟)$/u.test(term)
    ? 'male'
    : /^(?:妈妈|母亲|女儿|姐姐|妹妹)$/u.test(term)
      ? 'female'
      : undefined;
  return {
    kind,
    from,
    to,
    negative: verb !== '是',
    fromFamily: !inverse ? family : undefined,
    toFamily: inverse ? family : undefined,
  };
}

// "是不是" asks about a claim. Keep the copula in a named relationship,
// but do not turn an action such as "是不是把书借给" into a denial.
export function questionClause(part) {
  const statement = part.replace('是不是', '是');
  if (statement !== part && nominal(statement)) return statement;
  return part.replace(/是不是|是否|有没有/u, '');
}

function incompatibleTerms(a, b) {
  return (
    (a.fromFamily && b.fromFamily && a.fromFamily !== b.fromFamily) ||
    (a.toFamily && b.toFamily && a.toFamily !== b.toFamily)
  );
}

// A focus construction can place the object before the subject. Accept
// one explicit inner clause, never infer an alternative from a denial.
function clauseRole(part, previous, inner = false) {
  if (!inner) {
    const statement = nominal(part);
    if (statement) return statement;
    const focus = /^(.{1,30}?)是(.{2,60}的.{0,12})$/u.exec(part);
    if (focus && participant(focus[2])) {
      const nested = clauseRole(focus[2], undefined, true);
      if (nested) return negated(focus[1]) ? { ambiguous: true } : nested;
    }
  }
  const game =
    /^.{0,24}(?:比赛|较量|决赛|对局|对弈|下棋|上局|这局)(?:时|中|里)?(?=.{1,24}(?:赢|输给|败给|打败|击败|战胜))/u.exec(
      part,
    );
  const start = (game && participant(part.slice(game[0].length))) ?? participant(part);
  const subject = start ?? previous;
  const text = start?.tail ?? part;
  if (!subject) return;
  // The debtor embedded after 把 is not necessarily the subject.
  // Do not guess which third-person referent collected the money.
  if (/^(?:把|将).{1,8}欠(?:他|她|自己).{0,16}(?:收回|拿回|要回)/u.test(text))
    return { ambiguous: true };
  const frame = (verb, peer, inbound, negative) => {
    let kind = kindOf(verb);
    if (!kind || !peer || peer.id === subject.id) return;
    // Not disliking someone does not establish a positive preference.
    if (/^(?:讨厌|厌恶|反感)$/u.test(verb)) {
      if (negative) kind = 'not-dislike';
      negative = true;
    }
    if (verb === '转给' && amount(part) !== undefined) kind = 'pay';
    const repayment = kind === 'repay';
    if (repayment) kind = 'loan';
    // Normalize a game to winner -> loser, independently of which
    // competitor is the grammatical subject.
    if (repayment || verb === '欠' || verb === '输给' || verb === '败给') inbound = !inbound;
    const [from, to] = inbound ? [peer.id, subject.id] : [subject.id, peer.id];
    const settled = repayment || (verb === '欠' && negative);
    return { kind, from, to, negative: negative && !settled, settled };
  };

  // "A 从 B 买" and "A 收到 B 送的" both travel B -> A.
  const prep = /(?:从|向|跟|找|问|由|对)/u.exec(text);
  const pass = received.exec(text);
  if (prep && (!pass || prep.index < pass.index)) {
    const peer = participant(text.slice(prep.index + prep[0].length));
    const tail = peer?.tail
      .replace(/^(道)(?:了|过)(歉)/u, '$1$2')
      .replace(/^(?:说(?:了|过)?(?:一?声|一?句)?|表示)(?=谢谢|感谢|致歉|道歉)/u, '');
    const verb = peer && (transaction.exec(tail)?.[1] ?? /^谢谢/u.exec(tail)?.[0]);
    if (verb) {
      const inbound = /^(?:买|购买|借|收到|拿到|得到)/u.test(verb) || prep[0] === '由';
      const action = /^(?:收到|拿到|得到)/u.test(verb) ? '送' : verb;
      return frame(
        action,
        peer,
        inbound,
        negated(text.slice(0, prep.index)) || negated(tail.split(verb)[0]),
      );
    }
  }
  if (pass) {
    const peer = participant(text.slice(pass.index + pass[0].length));
    // A topic may contain its own actions. Only consume a short, completed
    // modifier between the known sender and the received communication.
    const topic =
      peer &&
      /^(?:的)?(?:关于|有关|就|针对|为|因为|因|对).{1,24}?的(道歉|致歉|赔礼|感谢|邀请|来电)/u.exec(
        peer.tail,
      );
    const verb = peer && (transaction.exec(peer.tail)?.[1] ?? topic?.[1]);
    if (
      peer &&
      (pass[0] === '获赠' ||
        /^(?:(?:的)?(?:礼物|礼品|赠品)|给(?:他|她|我|你|自己)?的)/u.test(peer.tail))
    )
      return frame('赠', peer, true, negated(text.slice(0, pass.index)));
    if (peer && verb)
      return frame(
        verb,
        peer,
        true,
        negated(text.slice(0, pass.index)) || negated(peer.tail.split(verb)[0]),
      );
    // Do not reinterpret a verb embedded in an unparsed received message
    // as a new transfer by the recipient.
    if (peer && /^(?:收到|接到|收下|获赠)$/u.test(pass[0])) return { ambiguous: true };
  }
  for (const verb of text.matchAll(direct)) {
    const left = text.slice(0, verb.index);
    const peer = participant(text.slice(verb.index + verb[0].length), verb[0].startsWith('发'));
    if (!peer) continue;
    const negative = negated(left) || negated(left.split(/把|将/u)[0]);
    if (verb[0] === '请' && !/^(?:去|来|到|一起|吃|喝|参加)/u.test(peer.tail)) continue;
    if (verb[0] === '给') {
      const action = transaction.exec(peer.tail)?.[1];
      if (action === '买') return frame('送', peer, false, negative);
      // For "verb + object + 给 + recipient", keep the original verb.
      const prior = /(?:借|赠送|送|寄|发|卖|归还|交|递|转让|转账|付)(?=.{0,18}$)/u.exec(left);
      const denied = prior && negated(left.slice(0, prior.index));
      return frame(
        action ?? prior?.[0] ?? '送',
        peer,
        false,
        negative || Boolean(denied) || Boolean(action && negated(peer.tail.split(action)[0])),
      );
    }
    // "A 借了 B 的书" names the lender after the verb. A bare
    // "A 借 B 钱" has no such cue and is deliberately not inferred.
    if (verb[0] === '借了' && !peer.tail.startsWith('的')) continue;
    return frame(verb[0], peer, verb[0] === '借了', negative);
  }
  // A bare 借 between two participants is ambiguous in colloquial usage.
  const bare = /借(?:了|过)?/u.exec(text);
  if (bare && participant(text.slice(bare.index + bare[0].length))) return { ambiguous: true };
}

export function role(parts) {
  let previous, found;
  for (const part of parts) {
    const next = clauseRole(part, previous);
    previous = participant(part);
    if (!next) continue;
    if (next.ambiguous) return next;
    if (
      found &&
      (found.kind !== next.kind ||
        incompatibleTerms(found, next) ||
        found.from !== next.from ||
        found.to !== next.to ||
        found.negative !== next.negative)
    )
      return { ambiguous: true };
    found = next;
  }
  if (!found) return;
  const text = parts.join('，');
  const state =
    found.kind === 'loan'
      ? (debtState(text) ?? (found.settled ? 'settled' : undefined))
      : undefined;
  // Only narrow, explicit classifiers are useful. Do not infer the article from the actors.
  const unit = /[一两二三四五六七八九十0-9]([台本辆瓶双艘封支栋])/u.exec(text)?.[1];
  return { ...found, state, unit, amount: amount(text) };
}

export function compareRoles(a, b) {
  if (a?.ambiguous || b?.ambiguous) return 'uncertain';
  if (!a || !b) return 'unknown';
  if (a.kind !== b.kind || incompatibleTerms(a, b)) return 'different';
  if (!samePerson(a.from, b.from) || !samePerson(a.to, b.to)) return 'direction';
  if (a.negative !== b.negative) return 'negation';
  if (a.state && b.state && a.state !== b.state) return 'opposite';
  if (a.amount !== undefined && b.amount !== undefined && a.amount !== b.amount) return 'amount';
  if (a.unit && b.unit && a.unit !== b.unit) return 'object';
  return 'aligned';
}
