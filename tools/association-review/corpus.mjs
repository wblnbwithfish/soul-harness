/**
 * Public, synthetic Chinese fixtures. Spaces mark token boundaries for both
 * retrieval paths. The browser shows the natural, unsegmented sentences.
 */
export const EDITION = 'sh015-h15-1';

export const episodes = [
  {
    lines: [
      '我在 码头 等到 轮渡 靠岸，想说的话却一句也没说。',
      '木板在脚下轻晃，行李箱的轮子卡进了缝里。',
      '那张单程票后来一直夹在地图的折痕里。',
    ],
  },
  {
    lines: [
      '天亮前我进了 温室，给刚发芽的 幼苗 换了泥土。',
      '父亲在花盆下垫了张旧报纸，生怕弄脏窗台。',
      '第一次收成只有三颗番茄，最小的那颗我们分着吃了。',
    ],
  },
  {
    lines: [
      '我在 琴房 按下第一个 琴键，才认出母亲常哼的 旋律。',
      '那本蓝皮谱子上，她用铅笔替我标好了换气的地方。',
      '我把最后一页翻回去，又从头弹了一遍。',
    ],
  },
  {
    lines: [
      '末班车 停在 站台 尽头，车厢里只剩我一个乘客。',
      '乘务员替我把放在脚边的箱子搬上行李架。',
      '进隧道时，玻璃上映出了我困倦的脸。',
    ],
  },
  {
    emotion: [-0.72, 0.86, -0.64],
    lines: [
      '报幕声停了，我攥着 号码牌，紧张 得连开场白都想不起来。',
      '帷幕拉开，第一排的同学悄悄替我打起节拍。',
      '下台时我才发现，手心已经把纸上的字洇开了。',
    ],
  },
  {
    emotion: [0.78, -0.48, 0.18],
    lines: [
      '门外传来熟悉的脚步声，我终于 放心，慢慢松开了拳头。',
      '他把湿透的 雨衣 挂在门边，先问锅里的汤还热不热。',
      '灶上只亮着一小簇蓝火，屋里又有了说话声。',
    ],
  },
  {
    emotion: [0.86, 0.83, 0.75],
    lines: [
      '裁判念到我们的 队名，所有人都跳了起来，我把帽子抛得老高。',
      '散场后大家钻进 雨棚，把那座木头奖杯轮流举过头顶。',
      '照片里有人闭着眼，却没有一个人没在笑。',
    ],
  },
  {
    emotion: [-0.86, -0.73, -0.6],
    lines: [
      '搬空旧屋的晚上，我在 窗边 坐了很久，连灯都没开。',
      '墙上还留着两道量身高的铅笔印。',
      '最后一把 钥匙 滑进信箱，声音轻得几乎听不见。',
    ],
  },
  {
    context: { sourceImpression: 'heard', subjectiveTime: 'today' },
    lines: [
      '今天 听说 防波堤外的 灯塔 修好了，渔船又能看着它回家。',
      '说这话的邻居还用手比画了光束绕过礁石的方向。',
      '我在日历上圈了个周末，打算到海边去看看。',
    ],
  },
  {
    context: { sourceImpression: 'direct', subjectiveTime: 'recently' },
    lines: [
      '前几天 我在修理铺 亲手 换掉了箱子坏掉的把手。',
      '师傅递来螺丝刀，叫我先找准那道浅浅的槽。',
      '回去的路上我特意绕了远路，试它会不会再松开。',
    ],
  },
  {
    context: { sourceImpression: 'dream', subjectiveTime: 'long_ago' },
    lines: [
      '很久以前 我 梦见 一条银鱼游进了走廊，尾巴擦过天花板。',
      '楼梯一层层变成水面，我却能踩着涟漪往上走。',
      '醒来时耳边还有气泡破掉的声音。',
    ],
  },
  {
    context: { sourceImpression: 'inferred', subjectiveTime: 'recently' },
    lines: [
      '这几天 我从碗边的小爪印 推测，那只猫夜里又来过。',
      '我没有见到它，只在篱笆下发现两根白毛。',
      '第二天我把碗挪到了能避风的角落。',
    ],
  },
];

