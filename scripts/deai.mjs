// deai.mjs — 去 AI 味 / 原创度自检模块（v3，融合 stop-slop-zh + unclecheng v4.1.0）
// 对标《头条号自治发布》核心规则：原创度 ≥70% 才能打开「收益开关」；
// 去除 AI 味 = 冲过原创度阈值、打开收益开关的核心抓手。
//
// v2 升级（2026-07-31，引入 stop-slop-zh 方法论）：扩充套话词表、AI 高频词、结构套路检测。
// v3 升级（2026-08-14，集成 unclecheng-reduce-ai-perception-v2 v4.1.0 核心硬规则）：
//   1) 扩充禁用词库（高频踩雷词 / 填充短语 / 自问自答老师腔 / "你以为A实际上B"）；
//   2) 新增标点禁令修复（冒号→逗号，破折号→删或逗号，双引号→「」）；
//   3) 新增"不是A而是B"三毒检测（假靶子/同义替换/无关硬凑 + NNY 变体确定性修复）；
//   4) 新增四层自检接口 L1-L4（硬性规则/风格一致性/内容质量/活人感），输出质检报告对象；
//   5) 新增 cleanText() 串联 剥离套话→修扩展禁用词→修标点→修三毒 四道净化，供生成器无条件调用；
//   6) ensureOriginal() 升级：低于阈值时串联 cleanText 三重净化（原 stripTells 仍保留作基础层）。
// 本模块仍不做"大模型创作/改写"（改写交给 unclecheng 编辑流程），只做确定性规则净化与质检报告。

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

// ==================== v3 新增：unclecheng 硬规则 ====================

// ---------- 4) 扩展禁用词（高频踩雷词 / 填充短语 / 自问自答 / 你以为A实际上B） ----------
// 来源：unclecheng banned-words.md 八·五节（khazix-writer + B站评论区 1400 条众测）
const EXT_BANNED = [
  // 高频踩雷词（出现即修）
  '说白了', '意味着什么', '这意味着', '本质上', '换句话说', '不可否认', '综上所述', '总的来说',
  '首先', '其次', '最后', '值得注意的是', '不难发现', '让我们来看看', '接下来让我们',
  '在当今', '的时代', '随着技术的不断进步', '比如有一次', '某个AI工具', '某个模型', '某个产品',
  // 自问自答老师腔（自己提问自己答，真人不会这样自导自演）
  '这叫什么', '说明什么', '看明白了吗', '看到没有',
  // 讨好腔 / 元评论
  '我会稳稳地接住你', '你的观察很敏锐', '我理解你的感受'
];

// 扩展禁用词净化映射（确定性替换，避免误伤语义）
const EXT_BANNED_REPLACE = {
  '说白了': '', '意味着什么': '', '这意味着': '也就是说', '本质上': '', '换句话说': '',
  '不可否认': '', '综上所述': '', '总的来说': '', '值得注意的是': '', '不难发现': '',
  '让我们来看看': '', '接下来让我们': '', '比如有一次': '就像', '某个AI工具': 'AI工具', '某个模型': '模型', '某个产品': '这类产品',
  // 自问自答：删问句框架，保留后续陈述
  '这叫什么': '', '说明什么': '', '看明白了吗': '', '看到没有': '',
  '我会稳稳地接住你': '', '你的观察很敏锐': '', '我理解你的感受': ''
};

// "你以为A，实际上B" / "你以为A实际上B"：删前半句"你以为A"伪认知，直接陈述 B
const YOU_THINK_RE = /你以为[^，。！？!?]{0,24}?(，|，实际上|实际上|，其实|其实)[^，。！？!?]{0,2}?/g;

// ---------- 5) 标点禁令（khazix-writer 第九节，出现即修） ----------
// 冒号 → 逗号；破折号 —— → 删（或逗号）；双引号 ""'' → 「」
export function fixPunctuation(text) {
  if (!text) return text;
  let s = text;
  s = s.split('：').join('，');                       // 冒号 → 逗号
  s = s.replace(/——+/g, '');                          // 破折号 → 删（保留前后文衔接）
  s = s.replace(/[“”]/g, '「');                        // 双引号 → 「（左）
  s = s.replace(/[‘’]/g, '」');                        // 单弯引号 → 」（右，兜底）
  return s;
}

