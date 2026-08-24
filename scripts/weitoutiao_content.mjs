// 国鸿生态园头条号 · 微头条内容生成器（确定性、长期不重复）
// 核心：以「日期 + 整点」为种子，确定性生成选题与正文。
//  - 同一天同一整点永远生成同一内容（可重跑幂等，不重复发）
//  - 相邻整点来自不同系列（分类错开）
//  - 同系列素材循环时，因片段/标题变体由 slot 驱动，文案不重复 → 长期不重复
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { ensureOriginal, estimateOriginality, fixPunctuation } from './deai.mjs'; // 标题强制净化 + 原创度 ≥70% 自检

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BASE = new Date('2026-01-01T00:00:00'); // 排期基准日

// ---------- 基础工具 ----------
const WD = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
function seasonOf(m) { return (m >= 3 && m <= 5) ? '春' : (m >= 6 && m <= 8) ? '夏' : (m >= 9 && m <= 11) ? '秋' : '冬'; }
function seasonWord(s) { return s === '春' ? '开春' : s === '夏' ? '盛夏' : s === '秋' ? '入秋' : '隆冬'; }
function pick(arr, seed) { return arr[((seed % arr.length) + arr.length) % arr.length]; }
function num(n) { return n; }

// ---------- 2026 年 24 节气（用于节气系列按真实日期取当前节气） ----------
const SOLAR_TERMS = [
  { n: '小寒', m: 1, d: 5 }, { n: '大寒', m: 1, d: 20 }, { n: '立春', m: 2, d: 4 }, { n: '雨水', m: 2, d: 18 },
  { n: '惊蛰', m: 3, d: 5 }, { n: '春分', m: 3, d: 20 }, { n: '清明', m: 4, d: 5 }, { n: '谷雨', m: 4, d: 20 },
  { n: '立夏', m: 5, d: 5 }, { n: '小满', m: 5, d: 21 }, { n: '芒种', m: 6, d: 5 }, { n: '夏至', m: 6, d: 21 },
  { n: '小暑', m: 7, d: 7 }, { n: '大暑', m: 7, d: 23 }, { n: '立秋', m: 8, d: 7 }, { n: '处暑', m: 8, d: 23 },
  { n: '白露', m: 9, d: 7 }, { n: '秋分', m: 9, d: 23 }, { n: '寒露', m: 10, d: 8 }, { n: '霜降', m: 10, d: 23 },
  { n: '立冬', m: 11, d: 7 }, { n: '小雪', m: 11, d: 22 }, { n: '大雪', m: 12, d: 7 }, { n: '冬至', m: 12, d: 22 }
];
function getSolarTerm(dateStr) {
  const d = new Date(dateStr + 'T00:00:00');
  let cur = SOLAR_TERMS[0];
  for (const t of SOLAR_TERMS) {
    const td = new Date(d.getFullYear() + '-' + String(t.m).padStart(2, '0') + '-' + String(t.d).padStart(2, '0') + 'T00:00:00');
    if (d >= td) cur = t; else break;
  }
  return cur.n;
}

// ---------- 通用片段库（受 slot 驱动，保证长期不重复） ----------
// v2 扩展版：从8条扩至32条，覆盖更多场景与情绪切入点
// 频率控制：同一 opener 24h 内最多出现 2 次（由 pickWithFreq 实现）
// 【2026-08-14 复盘整改·关键】OPENERS 拆为系列专属池（对象 {series: [opener,...]}）
//   根因整改：08-14 实测 3 条微头条全 0 展现，根因为 OPENERS 池「同样一块肉」配到 SOLAR·立秋正文 →
//   视觉标题(opener=首句)与正文系列语义错位 → CTR=0。
//   整改后每个系列自带 3-5 个语义匹配的 opener，杜绝错位；同时删除 08-13 复盘点名的 3 个慢热/跑题词。
const OPENERS = {
  // — 选购辨伪（buy）：单价/对比/避坑
  buy: [
    '菜市场这3个坑，十个人九个中过。',
    '你以为的土鸡蛋，可能根本不是土的。',
    '超市冷鲜肉和现杀热鲜，差的不只是价格。',
    '买西瓜别再拍，听声音辨生熟其实不准。',
    '挑青菜只看绿就亏了，这1点比色更管用。'
  ],
  // — 亲子体验（kids）：孩子/周末/体验
  kids: [
    '上周末带娃来，挖到一窝红薯，比玩具更让他上头。',
    '城里的娃第一次见到稻穗，问题把我问住了。',
    '六岁娃摘了草莓不愿走，老母亲差点扛不动。',
    '奶奶带孩子来过一次，回家连菜叶子都要自己挑。'
  ],
  // — 节气养生（solar）：按当前节气切入时令食材与健康影响
  solar: [
    '立秋后这几天，厨房最先动的应该是这3样。',
    '三伏尾声，老一辈叮嘱的润字到底指什么。',
    '节气一换，菜市场最先涨的是哪些。',
    '今天处暑，给孩子煮碗应季的，省得秋冬跑医院。'
  ],
  // — 农场科普（farm）：实地工序/数字证据/溯源
  farm: [
    '一块基地的菜到店里到底要过几道关，实测给你看。',
    '地里刚发生的事，给你说个明白。',
    '同行不愿公开的那几个数字，今天交个底。',
    '今天巡场拍回来的对比，你看了就知道差在哪。'
  ],
  // — 品牌叙事（brand）：具体人物/年份/数据
  brand: [
    '37年来，头一批外送的车是几辆，今年是几辆。',
    '国鸿的两个一次都没变过，今天给你说清楚。',
    '为什么合作十几年的老客户今年又续签了。',
    '今天内部刚过的一笔账，让我重新想了一遍什么叫底子。'
  ],
  // — 时令食谱（recipe）：家常/具体做法/口感受众
  recipe: [
    '今天做这道，娃连吃三碗饭。',
    '这道菜我家一周做两次，老人孩子都说好。',
    '怕浪费食材的，这招存冰箱一周没问题。',
    '夏天最不想开火的，这一锅端上桌准赢。'
  ],
  // — 周末特别（weekend）：场景/互动
  weekend: [
    '这周末带孩子来，刚赶上了好时候。',
    '把这个周末交给园子，比刷一晚上视频更值。',
    '上周末的客人发来的照片，看完想起一句话。',
    '通知:这个周末时间表略有调整，来看下你方便哪场。'
  ],
  // — 价格监测（price）：必带具体数字锚点
  price: [
    '今早上批发市场转了一圈，几个数字先交个底。',
    '昨天说了走势，今天价格落地了。',
    '一周内菜价动了几个点，跟你说几个最关键的。',
    '对比了周边三县，这个数字最该被盯住。'
  ],
  // — 热点快评（breaking）：蹭但展开，必须落到对读者具体影响
  breaking: [
    '这条新闻大家都看到了，但你有没有意识到对你的影响。',
    '同行的群里吵了一轮，我从头看到尾。',
    '热搜第一挂了一天，跟你说几句没人说的。',
    '这条政策落地后，最先动的是这条线上的钱。'
  ],
  // — IP 角色（ip）：人物特写
  ip: [
    '今天老张巡棚回来，鞋上的泥比饭还多。',
    '小满今天问了个问题，我答不上来。',
    '团团的饮食最近被游客喂偏了，纠正了一下。',
    '母女俩今天为番茄掐了一架，赢的是女儿。'
  ],
  // — 热点融合（hotspot）：直接来自热点库
  hotspot: [
    '热搜上的事，今天说说跟餐桌相关的部分。',
    '这条新闻刷了一天，但跟买菜关系最大的是这点。',
    '大家都在说一件事，我看了各方信息，交个底。',
    '今天这事，普通人最该关心的其实不是热闹。'
  ]
};

