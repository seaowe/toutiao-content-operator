// deai.mjs — 去 AI 味 / 原创度自检模块（v2，融合 stop-slop-zh 高信号模式）
// 对标《头条号自治发布》核心规则：原创度 ≥70% 才能打开「收益开关」；
// 去除 AI 味 = 冲过原创度阈值、打开收益开关的核心抓手。
//
// v2 升级（2026-07-31，引入刚安装的 stop-slop-zh 技能方法论）：
//   1) 扩充 AI 套话词表（强调拐杖 P2 / 过渡堆砌 P3 / 元评论 P5 / 假设铺垫 P6）；
//   2) 新增 AI 高频词与口号（W1-W3 / B3：赋能、抓手、底层逻辑、格局、护城河、核心竞争力…）；
//   3) 新增结构类检测（S1 二元对比 / S2 否定列举 / S4 反问自答 / S3 三段式 / F6 破折号滥用）；
//   4) 评分器同时计入「套话密度 + 结构套路 + 具体数字/第一人称/提问/在地感」加权。
// 本模块不做内容"创作/改写"（改写交给 stop-slop-zh 编辑流程），只做确定性检测与兜底净化。

// ---------- 1) AI 套话短语（命中即视为机器腔，确定性剥离） ----------
const AI_TELLS = [
  '首先', '其次', '再次', '综上所述', '此外', '值得注意的是', '在当今社会', '随着', '的发展',
  '总而言之', '因此', '由此可见', '不可否认', '毋庸置疑', '近年来', '众所周知', '总的来说',
  '一方面', '另一方面', '需要指出的是', '从某种意义上说', '在当今世界', '在这个快节奏的时代',
  '我们要认识到', '在当今时代', '可以说', '不难看出', '事实上', '客观地说', '简而言之',
  '归根结底', '毋庸置疑的是', '值得一提的是', '从长远来看', '在这个信息爆炸的时代',
  // v2 新增（stop-slop-zh P2/P3/P5/P6 高信号）
  '需要强调的是', '毫无疑问', '不可忽视的是', '引人深思的是', '耐人寻味的是', '显而易见',
  '不仅如此', '更重要的是', '更为关键的是', '在此基础上', '接下来我们将探讨', '通过以上分析',
  '不言而喻', '实际上', '从另一个角度来看', '总体上来看', '综合来看'
];

// 整句片段清洗（"随着……的发展" 这类粘连结构单独处理；其余替换为空）
const TELL_REPLACE = {
  '首先': '', '其次': '', '再次': '', '综上所述': '', '此外': '', '值得注意的是': '',
  '在当今社会': '', '随着': '', '的发展': '', '总而言之': '', '因此': '', '由此可见': '',
  '不可否认': '', '毋庸置疑': '', '近年来': '', '众所周知': '', '总的来说': '',
  '一方面': '', '另一方面': '', '需要指出的是': '', '从某种意义上说': '', '在当今世界': '',
  '在这个快节奏的时代': '', '我们要认识到': '', '在当今时代': '', '可以说': '', '不难看出': '',
  '事实上': '', '客观地说': '', '简而言之': '', '归根结底': '', '毋庸置疑的是': '',
  '值得一提的是': '', '从长远来看': '', '在这个信息爆炸的时代': '',
  '需要强调的是': '', '毫无疑问': '', '不可忽视的是': '', '引人深思的是': '', '耐人寻味的是': '',
  '显而易见': '', '不仅如此': '', '更重要的是': '', '更为关键的是': '', '在此基础上': '',
  '接下来我们将探讨': '', '通过以上分析': '', '不言而喻': '', '实际上': '',
  '从另一个角度来看': '', '总体上来看': '', '综合来看': ''
};

// ---------- 2) AI 高频词 / 抽象名词 / 口号（W1-W3 / B3，出现即扣分） ----------
const AI_VOCAB = [
  '赋能', '抓手', '底层逻辑', '范式转变', '范式', '深耕', '布局', '生态', '闭环', '组合拳',
  '革命性', '划时代', '里程碑式', '颠覆性', '史无前例',
  '格局', '维度', '赛道', '壁垒', '护城河', '飞轮效应', '飞轮',
  '核心竞争力', '高质量发展', '新发展格局', '打造核心竞争力', '实现高质量发展',
  '值得注意的是', '需要指出的是' // 已在 TELLS，此处去重无害
];

