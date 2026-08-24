#!/usr/bin/env node
/**
 * 头条号发布频率自动调频器
 * ----------------------------------------------------------------------------
 * 依据每日 15:00 复盘产出的 daily_snapshot_*.json，按规则矩阵调整发布量。
 * 这是首席策划师(用户)于 2026-07-27 明确授权的"按数据复盘调整发布量"决策机制——
 * 本脚本把决策变成确定性规则，避免拍脑袋。
 *
 * 消费方：scripts/publish_schedule.json 的 weitoutiao_hours / article_slots。
 * 护栏：微头条[3,10]、文章[1,5]；步长≤1；时段只从"有展现窗"取；内容规则不改。
 *
 * 用法：
 *   node scripts/adjust_frequency.mjs           实际调整（写回 publish_schedule.json）
 *   node scripts/adjust_frequency.mjs --dry-run 仅输出决策，不落盘
 * ----------------------------------------------------------------------------
 */
import fs from 'fs';
import path from 'path';

const ROOT = 'C:/Users/Administrator/WorkBuddy/Claw';
const ANALYTICS = path.join(ROOT, 'outputs/analytics');
const SCHED_FILE = path.join(ROOT, 'scripts/publish_schedule.json');
const PAUSE_FILE = path.join(ROOT, 'scripts/PAUSE_PUBLISH');
const STATE_FILE = path.join(ANALYTICS, 'freq_state.json');
const LOG_FILE = path.join(ANALYTICS, '频率调整日志.md');

const DRY = process.argv.includes('--dry-run');

// ---------- 护栏常量（可调） ----------
const BOUNDS = { microMin: 3, microMax: 10, articleMin: 1, articleMax: 5, step: 1 };
// 信用分下降即判罚信号 → 熔断
const DOWN_ZERO_STREAK = 7;     // 当前档位下连续 0 阅读天数 → 降频养号
const DOWN_IMP_DROP = 0.40;     // 展现较上日腰斩比例 → 降一档
const UP_BREAK_ZERO_STREAK = 3; // 连续破 0 阅读天数 → 加码
const MIN_DAYS_BEFORE_DOWN = 3;// 新档位需观察满 N 天才允许降（防止新配置首日误降）

// 时段优先级（优→劣，依据 07-25 结算分时展现）：只从有展现窗取，绝不补死窗(5/17/22等)
const MICRO_PRIORITY = [12, 8, 20, 15, 18, 9, 11, 21, 13, 14, 16, 19];
const ARTICLE_SLOT_PRIORITY = [6, 5, 10, 9, 7, 4]; // 4→08:30 5→10:30 6→12:30 7→14:30 9→18:30 10→20:30

function slotToTime(s) { return `${String(s * 2).padStart(2, '0')}:30`; }
function parseCtr(c) { const m = String(c).match(/[\d.]+/); return m ? parseFloat(m[0]) : 0; }

// ---------- 读取最新两个快照 ----------
function loadSnapshots() {
  const files = fs.readdirSync(ANALYTICS)
    .filter(f => /^daily_snapshot_\d{4}-\d{2}-\d{2}\.json$/.test(f))
    .sort(); // 文件名升序 = 日期升序
  const latest = files.length ? JSON.parse(fs.readFileSync(path.join(ANALYTICS, files[files.length - 1]), 'utf8')) : null;
  const prev = files.length > 1 ? JSON.parse(fs.readFileSync(path.join(ANALYTICS, files[files.length - 2]), 'utf8')) : null;
  return { latest, prev, latestFile: files[files.length - 1] };
}

// 连续 0 阅读 / 破 0 阅读 天数（从最新向前数）
function computeStreaks(snaps) {
  let zero = 0, brk = 0;
  for (let i = snaps.length - 1; i >= 0; i--) {
    const r = snaps[i].overall?.reads ?? 0;
    if (r > 0) { brk++; zero = 0; }
    else { zero++; brk = 0; }
  }
  return { zero, brk };
}