// 系列内确定性轮换（slot+hour 双轴分散）
function pickSeriesOpener(seriesKey, ctx) {
  const arr = OPENERS[seriesKey];
  if (!arr || !arr.length) return '';
  const idx = ((ctx.slot * 7 + (ctx.hour || 0) * 11) % arr.length + arr.length) % arr.length;
  return arr[idx];
}

// 向后兼容：旧 pickWithFreq 仍可调用，行为等价于在 OPENERS 全集中按 seed 选（仅留作单元测试兼容）
const CLOSERS = [
  // — 通用（所有系列可用）
  '你家平时是怎么挑的？评论区聊聊。',
  '你觉得哪一点最实用？告诉我。',
  '有啥想了解的，评论区留言问我？',
  '记住这几点，你平时买菜踩过哪些坑？',
  '你觉得呢？评论区见。',
  '觉得有用，转发给家里常买菜的那位看看？',
  '关注我，明天你想先聊哪种食材？',
  '你家餐桌上这道菜，你们家怎么吃？',
  '评论区扣个1，想看哪道时令菜谱，下期就出？',
  '你更信本地土货还是大品牌？评论区站个队。',
  '觉得有用就转给家里常买菜的那位，省得绕弯路？',
  // — 亲子/周末/IP 系列可用（场景驱动，不强制本地硬地址）
  '带孩子来一趟，你觉得比课本管用吗？',
  '这周末有空，你会带娃来农场走走吗？',
  '今年带娃去过农场的，评论区扣1报个到？',
  // — 仅全国议题后可用的轻量本地钩子（按08-13复盘指令：禁硬地址堆）
  '南昌周边的街坊，生鲜门店就在你附近，当日鲜配的菜可以现场挑。',
  // — 国鸿本地生态园专属（仅 brand/weekend/ip/hotspot 系列且非全国议题时使用）
  '下次来国鸿生态园，你最想先比对哪样？',
  '想实地看怎么种、怎么养？国鸿生态园周末开放，来前看下开放时段。',
  '孩子在土里玩半天比刷一天手机管用。'
];

// 系列感知的 closer 选择器：硬本地钩只允许 brand/weekend/ip/hotspot 4 系列使用；其余系列只能从通用+轻量钩抽
// 【2026-08-14 复盘整改】08-13 复盘禁本地硬地址（蒋巷西大道298号），改为「地址不堆、场景不堆」
const HARD_LOCAL_KEYS = ['蒋巷', '298号', '蒋巷西大道', '当地门店']; // 已从 CLOSERS 池移除，保留关键词以便过滤
const HARD_LOCAL_CLOSERS = [ // 仅 brand/weekend/ip/hotspot 用；其余系列屏蔽
  '下次来国鸿生态园，你最想先比对哪样？',
  '想实地看怎么种、怎么养？国鸿生态园周末开放，来前看下开放时段。',
  '孩子在土里玩半天比刷一天手机管用。',
  '南昌周边的街坊，生鲜门店就在你附近，当日鲜配的菜可以现场挑。'
];
function pickCloser(seriesKey, ctx) {
  const localAllowed = new Set(['brand', 'weekend', 'ip', 'hotspot']);
  const pool = localAllowed.has(seriesKey) ? CLOSERS : CLOSERS.filter(c => !HARD_LOCAL_CLOSERS.includes(c));
  const idx = ((ctx.slot * 13 + (ctx.hour || 0) * 5) % pool.length + pool.length) % pool.length;
  return pool[idx];
}

// ---------- 频率控制选择器 ----------
// 同一 opener 一天内最多使用 freqLimit 次（默认2次）
function pickWithFreq(arr, seed, hour, freqLimit = 2) {
  // 用 (seed + Math.floor(hour / freqLimit)) 作为偏移
  // 这样同一 opener 在一天内最多被选 freqLimit 次（每隔 freqLimit 小时可重选）
  const adjustedSeed = seed + Math.floor(hour / freqLimit) * 137;  // 137 质数打乱
  return arr[((adjustedSeed % arr.length) + arr.length) % arr.length];
}

// ---------- A. 选购辨伪 ----------
const BUY = {
  items: [
    { food: '西瓜', n: 3, tip: '纹路要清晰、凹陷深；瓜蒂干枯卷曲才熟透；底斑金黄说明光照足、更甜。', note: '纹路越深瓜肉越甜，瓜蒂青绿多是早采，口感发寡。' },
    { food: '番茄', n: 2, tip: '挑果蒂青绿、表皮有细微白点的；捏着有弹性不软塌。', note: '催熟的番茄瓤硬、籽少，自然熟的有沙瓤香气。' },
    { food: '土鸡蛋', n: 3, tip: '蛋壳粗糙发白、大小不一；对着光看，蛋黄轮廓清晰、居中。', note: '个头均匀得像模具出来的，反而要留个心眼。' },
    { food: '活鱼', n: 2, tip: '眼珠清亮凸起、鳃鲜红、鳞片完整贴身，按下去能回弹。', note: '鱼眼浑浊、鳃发暗，再便宜也别要。' },
    { food: '小白菜', n: 2, tip: '叶子挺括、梗白嫩、无虫眼的优先；蔫叶说明放久了。', note: '带泥的反而新鲜，水洗过的第二天就蔫。' },
    { food: '香菇', n: 2, tip: '菌盖厚实、伞内卷边、背面菌褶白净；闻着有菌香不霉。', note: '伞完全打开的老香菇，香味淡、口感柴。' },
    { food: '莲藕', n: 2, tip: '表皮黄褐带泥、孔白无黑；九孔藕脆、七孔藕粉，看用途选。', note: '漂白藕白白净净却无味，自然藕略带锈色。' },
    { food: '柚子', n: 3, tip: '同样大小掂着沉的汁多；皮毛孔细、按下去有弹性。', note: '尖顶柚比圆顶更甜，记住这点少踩坑。' },
    { food: '草莓', n: 2, tip: '选通体红透、籽凹进果肉的；叶蒂鲜绿不枯。', note: '半红半白的别买，是催出来的，酸得多。' },
    { food: '菜籽油', n: 2, tip: '看配料表只有"油菜籽"；颜色金黄透亮、闻着有生油气。', note: '调和油标得花哨，认准压榨工艺更稳。' },
    { food: '玉米', n: 2, tip: '苞叶嫩绿包得紧、须子发黑发干才熟；掐粒能冒白浆最嫩。', note: '须子还发白，多半没熟透，煮出来寡淡。' },
    { food: '土豆', n: 2, tip: '表皮干燥、无芽眼发青；圆整的削起来省事。', note: '发青长芽的含龙葵素，再便宜也别碰。' },
    { food: '生姜', n: 2, tip: '选老姜，皮糙肉黄、断面纤维明显；嫩姜水分大不耐放。', note: '硫熏姜白白净净却无味，自然姜带土黄。' },
    { food: '菠菜', n: 2, tip: '叶色深绿、根红嫩、株型紧凑；黄叶烂根直接跳过。', note: '叶片过大过嫩多是速生，香味淡。' },
    { food: '豆腐', n: 2, tip: '闻着有豆香、按着有弹性、表面湿润不黏手。', note: '酸味或发黏的，再便宜也别拿。' }
  ],
  titlePhrases: [
    '出门买菜前，先记住{season}的{food}有{n}个挑法',
    '菜场{food}怎么挑？{n}个细节别忽略',
    '{season}的{food}，懂行的人都看这{n}点',
    '别再乱买{food}了，{n}个门道先弄清',
    '挑{food}别只图便宜，{n}个标准记心里',
    '老农户挑{food}的{n}招，今天全告诉你'
  ]
};

