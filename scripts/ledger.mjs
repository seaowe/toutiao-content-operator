#!/usr/bin/env node
/**
 * 国鸿头条号运营数据台账同步脚本
 * 功能：
 * 1. 读取 daily_snapshot_YYYY-MM-DD.json
 * 2. 从 publish_notice_*.txt 提取每日发布数（快照中缺失时用此补全）
 * 3. 在腾讯文档"国鸿运营数据台账"中建当月子表（如"2026-08"）
 * 4. 写入当日数据行（支持单条或批量回填）
 * 5. 生成折线趋势图（展现/阅读/收益，显示上下波动）
 *
 * 用法：
 *   node scripts/ledger.mjs [YYYY-MM-DD]          # 单条同步（默认最新）
 *   node scripts/ledger.mjs --batch               # 批量回填所有历史快照
 *   node scripts/ledger.mjs --month 2026-08       # 回填指定月份
 */

import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';
import { execSync } from 'child_process';

const PY = 'C:/Users/Administrator/.workbuddy/binaries/python/versions/3.13.12/python.exe';
const TDOC = 'C:/Users/Administrator/.workbuddy/plugins/cache/workbuddy-builtin/tencent-docs-plugin/1.0.0/skills/tencent-docs/tencentdocs.py';
const OUT = 'C:/Users/Administrator/WorkBuddy/Claw/outputs/analytics';
const LEDGER_FILE_ID = 'HjZxvcMVZILc';
const OUTPUTS_DIR = 'C:/Users/Administrator/WorkBuddy/Claw/outputs';

function tdoc_call(tool, args) {
  const result = spawnSync(PY, [TDOC, 'tdoc_call', 'sheet-mcp', tool, JSON.stringify(args)], {
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024
  });
  if (result.status !== 0) {
    console.error(`[ledger] tdoc_call ${tool} 失败:`, result.stderr?.trim());
    return null;
  }
  try {
    const json = JSON.parse(result.stdout.trim());
    if (json.error) throw new Error(json.error.message || JSON.stringify(json.error));
    return json.result?.structuredContent || null;
  } catch (e) {
    console.error(`[ledger] 解析 ${tool} 输出失败:`, e.message);
    return null;
  }
}

function get_publish_count_from_notice(date) {
  // 从 publish_notice_YYYY-MM-DD.txt 提取发布数
  const notePath = path.join(OUTPUTS_DIR, `publish_notice_${date}.txt`);
  if (!fs.existsSync(notePath)) return 0;
  const content = fs.readFileSync(notePath, 'utf8');
  // 匹配「N 条整点微头条 + M 篇半点文章」
  const mt = content.match(/(\d+)\s*条整点微头条\s*\+\s*(\d+)\s*篇半点文章/);
  if (mt) return parseInt(mt[1]) + parseInt(mt[2]);
  // 异常日只匹配微头条数
  const mt2 = content.match(/(\d+)\s*条整点微头条/);
  if (mt2) return parseInt(mt2[1]);
  return 0;
}

function get_publish_count(snap, date) {
  // 优先用快照中的 published_on_MMDD 字段（动态构造）
  const dateKey = 'published_on_' + date.replace(/-/g, '').substring(4); // "2026-08-12" → "0812"
  const fromSnap = snap[dateKey]?.count_total || snap.published_count || 0;
  if (fromSnap > 0) return fromSnap;
  // 否则从 publish_notice 补全
  return get_publish_count_from_notice(date);
}

function get_latest_snapshot() {
  const files = fs.readdirSync(OUT)
    .filter(f => /^daily_snapshot_\d{4}-\d{2}-\d{2}\.json$/.test(f))
    .sort();
  if (!files.length) {
    console.error('[ledger] 无 daily_snapshot 文件');
    process.exit(1);
  }
  const latest = files[files.length - 1];
  const snap = JSON.parse(fs.readFileSync(path.join(OUT, latest), 'utf8'));
  console.log(`[ledger] 加载快照: ${latest}`);
  return snap;
}

