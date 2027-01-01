/** Only use generated text and fixed, deliberately misleading similarity scores.
 * No fixture, target id or answer table is imported by production decisions.
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { trials, stories, challenge, confirmation } from './cases.mjs';
import { assess } from './strengths.mjs';
import { localScorer } from './scorer.mjs';

const selected = (q, candidates, raw) => {
  const { scores } = assess(q, candidates, raw);
  return candidates.filter((_, i) => scores[i] > 0);
};

test('all original role pairs reject a sole inverse and all fourteen opposite claims stay silent', () => {
  // Test both directions even when only the wrong memory is present.
  for (const [sample, twins, opposites] of [
    [{ stories, trials }, [13, 14], [1, 6, 12, 3]],
    [challenge, [6, 7], [0, 2, 4, 9, 5, 11]],
    [confirmation, [0, 1], [2, 6, 10, 5]],
  ]) {
    const conflicts = sample.trials.filter((t) => t[0] === 'opposite');
    assert.equal(conflicts.length, opposites.length);
    for (const [i, [, q]] of conflicts.entries()) {
      const contradicted = sample.stories[opposites[i]];
      assert.deepEqual(selected(q, [contradicted], [0.96]), [], q);
      assert.equal(localScorer('offline').acceptAssociationHit(q, contradicted), false, q);
    }
    for (const [, q, target] of sample.trials.filter((t) => t[0] === 'direction')) {
      const yes = sample.stories[target],
        no = sample.stories[twins.find((k) => k !== target)];
      assert.deepEqual(selected(q, [no, yes], [0.85, 0.78]), [yes]);
      assert.deepEqual(selected(q, [no], [0.97]), []);
    }
  }
});

test('recognizes relationship nouns, messages, remittances and direction of receipt', () => {
  for (const [sent, received, back] of [
    ['朋友送了我一份礼物。', '我收到朋友的礼物。', '我送给朋友一份礼物。'],
    ['同事给我转账了五十元。', '我收到同事转来的五十块。', '我向同事转账50元。'],
    ['我把照片发给了阿星。', '阿星收到我发来的照片。', '阿星发给我一张照片。'],
    ['室友把公交卡借给我。', '我向室友借了张公交卡。', '室友向我借了一张公交卡。'],
    ['程老师给学生打电话。', '学生接到程老师打来的电话。', '学生致电程老师。'],
    ['我转给同事三百元。', '同事收到了我转过去的300块。', '同事给我转了三百元。'],
    ['我给爷爷寄了一封信。', '爷爷收到我寄的信。', '爷爷给我寄了一封信。'],
    ['我在公园把手机交给了老郑。', '老郑收到我递给他的手机。', '老郑把手机交给了我。'],
  ]) {
    assert.deepEqual(selected(received, [back, sent], [0.97, 0.89]), [sent], received);
    assert.deepEqual(selected(sent, [received, back], [0.91, 0.91]), [received], sent);
    assert.deepEqual(selected(sent, [back], [0.93]), [], sent);
    assert.deepEqual(selected(back, [received], [0.93]), [], back);
  }
});
test('an unrelated matching actor does not break the score floor or a tied identity', () => {
  const a = '我邀请王同学吃饭。';
  assert.deepEqual(selected(a, ['我邀请小王吃饭。', '我邀请王同学喝茶。'], [0.78, 0.79]), []);
  assert.deepEqual(selected(a, ['我邀请小王吃饭。'], [0.49]), []);
  assert.deepEqual(selected(a, ['王同学邀请我吃饭。', '我邀请小王吃饭。'], [0.99, 0.66]), []);
  assert.deepEqual(selected('我借钱给了小许。', ['我根本没有借钱给小许。'], [0.94]), []);
});
test('a mixed set of participants and same-sounding guesses cannot impose an identity', () => {
  assert.deepEqual(selected('他妈妈送了我一条围巾。', ['我妈妈送了我一条围巾。'], [0.9]), []);
  assert.deepEqual(selected('哥哥把相机送给我了。', ['哥哥把相机送给我妹妹了。'], [0.92]), []);
  assert.deepEqual(selected('李老师向我借了钱。', ['我借给小李一千块钱。'], [0.94]), []);
});

test('a topic inside a received action does not move the sender across the verb', () => {
  for (const [q, yes, no] of [
    ['我收到小关关于迟到的道歉。', '小关向我道歉，因为迟到了。', '我向小关道歉，因为迟到了。'],
    ['同事收到了我就项目延期的致歉。', '我向同事致歉。', '同事对我致歉。'],
    [
      '小杨收到了姐姐有关毕业典礼的邀请。',
      '姐姐邀请小杨参加毕业典礼。',
      '小杨邀请姐姐参加毕业典礼。',
    ],
    ['陈老师收到阿晴针对手工课的感谢信。', '阿晴感谢陈老师。', '陈老师感谢阿晴。'],
  ]) {
    assert.deepEqual(selected(q, [no, yes], [0.97, 0.93]), [yes], q);
    assert.deepEqual(selected(q, [no], [0.98]), [], q);
    assert.equal(localScorer('offline').acceptAssociationHit(q, no), false);
  }
});

const pairs = [
  [
    '我欠小邓的二百元还没还。',
    '小邓借给了我200块钱，我一直没有归还。',
    '我借给了小邓两百元，他还没还。',
  ],
  ['我从小马那里借了伞。', '小马把伞借给我了。', '我把伞借给了小马。'],
  [
    '我终于不再欠宋同学钱了。',
    '小宋借给我一千块，今天我全还清了。',
    '我借给小宋一千块，今天他全还清了。',
  ],
  ['小安收到了小高寄来的贺卡。', '小高寄给小安一张贺卡。', '小安寄给小高一张贺卡。'],
  ['小陈把书送给了我。', '我收到了小陈赠送的新书。', '我送给小陈一本新书。'],
  ['妹妹把门票转给了哥哥。', '我妹把入场券让给了我哥。', '我哥把入场券让给了我妹。'],
  ['小郑从小胡手里买了一辆车。', '小胡把车卖给了小郑。', '小郑把车卖给了小胡。'],
  ['小姚帮小梅搬家。', '小姚帮助小梅搬家。', '小梅帮助小姚搬家。'],
  ['小金邀请小敏去吃饭。', '小敏受小金邀请去吃饭。', '小金受小敏邀请去吃饭。'],
  ['李华把钢笔送给王芳。', '王芳收到了李华送的钢笔。', '李华收到了王芳送的钢笔。'],
  ['我还给小钱五百块。', '小钱收到我归还的五百元。', '小钱把五百元还给了我。'],
];
for (const [i, [q, yes, no]] of pairs.entries()) {
  test(
    'participant roles ' + (i + 1) + ' survive reversal, ties, aliases and a missing target',
    () => {
      assert.deepEqual(selected(q, [no], [0.98]), []);
      assert.deepEqual(selected(q, [yes], [0.78]), [yes]);
      assert.deepEqual(selected(q, [no, yes], [0.93, 0.85]), [yes]);
      assert.deepEqual(selected(q, [yes, no], [0.85, 0.93]), [yes]);
      assert.deepEqual(selected(q, [no, yes], [0.81, 0.81]), [yes]);
      assert.deepEqual(selected(q, [no, yes], [0.94, 0.32]), []);
    },
  );
}

test('different participants, amounts and settlement are not interchangeable', () => {
  for (const [q, p] of [
    ['小红把一支笔借给小明。', '小红把一支笔借给小蓝。'],
    ['我把礼物送给老刘。', '我把礼物送给小刘。'],
    ['小唐欠了我五十块。', '小唐欠了我五百元。'],
    ['小唐还欠我一百块。', '小唐已经把一百元还给了我。'],
    ['小唐已经把一百元还给我。', '小唐还没有把一百块还给我。'],
    ['我没给小邢送礼物。', '我送给小邢一份礼物。'],
    ['我给弟弟买了一台电脑。', '我从弟弟那里买了一台电脑。'],
    ['妹妹并没有邀请我来。', '妹妹邀请我来。'],
    ['我欠小陈的钱还没还。', '我已经不欠小陈钱了。'],
  ])
    assert.deepEqual(selected(q, [p], [0.93]), [], q);
});

const polarity = [
  ['今年物业费降了。', '今年物业费下调了。', '今年物业费涨了。'],
  ['放假时我们跟同学见面了。', '放假时我们跟同学碰面了。', '放假时我没见到同学。'],
  ['新的小店今天没开门。', '新店今天暂停营业。', '新店今天正常营业。'],
  ['餐厅重新提供套餐。', '餐厅恢复供应套餐了。', '餐厅不再供应套餐了。'],
  ['我落地时双腿还在抖。', '落地后双腿发颤。', '落地时我稳稳地站住了。'],
  ['这次考试不及格。', '这次考试没通过。', '这次考试通过了。'],
  ['明天的户外课照常进行。', '明天的户外课并未取消。', '明天的户外课取消了。'],
  ['我没有输掉比赛。', '我赢得了比赛。', '我在比赛中败给了对方。'],
  ['音乐会提前了。', '音乐会提前开场。', '音乐会推迟了。'],
  ['申请被拒绝了。', '申请未获批准。', '申请获批了。'],
  ['卧室的灯没亮。', '卧室的灯没有亮。', '卧室的灯亮了。'],
  ['他们没有取消聚会。', '聚会并未取消。', '他们取消了聚会。'],
];
for (const [i, [q, yes, no]] of polarity.entries()) {
  test('direct or implicit opposition ' + (i + 1) + ' keeps same-polarity paraphrases', () => {
    assert.deepEqual(selected(q, [no], [0.99]), []);
    assert.deepEqual(selected(no, [q], [0.99]), []);
    assert.deepEqual(selected(q, [yes], [0.83]), [yes]);
    assert.deepEqual(selected(q, [yes, no], [0.83, 0.86]), [yes]);
    assert.deepEqual(selected(q, [no, yes], [0.86, 0.83]), [yes]);
  });
}

test('a blocked leader cannot promote an unrelated candidate or resolve a genuine tie', () => {
  const q = '我把书送给了小郭。';
  const no = '小郭把书送给了我。';
  const a = '我昨天送给小郭一本书。';
  const b = '我前天送给小郭一本书。';
  assert.deepEqual(selected(q, [no, '门口有一家书店。'], [0.98, 0.68]), []);
  assert.deepEqual(selected(q, [a, b, no], [0.9, 0.89, 0.91]), []);
  assert.deepEqual(selected(q, [a, no], [0.51, 0.98]), []);
  assert.deepEqual(selected(q, [q, no], [1, 0.999]), [q]);
  assert.deepEqual(selected(q, [a, no], [0.93, 0.67]), [a]);
});
test('unrelated negation is local to its predicate and the last character is bounded', () => {
  assert.deepEqual(selected('小唐没来，我见到了小赵。', ['虽然下雨我还是见到了小赵。'], [0.92]), [
    '虽然下雨我还是见到了小赵。',
  ]);
  assert.deepEqual(selected('放映还没开始，我们已经碰面了。', ['没见到约好的朋友。'], [0.92]), []);
  assert.deepEqual(selected('小邱没送我礼物。', ['小邱并未给我送礼物。'], [0.91]), [
    '小邱并未给我送礼物。',
  ]);
});
test('changing either actor or the grammatical voice never makes the reverse the answer', () => {
  // Opposite account is deliberately first and slightly more similar.
  const exchanges = [
    [(a, b) => a + '把相册送给' + b, (a, b) => b + '收到' + a + '赠送的相册'],
    [(a, b) => a + '把台灯借给了' + b, (a, b) => b + '向' + a + '借了一盏台灯'],
    [(a, b) => a + '把旧电脑卖给' + b, (a, b) => b + '从' + a + '手中买了电脑'],
    [(a, b) => a + '邀请' + b + '去吃饭', (a, b) => b + '受' + a + '邀请去吃饭'],
    [(a, b) => a + '送了一束花给' + b, (a, b) => b + '收到' + a + '送的花'],
    [(a, b) => a + '寄了包裹给' + b, (a, b) => b + '收到' + a + '寄来的包裹'],
    [(a, b) => a + '给' + b + '打了个电话', (a, b) => b + '接到' + a + '的来电'],
    [(a, b) => a + '向' + b + '道歉', (a, b) => b + '收到了' + a + '的道歉'],
  ];
  const names = ['我', '阿宁', '小汪', '哥哥', '李华', '陈老师', '林晓明', 'alice', '她'];
  for (const a of names)
    for (const b of names) {
      if (a === b) continue;
      for (const [send, receive] of exchanges) {
        const query = receive(a, b),
          yes = send(a, b),
          no = send(b, a);
        assert.deepEqual(selected(query, [no, yes], [0.89, 0.83]), [yes], query + ' / ' + yes);
        assert.deepEqual(selected(query, [no], [0.97]), [], query + ' / ' + no);
        assert.deepEqual(
          selected(yes, [receive(b, a), query], [0.89, 0.83]),
          [query],
          yes + ' / ' + query,
        );
      }
    }
});

test('keeps ambiguous loans, colliding identities and amounts out of fallback', () => {
  const q = '我借小海三百元';
  const a = '我借给小海三百元';
  const b = '小海借给我三百元';
  assert.deepEqual(selected(q, [b, a], [0.98, 0.7]), []);
  assert.deepEqual(selected('我给小周寄了一本书', ['我给老周寄了一本书'], [0.97]), []);
  assert.deepEqual(selected('我没借给小李三百块', ['我借给小李300元'], [0.98]), []);
  assert.deepEqual(selected('小海还欠我三百元。', [b, a], [0.91, 0.83]), [a]);
  assert.deepEqual(selected('我借了小海的钱。', [a, b], [0.93, 0.9]), [b]);
  assert.deepEqual(selected('小海问我借了三百元。', [b, a], [0.91, 0.83]), [a]);
  assert.deepEqual(selected('小海从我这儿借走了三百元。', [b, a], [0.91, 0.83]), [a]);
  assert.deepEqual(selected('小贺欠我1,200元。', ['小贺欠我200元。'], [0.95]), []);
});

test('isolates clauses and declines incompatible or unclear statements', () => {
  for (const [q, p] of [
    ['我没有收到付款。', '我已经收到付款。'],
    ['演出并没有取消。', '演出取消了。'],
    ['他并不是没见到我。', '他没见到我。'],
    ['我没有迟到。', '我上班迟到了。'],
    ['他不再欠我钱。', '他还欠我钱。'],
    ['我没有把那本书借给小林。', '我把那本书借给了小林。'],
    ['我没有把钥匙交给阿宁。', '阿宁收到我交给她的钥匙。'],
    ['我送给小苏一台电脑。', '我送给小苏一本日记。'],
    ['我没有借给妹妹钱。', '我借给妹妹钱了。'],
    ['我把外套借给了阿明。', '阿明把外套借给了我，我又把外套借给了阿明。'],
    ['小白送了我一把伞。', '我送了一把伞给小白。'],
    ['王芳喜欢李华。', '李华喜欢王芳。'],
  ])
    assert.deepEqual(selected(q, [p], [0.95]), [], q);
  assert.deepEqual(selected('他并不是没见到我。', ['他见到我了。'], [0.88]), ['他见到我了。']);
});

test('does not confuse withdrawal of a benefit with purchase from the beneficiary', () => {
  const q = '我给我弟买了一个篮球。';
  const no = '我从弟弟手上买了那个篮球。';
  assert.deepEqual(selected(q, [no], [0.96]), []);
});

test('never promotes an unrelated topic just because one predicate is shared', () => {
  const q = '明天的网球比赛并没有取消。';
  const no = '明天的网球比赛已经取消。';
  const other = '下周的钢琴课照常进行。';
  assert.deepEqual(selected(q, [no, other], [0.86, 0.82]), []);
});

test('the local return check rejects conflicting neighbours without suppressing neutral context', () => {
  const fn = localScorer('offline').acceptAssociationHit;
  for (const [q, yes, no] of [...pairs, ...polarity]) {
    assert.equal(fn(q, no), false, q);
    assert.equal(fn(q, yes), true, q);
    assert.equal(fn(q, '那天我在路边等雨停。'), true, q);
  }
});

// Colloquial forms exercise grammatical scope and role reversal without
// relying on a high cosine for the desired sentence.
const spoken = [
  ['这支钢笔是小凌借给我的。', '我向小凌借了钢笔。', '小凌从我手里借了一支钢笔。'],
  ['明明是室友请我去看电影的。', '室友请我去看电影。', '我请室友去看电影。'],
  ['那副手套是我姐送我的。', '姐姐送给我一副手套。', '我送给姐姐一副手套。'],
  ['我把杯子给了姑姑。', '姑姑收到了我给她的杯子。', '姑姑把杯子给了我。'],
  ['张平帮林文取了快递。', '林文那份快递是张平帮林文取的。', '林文帮张平取快递。'],
  ['我向谢老师道了歉。', '谢老师收到了我的道歉。', '我收到了谢老师的道歉。'],
  ['妹妹给我打过一通电话。', '我接到妹妹打的电话。', '我给妹妹打了电话。'],
  ['我对小邵说了声谢谢。', '我向小邵表示感谢。', '小邵向我表示感谢。'],
  ['我没把明信片寄给同学。', '我没有给同学寄明信片。', '我给同学寄了明信片。'],
  ['这场羽毛球比赛我输给了小卢。', '上局羽毛球比赛小卢赢了我。', '上局羽毛球比赛小卢输给我。'],
  ['张三击败了李四。', '李四败给了张三。', '张三输给李四。'],
  ['下棋时我打败了爸爸。', '爸爸下棋输给了我。', '我下棋输给爸爸了。'],
  ['阿达从没赢过我。', '阿达没有赢过我。', '阿达赢了我。'],
  ['我没能和朋友见上面。', '我没见到朋友。', '我和朋友见上面了。'],
  ['物业费并没有涨。', '物业费没上涨。', '物业费调高了。'],
  ['美术馆今天开着门。', '美术馆今天开门了。', '美术馆今天已经关门。'],
  ['客车没有晚点。', '客车准点到达。', '客车晚点了。'],
  ['这笔订单付款失败。', '订单没有支付成功。', '订单支付成功。'],
  ['我忘记了自行车锁的密码。', '我不记得车锁密码。', '我还记得车锁密码。'],
  ['寄件处还没有发货。', '寄件处还没把货发出去。', '寄件处已经把货发出去了。'],
];
for (const [i, [q, yes, no]] of spoken.entries()) {
  test(
    'spoken role or outcome ' + (i + 1) + ' stays consistent in either order and during spread',
    () => {
      const check = localScorer('offline').acceptAssociationHit;
      assert.deepEqual(selected(q, [no], [0.98]), [], q);
      assert.deepEqual(selected(no, [q], [0.98]), [], no);
      assert.deepEqual(selected(q, [yes], [0.87]), [yes], q);
      assert.deepEqual(selected(q, [no, yes], [0.88, 0.84]), [yes], q);
      assert.deepEqual(selected(q, [yes, no], [0.84, 0.88]), [yes], q);
      assert.equal(check(q, no), false, q);
      assert.equal(check(q, yes), true, q);
    },
  );
}
test('does not guess the recipient of a negated cleft or an embedded third-person debt', () => {
  for (const [q, p] of [
    ['这本日记不是小郭送给我的。', '我收到小郭送的日记。'],
    ['小胡把我欠他的钱拿回来了。', '小胡还了我一笔钱。'],
    ['我欠小赵的一百块已经还了。', '小赵欠我的一百块已经还了。'],
    ['这本辞典是小张给小郑的。', '小李收到小张给他的辞典。'],
  ])
    assert.deepEqual(selected(q, [p], [0.95]), [], q);
});
test('distinguishes a contested action from a changed outcome in a separate clause', () => {
  assert.deepEqual(selected('小莫没赢过我。', ['我没赢过小莫。'], [0.95]), []);
  assert.deepEqual(
    selected('我赢了小唐，庆功会被取消了。', ['小唐输给我，庆功会照常举行。'], [0.93]),
    [],
  );
  assert.deepEqual(selected('他没给我写信。', ['他给我写过信。'], [0.98]), []);
  assert.deepEqual(selected('我没把那本杂志给弟弟。', ['我把那本杂志给了弟弟。'], [0.98]), []);
  assert.deepEqual(selected('小欧借了我一本书。', ['我把书借给小欧。'], [0.98]), []);
});
test('preserves a negation on either side of a companion phrase', () => {
  const q = '我和老朋友没能见上面。';
  const yes = '我没能和老朋友见面。';
  const no = '我和老朋友终于碰面了。';
  for (const phrase of [q, yes]) {
    assert.deepEqual(selected(phrase, [no], [0.94]), []);
    assert.deepEqual(selected(phrase, [no, phrase === q ? yes : q], [0.89, 0.87]), [
      phrase === q ? yes : q,
    ]);
    assert.equal(localScorer('offline').acceptAssociationHit(phrase, no), false);
  }
});

test('the boundary after a plain name applies to an unscored neighbour too', () => {
  const accept = localScorer('offline').acceptAssociationHit;
  for (const [query, yes, no] of [
    ['吴丹没给我发照片。', '吴丹没有把照片发给我。', '我没给吴丹发照片。'],
    ['我把名片发给了韩晓。', '我给韩晓发了名片。', '韩晓给我发了名片。'],
    ['陈琳败给了何云。', '何云在决赛中击败了陈琳。', '陈琳在决赛中赢了何云。'],
    ['沈心怡感谢我帮忙。', '沈心怡向我表示感谢。', '我感谢沈心怡帮忙。'],
    ['魏聪帮我写报告。', '魏聪在公司帮我写报告。', '我在公司帮魏聪写报告。'],
    ['老董给顾婷婷转过一百元。', '顾婷婷收到了老董转的一百元。', '顾婷婷转给老董一百元。'],
  ]) {
    assert.equal(accept(query, no), false, query);
    assert.equal(accept(no, query), false, query);
    assert.equal(accept(query, yes), true, query);
    assert.deepEqual(selected(query, [no, yes], [0.94, 0.88]), [yes], query);
    assert.deepEqual(selected(query, [no], [0.94]), [], query);
  }
});

// These statements have no transfer verb. Compare participants at the
// corresponding ends of the relation, regardless of phrasing.
const statements = [
  ['罗云是林茜的老师。', '林茜是罗云的学生。', '罗云是林茜的学生。'],
  ['我的导师是贺老师。', '我是贺老师的学生。', '贺老师是我的学生。'],
  ['阿林的弟弟是小凡。', '阿林是小凡的哥哥。', '小凡是阿林的哥哥。'],
  ['林强是陆敏的父亲。', '陆敏是林强的女儿。', '陆敏是林强的母亲。'],
  ['小柔是我的妈妈。', '我是小柔的孩子。', '小柔是我的女儿。'],
  ['小池是她的上司。', '她是小池的下属。', '小池是她的下级。'],
  ['我不是小安的老师。', '小安不是我的学生。', '小安是我的学生。'],
  ['张东是我的领导。', '我是张东的下级。', '我的下属是张东。'],
  ['小敏是小凡的师傅。', '小凡是小敏的徒弟。', '小敏是小凡的徒弟。'],
  ['小芬讨厌我。', '小芬很反感我。', '我讨厌小芬。'],
  ['李丹不喜欢王晨。', '李丹很讨厌王晨。', '李丹特别喜欢王晨。'],
  ['我很信任同事。', '我一直信赖同事。', '同事很信任我。'],
  ['我一直很喜欢海苔。', '我喜爱海苔。', '我很讨厌海苔。'],
  ['我讨厌吃青椒。', '我不喜欢吃青椒。', '我爱吃青椒。'],
  ['我遗失了那串钥匙。', '我的钥匙弄丢了。', '钥匙已经找回来了。'],
  ['放在家里的相册还没找着。', '还没有找到家里的相册。', '家里的相册已经找到了。'],
];
for (const [i, [q, yes, no]] of statements.entries()) {
  test(
    'nominal relationship, preference or state ' + (i + 1) + ' distinguishes same and inverse',
    () => {
      const accept = localScorer('offline').acceptAssociationHit;
      assert.deepEqual(selected(q, [no], [0.97]), [], q);
      assert.equal(accept(q, no), false, no);
      assert.equal(accept(no, q), false, q);
      assert.equal(accept(q, yes), true, yes);
      assert.deepEqual(selected(q, [no, yes], [0.93, 0.86]), [yes], q);
      assert.deepEqual(selected(q, [yes, no], [0.9, 0.9]), [yes], q);
      assert.deepEqual(selected(yes, [q], [0.84]), [q], yes);
    },
  );
}
test('a shared relationship cannot silently change the person, family member or kind', () => {
  for (const [q, no] of [
    ['小江是阿乐的爸爸。', '小江是阿乐的妈妈。'],
    ['小魏是老陈的女儿。', '小魏是老陈的儿子。'],
    ['郑佳是黄亮的姐姐。', '郑佳是黄亮的哥哥。'],
    ['小陈是我的老师。', '小陈是我的领导。'],
    ['小郑是小严的上级。', '小何是小严的上级。'],
    ['小林是我的学生。', '我并不是小林的老师。'],
    ['我最喜欢小盈。', '我不讨厌小盈。'],
  ])
    assert.deepEqual(selected(q, [no], [0.97]), [], q);
  assert.deepEqual(selected('小安是小谢的老师。', ['这是我在路边等下雨。'], [0.81]), []);
  assert.equal(
    localScorer('offline').acceptAssociationHit('小安是小谢的老师。', '这是我在路边等下雨。'),
    true,
  );
});

test('common subjects and intensifiers do not identify the object of a preference', () => {
  for (const [prefix, a, b] of [
    ['我很', '柠檬水', '咖啡豆'],
    ['他非常', '海边散步', '写毛笔字'],
    ['我一直都很', '葡萄干', '可乐'],
    ['她特别', '晴天', '雨夜'],
  ]) {
    const q = prefix + '讨厌' + a;
    const no = prefix + '喜欢' + a;
    const unrelated = prefix + '讨厌' + b;
    assert.deepEqual(selected(q, [no, unrelated], [0.91, 0.86]), [], q);
    const same = prefix + '反感' + a;
    assert.deepEqual(selected(q, [no, same], [0.91, 0.86]), [same], q);
  }
});

// The person being asked to remember is not an actor in the event.
// Check both scoring and the independent veto on an unscored neighbour.
test.each([
  ['你还记得顾妍是田松的老师吗？', '田松是顾妍的学生。', '田松是顾妍的老师。'],
  ['您记得，李倩是林泽的上级吗？', '林泽是李倩的下属。', '李倩是林泽的下属。'],
  ['请问赵岚是不是吴慧的女儿？', '吴慧是赵岚的母亲。', '赵岚是吴慧的母亲。'],
  ['你记不记得阿彦把钥匙给了我？', '阿彦给我钥匙。', '我给阿彦钥匙。'],
  ['请问，周晨是否向方雨道歉了？', '方雨收到周晨的道歉。', '周晨收到方雨的道歉。'],
  ['小齐是不是把折叠椅借给了老范？', '小齐把椅子借给了老范。', '老范把椅子借给了小齐。'],
  ['顾宁有没有给我发照片？', '顾宁把照片发给了我。', '我发给顾宁照片。'],
  ['你还记得我是不是没有给苏敏发照片吗？', '我没给苏敏发照片。', '我给苏敏发照片了。'],
  ['你还记得林薇不是顾青的老师吗？', '顾青不是林薇的学生。', '林薇是顾青的老师。'],
  ['请问周末的展览是不是取消了？', '周末的展览已经取消。', '周末的展览没有取消。'],
  ['周末的展览有没有取消？', '周末的展览已经取消。', '周末的展览照常举行。'],
  ['你还记得周末的展览并没有取消吗？', '周末的展览照常举行。', '周末的展览取消了。'],
])('keeps the inner claim in a question: %s', (query, same, opposite) => {
  const accept = localScorer('offline').acceptAssociationHit;
  assert.deepEqual(selected(query, [opposite], [0.94]), []);
  assert.equal(accept(query, opposite), false);
  assert.deepEqual(selected(query, [opposite, same], [0.91, 0.85]), [same]);
  assert.equal(accept(query, same), true);
  assert.deepEqual(selected(query, [same, opposite], [0.86, 0.86]), [same]);
});

test('keeps actual remembering, denial, ambiguity and the original numeric bounds', () => {
  for (const [query, wrong] of [
    ['你还记得车锁密码吗？', '你忘记了车锁密码。'],
    ['你记不记得车锁密码？', '你忘记了车锁密码。'],
    ['请问，你记不记得门牌号？', '你想不起门牌号。'],
    ['你已经不记得门牌号了。', '你还记得门牌号。'],
    ['我记得那一年。', '我忘记了那一年。'],
    ['我不是她的学生。', '她是我的老师。'],
    ['你还记得我借小齐三百块吗？', '我借给小齐三百块。'],
  ]) {
    assert.deepEqual(selected(query, [wrong], [0.93]), [], query);
  }
  const q = '请问小贺是不是小楼的师傅？';
  const same = '小楼是小贺的徒弟。';
  const wrong = '小贺是小楼的徒弟。';
  assert.deepEqual(selected(q, [same], [0.49]), []);
  assert.deepEqual(selected(q, [wrong, same], [0.97, 0.81]), []);
  assert.deepEqual(selected(q, [same, same], [0.91, 0.91]), []);
});

test('distinguishes the recipient before a short message object, even after propagation', () => {
  const accept = localScorer('offline').acceptAssociationHit;
  for (const name of ['吴晴', '王思敏', '杨欣']) {
    for (const object of ['邮件', '文件', '照片', '地址', '视频', '链接']) {
      const query = name + '是不是给我发了' + object + '？';
      const wrong = '我发给' + name + object + '。';
      const right = name + '把' + object + '发给我了。';
      assert.equal(accept(query, wrong), false, wrong);
      assert.equal(accept(wrong, right), false, right);
      assert.equal(accept(query, right), true, right);
      assert.deepEqual(selected(query, [wrong, right], [0.93, 0.87]), [right]);
    }
  }
});