// ---------- B. 亲子体验 ----------
const KIDS = {
  items: [
    { act: '喂小羊', scene: '羊圈边', value: '孩子第一次伸手，手都在抖，喂完笑得合不拢嘴。', q: '你家娃怕不怕小动物？' },
    { act: '挖红薯', scene: '薯垄间', value: '一锄头下去拽出一大串，比任何玩具都让人兴奋。', q: '城里的孩子见过红薯长哪吗？' },
    { act: '采草莓', scene: '温室里', value: '红的自己摘、当场洗了吃，懂得"从土地到嘴巴"的距离。', q: '带娃摘过草莓没？' },
    { act: '做豆腐', scene: '手作坊', value: '泡豆、磨浆、点卤，一双小手全程参与，成就感爆棚。', q: '孩子喝过自己做的豆浆吗？' },
    { act: '插秧', scene: '水田中', value: '光脚踩泥、弯腰插苗，才知道一碗饭得来不易。', q: '要不要让孩子试试"粒粒皆辛苦"？' },
    { act: '认蔬菜', scene: '菜畦旁', value: '摸带刺的黄瓜藤、闻刚摘的薄荷，五感全开。', q: '娃能分清菠菜生菜吗？' },
    { act: '捡鸡蛋', scene: '鸡舍里', value: '草垛里摸出一个还温热的蛋，那种惊喜没法替代。', q: '孩子捡过刚下的蛋吗？' },
    { act: '植物拓印', scene: '树荫下', value: '把叶子的纹路敲进布里，带回家当独一无二的纪念。', q: '这种自然手工，娃肯定喜欢？' },
    { act: '捉泥鳅', scene: '浅水沟', value: '滑溜溜抓不住，笑声能传半里地。', q: '你小时候捉过泥鳅没？' },
    { act: '扎稻草人', scene: '田埂上', value: '旧衣旧帽一裹，田里立马有了"守门员"。', q: '给孩子扎过稻草人吗？' },
    { act: '磨豆浆', scene: '石磨旁', value: '推一圈磨出一点浆，懂得食物要花力气。', q: '石磨转起来，娃肯不肯接力？' },
    { act: '采薄荷', scene: '香草园', value: '摘一把泡水，整个夏天都清清凉凉。', q: '自家香草茶，想不想试试？' }
  ]
};

// ---------- C. 节气养生（按真实日期取当前节气） ----------
const SOLAR = {
  content: {
    '小寒': { tip: '小寒胜大寒，宜温补。一碗羊肉汤、几片生姜，把寒气驱出去。', food: '羊肉、生姜、萝卜' },
    '大寒': { tip: '大寒是冬的尾巴，进补别过头，多吃根菜储能量。', food: '山药、红薯、红枣' },
    '立春': { tip: '立春养肝正当时，少酸多甘，豆芽韭菜先安排上。', food: '豆芽、韭菜、菠菜' },
    '雨水': { tip: '雨水湿气重，健脾祛湿喝薏米，早睡早起迎春。', food: '薏米、山药、荠菜' },
    '惊蛰': { tip: '惊蛰春雷动，多吃梨润燥，少油腻护阳气。', food: '梨、芹菜、春笋' },
    '春分': { tip: '春分阴阳平，饮食宜均衡，野菜正鲜嫩。', food: '荠菜、香椿、莴笋' },
    '清明': { tip: '清明养肝清肺，艾草青团应景，时令最养人。', food: '艾草、螺蛳、马兰头' },
    '谷雨': { tip: '谷雨采新茶，喝谷雨茶清火，香椿趁嫩吃。', food: '新茶、香椿、蚕豆' },
    '立夏': { tip: '立夏养心，红苋菜、蚕豆上市，尝三鲜正当时。', food: '苋菜、蚕豆、樱桃' },
    '小满': { tip: '小满苦菜秀，吃点苦降火，苦瓜嫩豆正鲜。', food: '苦瓜、苦菜、豌豆' },
    '芒种': { tip: '芒种忙收种，饮食清淡补钾，青梅煮酒可小酌。', food: '青梅、黄瓜、薏米' },
    '夏至': { tip: '夏至昼最长，养心安神，一碗凉面最消暑。', food: '凉面、冬瓜、绿豆' },
    '小暑': { tip: '小暑温风至，清热祛湿，莲藕绿豆安排上。', food: '莲藕、绿豆、冬瓜' },
    '大暑': { tip: '大暑最热，补气生津，冬瓜老鸭汤是标配。', food: '冬瓜、鸭肉、莲子' },
    '立秋': { tip: '立秋贴秋膘要缓，先润燥，银耳百合先喝起来。', food: '银耳、百合、梨' },
    '处暑': { tip: '处暑暑气止，防秋燥多吃酸，葡萄石榴正甜。', food: '葡萄、石榴、山药' },
    '白露': { tip: '白露身不露，滋阴润肺，梨藕正当时。', food: '梨、莲藕、蜂蜜' },
    '秋分': { tip: '秋分平分秋色，养肺防凉，南瓜板栗香甜。', food: '南瓜、板栗、芝麻' },
    '寒露': { tip: '寒露脚不露，温补润燥，柿子山楂别空腹。', food: '柿子、山楂、红枣' },
    '霜降': { tip: '霜降进补，吃柿子赏秋，萝卜赛人参。', food: '柿子、萝卜、牛肉' },
    '立冬': { tip: '立冬养藏，温补开始，羊肉萝卜暖全身。', food: '羊肉、萝卜、核桃' },
    '小雪': { tip: '小雪封地，藏热量，腊味初成、白菜入窖。', food: '腊肉、白菜、红薯' },
    '大雪': { tip: '大雪兆丰年，温补御寒，山药排骨最实在。', food: '山药、排骨、桂圆' },
    '冬至': { tip: '冬至大如年，北方饺子南方汤圆，养阳正根。', food: '饺子、汤圆、羊肉' }
  },
  titlePhrases: [
    '{term}到了，厨房该备点啥',
    '{term}时节，这几种食材最养人',
    '刚过{term}，南昌人餐桌上少不了它',
    '{term}养生记住一句：{food}',
    '{term}前后，给孩子做顿应季的'
  ]
};

// ---------- D. 农场科普 ----------
const FARM = {
  items: [
    { topic: '清晨采收', detail: '气温一高蔬菜失水快、口感发柴。我们每天清晨五点半下地，趁凉把菜采完，上午进仓。', why: '从地里到餐桌压在一天内，新鲜靠抢时间。' },
    { topic: '有机堆肥', detail: '菜叶、秸秆、畜禽粪分层发酵，变成黑油油的有机肥回到地里。', why: '不用化学速效肥，土才越种越肥。' },
    { topic: '蜜蜂授粉', detail: '大棚里放蜂箱，熊蜂给番茄、草莓授粉，果子更周正、空籽少。', why: '自然授粉的果，形状和口感都更稳。' },
    { topic: '水稻轮作', detail: '水旱轮作打断病虫害循环，地力恢复快，少打药。', why: '让土地歇口气，比猛上肥更长久。' },
    { topic: '生猪养殖', detail: '自有猪场自繁自养，饲料自己配，从仔猪到出栏全程可控。', why: '供港活大猪的标准，是把关每一环。' },
    { topic: '滴灌节水', detail: '水管铺到根边，按需给水给肥，一滴不浪费。', why: '省水还匀称，夏天尤其明显。' },
    { topic: '病虫害防治', detail: '黄板、诱捕灯、天敌昆虫多管齐下，能物理就不用药。', why: '叶子干净，孩子摘了敢直接洗了吃。' },
    { topic: '活水养殖', detail: '鱼塘流水不断，溶氧高，鱼活动量大、肉质紧。', why: '死水塘的鱼土腥味重，活水才鲜。' },
    { topic: '种子留存', detail: '每年留一部分好种，本土老品种才留得住。', why: '味道记忆，靠一代代种子传下来。' },
    { topic: '土壤检测', detail: '定期测pH和养分，缺啥补啥，不盲目下肥。', why: '懂土才能种出稳当的菜。' }
  ]
};

