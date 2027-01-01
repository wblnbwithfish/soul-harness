/** Fresh synthetic episodes for the paired emotion review. No prior ballots or preferred IDs. */
import { createEncoder } from './corpus.mjs';

export const episodes = [
  {
    lines: [
      '山顶的 缆车 刚停稳，管理员就把门拉开了。',
      '我把登山杖夹在胳膊下面，腾出手去扶奶奶。',
      '半山腰那间木屋在脚下变成了一块积木。',
    ],
  },
  {
    lines: [
      '我在 观星台 调好 望远镜，把眼睛贴上去。',
      '土星旁边有一道细细的光环，像画上去的。',
      '轮到下一位时，我忍不住又看了一眼。',
    ],
  },
  {
    lines: [
      '小巷尽头的 面包房 正在卖最后一炉 法棍。',
      '柜台上摆着几枚黄铜做的价签。',
      '牛皮纸袋碰到手背，还是温的。',
    ],
  },
  {
    lines: [
      '第一次坐 皮艇，我把 船桨 左右拿反了。',
      '教练隔着水面比了个转手腕的动作。',
      '两道弯弯的水痕在船尾慢慢合拢。',
    ],
  },
  {
    emotion: [0.74, -0.48, 0.25],
    lines: [
      '快递员终于把那只 包裹 递给我，我松了口气。',
      '盒子的四个角都被胶布包得严严实实。',
      '拆开以后，里面的瓷碗一只也没碎。',
    ],
  },
  {
    emotion: [0.86, 0.82, 0.75],
    lines: [
      '跑过 终点线 的一刻，我高兴得抱住了身边的队友。',
      '大家围在计时牌前找自己的名字。',
      '我把自己那块纪念牌给了沿途陪跑的妹妹。',
    ],
  },
  {
    emotion: [-0.84, -0.69, -0.54],
    lines: [
      '老 教室 拆掉了，我一个人绕着围栏走了好几圈。',
      '黑板背面的值日表还贴在一块木板上。',
      '那些名字读到一半我就停住了。',
    ],
  },
  {
    emotion: [-0.76, 0.84, -0.57],
    lines: [
      '电梯 突然停在两层之间，我的呼吸一下子乱了。',
      '灯忽明忽暗，我摸了两遍才按到求助键。',
      '对讲机里终于传来一个有点沙哑的声音。',
    ],
  },
  {
    emotion: [0.66, -0.35, 0.18],
    lines: [
      '我在候机楼的失物处领回 护照，绷着的肩膀终于放松了。',
      '工作人员把那张认领单折好塞给我。',
      '走到登机口的时候，排队的人还没散。',
    ],
  },
  {
    emotion: [0.78, 0.72, 0.66],
    lines: [
      '自己的 短片 第一次在 银幕 上放映，我激动得一直笑。',
      '片尾出现我的名字时，后排忽然有人鼓掌。',
      '散场后我又偷偷去拍了一遍海报。',
    ],
  },
  {
    emotion: [-0.75, -0.61, -0.44],
    lines: [
      '院里的 老树 被锯掉了，我对着 树桩 发了半天呆。',
      '往年这个时候，枝叶会把小路遮得严严实实。',
      '我捡了一小截枝条放进外套的口袋里。',
    ],
  },
  {
    emotion: [-0.68, 0.75, -0.48],
    lines: [
      '潜水 考试前我紧张得一直检查 面罩 的搭扣。',
      '教练和我约好，举起拇指就一起上浮。',
      '刚沉下去的时候，我只能听到自己的呼吸声。',
    ],
  },
];

// Only the visible words reach the encoder. No query-to-node lookup.
// The last two contexts intentionally produce a tie and an orthogonal query.
export const encode = createEncoder([
  '缆车 索道 吊厢 山谷',
  '观星台 望远镜 天文馆 行星',
  '面包房 法棍 烘焙店 出炉',
  '皮艇 船桨 划艇 激流',
  '包裹 快递 物流',
  '终点线 冲刺 赛道',
  '教室 黑板 课桌',
  '电梯 楼层 升降机',
  '护照 旅行证件 登机',
  '短片 银幕 首映 影片',
  '老树 树桩 古木 砍伐',
  '潜水 面罩 水肺 下潜',
  '缆车 皮艇 船桨 出游',
  '极光 磁暴 极地',
]);

// Each family covers relief, excitement, sadness and fear in a different order.
// The group is for balanced allocation only and never reaches the ranker.
export const prompts = [
  {
    group: 'split',
    text: '下山的 索道 终于到了，我悬着的心落了下来。',
    value: [0.75, -0.47, 0.24],
  },
  {
    group: 'joint',
    text: '看到自己的 影片 在影院 首映，我兴奋得想欢呼。',
    value: [0.85, 0.81, 0.73],
  },
  { group: 'control', text: '收起刺绣，我心里空落落的。', value: [-0.83, -0.7, -0.55] },
  {
    group: 'joint',
    text: '准备带着 水肺 第一次 下潜，手不受控制地发抖。',
    value: [-0.75, 0.83, -0.56],
  },
  {
    group: 'control',
    text: '这次 出游 终于结束了，我一下子放松下来。',
    value: [0.73, -0.47, 0.25],
  },
  {
    group: 'split',
    text: '天文馆 里第一次看清一颗 行星，我激动得说不出话。',
    value: [0.86, 0.8, 0.74],
  },
  {
    group: 'joint',
    text: '熟悉的 古木 不在了，我有点难过，一直没说话。',
    value: [-0.82, -0.7, -0.54],
  },
  {
    group: 'split',
    text: '头一回自己 划艇，水流一急我就紧张得不敢动。',
    value: [-0.75, 0.85, -0.57],
  },
  { group: 'control', text: '隔着屏幕看见 极光，漂亮得让我跳了起来。', value: [0.85, 0.81, 0.75] },
  { group: 'split', text: '路过那家要关门的 烘焙店，心里有些失落。', value: [-0.84, -0.69, -0.52] },
  {
    group: 'control',
    text: '从 终点线 旁经过时，突如其来的响声吓得我直冒冷汗。',
    value: [-0.75, 0.84, -0.57],
  },
  { group: 'joint', text: '旅行证件 总算找回来了，我这才踏实下来。', value: [0.73, -0.46, 0.24] },
].map((p) => ({ ...p, channel: 'emotion' }));
