#!/usr/bin/env node
/**
 * 数据台账管理脚本
 * 
 * 功能：
 * - 每月自动创建独立工作表记录收益与各项数据
 * - 同步生成趋势图展示月度变化
 * - 支持历史数据追加与自动汇总
 */

import fs from 'fs';
import path from 'path';

const ROOT = 'C:/Users/Administrator/WorkBuddy/Claw';
const LEDGER_DIR = path.join(ROOT, 'outputs/ledger');
const MONTH = new Date().toISOString().slice(0, 7); // YYYY-MM
const LEDGER_FILE = path.join(LEDGER_DIR, `${MONTH}_ledger.json`);

if (!fs.existsSync(LEDGER_DIR)) {
  fs.mkdirSync(LEDGER_DIR, { recursive: true });
}

// 加载或创建台账
function loadLedger() {
  if (fs.existsSync(LEDGER_FILE)) {
    return JSON.parse(fs.readFileSync(LEDGER_FILE, 'utf8'));
  }
  return {
    month: MONTH,
    records: [],
    summary: {
      total_revenue: 0,
      total_impressions: 0,
      total_reads: 0,
      total_likes: 0,
      total_comments: 0,
      avg_daily_revenue: 0
    }
  };
}

// 保存台账
function saveLedger(ledger) {
  fs.writeFileSync(LEDGER_FILE, JSON.stringify(ledger, null, 2), 'utf8');
}

// 更新台账（从每日快照）
function updateLedger() {
  const ledger = loadLedger();
  const analyticsDir = path.join(ROOT, 'outputs/analytics');
  
  // 扫描当日快照
  const today = new Date().toISOString().slice(0, 10); // YYYY-MM-DD
  const snapshotFile = path.join(analyticsDir, `daily_snapshot_${today}.json`);
  
  if (fs.existsSync(snapshotFile)) {
    const snapshot = JSON.parse(fs.readFileSync(snapshotFile, 'utf8'));
    const record = {
      date: today,
      impressions: snapshot.overall?.impressions || 0,
      reads: snapshot.overall?.reads || 0,
      likes: snapshot.overall?.likes || 0,
      comments: snapshot.overall?.comments || 0,
      revenue: snapshot.income?.total || 0,
      cumulative_revenue: snapshot.income?.cumulative || 0
    };
    
    // 追加记录
    ledger.records.push(record);
    
    // 更新汇总
    ledger.summary = {
      total_revenue: ledger.records.reduce((s, r) => s + r.revenue, 0),
      total_impressions: ledger.records.reduce((s, r) => s + r.impressions, 0),
      total_reads: ledger.records.reduce((s, r) => s + r.reads, 0),
      total_likes: ledger.records.reduce((s, r) => s + r.likes, 0),
      total_comments: ledger.records.reduce((s, r) => s + r.comments, 0),
      avg_daily_revenue: ledger.records.reduce((s, r) => s + r.revenue, 0) / ledger.records.length
    };
    
    saveLedger(ledger);
    console.log(`✅ 台账已更新: ${today}, 收益 ${record.revenue}元`);
  } else {
    console.log('⚠️ 今日无快照数据');
  }
}

// 生成趋势图数据（JSON格式，供腾讯文档使用）
function generateChartConfig() {
  const ledger = loadLedger();
  const chartData = {
    type: 'line',
    title: `${MONTH} 收益趋势`,
    xLabels: ledger.records.map(r => r.date.slice(2)),
    datasets: [
      { label: '日收益(元)', data: ledger.records.map(r => r.revenue), yAxisID: 'y' },
      { label: '累计收益(元)', data: ledger.records.map((r, i) => 
        ledger.records.slice(0, i + 1).reduce((s, x) => s + x.revenue, 0)
      ), yAxisID: 'y1' }
    ],
    yAxisID: 'y',
    y1: { position: 'right' }
  };
  
  // 保存趋势图配置
  const chartFile = path.join(LEDGER_DIR, `${MONTH}_chart.json`);
  fs.writeFileSync(chartFile, JSON.stringify(chartData, null, 2), 'utf8');
  console.log(`📊 趋势图配置已保存: ${chartFile}`);
  
  return chartData;
}

// 输出台账摘要
function printSummary() {
  const ledger = loadLedger();
  console.log('\n═══════════════════════════════════════');
  console.log(`📊 ${MONTH} 数据台账摘要`);
  console.log('═══════════════════════════════════════');
  console.log(`记录条数: ${ledger.records.length}`);
  console.log(`总收益: ${ledger.summary.total_revenue.toFixed(2)} 元`);
  console.log(`平均日收益: ${ledger.summary.avg_daily_revenue.toFixed(2)} 元`);
  console.log(`总展现: ${ledger.summary.total_impressions}`);
  console.log(`总阅读: ${ledger.summary.total_reads}`);
  console.log('═══════════════════════════════════════\n');
  
  // 最近7天
  const recent = ledger.records.slice(-7);
  console.log('最近7天收益:');
  recent.forEach(r => {
    console.log(`  ${r.date}: ${r.revenue.toFixed(2)}元 (累计: ${r.cumulative_revenue.toFixed(2)}元)`);
  });
}

// 主入口
const args = process.argv.slice(2);
const cmd = args[0];

switch (cmd) {
  case '--update':
    updateLedger();
    break;
  case '--chart':
    generateChartConfig();
    break;
  case '--summary':
    printSummary();
    break;
  case '--full':
    updateLedger();
    generateChartConfig();
    printSummary();
    break;
  default:
    printSummary();
    console.log('\n用法:');
    console.log('  node ledger.mjs --update    更新台账');
    console.log('  node ledger.mjs --chart     生成趋势图配置');
    console.log('  node ledger.mjs --summary   显示摘要');
    console.log('  node ledger.mjs --full      完整执行');
}