// ---------- E. 品牌故事 ----------
const BRAND = {
  items: [
    { story: '1989年，曹国洪在南昌蒋巷起步，从一头猪、一块地做起。', point: '把农字写好。', q: '你记得老国鸿最早的招牌吗？' },
    { story: '国鸿是农业产业化国家重点龙头企业，链条从养殖延伸到餐桌。', point: '自有基地+自宰+自营，品质握在自己手里。', q: '你最认国鸿哪块业务？' },
    { story: '供港活大猪，是国鸿的一块硬招牌。', point: '香港市场的标准，倒逼出整套品控体系。', q: '知道国鸿的猪供过香港吗？' },
    { story: '国鸿生态园是江西首家五星级乡村旅游点。', point: '农业不只产东西，还能让人停下来、玩起来。', q: '来过国鸿生态园没？' },
    { story: '13个品类拿到有机认证，从猪到菜都有据可查。', point: '有机不是口号，是一张张证书和一次次检测。', q: '你买东西看有机标吗？' },
    { story: '从田间到社区门店，国鸿把生鲜开到了家门口。', point: '当日鲜配，让基地和厨房只隔一条街的距离。', q: '你家附近有国鸿门店吗？' },
    { story: '"有国鸿·食无忧"，是印在每袋米上的承诺。', point: '一句话背后，是全产业链的兜底。', q: '这句口号你熟吗？' }
  ]
};

// ---------- F. 时令食谱（按季节） ----------
const RECIPE = {
  spring: [
    { dish: '香椿炒蛋', tip: '香椿焯水去亚硝酸盐，再和土鸡蛋同炒，春味最浓。' },
    { dish: '荠菜春卷', tip: '野荠菜剁碎裹春卷，一口咬下是整个春天。' },
    { dish: '豆芽拌粉丝', tip: '绿豆芽清火，焯熟拌点醋，立春后开胃。' }
  ],
  summer: [
    { dish: '冬瓜老鸭汤', tip: '老鸭焯水加冬瓜慢炖，三伏天一碗下肚透心凉。' },
    { dish: '凉拌苦瓜', tip: '苦瓜薄切盐腌去苦，拌蒜末生抽，清热不上火。' },
    { dish: '绿豆莲子羹', tip: '绿豆配莲子慢煮，午后一碗，暑气全消。' },
    { dish: '凉拌莲藕', tip: '脆藕焯水过凉，淋香醋撒葱花，盛夏小菜担当。' },
    { dish: '西瓜皮炒肉', tip: '西瓜翠衣切丝清炒，不浪费还解暑，很多人不知道。' },
    { dish: '蒜蓉空心菜', tip: '空心菜旺火快炒，蒜香锁住翠绿，三道菜里最下饭。' },
    { dish: '番茄蛋花汤', tip: '番茄炒出沙再加水煮蛋花，酸鲜开胃，十分钟上桌。' },
    { dish: '凉拌黄瓜', tip: '黄瓜拍碎比切更入味，蒜泥香醋一拌，夏天餐桌必备。' },
    { dish: '丝瓜炒蛋', tip: '丝瓜清甜多汁，配土鸡蛋同炒，清淡但不寡淡。' },
    { dish: '毛豆烧鸡', tip: '鲜毛豆配土鸡慢烧，夏日宵夜标配，下酒又下饭。' },
    { dish: '紫苏炒田螺', tip: '紫苏去腥增香，田螺嗦一口鲜掉眉，南昌人夏夜最爱。' },
    { dish: '凉拌豆腐', tip: '嫩豆腐切块过凉水，配酱油香油葱花，清凉滑嫩。' },
    { dish: '青椒炒豆角', tip: '豆角炒到起虎皮才入味，青椒提鲜，家常却考验火候。' },
    { dish: '丝瓜蛋汤', tip: '丝瓜配鸡蛋煮汤，清甜解暑，夏天晚餐端上桌最妥。' },
    { dish: '蒜蓉秋葵', tip: '秋葵焯水过凉，蒜泥一拌，黏液锁住营养，口感独特。' },
    { dish: '冬瓜薏米汤', tip: '冬瓜配薏米同煮，祛湿消肿，三伏天喝它正合适。' },
    { dish: '番茄炒蛋', tip: '番茄出沙蛋花蓬松，酸甜下饭，孩子最爱这道家常菜。' },
    { dish: '凉拌西红柿', tip: '白糖一撒出汁，冰镇后更清甜，最简单却最解暑。' },
    { dish: '苦瓜煎蛋', tip: '苦瓜去苦后裹蛋液煎，外酥里嫩，清热又补蛋白。' },
    { dish: '丝瓜焖蛤蜊', tip: '丝瓜吸饱蛤蜊鲜汤，鲜上加鲜，十分钟搞定的海鲜菜。' }
  ],
  autumn: [
    { dish: '板栗烧鸡', tip: '板栗粉糯、土鸡紧实，秋补一碗顶半天。' },
    { dish: '银耳雪梨羹', tip: '银耳出胶加雪梨，润燥从喉咙暖到肺。' },
    { dish: '南瓜小米粥', tip: '老南瓜配小米慢熬，秋分后早餐最养人。' }
  ],
  winter: [
    { dish: '萝卜炖排骨', tip: '冬吃萝卜赛人参，配排骨慢炖汤白味甜。' },
    { dish: '山药羊肉汤', tip: '山药绵软、羊肉温补，数九天一碗浑身暖。' },
    { dish: '红薯粥', tip: '红心地瓜熬粥，甜糯暖胃，霜降后最宜。' }
  ],
  titlePhrases: [
    '{season}天，这道{dish}我家一周做两次',
    '{season}餐桌少不了{dish}，做法很简单',
    '南昌人{season}爱吃的{dish}，今天教你',
    '{dish}这样做，{season}吃着最舒服',
    '应季的{dish}，{season}别错过了',
    '{dish}这样做，比饭店还好吃',
    '{season}限定做法：{dish}，新手也能一次成功',
    '别再只会清炒了，{dish}这样做好吃十倍',
    '{dish}这样做，{season}全家抢着吃',
    '这道{dish}，{season}吃最正当季'
  ]
};

// ---------- G. 周末特别 ----------
const WEEKEND = {
  items: [
    { theme: '亲子套票', detail: '一大一小含喂动物+采草莓+手工，半天刚好。', cta: '这周末名额不多，早约早安心。' },
    { theme: '采摘节', detail: '当季果蔬任你采，称重带走，新鲜看得见。', cta: '周末来蒋巷，篮子等你装满。' },
    { theme: '农耕课堂', detail: '专业导师带娃下地，从种子到餐桌讲透。', cta: '想报名的，评论区扣1。' },
    { theme: '田园烧烤', detail: '自带食材或园区配，草地一铺就是半天。', cta: '约上三五家，周末不无聊。' },
    { theme: '认养一平米', detail: '认养小块菜地，周末来打理，收获归你。', cta: '给孩子一块属于自己的地。' },
    { theme: '生态园下午茶', detail: '树荫下现磨豆浆配自种水果，慢下来才好。', cta: '这周末，把节奏调慢。' }
  ],
  titlePhrases: [
    '这周末，带孩子来国鸿做这件事',
    '周末别宅了，生态园{theme}已就位',
    '省心带娃：周末{theme}攻略',
    '周末去哪？{theme}安排上',
    '{theme}，这个周末刚刚好'
  ]
};

