#!/usr/bin/env node
/**
 * 预警机制监控脚本
 *
 * 根据数据台账趋势，检测收益或展现连续3天下跌
 * 触发后写入 ALERT_DEEP_DIVE_YYYY-MM-DD.json
 * 次日06:00生产任务读取该标记，切换深度分析模式
 */

import fs from 'fs';
import path from 'path';

const ROOT = 'C:/Users/Administrator/WorkBuddy/Claw';
const LEDGER_DIR = path.join(ROOT, 'outputs/ledger');
const ANALYTICS_DIR = path.join(ROOT, 'outputs/analytics');
const CONFIG = JSON.parse(fs.readFileSync(path.join(ROOT, 'configs/workflow_config.json'), 'utf8'));
const DATE = new Date().toISOString().slice(0, 10);
const alertDays = CONFIG.alert.consecutive_decline_days;
const checkMetrics = CONFIG.alert.check_metrics || ['revenue', 'impressions'];

function loadLedger() {
  const month = DATE.slice(0, 7);
  const ledgerFile = path.join(LEDGER_DIR, `${month}_ledger.json`);
  if (!fs.existsSync(ledgerFile)) {
    console.log('⚠️ 台账不存在，跳过预警检查');
    return null;
  }
  return JSON.parse(fs.readFileSync(ledgerFile, 'utf8'));
}

function checkDecline(records, metric, days) {
  const recent = records.slice(-days);
  if (recent.length < days) return false;
  for (let i = 1; i < recent.length; i++) {
    if (recent[i][metric] >= recent[i - 1][metric]) return false;
  }
  return true;
}

function main() {
  const ledger = loadLedger();
  if (!ledger || !ledger.records) {
    console.log('⚠️ 无台账数据，跳过');
    return;
  }

  const records = ledger.records;
  const recentDays = records.slice(-alertDays);

  if (recentDays.length < alertDays) {
    console.log(`📊 数据不足（需${alertDays}天，当前${recentDays.length}天），暂不触发预警`);
    return;
  }

  const triggered = [];
  for (const metric of checkMetrics) {
    if (checkDecline(records, metric, alertDays)) {
      triggered.push(metric);
    }
  }

  if (triggered.length === 0) {
    console.log('📊 趋势正常，无预警');
    console.log('  近' + alertDays + '天数据:');
    recentDays.forEach(r => {
      console.log(`   ${r.date}: 收益=${r.revenue || 0}, 展现=${r.impressions || 0}, 阅读=${r.reads || 0}`);
    });
    return;
  }

  console.log('🚨 预警触发！' + triggered.join(' / ') + ' 连续' + alertDays + '天下跌');

  const alertData = {
    date: DATE,
    deep_dive: true,
    metrics: triggered,
    days: alertDays,
    recent_data: recentDays,
    action_required: 'deep_analysis',
    adjustments: {
      narrow_topics: true,
      strengthen_hooks: true,
      reduce_volume: true,
      quality_first: true
    },
    suggested_actions: [
      '收窄选题到高破0率品类（价格类、食安类、节气类）',
      '强化互动钩子（提问/投票/关注呼吁）',
      '降量保质，优先追求单条破0而非堆量',
      '复盘报告"增收方法"升级为"深度优化方案"'
    ],
    clear_condition: '连续2日收益/展现回升即可清除预警标记'
  };

  const alertFile = path.join(ANALYTICS_DIR, `ALERT_DEEP_DIVE_${DATE}.json`);
  fs.writeFileSync(alertFile, JSON.stringify(alertData, null, 2), 'utf8');
  console.log(`📝 预警标记已写入: ${alertFile}`);
  console.log('   次日06:00生产将切换深度分析模式');
}

main();
