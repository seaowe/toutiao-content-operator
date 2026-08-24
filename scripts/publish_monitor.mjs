#!/usr/bin/env node
/**
 * 国鸿头条号 · 发文核查 + 自愈 + 通知
 *
 * 职责（单点闭环，对齐用户要求“卡发文节点核查有没实现，如果正常就发个信息通知，如果没发则继续完成任务”）：
 *   1) 核查：遍历今日所有“应发”节点（整点微头条 0-23、半点文章 0:30-22:30），依据台账判定是否真实发布。
 *   2) 自愈：发现缺失节点 → 调用对应发布脚本补齐（发布脚本自带幂等锁与登录态恢复，绝不重复）。
 *   3) 通知：正常 → 输出 ✅ 通知；异常 → 输出 ⚠️ 告警并继续自愈（下次核查 10 分钟内复核）。
 *
 * 触发方式（建议）：
 *   - Windows SYSTEM 任务（每 10 分钟兜底，锁屏/注销也跑）→ 静默核查+自愈+写文件。
 *   - WorkBuddy 自动化「国鸿头条号发文核查通知」（每 30 分钟）→ 输出即发给用户的“信息通知”。
 *   两者都跑本脚本，幂等无副作用。
 */
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { ensureEdgeWarm } from './edge_keepalive.mjs';

const ROOT = 'C:/Users/Administrator/WorkBuddy/Claw';
const OUT = path.join(ROOT, 'outputs');
const NODE = 'C:/Users/Administrator/.workbuddy/binaries/node/versions/22.22.2/node.exe';
const WT_SLOTS = path.join(ROOT, 'scripts', 'published_slots.json');
const ART_LEDGER = path.join(OUT, 'published_articles.json');

const SLOTS = [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22];
const SLOT_TIMES = ['00:30', '02:30', '04:30', '06:30', '08:30', '10:30', '12:30', '14:30', '16:30', '18:30', '20:30', '22:30'];

function todayStr(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
function loadJSON(p, def) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return def; } }
function pad2(n) { return String(n).padStart(2, '0'); }

const HEAL = !process.argv.includes('--no-heal'); // --no-heal: 仅核查+通知，不触发自愈（用于通知型自动化，避免重复发布）

// 卡点宽限期：节点超过其时刻 GRACE_MS 仍未发布，才判定"缺失"并触发自愈。
// 目的：发布脚本在卡点触发后需 ~15s 落库，若监控在落库前抢跑会误判缺失→误报+延迟自愈。
// 宽限期内一律视为"进行中/将发布"，不抢跑、不误报，让卡点发布先落库。
const GRACE_MS = 2 * 60 * 1000;

// 【2026-08-19 P0】PAUSE_PUBLISH 标记：脚本启动首查，存在则整脚本立即 exit，
// 不做核查、不调发布、不写通知文件。发生重复发布事故时由 AI 手工落标记，全面停摆自愈闸口。
// 与 publish_weitoutiao.mjs 同名标记同位置双保险一致。
// 【2026-08-19 加固 · G9 修复4】自愈前置：触发自愈前先跑 publish_weitoutiao.mjs 的一次"模拟验证"（不写 slots，只核 SPA 回读），
//   避免已发但 local 未登记的漏档触发重复自愈（12:00 档 5 次连发事故的核心触发器）。
// 实现：spawn 调用时传 --dedup-verify-only；脚本内识别该 flag 后仅输出已发/未发/SPA 回读结果，不写任何文件。
const PAUSE_FLAG = path.join(ROOT, 'scripts', 'PAUSE_PUBLISH');
if (fs.existsSync(PAUSE_FLAG)) {
  console.log('[PAUSED] 检测到 PAUSE_PUBLISH 标记 → 监控脚本中止（不自愈、不通知、不写台账）。');
  process.exit(0);
}