// ---------- I. 价格监测（高时效——历史数据证明价格/行情类标题展现量最高） ----------
const PRICE = {
  items: [
    { item: '猪肉', anchor: '上周南昌市场白条肉均价', note: '猪价波动直接影响餐桌成本，供港标准让国鸿的定价一直比较稳。' },
    { item: '西瓜', anchor: '本地西瓜地头收购价', note: '今年高温来得早，瓜熟得快但运输损耗也大。会挑的都知道什么时候买最划算。' },
    { item: '鸡蛋', anchor: '散养土鸡蛋和饲料蛋的价差', note: '真正的散养蛋产量低、成本高，价格差一倍以上是正常的。关键看蛋黄。' },
    { item: '淡水鱼', anchor: '草鱼/鲢鱼塘边批发价', note: '活水养殖的成本摆在那，死水塘的鱼便宜但口感两码事。' },
    { item: '蔬菜', anchor: '当季叶菜零售均价', note: '入伏后叶菜损耗率飙升，所以价格上浮是季节性规律。基地直送能省掉中间环节。' },
    { item: '草莓/反季水果', anchor: '大棚采摘入园价格', note: '反季水果贵在能耗，但现摘现吃的体验超市给不了。' },
    { item: '小龙虾', anchor: '规格虾(4-6钱)出塘价', note: '龙虾店倒闭潮背后是供应过剩，但品质虾从来不愁卖。' },
    { item: '玉米/豆粕', anchor: '饲料原料周均价', note: '养猪的人最盯着这个——原料涨了，肉价迟早跟着动。' }
  ],
  titlePhrases: [
    '{item}价格又动了，这回是涨是跌？',
    '今天{item}多少钱？老农户报了个实价',
    '{anchor}出来了，跟你猜的一样吗？',
    '为什么{item}这个价？内行人说清楚了',
    '{item}涨价背后，有件事没人告诉你'
  ]
};

// ---------- J. 行业突发/热点快评 ----------
const BREAKING = {
  items: [
    { topic: '食品安全事件', angle: '每次曝光都让更多人开始关心源头。国鸿的全链追溯系统就是为这种时刻准备的。' },
    { topic: '农业补贴新政', angle: '政策红利最终要落到土地里。对家庭农场和小户来说，选对方向比等补贴更实在。' },
    { topic: '极端天气影响农产', angle: '旱涝保收不是口号。水利设施+品种选育，两条腿走路才稳。' },
    { topic: '生鲜电商洗牌', angle: '烧钱换市场的时代过去了。最后活下来的，是有供应链根基的。' },
    { topic: '预制菜争议', angle: '问题不在预制菜本身，在于你知不知道自己吃的是什么。透明才是解药。' },
    { topic: '乡村旅游爆发', angle: '人来了只是第一步。能留住人、让人想再来，才是一个农场的真功夫。' }
  ],
  titlePhrases: [
    '{topic}刷屏了，农业人怎么看',
    '关于{topic}，你可能忽略了这点',
    '{topic}跟我们餐桌有什么关系',
    '{topic}背后的真相，没媒体告诉你'
  ]
};
const IP = {
  items: [
    { role: '农夫爸爸', scene: '天没亮就在棚里忙活', line: '"菜等人，不能人等菜。"', q: '你家也有个早起的爸吗？' },
    { role: '园艺师妈妈', scene: '蹲在花境边修修剪剪', line: '"一株草也有它的位置。"', q: '妈妈爱养花吗？' },
    { role: '6岁小满', scene: '追着兔子满院跑', line: '"它叫团团，是我弟弟！"', q: '娃有没有这么可爱的瞬间？' },
    { role: '兔子团团', scene: '啃着菜叶晒太阳', line: '（嚼嚼嚼）', q: '孩子想要只宠物兔不？' },
    { role: '农夫爸爸', scene: '教小满辨认杂草', line: '"这个是草，那个才是菜。"', q: '娃分得清草和菜吗？' },
    { role: '园艺师妈妈', scene: '带小满做植物标本', line: '"把夏天夹进书里。"', q: '这种自然课娃喜欢吗？' }
  ]
};

function buildPrice(ctx) {
  const it = pick(PRICE.items, ctx.idx);
  const phr = pick(PRICE.titlePhrases, ctx.slot * 3);
  const title = phr.replace('{item}', it.item).replace('{anchor}', it.anchor);
  return {
    series: '价格监测',
    title,
    paragraphs: [
      pickSeriesOpener('price', ctx),
      it.anchor + '——今天这个数值得聊聊。',
      it.note,
      pickCloser('price', ctx).replace('{q}', '你觉得现在' + it.item + '贵不贵？')
    ]
  };
}

function buildBreaking(ctx) {
  const it = pick(BREAKING.items, ctx.idx);
  const phr = pick(BREAKING.titlePhrases, ctx.slot);
  const title = phr.replace('{topic}', it.topic);
  return {
    series: '热点快评',
    title,
    paragraphs: [
      pickSeriesOpener('breaking', ctx),
      it.topic + '最近热度很高，说说国鸿的看法。',
      it.angle,
      pickCloser('breaking', ctx)
    ]
  };
}

// ---------- 系列顺序（10个系列，周末偏向亲子/周末/价格） ----------
const WEEKDAY_ORDER = ['price', 'buy', 'farm', 'solar', 'brand', 'kids', 'recipe', 'breaking', 'ip', 'weekend'];
const WEEKEND_ORDER = ['kids', 'weekend', 'price', 'ip', 'breaking', 'solar', 'recipe', 'buy', 'farm', 'brand'];

// ---------- 微头条配图池：每系列3张实景照片（确定性轮换） ----------
const IMG_DIR = path.join(__dirname, 'weitoutiao_images');
const SERIES_IMAGES = {
  buy:     ['buy_1.jpg',  'buy_2.jpg',  'buy_3.jpg'],
  kids:    ['kids_1.jpg', 'kids_2.jpg', 'kids_3.jpg'],
  solar:   ['solar_1.jpg','solar_2.jpg','solar_3.jpg'],
  farm:    ['farm_1.jpg', 'farm_2.jpg', 'farm_3.jpg'],
  brand:   ['brand_1.jpg','brand_2.jpg','brand_3.jpg'],
  recipe:  ['recipe_1.jpg','recipe_2.jpg','recipe_3.jpg'],
  weekend: ['weekend_1.jpg','weekend_2.jpg','weekend_3.jpg'],
  ip:      ['ip_1.jpg',   'ip_2.jpg',   'ip_3.jpg'],
  price:   ['price_1.jpg', 'price_2.jpg', 'price_3.jpg'],
  breaking:['breaking_1.jpg','breaking_2.jpg','breaking_3.jpg'],
  hotspot: ['hotspot_1.jpg','hotspot_2.jpg','hotspot_3.jpg']
};
function pickImage(seriesKey, slot) {
  const arr = SERIES_IMAGES[seriesKey];
  if (!arr) return null;
  const fname = arr[Math.abs(slot) % arr.length];
  const fp = path.join(IMG_DIR, fname);
  try { if (fs.existsSync(fp)) return fp; } catch (e) {}
  return null;
}

