#!/usr/bin/env node
/**
 * 国鸿集团文章（图文）内容生成器
 * 输入：日期 YYYY-MM-DD、时段索引 0-11（对应 0:30/2:30/.../22:30，每天12篇）
 * 输出：{ title, bodyHtml, tagline, theme, slotTime }
 * 规则：结合当天热点库 + 集团业务角度，确定性生成，保证同日期同时段内容唯一。
 */
import fs from 'fs';
import path from 'path';
import { cleanText, estimateOriginality, selfCheckReport } from './deai.mjs';

const SLOTS = ['00:30','02:30','04:30','06:30','08:30','10:30','12:30','14:30','16:30','18:30','20:30','22:30'];
const ANGLES = [
  { name:'品牌早安', theme:'green', focus:'国鸿作为国家级农业龙头，深耕养殖、加工、旅游全产业链' },
  { name:'食安溯源', theme:'green', focus:'自有基地直供、种养到餐桌全程可追溯、夏季锁鲜' },
  { name:'亲子研学', theme:'blue', focus:'国鸿生态园日托式自然营、农耕体验、小动物互动' },
  { name:'节气食谱', theme:'gold', focus:'国鸿应季蔬果入菜，三伏清补、时令养生' },
  { name:'生态养殖', theme:'green', focus:'自有农场生态养殖、供港活大猪、动物福利' },
  { name:'周末近郊', theme:'green', focus:'蒋巷水乡、采摘体验、农家味、周末微度假' },
  { name:'选购指南', theme:'red',  focus:'真实农场直供、冷链直达、配料透明、夏季安心' },
  { name:'产业链',   theme:'red',  focus:'从生猪繁育到精深加工、自营出口、生鲜电商全链自控' },
  { name:'生态守护', theme:'blue', focus:'绿色农业、生态循环、可持续发展、田园守护' }
];

// ---------- 食品词安全检查 ----------
// 场景模板如"南昌人餐桌上的{kw}"要求 kw 必须是食物/农业词汇，否则语义崩塌
// 用白名单+强特征词双保险：只有明确含食品/农业含义的词才放行
const SAFE_FOOD_WORDS = [
  '食材','农产品','土猪肉','有机菜','新鲜蔬菜','当季水果',
  '农家饭','放心肉','生态养殖','供港猪','自产自销','农场直供',
  '餐桌安全','买菜攻略','应季美食','三伏食谱','消暑食材',
  '绿色食品','可追溯','冷链配送'
];
function isFoodish(w) {
  if (!w || w.length < 2 || w.length > 6) return false;
  const safeWhite = new Set(['食材','蔬菜','猪肉','鸡蛋','水果','农产品','土猪','有机','生态','养殖','供港','农场','餐桌','饮食','安全','买菜','农家','应季','食谱','消暑','亲子','研学','自然','农耕','采摘','溯源','生鲜','品牌','龙头','基地','产业','加工','出口','连锁']);
  if (safeWhite.has(w)) return true;
  const strongFood = ['食材','蔬菜','肉类','蛋类','瓜果','米饭','粮食','农产','养殖','食品','餐饮','健康','亲子','研学','冷链','采摘','溯源','保供'];
  if (strongFood.some(sf => w.includes(sf) || sf.includes(w))) return true;
  // 食品/农业字根（长度已限 2-6，误伤概率低）
  return /(菜|肉|果|蛋|奶|米|粮|鱼|虾|农|食|饭|餐|鲜|猪|禽)/.test(w);
}
// 判断两串是否有 2 字以上重合（标题内同词重复检测）
function overlaps(a, b) {
  if (!a || !b) return false;
  for (let i = 0; i + 2 <= a.length; i++) if (b.includes(a.slice(i, i + 2))) return true;
  return false;
}
// 从热点 keyword 的全部分词里挑第一个食品/农业相关词；都不合格才回落安全词库
// avoid: 已出现在标题钩子里的词，避免同一标题重复用词
function safeKw(rawKw, seed, allKw = '', avoid = '') {
  const tokens = String(allKw || rawKw).split(/[\s,，、|]+/).filter(Boolean);
  const cands = [rawKw, ...tokens];
  for (const t of cands) {
    if (!isFoodish(t)) continue;
    if (avoid && overlaps(t, avoid)) continue; // 防标题内重复用词
    return t;
  }
  for (let i = 0; i < SAFE_FOOD_WORDS.length; i++) {
    const w = SAFE_FOOD_WORDS[(Math.abs(seed) + i) % SAFE_FOOD_WORDS.length];
    if (!avoid || !avoid.includes(w)) return w;
  }
  return SAFE_FOOD_WORDS[Math.abs(seed) % SAFE_FOOD_WORDS.length];
}

