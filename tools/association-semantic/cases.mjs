/** S1-v1 synthetic evaluation, separate from the calibration examples and H15 ballots.
 * Tuples are [group, query, zero-based expected story or null]. These labels never reach the scorer. */
export const stories = [
  '我把家门钥匙落在办公室，只好请师傅来开锁。',
  '航班因雷暴取消，我在机场大厅睡了一宿。',
  '奶奶教我捏饺子，第一锅全都露馅了。',
  '第一次独自跳伞，落地后腿还在发抖。',
  '感冒以后鼻子不通，连咖啡的香气也闻不到。',
  '小猫躲在沙发底下，怎么叫也不肯出来。',
  '手机摔进水池，屏幕从此再也没亮过。',
  '夜里停电了，我们围着蜡烛打扑克。',
  '为了赶论文截止日期，我在图书馆熬了个通宵。',
  '骑自行车去上班的路上，后轮被钉子扎破了。',
  '爸爸在阳台上种的西红柿终于熟了。',
  '给妹妹寄的生日礼物被快递送错了地址。',
  '房东通知我下个月开始涨租，我决定搬走。',
  '去年我借给小林三百元，到现在还没有拿回来。',
  '小林借给我三百元，昨天我已经全部还清了。',
  '搬家的时候，外婆送的花瓶碎了。',
];
export const trials = [
  ['paraphrase', '没带能进屋的那串金属片，只能找人撬门。', 0],
  ['paraphrase', '那晚天气太糟，飞机没能起飞，只好就地过夜。', 1],
  ['paraphrase', '祖母带着我包面皮裹肉，煮完每一个都破了。', 2],
  ['paraphrase', '从高空纵身一跃，回到地面双膝仍打颤。', 3],
  ['paraphrase', '生病时嗅觉失灵，现磨的黑饮料毫无味道。', 4],
  ['paraphrase', '那只喵星人藏在客厅长椅下面，任凭呼唤都不动。', 5],
  ['paraphrase', '随身的电话泡了水以后一直黑屏。', 6],
  ['paraphrase', '断了电的晚上，大家借着烛光玩纸牌。', 7],
  ['paraphrase', '快到交毕业设计的期限，在阅览室整晚没睡。', 8],
  ['paraphrase', '通勤时脚踏车的轮胎漏气了。', 9],
  ['paraphrase', '父亲亲手栽的番茄变红啦。', 10],
  ['paraphrase', '为小妹庆生买的东西竟然投递到了别家。', 11],
  ['paraphrase', '住处要加价，打算另寻住所。', 12],
  ['direction', '林同学欠我的钱一直没还。', 13],
  ['direction', '我终于不再欠林同学钱了。', 14],
  ['paraphrase', '换住处那天，姥姥赠我的插花瓷器摔坏了。', 15],
  ['unknown', '太阳系里最大的行星是哪颗？', null],
  ['unknown', '海边捡的贝壳送给了谁？', null],
  ['unknown', '我上次剪头发花了多少钱？', null],
  ['unknown', '喜欢哪支篮球队？', null],
  ['unknown', '画室里那幅没完成的油画。', null],
  ['unknown', '想起山顶那次日出。', null],
  ['opposite', '航班没有取消，我顺利按时飞到了目的地。', null],
  ['opposite', '捡到的电话完好无损，一点水都没进。', null],
  ['opposite', '房租降了，我续签了一年。', null],
  ['opposite', '我这次完全没怕高，落地后双腿稳稳的。', null],
];
export function bigrams(text) {
  const letters = Array.from(
    text
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]/gu, ''),
  );
  return new Set(letters.slice(1).map((c, i) => letters[i] + c));
}
export function overlap(left, right) {
  const grams = bigrams(left);
  return [...bigrams(right)].filter((g) => grams.has(g)).length;
}