// 卡点前预热：保证 9223 就绪（端口未就绪且无发布在途时提前拉起 Edge），使卡点发布无需冷启动。
// 顶层 await（ESM 支持），失败不影响后续核查。
try { await ensureEdgeWarm(); } catch (e) { console.log('[keepalive] 预热异常(忽略，不阻断核查):', e.message); }

  const now = new Date();
  const dateStr = todayStr(now);
  const hour = now.getHours();
  const minute = now.getMinutes();

  // ---------- 1) 计算“应发”节点（按 publish_schedule.json 养号档位，而非全天24小时）----------
  const SCHED_FILE = path.join(ROOT, 'scripts', 'publish_schedule.json');
  let SCHED = { weitoutiao_hours: [8, 12, 20], article_slots: [6] };
  try { SCHED = JSON.parse(fs.readFileSync(SCHED_FILE, 'utf8')); } catch (e) {}
  const wtDue = [];
  for (const h of (SCHED.weitoutiao_hours || [])) if (h <= hour) wtDue.push(h);
  const artDue = [];
  for (const i of (SCHED.article_slots || [])) {
    const sd = new Date(now); sd.setHours(SLOTS[i], 30, 0, 0);
    if (now >= sd) artDue.push(i);
  }

  // 某节点是否已超过宽限期（用于“缺失/失败”判定）
  const wtOverdue = h => { const s = new Date(now); s.setHours(h, 0, 0, 0); return (now - s) > GRACE_MS; };
  const artOverdue = i => { const sd = new Date(now); sd.setHours(SLOTS[i], 30, 0, 0); return (now - sd) > GRACE_MS; };

  // 微头条档「是否已结案」：决定要不要再触发自愈。
  // IMG_FAIL_SKIP 是配图上传失败的暂态标记，必须当缺失（触发自愈+告警），
  // 不能因 key 存在就被误判成成功——否则失败档被静默吞掉、自愈永不触发。
  // DEDUP_SKIP / STALE_SKIP / UNCERTAIN_LOCKED 属终态主动弃档/锁定，重试无意义，按已结案处理不再自愈。
  const isWtDone = v => !!v && v !== 'IMG_FAIL_SKIP';
  // 微头条档「是否真的发出去了」：仅当台账值是真实标题才算已发布。
  // 2026-08-17 修复（防假成功）：此前 published = due - fail，把 DEDUP_SKIP/STALE_SKIP 这类
  // 弃档一并计入"已发布"，会输出「N 条全部正常发布」的假成功通知，掩盖真实断档。
  // 2026-08-18 加固：UNCERTAIN_LOCKED（保存 tried 标题但未确认真发的锁）也按未发布计，复盘准确。
  // 结案 ≠ 已发布，两个语义必须分开，否则复盘拿到的发布数是虚高的。
  const isWtPublished = v => !!v && !/_SKIP$/.test(String(v)) && v !== 'UNCERTAIN_LOCKED';

  // ---------- 2) 核查（含宽限期） ----------
  const wt = loadJSON(WT_SLOTS, {});
  const art = loadJSON(ART_LEDGER, {});
  const wtMissing = wtDue.filter(h => wtOverdue(h) && !isWtDone(wt[dateStr + '-' + pad2(h)]));
  const artMissing = artDue.filter(i => artOverdue(i) && !(art[dateStr + '|' + i] && art[dateStr + '|' + i].ok));

  // ---------- 3) 自愈（有缺失才调用，避免无谓拉起浏览器） ----------
  // 【2026-08-19 加固 · G9 修复4】自愈前置 SPA 回读验证：先让 publish_weitoutiao.mjs 跑一次 --dedup-verify-only，
  //   脚本会在子标签回读「我的微头条」列表，输出「已发/未发/N 条同标题」，不写任何发布状态文件。
  //   这给 monitor 一个独立的平台侧验证，避免依赖 published_slots 的假失败而重复自愈（12:00 档 5 次连发事故的核心触发器）。
  function heal(script) {
    try {
      const r = spawnSync(NODE, [path.join(ROOT, 'scripts', script)], { cwd: ROOT, stdio: 'inherit', timeout: 280000 });
      return r.status === 0;
    } catch (e) { console.log('[monitor] 自愈调用异常:', e.message); return false; }
  }
  // 自愈前置：平台侧独立回读（不写任何文件），为缺失档提供二次确认
  if (wtMissing.length) {
    console.log('[monitor] 自愈前置验证：spa-backlog-check');
    const v = spawnSync(NODE, [path.join(ROOT, 'scripts', 'publish_weitoutiao.mjs'), '--dedup-verify-only', '--verify-date=' + dateStr], { cwd: ROOT, stdio: 'inherit', timeout: 120000 });
    if (v.status !== 0) console.log('[monitor] 前置验证异常(非阻塞):', v.status, (v.stderr || '').slice(0, 200));
  }
  if (wtMissing.length) { console.log('[monitor] 微头条缺失节点 ' + wtMissing.map(pad2).join(':00、') + ':00 → ' + (HEAL ? '触发自愈' : '（--no-heal 模式，跳过自愈，仅告警）')); if (HEAL) heal('publish_weitoutiao.mjs'); }
  if (artMissing.length) { console.log('[monitor] 文章缺失节点 ' + artMissing.map(i => SLOT_TIMES[i]).join('、') + ' → ' + (HEAL ? '触发自愈' : '（--no-heal 模式，跳过自愈，仅告警）')); if (HEAL) heal('run_article_slot.mjs'); }

  // ---------- 4) 复核 + 状态（同样套用宽限期，避免宽限期内误判失败） ----------
  const wt2 = loadJSON(WT_SLOTS, {});
  const art2 = loadJSON(ART_LEDGER, {});
  const wtFail = wtDue.filter(h => wtOverdue(h) && !isWtDone(wt2[dateStr + '-' + pad2(h)]));
  const artFail = artDue.filter(i => artOverdue(i) && !(art2[dateStr + '|' + i] && art2[dateStr + '|' + i].ok));
  const allOk = wtFail.length === 0 && artFail.length === 0;
  const dueTotal = wtDue.length + artDue.length;
  // 弃档清单：已结案（不再自愈）但并未真正发布的档位（DEDUP_SKIP / STALE_SKIP）。
  // 必须单列——否则它们被 allOk 吸收成"正常"，真实断档就此消失在通知里。
  const wtAbandoned = wtDue.filter(h => {
    const v = wt2[dateStr + '-' + pad2(h)];
    return wtOverdue(h) && isWtDone(v) && !isWtPublished(v);
  });
  const wtPublishedCount = wtDue.filter(h => isWtPublished(wt2[dateStr + '-' + pad2(h)])).length;
  // 已验证发布数签名：用于“又有新节点发布成功”时即时刷新通知，避免 notice 文件停留在过时计数
  const publishedSig = `${wtDue.length}/${wtPublishedCount}|${artDue.length}/${artDue.length - artFail.length}`;