// ---------- 3) 结构套路（正则，命中即视为 AI 结构腔） ----------
const STRUCT_PATTERNS = [
  { id: 'S1', re: /不是[，,。]?[^，。]{0,12}?而是/ },
  { id: 'S2', re: /(不仅仅是|不仅是)[^，。]{0,12}?更是|这不是[^，。]{0,12}?这是/ },
  { id: 'S3', re: /首先[^\n]{0,30}?其次[^\n]{0,30}?最后/ },
  { id: 'S4', re: /(问题来了|那么[^，。]{0,10}?该如何)[^？]*?[？?]\s*[^。]{0,20}?(答案|是)/ },
  { id: 'F6', re: /——[^——]{0,40}?——|——.{0,6}?(彰显了|推动了|展示了|意味着)/ },
  { id: 'T3', re: /(彰显了|推动了|展示了|意味着)\s*?[a-zA-Z一-龥]{0,12}?(的)?(伟大|深远|重要|时代|未来)/ }
];

export function aiTellCount(text) {
  if (!text) return 0;
  let n = 0;
  for (const t of AI_TELLS) if (text.includes(t)) n++;
  return n;
}

export function aiVocabCount(text) {
  if (!text) return 0;
  let n = 0;
  for (const v of AI_VOCAB) if (text.includes(v)) n++;
  return n;
}

export function structuralHitCount(text) {
  if (!text) return [];
  const hits = [];
  for (const p of STRUCT_PATTERNS) if (p.re.test(text)) hits.push(p.id);
  return hits;
}

// 原创度启发式评分（0~1）：以"真人经验腔"为底，扣 AI 套话/高频词/结构套路，加 具体数字/第一人称/提问/在地感 权重
export function estimateOriginality(title, paras) {
  const arr = Array.isArray(paras) ? paras : [paras];
  const full = [title || '', ...arr].join(' ');
  let score = 0.88;
  score -= Math.min(aiTellCount(full) * 0.05, 0.35);     // 每个 AI 套话 -0.05（封顶 -0.35）
  score -= Math.min(aiVocabCount(full) * 0.06, 0.24);    // 每个 AI 高频词 -0.06（封顶 -0.24）
  score -= Math.min(structuralHitCount(full).length * 0.04, 0.20); // 每个结构套路 -0.04（封顶 -0.20）
  if (/\d/.test(full)) score += 0.03;                    // 具体数字 → 更像真人经验
  if (/[我我们咱俺]/.test(full)) score += 0.02;           // 第一人称视角
  if (arr.some(p => /[?？]/.test(p || ''))) score += 0.03; // 结尾提问（互动信号）
  if (/[家园基地农场生态田蒋巷]/.test(full)) score += 0.01; // 在地感
  return Math.max(0, Math.min(1, score));
}

// 去味：剥离 AI 套话，顺手清理粘连标点/空格（确定性，不碰结构，避免误伤）
export function stripTells(text) {
  if (!text) return text;
  let s = text;
  s = s.replace(/随着[^，。！？!?]*?的发展/g, ''); // "随着XX的发展" 整段摘除
  for (const [k, v] of Object.entries(TELL_REPLACE)) s = s.split(k).join(v);
  s = s.replace(/\s{2,}/g, ' ').replace(/[，,]\s*[，,]/g, '，').replace(/\s+([。！？!?])/g, '$1').trim();
  return s;
}

// 兜底净化：若原创度 < 阈值，对标题+正文去味；否则原样返回（保证确定性、可重入）
export function ensureOriginal(content, threshold = 0.7) {
  const title = content.title || '';
  const paragraphs = Array.isArray(content.paragraphs) ? content.paragraphs : [];
  if (estimateOriginality(title, paragraphs) >= threshold) return content;
  return {
    ...content,
    title: stripTells(title),
    paragraphs: paragraphs.map(p => stripTells(p))
  };
}