function loadState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); }
  catch { return { tier: '', days_under_tier: 0, lastDecision: '', updated_at: '' }; }
}
function saveState(s) { fs.writeFileSync(STATE_FILE, JSON.stringify(s, null, 2)); }

function currentTierLabel(micro, article) { return `${micro}微+${article}文`; }

function buildArrays(microN, articleN,養号 = false) {
  let microHours, articleSlots;
  if (養号) {
    microHours = MICRO_PRIORITY.slice(0, 3);     // 12,8,20
    articleSlots = [7];                           // 14:30 精品原创
  } else {
    microHours = MICRO_PRIORITY.slice(0, Math.max(BOUNDS.microMin, Math.min(BOUNDS.microMax, microN)));
    articleSlots = ARTICLE_SLOT_PRIORITY.slice(0, Math.max(BOUNDS.articleMin, Math.min(BOUNDS.articleMax, articleN)));
  }
  return { microHours, articleSlots };
}

function appendLog(entry) {
  const head = fs.existsSync(LOG_FILE) ? '' : '# 头条号发布频率调整日志\n\n';
  fs.writeFileSync(LOG_FILE, head + entry + '\n', { flag: 'a' });
}

// ---------- 主流程 ----------
function main() {
  const { latest, prev, latestFile } = loadSnapshots();
  if (!latest) { console.log('[adjust] 无快照数据，无法决策，维持当前配置'); return; }

  const ov = latest.overall || {};
  const inc = latest.income || {};
  const reads = ov.reads ?? 0;
  const credit = ov.credit_score ?? 100;
  const prevCredit = prev?.overall?.credit_score ?? credit;
  const impressions = ov.impressions ?? 0;
  const prevImpressions = prev?.overall?.impressions ?? impressions;
  const impDrop = prevImpressions > 0 ? (prevImpressions - impressions) / prevImpressions : 0;

  // 读全部快照算连续天数
  const allSnaps = fs.readdirSync(ANALYTICS)
    .filter(f => /^daily_snapshot_\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort()
    .map(f => JSON.parse(fs.readFileSync(path.join(ANALYTICS, f), 'utf8')));
  const { zero: zeroStreak, brk: brkStreak } = computeStreaks(allSnaps);
  const zeroFloor = inc.consecutive_zero_days_min ?? 0;
  const effZeroStreak = Math.max(zeroStreak, zeroFloor);

  // 当前配置
  const sched = JSON.parse(fs.readFileSync(SCHED_FILE, 'utf8'));
  const curMicro = sched.weitoutiao_hours?.length ?? 0;
  const curArticle = sched.article_slots?.length ?? 0;
  const curTier = currentTierLabel(curMicro, curArticle);

  // 状态：当前档位已观察天数
  const state = loadState();
  if (state.tier === curTier) state.days_under_tier = (state.days_under_tier || 0) + 1;
  else { state.tier = curTier; state.days_under_tier = 1; }

  // ---------- 放量新档保护（修复 08-06 反噬 bug）----------
  // 设计：effective_from(2026-08-06) 启用的"放量档"(6微+3文)是用户明确授权的主动扩容，
  // 其降频护栏必须按"放量档自身观察窗口"计，而非继承养号期被历史0阅读连击污染的计数。
  // 旧逻辑：08-05 复盘读 pre-放量快照→历史0阅读连击(24天)+被08-05 ramp泄漏虚增的观察天数(3)
  //         直接在 08-06 放量首日触发 DOWN→养号，等于把刚启动的放量计划当天腰斩。
  // 修复：放量档已激活(effective_from<=今天)时，观察天数改算 effective_from 至今的自然天数(>=1)，
  //       历史 effZeroStreak 不得用于评判该新档位；须放量独立观察满 MIN_DAYS_BEFORE_DOWN(3)天才允许降。
  const LEGACY_MICRO = 3, LEGACY_ARTICLE = 1;
  const isRampMode = curMicro > LEGACY_MICRO || curArticle > LEGACY_ARTICLE;
  const effFrom = sched.effective_from;
  const todayStr = new Date().toISOString().slice(0, 10);
  const rampActive = !!effFrom && effFrom <= todayStr;
  let rampObsDays = state.days_under_tier;
  let rampJustActivated = false;
  if (isRampMode && rampActive) {
    const daysSinceEff = Math.max(1, Math.ceil((new Date(todayStr) - new Date(effFrom)) / 86400000) + 1);
    // 若继承的计数明显大于"放量实际开启天数"，说明被 ramp 泄漏污染 → 以真实开窗为准并标记
    if (state.days_under_tier > daysSinceEff + 1) { rampJustActivated = true; }
    rampObsDays = daysSinceEff;
    state.days_under_tier = daysSinceEff; // 纠正受污染计数
    state.tier = curTier;
  }

  // ---------- 决策矩阵 ----------
  let decision = 'HOLD', action = '维持', reason = '', 養号 = false;
  let tgtMicro = curMicro, tgtArticle = curArticle;

  if (credit < prevCredit) {
    // 信用分下降 = 判罚信号，立即熔断
    decision = 'PAUSE'; reason = `信用分 ${prevCredit}→${credit} 下降，疑似判罚，立即熔断全停`;
  } else if (effZeroStreak >= DOWN_ZERO_STREAK && !isRampMode && state.days_under_tier >= MIN_DAYS_BEFORE_DOWN) {
    // 放量档豁免：其降频须按自身观察窗口(rampObsDays)计，历史0阅读连击不污染
    decision = 'DOWN'; 養号 = true; tgtMicro = 3; tgtArticle = 1; action = '降频→养号';
    reason = `当前档位连续 ${effZeroStreak} 天 0 阅读（已观察 ${state.days_under_tier} 天），转养号模式(3微+1文)`;
  } else if (effZeroStreak >= DOWN_ZERO_STREAK && isRampMode && rampObsDays >= MIN_DAYS_BEFORE_DOWN) {
    decision = 'DOWN'; 養号 = true; tgtMicro = 3; tgtArticle = 1; action = '降频→养号';
    reason = `放量档连续 ${effZeroStreak} 天 0 阅读（放量独立观察 ${rampObsDays} 天满 ${MIN_DAYS_BEFORE_DOWN} 天护栏），转养号模式(3微+1文)`;
  } else if (impDrop >= DOWN_IMP_DROP && reads === 0 && curMicro + curArticle > BOUNDS.microMin + BOUNDS.articleMin && !isRampMode && state.days_under_tier >= MIN_DAYS_BEFORE_DOWN) {
    decision = 'DOWN';
    if (curMicro > BOUNDS.microMin) tgtMicro = curMicro - 1;
    else if (curArticle > BOUNDS.articleMin) tgtArticle = curArticle - 1;
    action = '降一档'; reason = `展现较上日降 ${(impDrop * 100).toFixed(0)}% 且仍 0 阅读，降一档(${tgtMicro}微+${tgtArticle}文)`;
  } else if (impDrop >= DOWN_IMP_DROP && reads === 0 && curMicro + curArticle > BOUNDS.microMin + BOUNDS.articleMin && isRampMode && rampObsDays >= MIN_DAYS_BEFORE_DOWN) {
    decision = 'DOWN';
    if (curMicro > BOUNDS.microMin) tgtMicro = curMicro - 1;
    else if (curArticle > BOUNDS.articleMin) tgtArticle = curArticle - 1;
    action = '降一档'; reason = `展现较上日降 ${(impDrop * 100).toFixed(0)}% 且仍 0 阅读，降一档(${tgtMicro}微+${tgtArticle}文)`;
  } else if (brkStreak >= UP_BREAK_ZERO_STREAK) {
    decision = 'UP';
    if (curMicro < BOUNDS.microMax) tgtMicro = curMicro + 1;
    else if (curArticle < BOUNDS.articleMax) tgtArticle = curArticle + 1;
    action = '加码'; reason = `连续 ${brkStreak} 天单篇破 0 阅读，加码(${tgtMicro}微+${tgtArticle}文)`;
  } else {
    let rampNote = '';
    if (isRampMode && rampActive) {
      rampNote = rampJustActivated
        ? `（放量首日保护：历史0阅读连击+ramp泄漏污染计数已纠正为放量实际开窗${rampObsDays}天，不触发降频）`
        : `（放量档独立观察${rampObsDays}天<${MIN_DAYS_BEFORE_DOWN}天护栏，历史0阅读连击不污染）`;
    }
    decision = 'HOLD'; reason = `数据无明确恶化/改善信号（阅读=${reads}, 信用分=${credit}, 连续0阅读=${effZeroStreak}天, 当前档位观察${state.days_under_tier}天），维持 ${curTier}${rampNote}`;
  }

  const tgtTier = currentTierLabel(tgtMicro, tgtArticle);
  const changed = (tgtMicro !== curMicro) || (tgtArticle !== curArticle) || decision === 'PAUSE';

  console.log(`[adjust] 数据日快照: ${latestFile}`);
  console.log(`[adjust] 信号: 阅读=${reads} CTR=${parseCtr(ov.ctr)}% 信用分=${credit}(上日${prevCredit}) 展现=${impressions}(环比${(impDrop*100).toFixed(0)}%) 连续0阅读=${effZeroStreak}天 连续破0=${brkStreak}天`);
  console.log(`[adjust] 当前档位: ${curTier}（已观察 ${state.days_under_tier} 天）`);
  console.log(`[adjust] 决策: ${decision} → ${action} ${changed ? `(${curTier} → ${tgtTier})` : '(不变)'} | ${reason}`);

  if (DRY) { console.log('[adjust] --dry-run 未落盘'); return; }
  if (!changed) {
    saveState(state);
    appendLog(`- **${new Date().toISOString()}** ｜ 决策=HOLD(维持) ｜ ${curTier}（不变） ｜ 信用分${prevCredit}→${credit} ｜ 展现${prevImpressions}→${impressions} ｜ 0阅读连${effZeroStreak}天/破0连${brkStreak}天 ｜ ${reason}`);
    console.log(`[adjust] 已记录至 ${LOG_FILE}`);
    return;
  }

  // ---------- 落盘 ----------
  if (decision === 'PAUSE') {
    if (!fs.existsSync(PAUSE_FILE)) fs.writeFileSync(PAUSE_FILE, `auto-pause by adjust_frequency @ ${new Date().toISOString()}\n原因: ${reason}\n`);
    console.log('[adjust] 已建 PAUSE_PUBLISH 熔断标记，全部发布停止');
  } else {
    const { microHours, articleSlots } = buildArrays(tgtMicro, tgtArticle, 養号);
    sched.weitoutiao_hours = microHours;
    sched.article_slots = articleSlots;
    sched.last_adjusted = new Date().toISOString();
    sched.freq_decision = decision;
    sched.freq_reason = reason;
    // effective_from 尊重用户设定的未来生效日期（如放量切换日）：仅当未设置或早于基准日(2026-07-28)时才重置，
    // 若 effective_from 为未来日期（>=2026-07-28 且尚未到达），保留之，由发布脚本按 legacy/新档切换，避免破坏"明天开始放量"语义。
    if (!sched.effective_from || sched.effective_from < '2026-07-28') sched.effective_from = '2026-07-28';
    fs.writeFileSync(SCHED_FILE + '.bak', JSON.stringify(JSON.parse(fs.readFileSync(SCHED_FILE, 'utf8')), null, 2));
    fs.writeFileSync(SCHED_FILE, JSON.stringify(sched, null, 2));
    console.log(`[adjust] 已写回: 微头条[${microHours.join(',')}] 文章slots[${articleSlots.join(',')}]=${articleSlots.map(slotToTime).join('/')}`);
  }

  saveState(state);
  const ts = new Date().toISOString();
  appendLog(`- **${ts}** ｜ 决策=${decision}(${action}) ｜ ${curTier}→${tgtTier} ｜ 信用分${prevCredit}→${credit} ｜ 0阅读连${effZeroStreak}天/破0连${brkStreak}天 ｜ ${reason}`);
  console.log(`[adjust] 已记录至 ${LOG_FILE}`);
}

main();
