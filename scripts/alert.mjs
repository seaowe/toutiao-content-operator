#!/usr/bin/env node
/**
 * 国鸿头条号运营预警检测脚本
 */

import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';

const PY = 'C:/Users/Administrator/.workbuddy/binaries/python/versions/3.13.12/python.exe';
const TDOC = 'C:/Users/Administrator/.workbuddy/plugins/cache/workbuddy-builtin/tencent-docs-plugin/1.0.0/skills/tencent-docs/tencentdocs.py';
const OUT = 'C:/Users/Administrator/WorkBuddy/Claw/outputs/analytics';
const LEDGER_FILE_ID = 'HjZxvcMVZILc';

function tdoc_call(tool, args) {
  const result = spawnSync(PY, [TDOC, 'tdoc_call', 'sheet-mcp', tool, JSON.stringify(args)], {
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024
  });

  if (result.status !== 0) {
    console.error(`[alert] tdoc_call ${tool} 失败:`, result.stderr?.trim());
    return null;
  }

  try {
    const json = JSON.parse(result.stdout.trim());
    if (json.error) throw new Error(json.error.message || JSON.stringify(json.error));
    return json.result?.structuredContent || null;
  } catch (e) {
    console.error(`[alert] 解析 ${tool} 输出失败:`, e.message);
    return null;
  }
}

function read_ledger_data() {
  const info = tdoc_call('get_sheet_info', { file_id: LEDGER_FILE_ID });
  if (!info) return [];

  const sheets = info.sheets || [];
  const monthSheets = sheets.filter(s => /^\d{4}-\d{2}$/.test(s.sheet_name)).sort().reverse();
  if (!monthSheets.length) return [];

  const sheetId = monthSheets[0].sheet_id;
  const monthName = monthSheets[0].sheet_name;
  console.log(`[alert] 读取子表: ${monthName} (${sheetId})`);

  const data = tdoc_call('get_cell_data', {
    file_id: LEDGER_FILE_ID,
    sheet_id: sheetId,
    start_row: 1,
    start_col: 0,
    end_row: 7,
    end_col: 7,
    return_csv: true
  });

  if (!data?.csv_data) return [];

  const lines = data.csv_data.trim().split('\n');
  const result = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(',');
    if (cols[0] && cols[0].match(/^\d{4}-\d{2}-\d{2}$/)) {
      result.push({
        date: cols[0],
        impressions: parseInt(cols[2]) || 0,
        reads: parseInt(cols[3]) || 0,
        income: parseFloat(cols[7]) || 0
      });
    }
  }

  return result.sort((a, b) => b.date.localeCompare(a.date));
}

function check_consecutive_decline(data, field) {
  if (data.length < 3) return null;

  const recent3 = data.slice(0, 3);
  let decline = true;
  for (let i = 0; i < 2; i++) {
    if (recent3[i][field] >= recent3[i + 1][field]) {
      decline = false;
      break;
    }
  }

  if (decline && recent3[0][field] > 0) {
    const drop = ((recent3[0][field] - recent3[2][field]) / recent3[0][field] * 100).toFixed(1);
    return {
      field,
      trend: '连续3日下跌',
      drop: drop + '%',
      dates: recent3.map(d => d.date).join(', '),
      values: recent3.map(d => d[field])
    };
  }
  return null;
}

function check_stagnation(data, field) {
  if (data.length < 3) return null;

  const recent3 = data.slice(0, 3);
  if (recent3[0][field] === 0) return null;

  const avg = recent3.reduce((s, d) => s + d[field], 0) / 3;
  const variance = recent3.reduce((s, d) => s + Math.pow(d[field] - avg, 2), 0) / 3;
  const stdDev = Math.sqrt(variance);
  const cv = avg > 0 ? (stdDev / avg * 100) : 0;

  if (cv > 20) {
    const totalChange = ((recent3[0][field] - recent3[2][field]) / recent3[0][field] * 100).toFixed(1);
    return {
      field,
      trend: '未稳增（波动率过高）',
      cv: cv.toFixed(1) + '%',
      totalChange: totalChange + '%',
      dates: recent3.map(d => d.date).join(', '),
      values: recent3.map(d => d[field])
    };
  }
  return null;
}

function write_alert_flag(alert) {
  const flag = {
    triggered_at: new Date().toISOString(),
    alert_type: alert.trend,
    field: alert.field,
    details: alert
  };
  const flagPath = path.join(OUT, 'alert_flag.json');
  fs.writeFileSync(flagPath, JSON.stringify(flag, null, 2));
  console.log(`[alert] 预警标记已写入: ${flagPath}`);
  return flag;
}

function main() {
  console.log('[alert] 开始预警检测...');

  const data = read_ledger_data();
  if (data.length < 3) {
    console.log('[alert] 数据不足3日，跳过预警');
    return;
  }

  console.log(`[alert] 读取到 ${data.length} 日数据:`);
  data.forEach(d => console.log(`  ${d.date}: 展现=${d.impressions} 阅读=${d.reads} 收益=${d.income}`));

  const alerts = [];

  const declineImp = check_consecutive_decline(data, 'impressions');
  const declineRead = check_consecutive_decline(data, 'reads');
  const declineIncome = check_consecutive_decline(data, 'income');

  if (declineImp) alerts.push(declineImp);
  if (declineRead) alerts.push(declineRead);
  if (declineIncome) alerts.push(declineIncome);

  const stagnateImp = check_stagnation(data, 'impressions');
  const stagnateRead = check_stagnation(data, 'reads');

  if (stagnateImp) alerts.push(stagnateImp);
  if (stagnateRead) alerts.push(stagnateRead);

  if (alerts.length > 0) {
    console.log('\n[alert] ⚠️ 预警触发:');
    alerts.forEach(a => {
      console.log(`  - ${a.field}: ${a.trend} ${a.drop || a.cv} (${a.dates})`);
    });

    const mainAlert = alerts[0];
    write_alert_flag(mainAlert);

    console.log(`\n[alert] 预警摘要: 近3日${mainAlert.field} ${mainAlert.trend} ${mainAlert.drop || mainAlert.cv}`);
    console.log('[alert] 明日复盘将自动升级深度分析');
  } else {
    console.log('[alert] ✓ 无预警，各项指标正常');
    const flagPath = path.join(OUT, 'alert_flag.json');
    if (fs.existsSync(flagPath)) {
      fs.unlinkSync(flagPath);
      console.log('[alert] 已清除旧预警标记');
    }
  }
}

main();