function get_month_sheet_name(date) {
  return date.substring(0, 7);
}

function ensure_month_sheet(date) {
  const monthName = get_month_sheet_name(date);
  const info = tdoc_call('get_sheet_info', { file_id: LEDGER_FILE_ID });
  if (!info) {
    console.error('[ledger] 无法获取子表信息');
    process.exit(1);
  }

  const sheets = info.sheets || [];
  let sheet = sheets.find(s => s.sheet_name === monthName);

  if (!sheet) {
    console.log(`[ledger] 创建当月子表: ${monthName}`);
    const result = tdoc_call('add_sheet', {
      file_id: LEDGER_FILE_ID,
      name: monthName,
      append_index: true
    });
    sheet = result?.sheet_id ? { sheet_id: result.sheet_id, sheet_name: monthName } : null;
  }

  if (!sheet) {
    console.error('[ledger] 无法获取当月子表');
    process.exit(1);
  }

  return sheet;
}

function write_header(sheetId) {
  const headerCheck = tdoc_call('get_cell_data', {
    file_id: LEDGER_FILE_ID,
    sheet_id: sheetId,
    start_row: 0,
    start_col: 0,
    end_row: 0,
    end_col: 5,
    return_csv: true
  });

  if (headerCheck?.csv_data?.startsWith('日期,')) {
    console.log('[ledger] 表头已存在，跳过');
    return;
  }

  console.log('[ledger] 写入表头');
  const headers = [
    '日期', '发布数', '展现量', '阅读量', 'CTR', '点赞', '评论',
    '收益(元)', '涨粉', '粉丝总数', '信用分', '破0率', '备注'
  ];
  const values = headers.map((h, i) => ({
    row: 0, col: i, value_type: 'STRING', string_value: h
  }));
  tdoc_call('set_range_value', {
    file_id: LEDGER_FILE_ID,
    sheet_id: sheetId,
    values: values
  });
}

function find_last_data_row(sheetId) {
  const data = tdoc_call('get_cell_data', {
    file_id: LEDGER_FILE_ID,
    sheet_id: sheetId,
    start_row: 1,
    start_col: 0,
    end_row: 50,
    end_col: 0,
    return_csv: true
  });

  if (!data?.csv_data) return 1;

  const lines = data.csv_data.trim().split('\n');
  let lastRow = 1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].trim()) {
      lastRow = i + 2;
      break;
    }
  }
  return lastRow;
}

function snap_to_row(snap) {
  const date = snap.date;
  const o = snap.overall || {};
  const inc = snap.income || {};
  const publishCount = get_publish_count(snap, date);
  const ctr = o.ctr || '0%';
  const fansTotal = o.fans_total || 0;
  const creditScore = o.credit_score || 0;

  const top3 = snap.top3 || [];
  const readsWithContent = top3.filter(t => t.reads > 0).length;
  const 破0率 = publishCount > 0 ? (readsWithContent / publishCount * 100).toFixed(1) + '%' : '0%';

  return {
    row: 0,
    data: [
      { col: 0, value_type: 'STRING', string_value: date },
      { col: 1, value_type: 'NUMBER', number_value: publishCount },
      { col: 2, value_type: 'NUMBER', number_value: o.impressions || 0 },
      { col: 3, value_type: 'NUMBER', number_value: o.reads || 0 },
      { col: 4, value_type: 'STRING', string_value: ctr },
      { col: 5, value_type: 'NUMBER', number_value: o.likes || 0 },
      { col: 6, value_type: 'NUMBER', number_value: o.comments || 0 },
      { col: 7, value_type: 'NUMBER', number_value: inc.yesterday_yuan || 0 },
      { col: 8, value_type: 'NUMBER', number_value: o.fans_change || 0 },
      { col: 9, value_type: 'NUMBER', number_value: fansTotal },
      { col: 10, value_type: 'NUMBER', number_value: creditScore },
      { col: 11, value_type: 'STRING', string_value: 破0率 },
      { col: 12, value_type: 'STRING', string_value: snap.diagnosis?.summary || '' }
    ]
  };
}