// Evaluation prompts have no node IDs, rankings or expected answers.
export const prompts = [
  { channel: 'semantic', text: '小船 进港 时，风吹得 雨衣 猎猎作响。' },
  {
    channel: 'emotion',
    text: '手里捏着 钥匙，心跳快得发疼，生怕下一秒出错。',
    value: [-0.8, 0.9, -0.55],
  },
  {
    channel: 'context',
    text: '今天 听说 了一件和 码头 有关的好消息。',
    value: { sourceImpression: 'heard', subjectiveTime: 'today' },
  },
  { channel: 'semantic', text: '我想在 雨棚 下 育苗，等嫩芽破土再 移栽。' },
  {
    channel: 'emotion',
    text: '末班车 终于来了，我长出一口气，整个人都 放心 了。',
    value: [0.72, -0.55, 0.19],
  },
  {
    channel: 'context',
    text: '记得 前几天 我 亲手 把一件东西修好了。',
    value: { sourceImpression: 'direct', subjectiveTime: 'recently' },
  },
  { channel: 'semantic', text: '从 窗边 传来的 钢琴 曲调 像一首老歌。' },
  {
    channel: 'emotion',
    text: '刚念完 号码牌，我兴奋得恨不得蹦起来和大家击掌。',
    value: [0.82, 0.9, 0.7],
  },
  {
    channel: 'context',
    text: '很久以前 我在梦里见过不可能的景象，像 灯塔 飘在空中。',
    value: { sourceImpression: 'dream', subjectiveTime: 'long_ago' },
  },
  { channel: 'semantic', text: '末班车 开走以后，站台 忽然安静下来。' },
  {
    channel: 'emotion',
    text: '想到 窗边 的空位，我只觉得低落，什么也不想做。',
    value: [-0.8, -0.7, -0.55],
  },
  {
    channel: 'context',
    text: '这几天 没亲眼看到，只凭痕迹 推测 出了缘由。',
    value: { sourceImpression: 'inferred', subjectiveTime: 'recently' },
  },
];

// Separate from the human comparison. No cue token occurs in a stored
// fragment. The final four cases cover disjoint, neutral, absent and OOV input.
export const probeCues = [
  { channel: 'semantic', text: '小船 进港' },
  { channel: 'semantic', text: '育苗 移栽' },
  { channel: 'semantic', text: '钢琴 曲调' },
  { channel: 'semantic', text: '列车 夜班' },
  { channel: 'emotion', text: '忐忑不安', value: [-0.8, 0.9, -0.55] },
  { channel: 'emotion', text: '如释重负', value: [0.71, -0.48, 0.21] },
  { channel: 'emotion', text: '欣喜若狂', value: [0.83, 0.79, 0.79] },
  { channel: 'emotion', text: '意兴阑珊', value: [-0.73, -0.69, -0.54] },
  {
    channel: 'context',
    text: '晨间转述',
    value: { sourceImpression: 'heard', subjectiveTime: 'today' },
  },
  {
    channel: 'context',
    text: '近日亲历',
    value: { sourceImpression: 'direct', subjectiveTime: 'recently' },
  },
  {
    channel: 'context',
    text: '遥远幻境',
    value: { sourceImpression: 'dream', subjectiveTime: 'long_ago' },
  },
  {
    channel: 'context',
    text: '近日的猜想',
    value: { sourceImpression: 'inferred', subjectiveTime: 'recently' },
  },
  { channel: 'semantic', text: '火星 探测器' },
  { channel: 'emotion', text: '平静无波', value: [0, 0, 0] },
  {
    channel: 'context',
    text: '今晨幻境',
    value: { sourceImpression: 'dream', subjectiveTime: 'today' },
  },
  { channel: 'semantic', text: '织锦 刺绣' },
];

// Small, independent contexts for a controlled distributional probe. Each
// dimension counts token co-occurrence in a background sentence. There is no
// lookup from a prompt or a node to a target, and no fitting on the trials.
const contexts = [
  '雾里 小船 减速 进港 在 码头 等候 轮渡',
  '轮渡 在 港口 靠岸 小船 卸货',
  '码头 鸣笛 进港 水手 拉紧 缆绳',
  '温室 育苗 要 给 幼苗 遮光',
  '农户 移栽 幼苗 先 松开 泥土',
  '育苗 后 再 移栽 温室 番茄',
  '钢琴 演奏者 在 琴房 练习 旋律',
  '指尖 触碰 琴键 曲调 随之 改变',
  '钢琴 的 琴键 弹出 熟悉的 曲调 与 旋律',
  '末班车 即将 离开 站台 铁路 夜班',
  '夜班 乘客 在 站台 等候 列车',
  '列车 驶入 隧道 车厢 灯光 昏暗',
  '雨衣 雨棚 遮挡 大雨 水珠',
  '窗边 灯塔 窗户 光束 远方',
  '号码牌 队名 比赛 成绩 名单',
  '火星 探测器 绕行 轨道 星辰',
];

export const tokens = (text) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? [];
export function createEncoder(sentences) {
  const features = sentences.map((line) => new Set(tokens(line)));
  return function encodeText(text) {
    const result = new Float32Array(features.length);
    for (const token of new Set(tokens(text))) {
      features.forEach((doc, i) => {
        if (doc.has(token)) result[i]++;
      });
    }
    return result;
  };
}

export const encode = createEncoder(contexts);