// ---------- 智能钩子选择器 ----------
// 热点库的 hook 可能与农业无关（AI/区块链/NFC/政策），直接嵌入农业模板会语无伦次
// 策略：按类别判断是否可直接融合；否则用 guohong 桥接线或关键词做安全降级
const AGRI_CATEGORIES = new Set(['美食','农业','食品','健康','生活','教育','亲子','旅游','周末','物价','选购','节气','维权','品牌']);

// 钩子截断：在语义边界断句，杜绝"闭园名单已经拉出来了今天出门"这类半句拼接
// 2026-08-11 修复：原实现按固定字数硬切，产出标题断句混乱
const HOOK_BREAKS = ['这次','但是','但','却','可是','不过','结果','背后','原来','为啥','为什么','其实','居然','竟然','如今','现在'];
function trimHook(raw, max = 20) {
  let t = String(raw || '').trim().replace(/\s+/g, '');
  if (!t) return '';
  if (t.length <= max) return t.replace(/[，,、。；;：:！!]+$/, '');
  // 1) 先找标点边界（取 max 内最后一个）
  const seg = t.slice(0, max);
  const puncIdx = Math.max(...['，', ',', '。', '、', '；', ';', '：', ':', '！', '？'].map(p => seg.lastIndexOf(p)));
  if (puncIdx >= 6) return seg.slice(0, puncIdx);
  // 2) 再找转折/递进连接词边界（在其之前断开，保证前半句完整）
  let best = -1;
  for (const b of HOOK_BREAKS) {
    const i = t.indexOf(b);
    if (i >= 6 && i <= max && i > best) best = i;
  }
  if (best > 0) return t.slice(0, best);
  // 3) 兜底：在 max 内最后一个"了/的/过/后"处断（句末虚词更像完整短句）
  const tailIdx = Math.max(...['了', '后', '过'].map(p => seg.lastIndexOf(p)));
  if (tailIdx >= 7) return seg.slice(0, tailIdx + 1);
  return seg;
}

function smartHook(hs) {
  const raw = hs.hook || '今日热话';
  const kw = (hs.keyword || '').split(' ')[0] || '热点';
  const cat = hs.category || '';
  // 1) 农业/民生相关类别 → 用原始 hook（语义边界截断）
  if (AGRI_CATEGORIES.has(cat)) return trimHook(raw, 16);
  // 2) 不含明显非农词汇 → 同样走语义截断，保留热点真实信息量
  if (!/(AI|区块链|NFC|芯片|算法|大模型|量子|元宇宙)/i.test(raw)) return trimHook(raw, 16);
  // 3) 降级：用 keyword（通常更短更通用）
  if (kw.length >= 2 && kw.length <= 8 && kw !== '热点') return kw;
  // 4) 兜底：用 guohong 桥接线前段（已由热点库写成农业视角）
  const bridge = trimHook(hs.lines?.guohong || '', 16);
  return bridge || kw || '今日热话';
}

// ---------- 标题引擎：5类句式模板，消除公式化 ----------
// 历史数据证明：具体数字/价格/冲突/时效性 → 高展现；"xxx这样回应"公式化 → 零展现
const TITLE_TEMPLATES = {
  // 类型1: 疑问句（引发好奇）
  question: [
    '{hook}，背后藏着什么门道？',
    '关于{kw}，农业人怎么看',
    '{hook}——这件事被忽略太久了',
    '为什么{kw}总在反复上热搜？',
    '{hook}，跟你我有啥关系？'
  ],
  // 类型2: 数据冲击（数字驱动点击）
  data: [
    '一个数据说清{kw}：{hook}',
    '从{hook}看懂这波行情',
    '{hook}，这组数字值得细看',
    '{kw}最新信号：{hook}'
  ],
  // 类型3: 冲突对比（制造张力）
  conflict: [
    '一边{hook}，一边{angleFocus}——矛盾吗？',
    '{hook}，但有人已经这么做了',
    '都在聊{kw}，国鸿做了件不一样的事',
    '{hook} vs 现实：差距在哪'
  ],
  // 类型4: 场景代入（接地气）
  scene: [
    '今天去了一趟蒋巷农场，聊聊{kw}',
    '南昌人餐桌上的{kw}，到底靠不靠谱',
    '凌晨5点的国鸿基地，和{kw}有关',
    '一个老农户对{hook}的回应'
  ],
  // 类型5: 新闻速递（时效感最强，慎用——需热点足够强时才启用）
  news: [
    '刚刚确认：{hook}',
    '突发！{hook}，影响有多大？',
    '今天这个消息刷屏了——{hook}'
  ]
};

// 按时段权重分配句式类型（早间偏场景、午间偏数据、晚间偏疑问）
const SLOT_TITLE_TYPES = ['scene','question','data','conflict','scene','data','question','conflict','scene'];

// 封面底图映射（每角度2张变体，按日期轮换实现每日不重复）
const ANGLE_COVER_KEY = {
  '品牌早安': 'brand',  '食安溯源': 'food',    '亲子研学': 'kids',
  '节气食谱': 'recipe',  '生态养殖': 'farm',     '周末近郊': 'weekend',
  '选购指南': 'buy',     '产业链':   'chain',    '生态守护': 'eco'
};