// ---------- 系列生成器 ----------
function buildBuy(ctx) {
  const it = pick(BUY.items, ctx.idx);
  const phr = pick(BUY.titlePhrases, ctx.slot * 3);
  const title = phr.replace('{season}', seasonWord(ctx.season)).replace('{food}', it.food).replace('{n}', it.n);
  return {
    series: '选购辨伪',
    title,
    paragraphs: [
      pickSeriesOpener('buy', ctx),
      it.tip,
      it.note,
      pickCloser('buy', ctx).replace('{q}', '你挑' + it.food + '有啥独家秘诀？')
    ]
  };
}
function buildKids(ctx) {
  const it = pick(KIDS.items, ctx.idx);
  const titles = ['周末别只逛商场，带孩子来' + it.scene + it.act, '带娃' + it.act + '，比上补习班管用', '在' + it.scene + '，孩子学会了' + it.act, '别错过！带孩子来' + it.act];
  return {
    series: '亲子体验',
    title: pick(titles, ctx.slot * 2),
    paragraphs: [
      pickSeriesOpener('kids', ctx),
      it.value,
      '我们国鸿生态园把' + it.act + '做成固定体验，家长只管陪玩。',
      pickCloser('kids', ctx).replace('{q}', it.q)
    ]
  };
}
function buildSolar(ctx) {
  const term = getSolarTerm(ctx.dateStr);
  const c = SOLAR.content[term] || SOLAR.content['夏至'];
  const phr = pick(SOLAR.titlePhrases, ctx.slot);
  const title = phr.replace('{term}', term).replace('{food}', c.food);

  // 同一天内 solar 可能多次出现，用 hour 切换角度，避免 06/14/22 点正文重复
  const angle = ctx.hour % 3;
  const leadTips = [
    c.tip,
    term + '过后，' + c.food + '最是当季，别贪凉反伤了脾胃。',
    '南昌的' + term + '湿热交加，' + c.food + '成了餐桌上常客。'
  ];
  const leadSentences = [
    '国鸿当日鲜配的' + c.food + '，应着节气上桌最舒服。',
    '基地现采的' + c.food + '，送到厨房还带着泥土气。',
    '当日鲜配的' + c.food + '，家里老小都爱吃这一口。'
  ];
  const ctas = [
    term + '这天，你家吃了什么？',
    '这些时令菜，你家常备吗？',
    '小暑大暑之间，你最离不开哪一味？'
  ];

  return {
    series: '节气养生',
    title,
    paragraphs: [
      pickSeriesOpener('solar', ctx),
      leadTips[angle],
      leadSentences[angle],
      pickCloser('solar', ctx).replace('{q}', ctas[angle])
    ]
  };
}
function buildFarm(ctx) {
  const it = pick(FARM.items, ctx.idx);
  const titles = ['为什么我们的' + it.topic + '，同行学不来', '聊聊' + it.topic + '：农业的细节', it.topic + '这件事，我们坚持了多年', '你不知道的' + it.topic];
  return {
    series: '农场科普',
    title: pick(titles, ctx.slot * 2),
    paragraphs: [
      pickSeriesOpener('farm', ctx),
      it.detail,
      it.why,
      pickCloser('farm', ctx)
    ]
  };
}
function buildBrand(ctx) {
  const it = pick(BRAND.items, ctx.idx);
  const titles = ['37年只做一件事：' + it.point, it.story, '国鸿故事｜' + it.point, '你可能不知道：' + it.story];
  return {
    series: '品牌故事',
    title: pick(titles, ctx.slot * 2),
    paragraphs: [
      pickSeriesOpener('brand', ctx),
      it.story,
      it.point,
      pickCloser('brand', ctx).replace('{q}', it.q)
    ]
  };
}
function buildRecipe(ctx) {
  const arr = RECIPE[ctx.season] || RECIPE.summer;
  const it = pick(arr, ctx.idx);
  const phr = pick(RECIPE.titlePhrases, ctx.slot * 2);
  const title = phr.replace('{season}', seasonWord(ctx.season)).replace('{dish}', it.dish);
  return {
    series: '时令食谱',
    title,
    paragraphs: [
      pickSeriesOpener('recipe', ctx),
      it.tip,
      '食材就来自国鸿基地，当日采当日做，鲜味不打折。',
      pickCloser('recipe', ctx).replace('{q}', it.dish + '，你家怎么做法？')
    ]
  };
}
function buildWeekend(ctx) {
  const it = pick(WEEKEND.items, ctx.idx);
  const phr = pick(WEEKEND.titlePhrases, ctx.slot * 2);
  const title = phr.replace('{theme}', it.theme);
  return {
    series: '周末特别',
    title,
    paragraphs: [
      pickSeriesOpener('weekend', ctx),
      it.detail,
      it.cta,
      pickCloser('weekend', ctx)
    ]
  };
}
function buildIp(ctx) {
  const it = pick(IP.items, ctx.idx);
  const titles = [it.role + '的日常：' + it.scene, it.scene + '，' + it.role + '这样说', '国鸿一家｜' + it.role + '和' + it.scene, it.line + '——' + it.role];
  return {
    series: 'IP角色',
    title: pick(titles, ctx.slot * 2),
    paragraphs: [
      pickSeriesOpener('ip', ctx),
      it.role + it.scene + '。' + it.line,
      '在国鸿生态园，土地给一家人的东西，比课本更真。',
      pickCloser('ip', ctx).replace('{q}', it.q)
    ]
  };
}

// ---------- 微头条扩展段落库（扩写到 150-300 字，由 slot 确定性驱动，不引入随机） ----------
// 每段 40-85 字，每次取 2 段插入「主体」与「收尾」之间；不同 slot 选不同段 → 长期不重复
const SERIES_EXTRA = {
  buy: [
    '挑好后别急着下锅，先摊开晾半小时散掉运输热气，口感更稳、保鲜也更久；带泥的菜别水洗，原样进冷藏能多撑两天。',
    '同样的钱，菜市场早市比晚市新鲜得多，赶在露水干前买最划算。国鸿基地直发，早上采的菜中午就能到店，鲜度不打折。',
    '买多了一时吃不完，分装冷冻比塞冰箱冷藏能多撑好几天，绿叶菜焯一下再冻，颜色口感都能留住，随吃随取。',
    '认准有检测报告的摊位，国鸿每批菜都带溯源码，扫一扫就知道产地、批次和检测时间，来源清清楚楚才敢往锅里放。'
  ],
  kids: [
    '园区有遮阳棚也有饮水点，夏天也不怕晒，老人陪着照样轻松；玩完还能带走自己摘的菜，孩子回家抢着吃。',
    '玩完能带走自己摘的草莓或挖的红薯，孩子回家抢着吃，省了半天哄饭；一次体验二三十块，比游乐园划算还长见识。',
    '我们有专人带队，家长不用备课，跟着走就行；半天下来娃玩得尽兴，大人也松了口气，带娃偶尔也能轻松点。',
    '城市长大的孩子离土地越来越远，国鸿想给他们一块能踩泥、能追兔的自留地，把好奇心种回去，这比任何绘本都直观。'
  ],
  solar: [
    '节气菜讲究个鲜，当天采当天吃，营养和口味都在顶峰；老人常说不时不食，顺着节气吃身体少闹毛病。',
    '老人常说不时不食，不是矫情是经验；反季菜靠催，口感养分都打折，国鸿按节气排种植，什么季节上什么菜。',
    '国鸿基地按节气排种植，什么季节上什么菜，从不反季硬凑；一碗时令汤下肚，比什么补药都踏实，胃里也舒服。',
    '时令菜最养人，国鸿当日鲜配的食材应着节气上桌，从地里到厨房压在一天内，新鲜靠抢时间，味道自己会说话。'
  ],
  farm: [
    '这些法子看着慢，但产出的东西经得起化验；我们敢让孩子直接摘了洗了吃，底气就在这套标准里。',
    '城里人以为种地就是撒种等收，其实工序比工厂还细；从育苗到采收，每一步都有记录，出错能一追到底。',
    '我们敢让孩子直接摘了洗了吃，底气就在这套标准里；少打药、多物理防虫，叶子干净，家长才敢让孩子动手。',
    '农业没有捷径，把每一步做对，味道自己会说话；国鸿用数据管地，定期测土测水，懂土才能种出稳当的菜。'
  ],
  brand: [
    '三十多年下来，周边老表都认这块牌子；从一头猪到一张餐桌，国鸿把链条攥在自己手里，品质不假手于人。',
    '从一头猪到一张餐桌，国鸿把链条攥在自己手里；证书、检测、追溯一样都不少，消费者扫码就能看见全过程。',
    '我们不搞虚的，证书、检测、追溯一样都不少；下次逛超市看到国鸿，可以放心往购物车里放，来源清清楚楚。',
    '国鸿不只卖农产品，更在守护一种信任——你给孩子吃的、给老人买的，来源清楚过程干净，这份踏实比广告值钱。'
  ],
  recipe: [
    '做法不难，关键是原料要新鲜、火候别过头就成功；剩下的大料别扔，留着第二天煮汤底正好，一点不浪费。',
    '做法不难，关键是原料要新鲜、火候别过头；娃也爱吃，全家都合适，夏天厨房省心。',
    '夏天没胃口，这道菜开胃又不上火，娃也爱吃；剩下的大料别扔，留着第二天煮汤底正好，一点不浪费。',
    '食材新鲜本身就是养生，国鸿应季蔬果直供厨房，当天采当天做，营养锁在最满的时候，一道时令菜胜过点补剂。'
  ],
  weekend: [
    '园区停车免费，自带帐篷也能搭，玩上一整天不赶；建议上午来，凉快人少，动物也精神，体验更好。',
    '上午来动物最精神，报名不用排队，微信提前约，到了直接进场，省去现场排队的麻烦。',
    '报名不用排队，微信提前约，到了直接进场；玩累了有树荫休息区，买瓶自制豆浆坐着歇会儿，慢下来才好。',
    '不想动脑规划？园区有现成套票：喂动物加手工加草地午餐，老人孩子都照顾到，半小时车程说走就走。'
  ],
  ip: [
    '一家人的日常，就是国鸿生态园最真实的样子；小满现在比大人还懂菜地，这是土地教给她的，课本给不了。',
    '这些画面拍不腻，孩子们的笑声比什么广告都管用；在国鸿，土地教会一家人的，比课本多，也比说教真。',
    '小满现在比大人还懂菜地，这是土地教给她的；团团最近又胖了，估计是游客喂太多，得管管了，不然兔子要超标。',
    '团团最近又胖了，估计是游客喂太多，得管管了；一家人在园子里插秧、喂兔、摘菜，这些日常就是最好的自然课。'
  ],
  price: [
    '价格起起落落正常，关键是来源稳不稳、品质实不实；国鸿定价跟着成本走，不跟风乱涨，老顾客心里有数。',
    '别光看标价，算上损耗和口感，好货反而更省；想买得值，认准直供渠道，中间少一层就省一笔，还更新鲜。',
    '国鸿定价跟着成本走，不跟风乱涨，老顾客心里有数；直供砍掉中间转手，价格透明，扫码还能看产地。',
    '想买得值，认准直供渠道，中间少一层就省一笔；同样的钱，早市比晚市新鲜，赶在露水干前买最划算。'
  ],
  breaking: [
    '热度会过去，但把地种好这件事，国鸿一天没停过；喧嚣里最该守住的，是老百姓碗里的安心，这点不含糊。',
    '风一来大家都在说，落到实处才是真本事；农业不是快生意，慢工出细活，把标准钉死，规模和质量才能兼得。',
    '喧嚣里最该守住的，是老百姓碗里的安心；我们敢让孩子直接摘了洗了吃，底气就在这套可追溯的标准里。',
    '农业不是快生意，慢工出细活，我们认这个理；从田间到餐桌每一步有记录，出了问题一追到底，不玩虚的。'
  ]
};

