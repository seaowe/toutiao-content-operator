// 同步脚本：把最新的 daily_snapshot_*.json 真实数据写入国鸿运营作战台(guohong_ops.html)的 seed metrics
// 用法：node scripts/sync_ops_metrics.mjs
// 行为：找到最新快照 → 取 impressions/reads/fans_change/income → 插入或覆盖 seed 中该日期记录 → bump VERSION → 写回 HTML
import fs from 'fs';
import path from 'path';

const ROOT = 'C:/Users/Administrator/WorkBuddy/Claw';
const ANALYTICS = path.join(ROOT, 'outputs/analytics');
const HTML = path.join(ROOT, 'guohong_ops.html');

// 1. 找最新快照
const files = fs.readdirSync(ANALYTICS)
  .filter(f => /^daily_snapshot_\d{4}-\d{2}-\d{2}\.json$/.test(f))
  .sort();
if (!files.length) { console.log('[sync] 无 daily_snapshot，跳过'); process.exit(0); }
const latest = files[files.length - 1];
const snap = JSON.parse(fs.readFileSync(path.join(ANALYTICS, latest), 'utf8'));
const date = snap.date;
if (!date) { console.log('[sync] 快照缺 date 字段，跳过'); process.exit(0); }

const show = (snap.overall && snap.overall.impressions) || 0;
const read = (snap.overall && snap.overall.reads) || 0;
const fans = (snap.overall && snap.overall.fans_change) || 0;
const income = (snap.income && snap.income.yesterday_yuan) || 0;
const gmv = 0; // 头条复盘暂无电商GMV

console.log(`[sync] 最新快照 ${latest} → 日期 ${date} 展现 ${show} / 阅读 ${read} / 收益 ${income} / 涨粉 ${fans}`);

// 2. 读 HTML，定位 seed metrics 数组
let html = fs.readFileSync(HTML, 'utf8');
const m = html.match(/var metrics=(\[[\s\S]*?\]);/);
if (!m) { console.error('[sync] 未找到 var metrics=[...]'); process.exit(1); }
const metrics = JSON.parse(m[1]);
const existing = metrics.find(x => x.date === date);
if (existing) {
  // 覆盖真实值
  existing.show = show; existing.read = read; existing.income = income;
  existing.gmv = gmv; existing.fans = fans; existing.review = 'done';
  console.log(`[sync] 覆盖已有 ${date}`);
} else {
  const id = 'm_' + (metrics.length + 1) + '_' + date.replace(/-/g, '');
  metrics.push({ id, date, show, read, income, gmv, fans, review: 'done' });
  console.log(`[sync] 新增 ${date}`);
}

// 3. bump VERSION
const vMatch = html.match(/var VERSION=(\d+)/);
const newVer = (parseInt(vMatch[1], 10) + 1);
html = html.replace(/var VERSION=\d+/, 'var VERSION=' + newVer);

// 4. 写回 metrics 数组
const newArr = JSON.stringify(metrics);
html = html.replace(/var metrics=\[[\s\S]*?\];/, 'var metrics=' + newArr + ';');
fs.writeFileSync(HTML, html);
console.log(`[sync] 已写入 guohong_ops.html，VERSION=${newVer}`);