// ---------- 6) "不是A而是B"三毒 + NNY 变体（最高优先级专项） ----------
// 检测：返回命中数组 [{type, text}]
const NOT_BUT_RE = /不是[，,。\s]?([^，。！？!?]{0,16}?)[，,。\s]?而是([^，。！？!?]{0,16}?)/g;
const NNY_RE = /不是[^。！？!?]{0,12}?[。！？!?]\s*不是[^。！？!?]{0,12}?[。！？!?]\s*只(是|有)([^。！？!?]{0,20}?)[。！？!?]/g;
const BUTH_RE = /(不仅仅是|不仅是)[^，。！？!?]{0,16}?更是/g;

export function detectNotButTrio(text) {
  if (!text) return [];
  const hits = [];
  let m;
  while ((m = NOT_BUT_RE.exec(text)) !== null) hits.push({ type: '不是A而是B', a: m[1], b: m[2], text: m[0] });
  while ((m = NNY_RE.exec(text)) !== null) hits.push({ type: 'NNY变体', text: m[0] });
  while ((m = BUTH_RE.exec(text)) !== null) hits.push({ type: '不仅是A更是B', text: m[0] });
  return hits;
}

// 三毒确定性修复：
// - NNY 变体（"不是X。不是Y。只是Z。"）→ 直接留"只是Z。"
// - "不是A而是B"：保守策略——不强行改写（避免误伤真人判断句），仅当 A 为空泛靶子词时删 A 留 B
const EMPTY_TARGET_WORDS = ['工具', '方法', '效率', '形式', '表面', '手段', '一种', '某个'];
function stripNotButTrio(text) {
  if (!text) return text;
  let s = text;
  // NNY 变体：提取"只(是|有)Z"保留
  s = s.replace(NNY_RE, (full, _1, _2, z) => `只是${z}。`);
  // "不是A而是B"：若 A 含空泛靶子词，则删 A 留 B（假靶子毒）
  s = s.replace(NOT_BUT_RE, (full, a, b) => {
    if (EMPTY_TARGET_WORDS.some(w => a.includes(w))) return b; // 假靶子 → 直接 B
    return full; // 否则保留（可能是真对比，不误伤）
  });
  return s;
}

// ---------- 7) 扩展禁用词净化（含自问自答框架删除 + 你以为A实际上B 修复） ----------
function stripExtBanned(text) {
  if (!text) return text;
  let s = text;
  s = s.replace(YOU_THINK_RE, '');                    // "你以为A实际上B" → 留 B
  for (const [k, v] of Object.entries(EXT_BANNED_REPLACE)) s = s.split(k).join(v);
  return s;
}

// ==================== 检测函数（v2 继承 + v3 扩展） ====================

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

export function extBannedCount(text) {
  if (!text) return 0;
  let n = 0;
  for (const w of EXT_BANNED) if (text.includes(w)) n++;
  return n;
}

export function punctViolationCount(text) {
  if (!text) return 0;
  let n = 0;
  n += (text.match(/：/g) || []).length;
  n += (text.match(/——/g) || []).length;
  n += (text.match(/[“”]/g) || []).length;
  return n;
}

// 原创度启发式评分（0~1）：以"真人经验腔"为底，扣 AI 套话/高频词/结构套路/扩展禁用词/标点/三毒，
// 加 具体数字/第一人称/提问/在地感/口语化词组 加权。
export function estimateOriginality(title, paras) {
  const arr = Array.isArray(paras) ? paras : [paras];
  const full = [title || '', ...arr].join(' ');
  let score = 0.88;
  score -= Math.min(aiTellCount(full) * 0.05, 0.35);     // 每个 AI 套话 -0.05（封顶 -0.35）
  score -= Math.min(aiVocabCount(full) * 0.06, 0.24);    // 每个 AI 高频词 -0.06（封顶 -0.24）
  score -= Math.min(structuralHitCount(full).length * 0.04, 0.20); // 每个结构套路 -0.04（封顶 -0.20）
  score -= Math.min(extBannedCount(full) * 0.04, 0.20);   // v3：每个扩展禁用词 -0.04（封顶 -0.20）
  score -= Math.min(punctViolationCount(full) * 0.03, 0.15); // v3：每处标点违规 -0.03（封顶 -0.15）
  score -= Math.min(detectNotButTrio(full).length * 0.05, 0.20); // v3：每个三毒命中 -0.05（封顶 -0.20）
  if (/\d/.test(full)) score += 0.03;                    // 具体数字 → 更像真人经验
  if (/[我我们咱俺]/.test(full)) score += 0.02;           // 第一人称视角
  if (arr.some(p => /[?？]/.test(p || ''))) score += 0.03; // 结尾提问（互动信号）
  if (/[家园基地农场生态田蒋巷]/.test(full)) score += 0.01; // 在地感
  // v3：口语化词组加分（说真的/其实吧/你想想看/我跟你说 等 → 活人感）
  if (/(说真的|其实吧|你想想看|我跟你说|怎么说呢|说实话)/.test(full)) score += 0.02;
  return Math.max(0, Math.min(1, score));
}