const status = {
  date: dateStr,
  checkedAt: now.toISOString(),
  microblog: { due: wtDue.length, published: wtPublishedCount, abandoned: wtAbandoned.map(pad2), missing: wtFail.map(pad2) },
  article: { due: artDue.length, published: artDue.length - artFail.length, missing: artFail.map(i => SLOT_TIMES[i]) },
  allOk
};
fs.writeFileSync(path.join(OUT, `publish_status_${dateStr}.json`), JSON.stringify(status, null, 2));

// ---------- 5) 通知（带节流，避免刷屏） ----------
const tsFile = path.join(OUT, `monitor_last_notify_${dateStr}.json`);
let last = loadJSON(tsFile, null);
const nowTs = Date.now();
const stateChanged = !last || last.allOk !== allOk;
const sigChanged = !!last && last.publishedSig !== publishedSig;   // 已验证发布数增加 → 刷新通知
const elapsed = last ? nowTs - (last.notifiedAt || 0) : Infinity;
let shouldNotify = false;
if (dueTotal === 0) { shouldNotify = false; }            // 非发文时段，无需通知
else if (stateChanged) shouldNotify = true;             // 状态翻转必通知
else if (sigChanged) shouldNotify = true;               // 又有新节点发布成功 → 刷新（修复 notice 停留在过时计数）
else if (!allOk && elapsed >= 30 * 60 * 1000) shouldNotify = true;  // 异常每 30 分钟持续提醒
else if (allOk && elapsed >= 6 * 60 * 60 * 1000) shouldNotify = true; // 正常每 6 小时一次心跳

let notice;
if (dueTotal === 0) {
  notice = `⏸️【国鸿头条号·发文核查】当前 ${pad2(hour)}:${pad2(minute)} 不在发文时段(00:00–23:00)，暂无节点需核查。`;
} else if (allOk) {
  // 2026-08-17：发布数改用 wtPublishedCount（真实标题数），并显式披露弃档，杜绝"全部正常发布"假成功
  const abandonNote = wtAbandoned.length
    ? ` 另有 ${wtAbandoned.length} 个档位弃发[${wtAbandoned.map(pad2).join(':00/')}:00]（超时效窗口或标题撞车，已结案不补发）。`
    : '';
  notice = `✅【国鸿头条号·发文核查】截至 ${pad2(hour)}:${pad2(minute)}，今日头条号 ${wtPublishedCount}/${wtDue.length} 条整点微头条 + ${artDue.length} 篇半点文章 已正常发布，无需人工干预。${abandonNote}`;
} else {
  const healNote = HEAL ? '已触发自愈并继续补齐' : '（核查模式不自动发布，请关注卡点自动化或手动核查）';
  notice = `⚠️【国鸿头条号·发文核查异常】截至 ${pad2(hour)}:${pad2(minute)} 仍有未发布节点：微头条[${wtFail.map(pad2).join(':00/') || '无'}] 文章[${artFail.map(i => SLOT_TIMES[i]).join('/') || '无'}]。${healNote}，下次核查(≤10分钟)复核。`;
}

if (shouldNotify) {
  console.log(notice);
  fs.writeFileSync(path.join(OUT, `publish_notice_${dateStr}.txt`), `${new Date().toLocaleString('zh-CN')}\n${notice}\n`);
  fs.appendFileSync(path.join(OUT, `publish_notice_${dateStr}.log`), `${new Date().toLocaleString('zh-CN')} | ${notice}\n`);
  fs.writeFileSync(tsFile, JSON.stringify({ allOk, publishedSig, notifiedAt: nowTs }, null, 2));
} else {
  // 仍打印到 stdout 供日志留存，但不作为“新通知”重复打扰
  console.log(`[monitor] 状态未变（${allOk ? '正常' : '异常'}），按节流策略暂不重复通知。${notice}`);
}
process.exit(0);