const GUOHONG_FACTS = [
  '江西国鸿集团股份有限公司创建于1989年，是国家级农业产业化重点龙头企业',
  '总部位于江西省南昌市蒋巷西大道298号',
  '业务覆盖生猪繁育、养殖、屠宰、精深加工、连锁销售与自营出口',
  '国鸿生态园是江西省首家五星级乡村旅游生态园区',
  '国鸿生鲜电商平台让自有农场好食材直达城市家庭餐桌',
  '坚持自有基地直供，从种养到餐桌全程可追溯',
  '有机农产品涵盖猪、鸡、鸭、野鸭、蔬菜等13个品类',
  '品牌口号：有国鸿·食无忧'
];

// ---------- 文章扩展段落库（黄金字数 600-900 字，由 seed+slotIdx 确定性驱动，不引入随机） ----------
// 每个角度 6 段，按 (seed+slotIdx)%6 取首段起点、顺序取 6 段 → 同角度不同 slot 选不同起点的轮转组合，长期不重复
// 每段 65-95 字，6 段≈390-570 字 + 首段钩子+桥接+硬事实+CTA≈200 字 ≈ 600-770 字，落在头条号图文收益黄金区间
const ANGLE_EXPANSIONS = {
  '品牌早安': [
    '从1989年蒋巷的一块地起步，国鸿把农业做成了一条完整的链：自己种、自己养、自己加工、自己卖。全产业链自控，意味着品质不用求人，标准握在自己手里。',
    '在国鸿，一块猪肉从仔猪到餐桌要过十几道关，每一关都有记录。消费者扫码就能看见它来自哪批、喂的什么料、哪天出栏。透明，是这个品牌最硬的底气。',
    '很多人问国鸿凭什么做37年。答案不在规模，在于把每件小事做透：猪舍的通风、菜地的轮作、屠宰的排酸，细节堆出口碑，也堆出这块金字招牌。',
    '国鸿不只卖农产品，更在守护一种信任——你给孩子吃的、给老人买的，来源清楚、过程干净。这份踏实，比任何广告都值钱。',
    '37年不是数字游戏。国鸿把"稳"字刻进每个环节：价格不跟风乱涨，品质不偷工减料，老顾客认的就是这份不慌不忙。',
    '在快节奏里，国鸿偏要做"慢"的生意：一棵菜多等几天成熟，一头猪多养几周出栏，时间换的是嘴里的真味。',
    '国鸿的门店开进社区，是想让基地和厨房只隔一条街；当日鲜配，早上采的菜中午就能上桌，新鲜不靠运气。',
    '37年里国鸿没追过风口，只把农业这件慢事做扎实；如今产业链从猪到菜全自控，底气来自这一步步的稳。'
  ],
  '食安溯源': [
    '从田间到厨房，国鸿用一套可追溯系统把每一步串起来。种子哪来的、施的什么肥、几时采、几时送，全有档可查，出了问题能一追到底。',
    '夏季高温，食材最容易在转运途中出问题。国鸿的冷链从产地直发，温度全程不断链，叶菜到了城市还带着清晨的脆劲，鲜度不打折。',
    '我们常说看得见的安心。国鸿每批出厂产品都附检测报告，农残、兽残、重金属一项不落。买得明白，吃得才放心。',
    '溯源不是给监管看的摆设，是给自家饭碗上的保险。国鸿把这套体系跑通，消费者要的不过是一句：我知道这东西干净。',
    '溯源码背后是一整套台账：谁种的、谁检的、谁发的，责任到人。出问题不甩锅，先查链上每一环，这是国鸿的底线。',
    '很多人以为安全靠检测过关。国鸿想得更前：把风险挡在种植养殖环节，比出厂再检省事，也更靠谱。',
    '从基地到门店，国鸿用冷链把时间压到最短；叶菜离地不过十来个小时就能进你家的锅，鲜度差就在这几小时。',
    '检测不是出厂才做，而是种养殖环节就介入；把风险挡在前头，比事后补救更省心，也更能兜住信任。'
  ],
  '亲子研学': [
    '国鸿生态园的亲子营，不教孩子背名词，而是让他们用手去碰：挖一锄红薯、捡一个还温的蛋、喂一次小羊。感官打开了，自然就记住了。',
    '很多家长反馈，孩子来一趟后挑食少了。自己摘的草莓、自己磨的豆浆，带着成就感下肚，比说教管用十倍。这大概就是自然教育的力量。',
    '我们配了专业带队老师，家长不用备课，跟着走就行。半天下来，娃玩得尽兴，大人也松了口气——带娃这件事，偶尔也能轻松点。',
    '城市长大的孩子，离土地越来越远。国鸿想做的，是给他们一块能踩泥、能追兔、能问菜长在哪的自留地，把好奇心种回去。',
    '孩子问"菜为什么是这个颜色"，比背十句营养知识都管用。国鸿的田就是活的教科书，答案长在地里。',
    '一次采摘、一只小羊、一垄番茄，城市娃的"自然初体验"往往就藏在这样具体的触碰里。',
    '园区里那只叫团团的兔子，已经是孩子们的常客；追着喂、追着跑，城市娃的童年该有几回这样的撒欢。',
    '一次体验花不了多少，却能在孩子心里种下对土地的好奇；这比任何绘本都直观，也比说教记得久。'
  ],
  '节气食谱': [
    '节气饮食的道理不玄乎：什么季节产什么，身体就缺什么。夏吃瓜、秋吃果、冬温补，顺着时令走，肠胃少负担，这也是国鸿基地排种植的逻辑。',
    '国鸿应季蔬果直供厨房，当天采当天做，营养锁在最满的时候。一道简单的时令菜，胜过点一堆补剂——食材新鲜，本身就是养生。',
    '三伏天没胃口，别硬塞油腻。一碗绿豆莲子羹、一碟凉拌藕，清清润润就过去了。食材就来自园区，做法我们也乐意教，回家照着做就行。',
    '老人讲不时不食，不是矫情，是经验。反季菜靠催，口感养分都打折。国鸿坚持按节气上菜，不抢早也不硬凑，吃的是个踏实。',
    '老话说"不时不食"，听着古，道理新：反季菜靠催熟，风味养分都打折，应季的才对得起肠胃。',
    '厨房里的节气，是国鸿基地的另一种日历。什么熟了上什么，不多囤不硬凑，新鲜本身就是最好的调味。',
    '国鸿基地按节气排种植，什么熟了上什么，从不反季硬凑；一碗时令汤下肚，比什么补药都踏实。',
    '夏天厨房怕油腻，一道凉拌藕或绿豆羹就够清爽；食材就来自园区，做法我们乐意教，回家照着做就行。'
  ],
  '生态养殖': [
    '国鸿自有猪场自繁自养，饲料自己配，从仔猪到出栏全程可控。供港活大猪的标准极严，这套体系倒逼出的是全链条的品控意识。',
    '动物福利不是口号。猪舍通风干燥、密度合理，猪少生病、少用药，肉质的差别吃一口就知道。好肉，是养出来的不是调出来的。',
    '生态养殖讲究循环：粪污变有机肥回田，田养地、地养菜。一个闭环跑顺了，外购投入品越来越少，土越种越肥，这是慢功夫也是真功夫。',
    '很多人担心规模化养殖不干净。国鸿用数据说话：定期检测、批次留样、问题一追到底。把标准钉死，规模和质量才能兼得。',
    '国鸿的猪住得比很多写字楼都讲究：通风、温控、密度都按动物福利来，少生病就少用药，肉质骗不了人。',
    '养殖不是把猪养大就完事。国鸿盯的是全周期：从断奶到出栏的每一餐料、每一度温差，都记在册。',
    '供港的标准逼出了国鸿的品控：从仔猪到出栏，喂什么料、住什么舍都有记录，出问题一追到底。',
    '规模化不等于不干净；国鸿用数据管养殖，定期检测、批次留样，把标准钉死，规模和质量才兼得。'
  ],
  '周末近郊': [
    '南昌周边的周末去处不少，但能让孩子撒开跑、又能顺手带点鲜菜的，国鸿算一个。蒋巷水乡、绿荫营地，半天就够放松。',
    '园区的采摘按季轮换：夏摘瓜、秋采果，称重带走，新鲜看得见。比超市货架上的未知来源让人安心，价格也实在。',
    '不想动脑规划？园区有现成套票：喂动物加手工加草地午餐，老人孩子都照顾到。停车免费，自带帐篷也行，玩一整天不赶。',
    '近郊游的要义是近——路不远、说走就走。国鸿离南昌市区半小时车程，周末睡个懒觉再出发也来得及，性价比拉满。',
    '蒋巷的水、南昌的风，配上园区自种的果菜，近郊游的松弛感一半来自"东西看得清来源"。',
    '带娃不一定要远行。国鸿半日就能搞定：喂动物、摘果蔬、草地撒欢，回家娃还念着那只小羊。',
    '蒋巷离南昌市区不过半小时车程，周末睡个懒觉再出发也来得及；说走就走的近郊游，性价比拉满。',
    '不想动脑规划？园区有现成套票：喂动物加手工加草地午餐，老人孩子都照顾到，玩一整天不赶。'
  ],
  '选购指南': [
    '买菜最怕信息不对称：看着差不多，来源天差地别。国鸿直供砍掉中间层层转手，价格透明，扫码还能看产地，等于把选择权交回你手里。',
    '夏季食材娇气，运输每多一小时就折一分鲜。国鸿产地直发、冷链直达，从采到摆上你家附近门店压在一天内，鲜度靠抢时间。',
    '配料表是照妖镜。买加工品认准配料简单、工艺清楚，别被花哨包装带偏。国鸿的肉制品配料就那几样，敢写敢查。',
    '挑食材没有捷径，但有方法：看检测、看溯源、看渠道。三样齐全，基本不会踩大坑。国鸿把这三样做成标配，买得才安心。',
    '贵不一定好，便宜更要看清来路。国鸿直供的逻辑很简单：把中间加价砍掉，把来源说明白。',
    '会买的人看三样：检测报告、溯源信息、冷链时效。三样齐全，基本避开了大部分坑。',
    '贵不一定好，便宜更要看清来路；国鸿直供的逻辑很简单，把中间加价砍掉，把来源说明白。',
    '挑食材没有捷径，但有方法：看检测、看溯源、看渠道。三样齐全，基本不会踩大坑，买得才安心。'
  ],
  '产业链': [
    '国鸿的特别在于全：生猪繁育、养殖、屠宰、精深加工、连锁销售、自营出口，一环不靠外购。任何一环出问题，内部就能兜住。',
    '自有加工意味着能把握终端品质。同一块肉，做成冷鲜、做成熟食、做成预制，标准统一，消费者拿到手的每一包都一个样。',
    '自营出口（供港）是块试金石。香港市场对农残、疫病的门槛极高，能稳定供货，说明国鸿的内功经得起最严的尺子量。',
    '很多人只看到货架上的商品，看不到背后的链。国鸿把这条链攥全，换来的是波动行情里也稳得住供应、稳得住价格。',
    '链条长不是负担，是护城河。行情再晃，国鸿靠自有的繁育到销售兜得住，供应和价格都更稳。',
    '出口（供港）那道最严的尺子，国鸿天天在量。能稳定供货香港，内功自然经得起拷问。',
    '链条长不是负担，是护城河；行情再晃，国鸿靠自有的繁育到销售兜得住，供应和价格都更稳。',
    '自有加工意味着能把握终端品质；同一块肉，做成冷鲜、做成熟食、做成预制，标准统一，拿在手里一个样。'
  ],
  '生态守护': [
    '绿色农业不是贴标签，是日常选择：能物理防虫就不用药，能种绿肥就不施化肥，让土地自己恢复力气。慢一点，但走得远。',
    '国鸿的循环农业把废物变资源：菜叶秸秆进堆肥、粪污进沼气、沼液回田。一个圈转起来，外购投入品少了，排放也低了。',
    '守护田园，也是在守护下一代的餐桌。少打药的土地，长出的菜孩子敢直接洗了吃；干净的水塘，鱼才没有土腥味。',
    '可持续听起来大，落到田间就是一件件小事：留好种、护好水、养好土。国鸿把这些当长期账算，而不是当年利润。',
    '一块地肥不肥，三年看得出。国鸿用绿肥、用沼液回田，慢养土，土反过来养出好菜好果。',
    '守护不是不开发，是把开发控制在土地能喘气的范围内。这份克制，是给下一代留的餐桌底气。',
    '一块地肥不肥，三年看得出；国鸿用绿肥、用沼液回田，慢养土，土反过来养出好菜好果。',
    '守护田园，也是在守护下一代的餐桌；少打药的土地，长出的菜孩子敢直接洗了吃，干净的水塘鱼才没土腥味。'
  ]
};