// 由 slot 确定性选取 count 段扩展（不重复：用质数步长错开）
function extraParas(seriesKey, ctx, count = 2) {
  const arr = SERIES_EXTRA[seriesKey];
  if (!arr || !arr.length) return [];
  const out = [];
  const base = (ctx.slot % arr.length + arr.length) % arr.length;
  for (let k = 0; k < count; k++) {
    const i = ((base + k * 7) % arr.length + arr.length) % arr.length;
    out.push(arr[i]);
  }
  return out;
}

// 把扩展段落插到「收尾段之前」（最后一段视为 closer/cta，保留不动）
function withExtra(seriesKey, ctx, paras) {
  if (!paras || paras.length < 2) return paras.concat(extraParas(seriesKey, ctx, 1));
  const head = paras.slice(0, paras.length - 1);
  const tail = paras[paras.length - 1];
  return [...head, ...extraParas(seriesKey, ctx, 2), tail];
}

const BUILDERS = { buy: buildBuy, kids: buildKids, solar: buildSolar, farm: buildFarm, brand: buildBrand, recipe: buildRecipe, weekend: buildWeekend, ip: buildIp, price: buildPrice, breaking: buildBreaking };

// ---------- 标题点击钩子（提升 CTR；确定性、不改选题/排期，仅加 opener 框式） ----------
// 后台诊断：7/20 展现6311 但阅读0、CTR≈0%，标题需更具冲突/利益/数字感才能打破推荐死亡螺旋
const TITLE_HOOKS = {
  buy: ['买菜别踩坑：', '3个避坑点：', '摊主怕你懂：'],
  kids: ['带娃必看：', '亲子干货：', '暑假去哪：'],
  solar: ['明日节气：', '三伏这样养：', '老祖宗的方：'],
  farm: ['田间真相：', '农业冷知识：', '37年经验：'],
  brand: ['国鸿底气：', '说点大实话：', '一张底牌：'],
  recipe: ['今天做它：', '0失败做法：', '夏天必吃：'],
  weekend: ['周末去哪：', '近郊溜娃：', '南昌周边：'],
  ip: ['小满日记：', '农夫爸爸：', '园园家事：'],
  price: ['刚刚：', '最新数据：', '一图看懂：'],
  breaking: ['别被带节奏：', '说点实话：', '真相是：']
};
function hookTitle(seriesKey, ctx, title) {
  const arr = TITLE_HOOKS[seriesKey];
  if (!arr || !title) return title;
  const opener = arr[((ctx.slot + seriesKey.length) % arr.length + arr.length) % arr.length];
  if (title.startsWith(opener.slice(0, 2))) return title; // 避免与已有 opener 重复
  return opener + title;
}

// ---------- 热点库：每日全网热点（供热点档融合） ----------
const HOTSPOT_DIR = path.join(__dirname, 'hotspots');
const HOTSPOT_HOURS = [9, 12, 15, 18]; // 对齐放量排期[8,9,12,15,18,20]：4个热点档(9晨/12午/15下午/18晚)全落在发布时段内，8点/20点为垂直锚点；确保热点库真正被用上、不浪费窗口

export function getHotspots(dateStr) {
  try {
    const fp = path.join(HOTSPOT_DIR, dateStr + '.json');
    if (!fs.existsSync(fp)) return [];
    const j = JSON.parse(fs.readFileSync(fp, 'utf8'));
    return Array.isArray(j.hotspots) ? j.hotspots : [];
  } catch (e) { return []; }
}

// 从热点原始 lines 中提炼口语化短句（≤65字），去新闻通稿腔
function shortenLine(raw, fallback) {
  if (!raw) return fallback || '';
  // 先尝试按句号/分号/问号切第一句
  const s = raw.replace(/\s+/g, '');
  for (const sep of ['。', '；', '？', '，']) {
    const idx = s.indexOf(sep);
    if (idx > 20 && idx <= 70) return s.slice(0, idx + 1);
  }
  // 超过 65 字则硬截断到句号附近
  if (s.length > 65) {
    let cut = 64;
    while (cut > 40 && !/[。？！，]/.test(s[cut])) cut--;
    return s.slice(0, cut + 1);
  }
  return s;
}

function buildHotspot(ctx, hotspots) {
  if (!hotspots || hotspots.length === 0) return null;
  // 按热点档序号(hotspotIdx 0/1/2/3)确定性轮换取不同热点，与具体整点解耦，保证每个热点档取到不同热点
  const hi = (typeof ctx.hotspotIdx === 'number' && ctx.hotspotIdx >= 0) ? ctx.hotspotIdx : 0;
  const h = hotspots[((ctx.slot + hi) % hotspots.length + hotspots.length) % hotspots.length];
  const kw = (h.keyword || '').split(' ')[0];
  const titleTpls = [
    '别被忽悠：' + h.hook,
    h.hook + '，国鸿给你说门道',
    '热搜上的' + kw + '，我们这样看',
    h.hook + '？真相其实很简单'
  ];
  const title = titleTpls[((ctx.slot % titleTpls.length) + titleTpls.length) % titleTpls.length];
  const lines = h.lines || {};
  // 热点库 lines 当素材参考，输出必须口语化+短句化（≤65字/段），不直接搬运新闻通稿
  const leadRaw = lines.lead || '';
  const guohongRaw = lines.guohong || '';
  const ctaRaw = lines.cta || '';
  return {
    series: '热点·' + (h.category || '资讯'),
    title,
    paragraphs: [
      shortenLine(leadRaw, pickSeriesOpener('hotspot', ctx)),
      shortenLine(guohongRaw, '国鸿自有农场坚持批批自检、全程可溯源，安全不是嘴上说。'),
      shortenLine(ctaRaw, pickCloser('hotspot', ctx)) || pickCloser('hotspot', ctx)
    ]
  };
}