// v2 去味：剥离 AI 套话，顺手清理粘连标点/空格（确定性，不碰结构，避免误伤）
export function stripTells(text) {
  if (!text) return text;
  let s = text;
  s = s.replace(/随着[^，。！？!?]*?的发展/g, ''); // "随着XX的发展" 整段摘除
  for (const [k, v] of Object.entries(TELL_REPLACE)) s = s.split(k).join(v);
  s = s.replace(/\s{2,}/g, ' ').replace(/[，,]\s*[，,]/g, '，').replace(/\s+([。！？!?])/g, '$1').trim();
  return s;
}

// v3 串联净化：剥离套话 → 修扩展禁用词 → 修标点 → 修三毒，确定性、可重入
export function cleanText(text) {
  if (!text) return text;
  let s = stripTells(text);
  s = stripExtBanned(s);
  s = fixPunctuation(s);
  s = stripNotButTrio(s);
  // 清理因删除产生的残留标点/空格
  s = s.replace(/\s{2,}/g, ' ').replace(/[，,。]\s*[，,。]/g, '，').replace(/\s+([。！？!?])/g, '$1').trim();
  return s;
}

// 兜底净化：若原创度 < 阈值，对标题+正文净化；否则原样返回（保证确定性、可重入）
export function ensureOriginal(content, threshold = 0.7) {
  const title = content.title || '';
  const paragraphs = Array.isArray(content.paragraphs) ? content.paragraphs : [];
  if (estimateOriginality(title, paragraphs) >= threshold) return content;
  return {
    ...content,
    title: cleanText(title),
    paragraphs: paragraphs.map(p => cleanText(p))
  };
}

// ==================== v3 新增：四层自检 L1-L4 质检报告 ====================
// 返回结构：{ score, L1:{pass, details}, L2:{pass, details}, L3:{pass, details}, L4:{pass, details}, summary }
export function selfCheckReport(title, paras, threshold = 0.7) {
  const arr = Array.isArray(paras) ? paras : [paras];
  const full = [title || '', ...arr].join(' ');

  // L1 硬性规则（自动扫描层）
  const l1 = { pass: true, details: {} };
  const bannedHits = extBannedCount(full);
  const punctHits = punctViolationCount(full);
  const trioHits = detectNotButTrio(full);
  const structHits = structuralHitCount(full);
  l1.details.bannedWords = bannedHits;
  l1.details.punctViolation = punctHits;
  l1.details.notButTrio = trioHits.length;
  l1.details.structTells = structHits.length;
  l1.pass = bannedHits === 0 && punctHits === 0 && trioHits.length === 0 && structHits.length === 0;

  // L2 风格一致性（模式匹配层）
  const l2 = { pass: true, details: {} };
  const hasQuestion = arr.some(p => /[?？]/.test(p || ''));
  const hasFirstPerson = /[我我们咱俺]/.test(full);
  const hasColloq = /(说真的|其实吧|你想想看|我跟你说|怎么说呢|说实话)/.test(full);
  l2.details.openingHook = hasQuestion || hasFirstPerson; // 有代入感开头
  l2.details.rhythm = arr.some(p => p && p.length > 0);  // 有段落参差（基础）
  l2.details.colloqUsed = hasColloq;
  l2.details.punctClean = punctHits === 0;
  l2.pass = l2.details.openingHook && l2.details.punctClean && (l2.details.colloqUsed || hasFirstPerson);

  // L3 内容质量（深度审查层，启发式近似）
  const l3 = { pass: true, details: {} };
  l3.details.hasNumber = /\d/.test(full);
  l3.details.hasLocal = /[家园基地农场生态田蒋巷]/.test(full);
  l3.details.hasViewpoint = hasFirstPerson || /(我觉得|我以为|说实话|其实)/.test(full);
  l3.pass = l3.details.hasViewpoint; // 至少有立场/观点

  // L4 活人感终审（综合评分）
  const score = estimateOriginality(title, arr);
  const l4 = { pass: score >= threshold, details: { score } };

  const summary = (l1.pass && l2.pass && l3.pass && l4.pass) ? '4层全部通过' : '存在需返工层';
  return { score, L1: l1, L2: l2, L3: l3, L4: l4, summary };
}