function write_data_row(sheetId, snap) {
  const { data } = snap_to_row(snap);
  const date = snap.date;

  // 检查日期是否已存在（从 row 1 开始读取，0-based；读2列确保CSV有逗号分隔）
  const checkData = tdoc_call('get_cell_data', {
    file_id: LEDGER_FILE_ID,
    sheet_id: sheetId,
    start_row: 1,
    start_col: 0,
    end_row: 100,
    end_col: 1,
    return_csv: true
  });

  // targetRow 为 1-based；默认追加到第一个空行
  let targetRow = 2; // 1-based → 0-based row 1（表头在 row 0）
  let existing = false;
  if (checkData?.csv_data) {
    const lines = checkData.csv_data.trim().split('\n');
    // lines[0] 对应 row 1（0-based），lines[i] 对应 row i+1
    let lastFilled = 0; // 0-based，0 表示无数据
    for (let i = 0; i < lines.length; i++) {
      // 取第一列（日期）判空：读2列时空行 CSV 是 ","，整行 trim 仍为真值，必须按首字段判空
      const firstField = lines[i].split(',')[0].trim();
      if (!firstField) continue;
      lastFilled = i + 1; // 0-based row = i + 1
      if (firstField === date) {
        targetRow = i + 2; // 1-based: 0-based row (i+1) + 1
        existing = true;
        break;
      }
    }
    if (!existing) {
      // 追加到最后一个有数据行的下一行
      targetRow = lastFilled + 2; // 1-based: (lastFilled 0-based) + 1 + 1
    }
  }

  const action = existing ? '更新' : '新增';
  console.log(`[ledger] ${action}数据行 ${targetRow}: ${date} 发布=${get_publish_count(snap, date)} 展现=${snap.overall?.impressions}`);

  // 写入该行
  data.forEach(v => v.row = targetRow - 1); // 转为0-based
  tdoc_call('set_range_value', {
    file_id: LEDGER_FILE_ID,
    sheet_id: sheetId,
    values: data
  });

  return targetRow;
}

function write_batch_data(sheetId, snaps, clearFirst = true) {
  // 批量写入：可选先清空当月数据（保留表头），再写入新数据
  if (clearFirst) {
    const lastRow = find_last_data_row(sheetId);
    if (lastRow > 1) {
      tdoc_call('delete_dimension', {
        file_id: LEDGER_FILE_ID,
        sheet_id: sheetId,
        dimension_type: 'row',
        index: 1,
        count: lastRow - 1
      });
      console.log(`[ledger] 已清空旧数据（行2-${lastRow}），准备写入 ${snaps.length} 条新数据`);
    }
  }

  console.log(`[ledger] 从第 2 行开始批量写入 ${snaps.length} 条数据`);
  const allValues = [];
  for (let i = 0; i < snaps.length; i++) {
    const { data } = snap_to_row(snaps[i]);
    const row = 2 + i;
    data.forEach(v => v.row = row);
    allValues.push(...data);
    console.log(`[ledger]   行${row}: ${snaps[i].date} 发布=${get_publish_count(snaps[i], snaps[i].date)} 展现=${snaps[i].overall?.impressions}`);
  }

  // 分批写入（每批最多100个单元格）
  const batchSize = 100;
  for (let i = 0; i < allValues.length; i += batchSize) {
    const batch = allValues.slice(i, i + batchSize);
    tdoc_call('set_range_value', {
      file_id: LEDGER_FILE_ID,
      sheet_id: sheetId,
      values: batch
    });
  }

  console.log(`[ledger] 批量写入完成: ${snaps.length} 条`);
  return 1 + snaps.length; // 表头1行 + 数据行
}