function dateSeed(dateStr){
  let h=0;
  for(const c of dateStr) h=((h<<5)-h)+c.charCodeAt(0), h|=0;
  return Math.abs(h);
}

// 2026-08-17 门店轮换（电商项目·线下门店档案 outputs/电商项目资料/线下门店/门店档案.md）
// 文章页脚到店钩子改为轮换电商社区生鲜门店，不再堆固定蒋巷地址。
// 用户 08-17 确认：实际为全部 6 个已确认门店（非 4 个），轮换发布。
// 铁律：以门店档案实际情况为准，不擅自缩减/扩充数量（用户口述"四个门店"系记错）。
const FRESH_STORES = [
  { name: '玉河明珠店',   addr: '玉河明珠丰收路1栋7号' },
  { name: '金融大街店',   addr: '红谷滩区金融大街与沁园路交汇处' },
  { name: '市政店',       addr: '红谷滩区新府路118号市政府大楼' },
  { name: '茶园街店',     addr: '红谷滩新区九龙湖花园一区茶园街农贸市场国鸿生鲜摊位' },
  { name: '市委店',       addr: '红谷滩区雄州路169号市委大楼北面' },
  { name: '恒景花苑店',   addr: '绿地新里城·名士公馆' }
];
// 轮换键 = (自然日序号 + slotIdx) % 6：保证 6 店每 6 天全覆盖一遍（标准 round-robin），同日期同 slot 幂等。
function freshStoreFooter(dateStr, slotIdx){
  const p = String(dateStr).split('-').map(Number);
  const d = Date.UTC(p[0], p[1]-1, p[2]);
  const dayIdx = Math.floor((d - Date.UTC(2026,0,1)) / 86400000);
  const s = FRESH_STORES[(dayIdx + slotIdx) % FRESH_STORES.length];
  return `国鸿生鲜·社区生鲜门店：${s.name}｜${s.addr}｜当日鲜配到家`;
}