// ---------- 标题去重辅助（与发布端 isRecentTitleDuplicate 同口径，供养号档碰撞兜底） ----------
// 【2026-08-19 修复 · P0 去重绕过】原正则未剥离全角冒号/分号/竖线/引号/括号，
//   于是「三伏这样养：刚过立秋…」与已发的「三伏这样养，刚过立秋…」被判为两个不同标题；
//   而下游 fixPunctuation 必然把冒号换成逗号，最终推给平台的正是历史原句 → 平台侧重复/API_REJECT。
//   本口径必须与 publish_weitoutiao.mjs#normTitle、quality_review_today.mjs#norm 三处严格一致，
//   任何一处漏改都会重新打开这个绕过通道。
const TITLE_PUNCT_RE = /[\s，。、！？!?.,~·\-—：:；;｜|「」“”‘’"'（）()【】\[\]…]/g;
function normTitle(t) { return (t || '').replace(TITLE_PUNCT_RE, '').toLowerCase(); }
// 【2026-08-19 新增 · 钩子前缀绕过】hookTitle 会在同一句核心标题前挂不同钩子
//   （「说点大实话，」「国鸿底气，」「田间真相，」…），整条比对时两者既不 EXACT 也不 SUBSTR，
//   于是 08:00「说点大实话，37年只做一件事，把农字写好」与 10:00「国鸿底气，37年只做一件事，把农字写好」
//   可以同日双发、正文一字不差 —— 正是平台判定机器批量发布的特征。
//   故剥掉首个短钩子小句后，再做一次核心句等值比对。只判等值不判子串，避免误杀。
function titleCore(t) {
  const s = (t || '').trim();
  const i = s.search(/[，,：:]/);
  if (i > 0 && i <= 8 && s.length - i > 8) return s.slice(i + 1);
  return s;
}
function titleCollides(title, avoid) {
  if (!avoid || !avoid.length) return false;
  const t = normTitle(title);
  if (!t) return false;
  const tc = normTitle(titleCore(title));
  for (const r of avoid) {
    const n = normTitle(r);
    if (!n) continue;
    if (t === n) return true;
    const longer = t.length >= n.length ? t : n;
    const shorter = t.length >= n.length ? n : t;
    if (shorter.length >= 6 && longer.includes(shorter)) return true;
    const nc = normTitle(titleCore(r));
    if (tc && nc && tc.length >= 8 && tc === nc) return true; // 换钩子同一句 → 判重
  }
  return false;
}

// ---------- 主入口 ----------
// avoidTitles: 可选，传入近 N 天已发标题数组。若确定性首选选题命中重复，则在同一 slot 内
//   轮转系列 / 推进素材 idx 寻找替补，避免养号档因历史台账碰撞被整条 DEDUP_SKIP（保住 3条/天 发布量）。
//   不传（默认）时行为与旧版完全一致（确定性、幂等）。
export function generate(dateStr, hour, avoidTitles) {
  const d = new Date(dateStr + 'T00:00:00');
  const dayIndex = Math.floor((d - BASE) / 86400000);
  const hIdx = ((hour - 6) % 24 + 24) % 24; // 0..23（保留6-23原有映射，0-5扩展为18-23，支持全天24条）
  const slot = dayIndex * 18 + hIdx;
  const weekday = d.getDay();
  const isWeekend = weekday === 0 || weekday === 6;
  const season = seasonOf(d.getMonth() + 1);
  const order = isWeekend ? WEEKEND_ORDER : WEEKDAY_ORDER;
  const hotspots = HOTSPOT_HOURS.includes(hour) ? getHotspots(dateStr) : [];

  const tryHotspot = () => {
    const hc = buildHotspot({ dateStr, hour, weekday, weekdayName: WD[weekday], season, slot, isWeekend }, hotspots);
    if (!hc) return null;
    return { ...hc, slot, weekday: WD[weekday], season, isWeekend, seriesKey: 'hotspot', image: pickImage('hotspot', slot) };
  };
  const buildSeries = (seriesKey, idx2) => {
    const ctx = { dateStr, hour, weekday, weekdayName: WD[weekday], season, slot, idx: idx2, isWeekend };
    const content = BUILDERS[seriesKey](ctx);
    const enriched = withExtra(seriesKey, ctx, content.paragraphs);
    const img = pickImage(seriesKey, slot);
    const hooked = { ...content, title: hookTitle(seriesKey, ctx, content.title) };
    return { ...hooked, slot, weekday: WD[weekday], season, isWeekend, seriesKey, image: img, paragraphs: enriched };
  };

  // 候选顺序：热点档优先（如适用）；随后按 slot 轮转系列并在系列内推进 idx，扩大不重复选题面
  const cands = [];
  if (HOTSPOT_HOURS.includes(hour)) cands.push({ type: 'hotspot' });
  for (let off = 0; off < 400; off++) {
    const seriesKey = order[((slot + off) % 10 + 10) % 10];
    const idx2 = Math.floor((slot + off) / 8);
    cands.push({ type: 'series', seriesKey, idx2 });
  }

  for (const c of cands) {
    const r = c.type === 'hotspot' ? tryHotspot() : buildSeries(c.seriesKey, c.idx2);
    if (!r) continue;
    const score = estimateOriginality(r.title, r.paragraphs || []);
    // 【2026-08-14 整改】标题强制标点净化（fixPunctuation）：无论分数，
    //   都保证视觉标题里不出现全角冒号/破折号/弯引号这些 AI 味标点。
    r.title = fixPunctuation(r.title);
    // 段落也走 cleanText：兜底去味 + 净化「同样一块肉」式不被移除但有 AI 味的剩余残留
    const ensured = ensureOriginal(r);
    // 【2026-08-19 修复 · P0 去重绕过】碰撞判定必须落在「最终会推给平台的那个标题」上。
    //   原实现先判 r.title（净化前）→ 通过后才 fixPunctuation/ensureOriginal，
    //   净化把冒号变逗号后可能正好等于历史标题，闸门等于被自己下游改写绕过。
    //   现改为：先算出终态标题，再判碰撞；仍碰撞就换下一个候选（而非放行）。
    if (titleCollides(ensured.title, avoidTitles)) continue;
    ensured.deai_score = parseFloat(score.toFixed(3));
    ensured.deai_passed = score >= 0.7;
    return ensured;
  }
  // 退化兜底：全部候选仍碰撞 → 返回 null（绝不发重复标题）。
  // 发布端据此跳过该档（DEDUP_SKIP），优于用重复标题硬推导致平台 API_REJECT 伤号。
  // 配合 publish_weitoutiao.mjs 的「全量历史 avoid」+ 预发布唯一性硬闸门，从源头杜绝重复流出。
  return null;
}

// 本地调试：node weitoutiao_content.mjs 2026-07-17 10
if (fileURLToPath(import.meta.url) === process.argv[1]) {
  const ds = process.argv[2] || '2026-07-17';
  const h = parseInt(process.argv[3] || '10', 10);
  const r = generate(ds, h);
  if (!r) { console.log(`[${ds} ${h}:00] 避让耗尽：全量历史下无唯一候选（发布端将 DEDUP_SKIP 跳过该档）`); process.exit(0); }
  console.log(`[${r.series}] ${r.title}`);
  r.paragraphs.forEach(p => console.log(' - ' + p));
}