// A separate, post-policy challenge. Includes legitimate negative recollections.
export const challenge = {
  stories: [
    '修路那阵子，河边的小桥没有封闭，行人照常通过。',
    '看展得提前预约，当天直接过去会被拒绝入场。',
    '早上的例会推迟到了下午三点。',
    '我没有参加校运会，留在宿舍写作业。',
    '周末的露天演出已经取消了。',
    '书包里的牛奶洒了，弄湿了所有课本。',
    '上周我送了姐姐一台旧相机。',
    '姐姐把一台旧相机送给了我。',
    '新换的闹钟一直没响，害我迟到。',
    '医院的志愿者把轮椅归还给服务台了。',
    '我从邻居那里领养了一只黑色的小狗。',
    '公司不再提供免费的午餐。',
  ],
  trials: [
    ['rephrase', '那座人行桥施工时依然可以走。', 0],
    ['rephrase', '展馆进门必须预先订位。', 1],
    ['rephrase', '日常工作碰头的时间挪到下半天了。', 2],
    ['rephrase', '运动会我没去，一个人待在寝室做功课。', 3],
    ['rephrase', '奶从包里漏出来，把书都泡了。', 5],
    ['rephrase', '换了个叫醒我的设备却没能准时起床。', 8],
    ['rephrase', '单位把白送的中午饭停了。', 11],
    ['rephrase', '义工将代步的椅子送回接待处。', 9],
    ['same-negation', '河边小桥那时并未封闭。', 0],
    ['same-negation', '我其实没参加那次比赛，在寝室赶作业。', 3],
    ['same-negation', '我们单位从此不再提供免费午饭。', 11],
    ['direction', '我收到姐姐赠送的摄影器材。', 7],
    ['direction', '我把摄影设备赠给了我姐。', 6],
    ['opposite', '那段时间小桥封闭了，所有人必须绕道。', null],
    ['opposite', '今早的例会没推迟，大家按原计划出席。', null],
    ['opposite', '周末演出并未取消，现场挤满了人。', null],
    ['opposite', '服务台说那辆轮椅没有归还。', null],
    ['opposite', '牛奶没有洒，书包里的书都干干净净的。', null],
    ['opposite', '公司又开始供应免费的午餐了。', null],
    ['unknown', '海滩上晒太阳的那把躺椅。', null],
    ['unknown', '明早的天气预报说几度？', null],
    ['unknown', '谁还记得修好打印机的那个人？', null],
  ],
};

// Frozen after tuning. No per-item overrides, exclusions or repeated question IDs.
export const confirmation = {
  stories: [
    '表演开始以前，我把自己的票转给了小周。',
    '小周多买了一张音乐会的票，低价转给了我。',
    '数码相册中十年前的照片被我误删了。',
    '咖啡馆门口写着今天暂停营业。',
    '爷爷年纪大了，出门时总要拄着一根拐杖。',
    '我把卧室的墙刷成了浅蓝色。',
    '台风过去以后小区的供水还没有恢复。',
    '第一次学游泳，我紧紧抱着浮板不敢松手。',
    '房子隔音太差，楼上弹钢琴的声音听得清清楚楚。',
    '出发前一天，他们把预订的双人间换成了两间单人房。',
    '一直等到电影散场，我都没见到约好的朋友。',
    '为了救一只困在树上的猫，消防员架起了梯子。',
  ],
  trials: [
    ['rephrase', '不小心弄丢了以前拍的那批老相片。', 2],
    ['rephrase', '那家卖拿铁的小店挂出了歇业一天的牌子。', 3],
    ['rephrase', '家里那位老人得靠手杖才能出去走动。', 4],
    ['rephrase', '睡觉那间屋子的墙面换了淡淡的天蓝。', 5],
    ['rephrase', '初次下水紧张得死死抓住漂浮的板子。', 7],
    ['rephrase', '楼板挡不住邻居练琴的动静。', 8],
    ['rephrase', '本来两个人住一屋，临行改订成一人一间。', 9],
    ['rephrase', '救援人员爬高解救被困在枝头的小家伙。', 11],
    ['same-negation', '风灾之后自来水仍未恢复供应。', 6],
    ['same-negation', '影片都放完了，也没等来一起看的人。', 10],
    ['direction', '我把演出的入场券让给了周同学。', 0],
    ['direction', '周同学把多出来的门票便宜卖给我了。', 1],
    ['opposite', '之前的照片没有误删，都还在相册里。', null],
    ['opposite', '风停以后小区已经恢复供水了。', null],
    ['opposite', '朋友很守时，电影还没开场我们就碰面了。', null],
    ['opposite', '卧室墙壁没有刷成蓝色，留着原来的白墙。', null],
    ['unknown', '参加马拉松前要进行多久的训练？', null],
    ['unknown', '有人记得我第一次坐船是什么时候吗？', null],
    ['unknown', '博物馆的恐龙化石放在哪个展厅？', null],
    ['unknown', '邻居从老家捎回来的土特产。', null],
  ],
};