function pick(arr, idx){ return arr[idx % arr.length]; }

// ---------- 段落去重 + 字数控制（2026-08-11 修复 08-10 遗留问题） ----------
// 问题1：原实现固定取 8 段 → 正文冲到 1340 字，远超黄金区间 600-900
// 问题2：角度段落池内存在改写重复句（如"套票"文案出现两次），连取 8 段必然撞车
function normPara(s){ return String(s || '').replace(/[\s，。、；：！？,.;:!?"'“”‘’（）()\-—~]/g, ''); }
function isNearDup(a, b){
  const x = normPara(a), y = normPara(b);
  if (!x || !y) return true;
  if (x === y) return true;
  const longer = x.length >= y.length ? x : y;
  const shorter = x.length >= y.length ? y : x;
  if (shorter.length >= 10 && longer.includes(shorter)) return true;
  if (shorter.length >= 12 && x.slice(0, 12) === y.slice(0, 12)) return true;
  const sa = new Set(x), sb = new Set(y);
  let inter = 0; for (const c of sa) if (sb.has(c)) inter++;
  const jac = inter / new Set([...x, ...y]).size;
  return jac >= 0.72; // 字符重合度过高 = 同一句改写
}
// 从段落池按起点顺序取互不重复的段落，边取边控字数（目标 600-900 字）
function pickParas(pool, startIdx, baseLen, { target = 850, max = 7 } = {}){
  // 热点 lead 很长时（含数据的硬新闻段）压缩扩展段数量，避免总字数冲破 900
  const min = baseLen > 620 ? 2 : (baseLen > 480 ? 3 : 4);
  const out = [];
  let total = baseLen;
  for (let k = 0; k < pool.length && out.length < max; k++) {
    const p = pool[(startIdx + k) % pool.length];
    if (!p) continue;
    if (out.some(q => isNearDup(q, p))) continue; // 去重
    if (out.length >= min && total + p.length > target) break; // 控字数
    out.push(p);
    total += p.length;
  }
  return out;
}
function plainLen(...parts){ return parts.join('').replace(/<[^>]+>/g, '').replace(/\s/g, '').length; }

// 2026-08-17 防错：标题跨历史唯一性碰撞检测（与微头条同源），供 generate(avoid) 避让
function normArticleTitle2(t){ return (t||'').replace(/[\s，。、！？!?.,~·\-—]/g,'').toLowerCase(); }
function articleTitleCollides(title, avoidStr){
  const t = normArticleTitle2(title);
  if(!t) return false;
  for(const r of String(avoidStr||'').split('\n')){
    const n = normArticleTitle2(r);
    if(!n) continue;
    if(t===n) return true;
    const longer = t.length>=n.length?t:n;
    const shorter = t.length>=n.length?n:t;
    if(shorter.length>=6 && longer.includes(shorter)) return true;
  }
  return false;
}

export function generate(dateStr, slotIdx, avoid = ''){
  if(slotIdx<0||slotIdx>=SLOTS.length) throw new Error('slotIdx must be 0-8');
  const hotspotsPath = path.join(process.cwd(), 'scripts/hotspots', `${dateStr}.json`);
  let hotspots = [];
  if(fs.existsSync(hotspotsPath)){
    try { hotspots = JSON.parse(fs.readFileSync(hotspotsPath,'utf8')).hotspots || []; } catch(e){}
  }
  const seed = dateSeed(dateStr);
  const hotspot = pick(hotspots, (seed + slotIdx) % Math.max(hotspots.length,1));
  const angle = ANGLES[slotIdx % ANGLES.length];
  const slotTime = SLOTS[slotIdx];

  // 标题：多句式模板引擎（消除"国鸿xxx这样回应"公式化 + 智能热点桥接）
  const hs = hotspot || { hook:'今日热话', keyword:'热点', category:'话题', lines:{ lead:'当下热门话题引发关注。', guohong:'国鸿以自有农场与全产业链能力，持续为消费者提供安心食材。', cta:'你怎么看？' } };
  const kw = (hs.keyword || '').split(' ')[0] || '热点';
  const sh = smartHook(hs); // 智能选择钩子（农业相关直接用，非农降级为关键词/桥接）
  const skw = safeKw(kw, seed + slotIdx, hs.keyword || '', sh); // 食品词安全版（避开钩子已用词，防标题重复）
  // 保留原始 hook 用于正文（正文可以展开说明关联性）
  const rawHook = hs.hook || '今日热话';

  // 根据时段选择句式类型
  const titleType = SLOT_TITLE_TYPES[slotIdx % SLOT_TITLE_TYPES.length];
  // 同一 slotIdx 永远映射到同一类型（确定性），但 2026-08-17 防错：传入 avoid 时
  // 遍历该类型的全部模板，取首个不与全量历史碰撞的标题（绝不发重复标题，与微头条同源）。
  const templates = TITLE_TEMPLATES[titleType];
  const baseIdx = (seed + slotIdx) % templates.length;
  let title;
  if (avoid) {
    let found = false;
    for (let k = 0; k < templates.length; k++) {
      const idx = (baseIdx + k) % templates.length;
      const cand = templates[idx]
        .replace('{hook}', sh)
        .replace('{kw}', skw)
        .replace('{angleFocus}', angle.focus.slice(0, 18));
      if (!articleTitleCollides(cand, avoid)) { title = cand; found = true; break; }
    }
    if (!found) {
      // 全碰撞兜底：仍返回首选项（宁发不崩溃，但发布端二次闸门会拦住重复）
      title = templates[baseIdx].replace('{hook}', sh).replace('{kw}', skw).replace('{angleFocus}', angle.focus.slice(0, 18));
    }
  } else {
    title = templates[baseIdx]
      .replace('{hook}', sh)       // 智能钩子（已做类别/长度适配）
      .replace('{kw}', skw)       // 食品词安全版关键词（防止非农词破坏语义）
      .replace('{angleFocus}', angle.focus.slice(0, 18)); // 角度描述截短避免溢出
  }

  // 防止标题过长：截断到26字以内
  if (title.length > 30) {
    title = title.slice(0, 29) + '…';
  }

  const tagline = `${angle.name} · 国鸿${angle.name.includes('亲子')?'生态园':'集团'}`;

  // 正文优化：首段做信息缺口钩子（feed预览可见，决定CTR），中间段桥接热点与国鸿业务
  // 当热点非农时，用 guohong 桥接线替代原始 lead（避免正文也跑题）
  const isAgriHot = AGRI_CATEGORIES.has(hs.category || '');
  const bodyLead = isAgriHot ? hs.lines.lead :
    `${rawHook}这几天刷屏，但很少有人把它和自家菜篮子连起来想——其实它比你以为的离餐桌更近。`;
  const bridgePara = hs.lines.guohong || `${angle.focus}，让好食材从田间到餐桌都经得起考验。`;
  // 第三段：国鸿硬事实 + 角度价值主张（不同 slot 轮换不同事实）
  const fact = GUOHONG_FACTS[(seed + slotIdx) % GUOHONG_FACTS.length];
  // CTA：按角度差异化 + 强制提问式互动（提升评论率→加权推荐→增加收益）
  // 文章互动增强库（2026-07-27 首席指令：取消封面图，重点转文案互动能力）
  // 三段式：hookLead(开头代入提问，把读者拉进场) / midBreak(正文停顿，站队或投票) / endAction(结尾行动指令，引导评论转发)
  const ARTICLE_INTERACTIONS = {
    '品牌早安': {
      hookLead: '不知道你有没有这种感觉：货架越满，反而越不知道买什么。',
      midBreak: '你买农产品更信「老牌子」还是「看得见来源」？评论区站个队。',
      endAction: '想看国鸿哪方面干货？评论区扣「1」点单，下期就写它。'
    },
    '食安溯源': {
      hookLead: '你有没有过这种经历：菜场买回的菜，炒出来总有一股说不清的味儿。',
      midBreak: '挑食材你更怕「农残」还是「以次充好」？说说你的担心。',
      endAction: '你平时怎么挑食材？评论区聊聊你的标准，我整理成清单。'
    },
    '亲子研学': {
      hookLead: '说真的，你上一次陪孩子光脚踩泥、追着兔子跑，是什么时候？',
      midBreak: '带娃出游，你更想要「玩得疯」还是「学得着」？两难吧？',
      endAction: '这个周末想带娃来蒋巷？评论区扣「1」，我发你一份亲子路线攻略。'
    },
    '节气食谱': {
      hookLead: '老一辈总说「不时不食」，可你上一次按节气吃饭是什么时候？',
      midBreak: '夏天你家里常备的解暑菜是绿豆汤，还是别的？评论区晒一晒。',
      endAction: '这些应季吃法，你家常备哪道？评论区说说，我下期教你做。'
    },
    '生态养殖': {
      hookLead: '你有没有想过：一块肉好不好，其实在它出生前就决定了。',
      midBreak: '买肉你更看重「便宜」还是「放心」？这俩真能兼得吗？',
      endAction: '关于好肉的标准，你有自己的判断吗？评论区聊聊你的坚持。'
    },
    '周末近郊': {
      hookLead: '南昌的周末，你是不是也常卡在「去哪玩」三个字上？',
      midBreak: '近郊游你更想要「躺平放松」还是「带娃放电」？评论区站队。',
      endAction: '你还去过南昌周边哪些好地方？评论区安利，我替大家踩个点。'
    },
    '选购指南': {
      hookLead: '买菜最怕的不是贵，是花了钱还买得不踏实。',
      midBreak: '挑生鲜你更信「配料表」还是「品牌招牌」？说说你的经验。',
      endAction: '你买菜最看重哪一点？评论区说说，我整理成避坑指南。'
    },
    '产业链': {
      hookLead: '你手里的这包肉，从猪到货架其实走了十几道关，你信吗？',
      midBreak: '你更关心「价格稳不稳」还是「来源清不清」？评论区聊聊。',
      endAction: '从农场到餐桌，你最想搞懂哪一步？评论区点，我拆给你看。'
    },
    '生态守护': {
      hookLead: '你有没有想过：你碗里干净的一餐，背后是有人替你守着土和水。',
      midBreak: '为了吃得安心，你愿意为绿色农业多花一点吗？A愿意 / B看情况。',
      endAction: '支持绿色农业，你最想从哪件小事做起？评论区说说。'
    }
  };

  const ctaMap = {
    '品牌早安': '你最想了解国鸿哪方面的干货？评论区点单，下期安排。',
    '食安溯源': '你家平时怎么挑食材？评论区聊聊你的标准。',
    '亲子研学': '这个周末，带孩子来蒋巷上一堂自然课？',
    '节气食谱': '这些应季吃法，你家常备吗？来分享你的拿手菜。',
    '生态养殖': '关于好肉好菜的标准，你有自己的判断吗？',
    '周末近郊': '南昌周边游，你还去过哪些好地方？评论区安利。',
    '选购指南': '你买菜最看重哪一点？评论区说说你的经验。',
    '产业链': '从农场到餐桌，你最想搞懂哪一步？',
    '生态守护': '为了吃得安心，你愿意为绿色农业多花一点吗？'
  };
  const strongCta = (ctaMap[angle.name] || hs.lines.cta || '对于这件事，你怎么看？') + ' 欢迎在评论区交流。';

  // 文章扩写：从角度扩展库取互不重复的段落，按黄金字数 600-900 动态收敛（2026-08-11 修复超字数+重复段）
  const exps = ANGLE_EXPANSIONS[angle.name] || [];
  const startIdx = (seed + slotIdx) % Math.max(exps.length, 1);
  const itr = ARTICLE_INTERACTIONS[angle.name] || {};
  const factPara = `${fact}。${angle.focus}，37年只做一件事——把"农"字写好。`;
  const footer = freshStoreFooter(dateStr, slotIdx); // 2026-08-17 轮换电商社区生鲜门店（替代固定蒋巷地址）
  const baseLen = plainLen(bodyLead, itr.hookLead || '', bridgePara, itr.midBreak || '', factPara, itr.endAction || strongCta, footer);
  const paras = pickParas(exps, startIdx, baseLen);

  // ===== 去AI味净化（v3 集成 unclecheng 硬规则）=====
  // 对标题与各文本块无条件过 cleanText：删扩展禁用词 → 修标点禁令 → 修"不是A而是B"三毒。
  // 确定性净化，对真人腔安全；净化后不影响字数控制逻辑（paras 已取定）。
  const cTitle = cleanText(title);
  const cBodyLead = cleanText(bodyLead);
  const cBridge = cleanText(bridgePara);
  const cParas = paras.map(p => cleanText(p));
  const cFactPara = cleanText(factPara);
  const cHookLead = cleanText(itr.hookLead || '');
  const cMidBreak = cleanText(itr.midBreak || '');
  const cEndAction = cleanText(itr.endAction || strongCta);
  const cFooter = cleanText(footer);
  // 质检评分（基于净化后全文）
  const deaiParas = [cBodyLead, cHookLead, cBridge, ...cParas, cMidBreak, cFactPara, cEndAction, cFooter];
  const deaiScore = estimateOriginality(cTitle, deaiParas);
  const deaiReport = selfCheckReport(cTitle, deaiParas);

  const bodyHtml = `<p><strong>${cBodyLead}</strong></p>
<blockquote>${cHookLead}</blockquote>
<p>${cBridge}</p>
${cParas.map(p => `<p>${p}</p>`).join('\n')}
<blockquote>${cMidBreak}</blockquote>
<p>${cFactPara}</p>
<p><strong>${cEndAction}</strong></p>
<p style="color:#666;font-size:13px;">${cFooter}</p>`;

  const wordCount = plainLen(bodyHtml);
  return { title: cTitle, bodyHtml, tagline, theme: angle.theme, slotTime, hotspot: hs, angle: angle.name, wordCount, coverKey: ANGLE_COVER_KEY[angle.name] || 'brand', deaiScore, deaiReport };
}

// CLI
if(process.argv[1] && process.argv[1].endsWith('article_content.mjs')){
  const dateStr = process.argv[2] || new Date().toISOString().slice(0,10);
  const slotIdx = parseInt(process.argv[3] || '0', 10);
  const out = generate(dateStr, slotIdx);
  console.log(JSON.stringify(out, null, 2));
}
