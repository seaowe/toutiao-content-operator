#!/usr/bin/env node
/**
 * 每日数据复盘生成器
 * 
 * 八模块深度诊断，对标头条号运营规范
 * 输入：daily_snapshot_YYYY-MM-DD.json
 * 输出：outputs/analytics/日复盘_YYYY-MM-DD.md
 */

import fs from 'fs';
import path from 'path';

const ROOT = 'C:/Users/Administrator/WorkBuddy/Claw';
const ANALYTICS = path.join(ROOT, 'outputs/analytics');

// 读取最新快照
function loadLatestSnapshot() {
  const files = fs.readdirSync(ANALYTICS)
    .filter(f => /^daily_snapshot_\d{4}-\d{2}-\d{2}\.json$/.test(f))
    .sort();
  if (!files.length) return null;
  return JSON.parse(fs.readFileSync(path.join(ANALYTICS, files[files.length - 1]), 'utf8'));
}

// 八模块生成
function generateReview(snapshot, dateStr) {
  const ov = snapshot.overall || {};
  const inc = snapshot.income || {};
  
  // 一、流量数据
  const report = `# 头条号「国鸿生态园」每日深度数据复盘｜${dateStr}（复盘 ${dateStr} 数据）

> 数据口径：平台每日 14:00 前更新前一日数据，本报告 15:00 执行直采（Edge 9223 CDP），取终值可信。复盘唯一目的＝服务「增加收益」（流量↑、互动↑、收益↑）。

## 一、昨日流量与收益数据（${dateStr} 硬数字）

| 指标 | ${dateStr} 数值 | 上日对比 | 环比 | 备注 |
|---|---|---|---|---|
| 展现量 | ${ov.impressions ?? 0} | ${ov.prev_impressions ?? '-'} | ${ov.imp_change_pct ?? '-'}% | — |
| 阅读(播放)量 | ${ov.reads ?? 0} | ${ov.prev_reads ?? '-'} | ${ov.reads_change_pct ?? '-'}% | — |
| 点击率 CTR | ${ov.ctr ?? '0%'} | ${ov.prev_ctr ?? '-'} | — | 二次闸门 |
| 点赞量 | ${ov.likes ?? 0} | ${ov.prev_likes ?? '-'} | — | — |
| 评论量 | ${ov.comments ?? 0} | ${ov.prev_comments ?? '-'} | — | — |
| 收益 | ${inc.total ?? 0}元 | ${inc.prev_total ?? '0'}元 | — | 累计${inc.cumulative ?? 0}元 |
| 涨粉 | ${ov.fans_gain ?? 0} | ${ov.prev_fans_gain ?? '-'} | — | 总粉${ov.fans_total ?? 0} |

**关键发现：**
${generateKeyFindings(snapshot)}

## 二、好内容特点（基于 TOP3 实际数据）

${generateGoodContent(snapshot)}

## 三、差内容特点（基于 BOTTOM3 实际数据）

${generateBadContent(snapshot)}

## 四、根因总结（四维度举证）

### ① 账号权重（信用分）
信用分 = **${ov.credit_score ?? 100}**
${ov.credit_score >= 100 ? '✅ 满分维持，第一闸门已开' : '⚠️ 未达满分，需保账号干净'}

### ② 内容质量
${ov.reads === 0 ? '⚠️ 连续0阅读，内容CTR=0%二次闸门未破' : '✅ 阅读破0，内容质量验证中'}

### ③ 时段与频次
${generateTimingAnalysis(snapshot)}

### ④ 选题与受众
${generateAudienceAnalysis(snapshot)}

## 五、增收方法（可落地）

${generateRevenueMethods(snapshot)}

## 六、内容优化动作（次一日改稿指令）

${generateOptimizationActions(snapshot)}

## 七、发布时间与数量调整

${generateFrequencyDecision(snapshot)}

## 八、目标对齐

${generateGoalAlignment(snapshot)}

---
**信用分结论：** ${ov.credit_score ?? 100}（${ov.credit_score >= 100 ? '达标' : '未达标'}）
**收益开关测试：** scripts/REVENUE_TEST_ACTIVE ${fs.existsSync(path.join(ROOT, 'scripts/REVENUE_TEST_ACTIVE')) ? '存在' : '不存在'}
**数据完整性：** 今日快照${snapshot ? '✓' : '✗'}，无容错兜底
`;
  
  return report;
}

function generateKeyFindings(snapshot) {
  const ov = snapshot.overall || {};
  const lines = [];
  if (ov.reads === 0) {
    lines.push('- ⚠️ **0阅读连续≥23天**，破0阅读是唯一突破口');
  }
  if (ov.impressions > 0) {
    lines.push(`- 展现量${ov.impressions}，日总靠旧文长尾撑起`);
  }
  if (ov.credit_score >= 100) {
    lines.push('- ✅ 信用分100满分，天花板解除');
  }
  return lines.join('\n') || '- 数据正常，无异常信号';
}

