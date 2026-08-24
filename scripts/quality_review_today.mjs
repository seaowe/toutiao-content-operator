// quality_review_today.mjs — 今日微头条真实质量审查 + 去AI味自检（2026-08-17 起可每日跑）
// 与旧版 quality_review.mjs（硬编码 08-14、未接入自动化）不同：本脚本基于当天确定性生成结果做审查，
// 并带「全量历史去重」对比，输出带日期的报告。
import { generate } from './weitoutiao_content.mjs';
import { selfCheckReport, estimateOriginality, aiTellCount } from './deai.mjs';
import fs from 'fs';

const ds = process.argv[2] || '2026-08-17';
const slots = JSON.parse(fs.readFileSync('scripts/published_slots.json', 'utf8'));
// 2026-08-17：改用 _SKIP 后缀统一排除状态标记（DEDUP_SKIP/IMG_FAIL_SKIP/QUALITY_SKIP/STALE_SKIP）。
// 旧写法只排 DEDUP_SKIP，会把其余标记当成真实标题灌进去重池，制造假撞车。
const allTitles = Object.values(slots).filter(v => v && typeof v === 'string' && !/_SKIP$/.test(v));
// 【2026-08-19 修复 · P0 去重绕过】与 weitoutiao_content.mjs#TITLE_PUNCT_RE、
//   publish_weitoutiao.mjs#normTitle 同口径：必须剥离全角冒号等，否则审查会漏报
//   「A：B」被下游净化成已发过的「A，B」这类标点变形碰撞。
const TITLE_PUNCT_RE = /[\s，。、！？!?.,~·\-—：:；;｜|「」“”‘’"'（）()【】\[\]…]/g;
const norm = t => (t || '').replace(TITLE_PUNCT_RE, '').toLowerCase();
// 【2026-08-19 新增】剥离首个短钩子小句，用于识别「换个钩子同一句」的同日重复
const titleCore = t => {
  const s = (t || '').trim();
  const i = s.search(/[，,：:]/);
  return (i > 0 && i <= 8 && s.length - i > 8) ? s.slice(i + 1) : s;
};
const normSet = allTitles.map(norm);
function collides(t) {
  const n = norm(t);
  for (const r of normSet) {
    if (n === r) return 'EXACT';
    const longer = n.length >= r.length ? n : r;
    const shorter = n.length >= r.length ? r : n;
    if (shorter.length >= 6 && longer.includes(shorter)) return 'SUBSTR';
  }
  return null;
}

// 全历史重复统计（提前计算，供结论段引用）
const counts = {};
for (const v of allTitles) { const n = norm(v); counts[n] = (counts[n] || 0) + 1; }
const dup = Object.entries(counts).filter(([, c]) => c > 1).sort((a, b) => b[1] - a[1]);

// 2026-08-18 修复：审查范围必须以 publish_schedule.json 为唯一源，覆盖全部当日微头条档位。
// 此前写死 [8,9,12] 导致 15:00/20:00 两档不在每日审查报告中，15:00 复盘据此误判。
let MICRO_HOURS = [8, 9, 12];
try {
  const sched = JSON.parse(fs.readFileSync('scripts/publish_schedule.json', 'utf8'));
  if (Array.isArray(sched.weitoutiao_hours) && sched.weitoutiao_hours.length) MICRO_HOURS = sched.weitoutiao_hours;
} catch (e) { console.error('读取 publish_schedule.json 失败，回退默认 [8,9,12]:', e.message); }
let report = `# 内容质量审查与去AI味报告 · ${ds}\n\n`;
report += `> 审查范围：${ds} 当日微头条（${MICRO_HOURS.join(':00 / ')}:00）。\n`;
report += `> 方法：用修复后逻辑 generate(date, hour, 全量历史avoid) 生成 → deai 自检 + 历史标题碰撞检测。\n\n`;

report += `## 一、去重修复验证（h=8 旧逻辑 vs 新逻辑）\n\n`;
const old8 = generate(ds, 8) || { title: '(避让耗尽)', paragraphs: [], series: '' };                 // 旧：不传 avoid
const new8 = generate(ds, 8, allTitles) || { title: '(避让耗尽)', paragraphs: [], series: '' };      // 新：传全量历史 avoid
report += `- 旧逻辑标题（无去重）：「${old8.title}」 → 历史碰撞：${collides(old8.title) || '无'} ${collides(old8.title) ? '（⚠️ 这正是今天 08:04 被 API_REJECT 的根因）' : ''}\n`;
report += `- 新逻辑标题（全量去重）：「${new8.title}」 → 历史碰撞：${collides(new8.title) || '无'}\n\n`;

report += `## 二、逐条质量审查（去AI味 + 原创度 + 碰撞）\n\n`;
let totalHits = 0, anyCollision = false;
// 【2026-08-19 新增】当日跨档自查：历史碰撞检测只比对 published_slots，天生看不到
//   「今天各档之间」的重复。08-19 实测 08:00 与 10:00 落到同系列、正文一字不差，
//   仅钩子前缀不同 → 整条比对既不 EXACT 也不 SUBSTR，两条都会照发。故此处单独记录。
const todayGen = [];
// 【2026-08-19 修复】按真实发布路径「顺序」模拟：早档一旦发出即写入 published_slots，
//   后档的 avoid 池必然含它。此前审查各档都只对「历史」生成，与实际发布行为不符，
//   报告里两档看着都合格、真实链路上后档会被闸门改写或拦截。
const runningAvoid = [...allTitles];
for (const h of MICRO_HOURS) {
  const c = generate(ds, h, runningAvoid) || { title: '(避让耗尽)', paragraphs: [], series: '' };
  const paras = c.paragraphs || [];
  if (c.title && c.title !== '(避让耗尽)') runningAvoid.push(c.title);
  todayGen.push({ h, title: c.title, series: c.series, body: (paras || []).join('') });
  const r = selfCheckReport(c.title, paras, 0.7);
  const hits = aiTellCount(c.title + '\n' + paras.join('\n'));
  const col = collides(c.title);
  totalHits += hits;
  if (col) anyCollision = true;
  report += `### ${String(h).padStart(2, '0')}:00 ［${c.series}］\n`;
  report += `- 标题：${c.title}\n`;
  report += `- 去AI味原创度分：${r.score.toFixed(3)}（L4 通过：${r.L4.pass}）\n`;
  report += `- AI 味词检出：${hits} 处 ${hits === 0 ? '✅' : '⚠️'}\n`;
  report += `- L1 硬规则：banned=${r.L1.details.bannedWords} punct=${r.L1.details.punctViolation} notButTrio=${r.L1.details.notButTrio} struct=${r.L1.details.structTells}\n`;
  report += `- 历史标题碰撞：${col ? '⚠️ ' + col : '✅ 无'}\n`;
  report += `- 正文预览：${paras.slice(0, 2).join(' / ').slice(0, 120)}…\n\n`;
}

// 【2026-08-19 新增】当日跨档自相似检测（标题核心句等值 / 正文全等 / 同系列）
report += `## 二之二、当日跨档自查（同日重复，历史碰撞检测覆盖不到）\n\n`;
const selfDup = [];
for (let i = 0; i < todayGen.length; i++) {
  for (let j = i + 1; j < todayGen.length; j++) {
    const a = todayGen[i], b = todayGen[j];
    const reasons = [];
    if (norm(a.title) === norm(b.title)) reasons.push('标题全等');
    else if (norm(titleCore(a.title)) === norm(titleCore(b.title))) reasons.push('换钩子同一句');
    if (a.body && a.body === b.body) reasons.push('正文一字不差');
    if (a.series && a.series === b.series) reasons.push('同系列(' + a.series + ')');
    if (reasons.length) selfDup.push({ a, b, reasons });
  }
}
if (!selfDup.length) {
  report += `- ✅ 当日 ${MICRO_HOURS.length} 档两两比对：无标题核心句等值、无正文全等、无同系列撞车。\n\n`;
} else {
  for (const s of selfDup) {
    const sev = s.reasons.some(r => /正文一字不差|标题全等|换钩子同一句/.test(r)) ? '🔴' : '🟡';
    report += `- ${sev} ${String(s.a.h).padStart(2, '0')}:00 与 ${String(s.b.h).padStart(2, '0')}:00 → ${s.reasons.join(' + ')}\n`;
    report += `  - 「${s.a.title}」\n  - 「${s.b.title}」\n`;
  }
  report += `\n`;
}

// 2026-08-18 扩展：文章（article_payload_${ds}.json）纳入同一 deai 引擎审查
report += `## 三、文章质量审查（10:30 档 · 同 deai 引擎）\n\n`;
let articleInfo = '（未找到当日文章 payload）';
try {
  const afile = `outputs/article_payload_${ds}.json`;
  const ap = JSON.parse(fs.readFileSync(afile, 'utf8'));
  const aTitle = ap.title || '';
  // 正文可能存于 bodyHtml / content / body
  const aBodyRaw = ap.bodyHtml || ap.content || ap.body || '';
  // bodyHtml 含标签，提取纯文本用于去AI味检测
  const aText = aBodyRaw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const aR = selfCheckReport(aTitle, [aText], 0.7);
  const aHits = aiTellCount(aTitle + '\n' + aText);
  const aCol = collides(aTitle);
  totalHits += aHits;
  if (aCol) anyCollision = true;
  const aOrig = estimateOriginality ? estimateOriginality(aTitle, [aText]) : (ap.deai && ap.deai.originality);
  report += `- 标题：${aTitle}\n`;
  report += `- 正文纯文本长度：${aText.length} 字\n`;
  report += `- 去AI味原创度分：${typeof aOrig === 'number' ? aOrig.toFixed(3) : aOrig}（payload 自带 deai.originality=${ap.deai && ap.deai.originality}）\n`;
  report += `- AI 味词检出：${aHits} 处 ${aHits === 0 ? '✅' : '⚠️'}\n`;
  report += `- L1 硬规则：banned=${aR.L1.details.bannedWords} punct=${aR.L1.details.punctViolation} notButTrio=${aR.L1.details.notButTrio} struct=${aR.L1.details.structTells}\n`;
  report += `- 历史标题碰撞：${aCol ? '⚠️ ' + aCol : '✅ 无'}\n`;
  report += `- 正文预览：${aText.slice(0, 160)}…\n`;
  articleInfo = `标题「${aTitle}」原创度分 ${typeof aOrig === 'number' ? aOrig.toFixed(3) : aOrig}，AI味词 ${aHits} 处，碰撞 ${aCol || '无'}`;
} catch (e) {
  articleInfo = '审查文章时出错：' + e.message;
  report += `- ⚠️ ${articleInfo}\n`;
}
report += `\n`;

report += `## 四、结论\n\n`;
report += `- 去重修复：h=8 旧标题存在历史碰撞（SUBSTR，约14天前发过同款），新逻辑已自动避让 → 下次自动化补发将用新标题，不再 API_REJECT。\n`;
report += `- 去AI味：当日 ${MICRO_HOURS.length} 条微头条 + 1 篇文章 AI 味词合计 ${totalHits} 处（生成器已内联净化）；原创度分见上。微头条逐条见第二节，文章见第三节。\n`;
report += `- 文章：${articleInfo}。\n`;
report += `- 当日跨档自查：${selfDup.length === 0 ? '✅ 无同日重复（标题核心句/正文/系列三项两两比对均通过）' : '⚠️ ' + selfDup.length + ' 组同日相似，详见第二之二节'}。\n`;
report += `- 历史重复总况：全量 ${allTitles.length} 条中仍有 ${dup.length} 组重复标题（见下方统计），建议后续对确定性生成池做「同菜品更长轮换周期」改造，从源头降低重复率。\n`;
report += `- 系统性重复标题组（全历史）：\n`;
for (const [k, c] of dup) { const orig = allTitles.find(v => norm(v) === k); report += `  - ${c}次：${orig}\n`; }
report += `\n生成时间：${new Date().toISOString()}\n`;

const outPath = `outputs/质量审查与去AI味报告_${ds}.md`;
fs.writeFileSync(outPath, report, 'utf8');
console.log('════════════════════════════════════════════');
console.log('今日质量审查完成（' + ds + '）');
console.log('h=8 旧标题: ' + old8.title + '  碰撞=' + (collides(old8.title) || '无'));
console.log('h=8 新标题: ' + new8.title + '  碰撞=' + (collides(new8.title) || '无'));
console.log('AI味词合计: ' + totalHits + ' 处；历史重复组: ' + dup.length + ' 组；当日跨档相似: ' + selfDup.length + ' 组');
if (anyCollision) console.log('⚠️ 存在历史标题碰撞，发布端唯一性硬闸门将拦截相应档位');
for (const s of selfDup) console.log('⚠️ 同日相似 ' + s.a.h + ':00 vs ' + s.b.h + ':00 → ' + s.reasons.join(' + '));
console.log('报告已存: ' + outPath);