function create_trend_chart(sheetId, lastRow) {
  if (lastRow < 2) {
    console.log('[ledger] 数据行不足，跳过趋势图');
    return;
  }

  // 删除旧图表
  const charts = tdoc_call('get_charts', { file_id: LEDGER_FILE_ID, sheet_id: sheetId });
  if (charts?.charts) {
    charts.charts.forEach(c => {
      tdoc_call('delete_chart', { file_id: LEDGER_FILE_ID, sheet_id: sheetId, drawing_id: c.drawing_id });
    });
  }

  console.log('[ledger] 创建展现趋势折线图');
  const result = tdoc_call('add_chart', {
    file_id: LEDGER_FILE_ID,
    sheet_id: sheetId,
    chart_type: 'line',
    data_range: {
      start_row: 0,
      start_col: 0,
      end_row: lastRow,
      end_col: 2  // 只包含日期和展现量两列
    },
    drawing_id: `trend_impressions_${sheetId}`,
    first_column_as_category: true,
    first_row_as_header: true,
    title: '国鸿头条号展现趋势',
    location: {
      row_index: 0,
      col_index: 14,
      width: 600,
      height: 350
    }
  });

  if (result) {
    console.log('[ledger] 展现趋势折线图创建成功');
  } else {
    console.log('[ledger] 展现趋势折线图创建失败');
  }
}

function main() {
  const args = process.argv.slice(2);
  const isBatch = args.includes('--batch');
  const isMonth = args.includes('--month');
  const monthArg = args[args.indexOf('--month') + 1];

  // 收集要处理的快照
  let snapshots = [];

  if (isBatch) {
    // 批量模式：处理所有 8 月快照
    const files = fs.readdirSync(OUT)
      .filter(f => /^daily_snapshot_2026-08-\d{2}\.json$/.test(f))
      .sort();
    snapshots = files.map(f => JSON.parse(fs.readFileSync(path.join(OUT, f), 'utf8')));
    console.log(`[ledger] 批量模式: 找到 ${snapshots.length} 条 8 月快照`);
  } else if (isMonth && monthArg) {
    // 指定月份
    const files = fs.readdirSync(OUT)
      .filter(f => f.startsWith(`daily_snapshot_${monthArg}-`))
      .sort();
    snapshots = files.map(f => JSON.parse(fs.readFileSync(path.join(OUT, f), 'utf8')));
    console.log(`[ledger] 月份模式: ${monthArg} 找到 ${snapshots.length} 条快照`);
  } else {
    // 单条模式：取最新或指定日期（不清空，只更新/追加）
    const dateArg = args[0];
    const snap = dateArg
      ? JSON.parse(fs.readFileSync(path.join(OUT, `daily_snapshot_${dateArg}.json`), 'utf8'))
      : get_latest_snapshot();
    snapshots = [snap];
    console.log(`[ledger] 单条模式: ${snap.date}`);
  }

  if (snapshots.length === 0) {
    console.log('[ledger] 无数据可处理');
    return;
  }

  // 按月份分组处理
  const byMonth = {};
  snapshots.forEach(s => {
    const month = get_month_sheet_name(s.date);
    if (!byMonth[month]) byMonth[month] = [];
    byMonth[month].push(s);
  });

  for (const [month, snaps] of Object.entries(byMonth)) {
    console.log(`\n[ledger] ========== 处理 ${month} 月 ==========`);
    const sheet = ensure_month_sheet(snaps[0].date);
    write_header(sheet.sheet_id);

    const isBatchMode = args.includes('--batch') || args.includes('--month');
    let lastRow;
    if (isBatchMode) {
      // 批量模式：清空重写
      lastRow = write_batch_data(sheet.sheet_id, snaps, true);
    } else {
      // 单条模式：更新或追加（日期去重）
      lastRow = write_data_row(sheet.sheet_id, snaps[0]);
    }
    create_trend_chart(sheet.sheet_id, lastRow);
  }

  console.log(`\n[ledger] 完成。台账文档: https://docs.qq.com/sheet/DSGpaeHZjTVZaSUxj`);
}

main();