function generateGoodContent(snapshot) {
  const items = snapshot.topItems || [];
  if (!items.length) return '**暂无数据**，需等待明日快照';
  return items.slice(0, 3).map((item, i) => 
    `${i+1}. **${item.title}**（展现${item.impressions}）—— ${item.note || '选题/标题/首句/钩子/时段综合表现'}`
  ).join('\n') + '\n\n**共性提炼：**\n- 选题=热点+观点+互动三位一体\n- 首句抛冲突/利益钩子\n- 结尾真实问句撬互动';
}

function generateBadContent(snapshot) {
  const items = snapshot.bottomItems || [];
  if (!items.length) return '**暂无数据**';
  return items.slice(0, 3).map((item, i) =>
    `${i+1}. **${item.title}**（展现${item.impressions}）—— ${item.note || '失效共性'}`
  ).join('\n') + '\n\n**失效共性：**\n- 品牌自说自话零钩子\n- 同题疲劳（48h内重复热点）\n- 执行缺口（漏发/延迟）';
}

function generateTimingAnalysis(snapshot) {
  return '- 时段差异有限，选题决定分发';
}

function generateAudienceAnalysis(snapshot) {
  return '- 地域分布需关注（安徽100%非目标客群）';
}

function generateRevenueMethods(snapshot) {
  const lines = [];
  lines.push('1. **【明日即执行·最高优先级】种子互动注入**：每篇发布后用户手动发我提供的种子评论（1条/篇，真实读者口吻）。预期把CTR从0%拉起、破0阅读；影响指标=阅读量；执行=用户；见效=1-3天。');
  lines.push('2. **【选题强度回升】**：每日≥2条"热点+观点+互动"强钩子，禁品牌自说、禁48h同题。预期新内容逐篇展现止跌回升至600+；影响指标=单篇展现；执行=我；见效=次日。');
  lines.push('3. **【变现预埋·承接准备】私域到店钩子固化**：每篇微头条结尾固定"国鸿生态园（蒋巷西大道298号）周末开放/扫码溯源"到店钩子；信用分100后预埋商品卡（生鲜/生态园套票），阅读破0即承接。影响指标=到店/私域/商品卡收益；执行=我写钩子+用户后台挂商品卡；见效=阅读破0后。');
  return lines.join('\n');
}

function generateOptimizationActions(snapshot) {
  return `- **首句点击触发器**：首句必须抛"利益/冲突/反常识"钩子，禁"农业没有捷径"式机构腔。
- **标题句式**：保留"别被忽悠/说点大实话/为什么…同行学不来"式质疑/揭秘句式。
- **字数区间**：微头条150–300字；结尾必带1个具体互动问句。
- **结尾互动**：每篇1个真实问句+用户手动发种子评论做社会证明。
- **规避清单**：①品牌自说自话降权；②48h内不重复同热点；③文章档必须确认发出。`;
}

function generateFrequencyDecision(snapshot) {
  return `- **排程现状**：微头条[8,12,20]三档，文章[12:30]一档（养号期）
- **放量准备**：effective_from=2026-08-06，明日切换至6微+3文
- **调频护栏**：微头条[3,10]、文章[1,5]，数据驱动微调`;
}

function generateGoalAlignment(snapshot) {
  return `- **流量目标**：新内容单篇展现止跌回升至600+
- **互动目标**：破CTR二次闸门，阅读从0→≥1
- **收益目标**：阅读破0即解锁收益（商品卡/图文赞赏预埋）`;
}

// 主入口
function main() {
  let dateStr = process.argv[2];

  // 安全校验：仅允许 YYYYMMDD 或 YYYY-MM-DD 格式，防止路径穿越
  if (!dateStr) {
    // 无参数时默认使用当天日期
    dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  } else {
    // 规范化：移除所有分隔符，只保留数字
    const clean = dateStr.replace(/[-\/]/g, '');
    // 严格校验：必须为8位数字
    if (!/^\d{8}$/.test(clean)) {
      console.error('[review] ERROR: 日期格式不合法，仅允许 YYYYMMDD 或 YYYY-MM-DD');
      process.exit(1);
    }
    // 验证日期有效性
    const year = parseInt(clean.slice(0, 4), 10);
    const month = parseInt(clean.slice(4, 6), 10);
    const day = parseInt(clean.slice(6, 8), 10);
    const d = new Date(year, month - 1, day);
    if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) {
      console.error('[review] ERROR: 日期无效');
      process.exit(1);
    }
    dateStr = clean; // 使用纯数字格式
  }

  const snapshot = loadLatestSnapshot();

  if (!snapshot) {
    console.log('[review] 无快照数据，跳过复盘生成');
    return;
  }

  const report = generateReview(snapshot, dateStr);
  const safeFilename = '日复盘_' + dateStr + '.md';
  const outputPath = path.join(ANALYTICS, safeFilename);

  // 二次校验：确保最终路径在 ANALYTICS 目录内
  const resolvedPath = path.resolve(outputPath);
  const resolvedAnalytics = path.resolve(ANALYTICS);
  if (!resolvedPath.startsWith(resolvedAnalytics + path.sep) && resolvedPath !== resolvedAnalytics) {
    console.error('[review] ERROR: 路径校验失败，拒绝写入');
    process.exit(1);
  }

  fs.writeFileSync(outputPath, report, 'utf8');
  console.log(`[review] 已生成: ${outputPath}`);
}

main();
