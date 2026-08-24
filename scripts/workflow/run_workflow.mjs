#!/usr/bin/env node
/**
 * 头条号内容自动化运营工作流主控制器
 *
 * 按《自媒体-头条号工作流》文档实现的完整流水线：
 *   选题匹配 → 内容生成 → 质量审查(5维) → 去AI味 → 即时修复 → 写队列
 *   发布调度(读队列) → 15:00复盘(根因+对比+预警) → 数据台账(腾讯文档)
 *
 * 执行方式：
 *   node scripts/workflow/run_workflow.mjs --full          完整流程
 *   node scripts/workflow/run_workflow.mjs --topic         仅选题
 *   node scripts/workflow/run_workflow.mjs --generate      仅内容生成
 *   node scripts/workflow/run_workflow.mjs --quality       仅质量审查
 *   node scripts/workflow/run_workflow.mjs --deai          仅去AI味
 *   node scripts/workflow/run_workflow.mjs --review        每日复盘
 *   node scripts/workflow/run_workflow.mjs --ledger        数据台账
 *   node scripts/workflow/run_workflow.mjs --alert         预警检查
 */

import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';

const ROOT = 'C:/Users/Administrator/WorkBuddy/Claw';
const CONFIG = JSON.parse(fs.readFileSync(path.join(ROOT, 'configs/workflow_config.json'), 'utf8'));
const LOGS = path.join(ROOT, 'outputs/logs/workflow');
const DATE = new Date().toISOString().slice(0, 10);

if (!fs.existsSync(LOGS)) fs.mkdirSync(LOGS, { recursive: true });

function log(level, msg) {
  const ts = new Date().toISOString().replace('T', ' ').slice(0, 19);
  const line = `[${ts}] [${level}] ${msg}`;
  console.log(line);
  fs.appendFileSync(path.join(LOGS, `workflow_${DATE}.log`), line + '\n');
}

// ========== 步骤1: 选题匹配 ==========
async function step1_topic() {
  log('INFO', '【步骤1/7】选题匹配 - 全网热点搜索 + 账号定位筛选');
  try {
    execSync(`node ${path.join(ROOT, 'scripts/automation/toutiao_automation.mjs')} --hotspots`, {
      cwd: ROOT, stdio: 'inherit', timeout: 120000
    });
    log('INFO', '✅ 步骤1完成 - 热点库已更新');
    return true;
  } catch (e) {
    log('ERROR', '❌ 步骤1失败: ' + e.message);
    return false;
  }
}

// ========== 步骤2: 内容生成 ==========
async function step2_generate() {
  log('INFO', '【步骤2/7】内容生成 - 文章2-4条 + 微头条12-18条');
  try {
    execSync(`node ${path.join(ROOT, 'scripts/workflow/content_generator.mjs')} ${DATE}`, {
      cwd: ROOT, stdio: 'inherit', timeout: 60000
    });
    log('INFO', '✅ 步骤2完成');
    return true;
  } catch (e) {
    log('ERROR', '❌ 步骤2失败: ' + e.message);
    return false;
  }
}

// ========== 步骤3: 质量审查 (5维度) ==========
async function step3_quality() {
  log('INFO', '【步骤3/7】质量审查 - 5维度（合规/字数/黄金字数/互动/去重30天）');
  try {
    execSync(`node ${path.join(ROOT, 'scripts/quality_review_today.mjs')} ${DATE}`, {
      cwd: ROOT, stdio: 'inherit', timeout: 60000
    });
    log('INFO', '✅ 步骤3完成 - 质量审查通过');
    return true;
  } catch (e) {
    log('ERROR', '❌ 步骤3失败: ' + e.message);
    return false;
  }
}

// ========== 步骤4: 去AI味 + 即时修复 ==========
async function step4_deai() {
  log('INFO', '【步骤4/7】去AI味改写 + 即时修复（不合格→修复→复检→通过）');
  try {
    execSync(`node ${path.join(ROOT, 'scripts/workflow/deai_workflow.mjs')} ${DATE}`, {
      cwd: ROOT, stdio: 'inherit', timeout: 60000
    });
    log('INFO', '✅ 步骤4完成 - 去AI味处理完毕');
    return true;
  } catch (e) {
    log('ERROR', '❌ 步骤4失败: ' + e.message);
    return false;
  }
}

// ========== 步骤5: 写队列 ==========
async function step5_queue() {
  log('INFO', '【步骤5/7】写入待发布队列 outputs/queue/');
  try {
    const queueDir = path.join(ROOT, CONFIG.queue.dir);
    if (!fs.existsSync(queueDir)) fs.mkdirSync(queueDir, { recursive: true });
    log('INFO', '✅ 步骤5完成 - 队列目录就绪');
    return true;
  } catch (e) {
    log('ERROR', '❌ 步骤5失败: ' + e.message);
    return false;
  }
}

// ========== 步骤6: 每日复盘 ==========
async function step6_review() {
  log('INFO', '【步骤6/7】每日复盘 - 根因/好差对比/优化动作/频次/增收 + 预警检测');
  try {
    execSync(`node ${path.join(ROOT, 'toutiao-temp/scripts/daily_review.mjs')} ${DATE}`, {
      cwd: ROOT, stdio: 'inherit', timeout: 60000
    });
    log('INFO', '✅ 步骤6完成 - 复盘报告已生成');
    return true;
  } catch (e) {
    log('ERROR', '❌ 步骤6失败: ' + e.message);
    return false;
  }
}

// ========== 步骤7: 数据台账 ==========
async function step7_ledger() {
  log('INFO', '【数据台账】更新本地台账 + 同步腾讯文档月度工作表');
  try {
    execSync(`node ${path.join(ROOT, 'scripts/workflow/ledger.mjs')} --update`, {
      cwd: ROOT, stdio: 'inherit', timeout: 60000
    });
    log('INFO', '✅ 数据台账已更新');
    return true;
  } catch (e) {
    log('WARN', '⚠️ 数据台账更新失败: ' + e.message);
    return false;
  }
}

// ========== 预警检查 ==========
async function stepAlert() {
  log('INFO', '【预警检查】检测连续' + CONFIG.alert.consecutive_decline_days + '天下跌');
  try {
    execSync(`node ${path.join(ROOT, 'scripts/workflow/alert_check.mjs')}`, {
      cwd: ROOT, stdio: 'inherit', timeout: 30000
    });
    return true;
  } catch (e) {
    log('WARN', '⚠️ 预警检查异常: ' + e.message);
    return false;
  }
}

// ========== 主入口 ==========
async function main() {
  const args = process.argv.slice(2);
  const cmd = args[0];

  log('INFO', '═══════════════════════════════════════');
  log('INFO', '头条号自动化运营工作流启动');
  log('INFO', '时间: ' + new Date().toISOString());
  log('INFO', '命令: ' + (cmd || '--full'));
  log('INFO', '═══════════════════════════════════════');

  switch (cmd) {
    case '--topic':
      await step1_topic();
      break;
    case '--generate':
      await step2_generate();
      break;
    case '--quality':
      await step3_quality();
      break;
    case '--deai':
      await step4_deai();
      break;
    case '--review':
      await step6_review();
      await step7_ledger();
      await stepAlert();
      break;
    case '--ledger':
      await step7_ledger();
      break;
    case '--alert':
      await stepAlert();
      break;
    case '--full':
    default:
      const results = [];
      results.push({ step: 1, name: '选题匹配', ok: await step1_topic() });
      results.push({ step: 2, name: '内容生成', ok: await step2_generate() });
      results.push({ step: 3, name: '质量审查(5维)', ok: await step3_quality() });
      results.push({ step: 4, name: '去AI味+修复', ok: await step4_deai() });
      results.push({ step: 5, name: '写队列', ok: await step5_queue() });
      results.push({ step: 6, name: '每日复盘', ok: await step6_review() });
      results.push({ step: 7, name: '数据台账', ok: await step7_ledger() });
      results.push({ step: 8, name: '预警检查', ok: await stepAlert() });

      log('INFO', '───────────────────────────────────────');
      log('INFO', '工作流执行结果:');
      results.forEach(r => {
        log(r.ok ? 'INFO' : 'ERROR', `  ${r.step}. ${r.name}: ${r.ok ? '✅' : '❌'}`);
      });
      const passed = results.filter(r => r.ok).length;
      log('INFO', `完成: ${passed}/${results.length}`);
      log('INFO', '═══════════════════════════════════════');
      break;
  }
}

main().catch(e => {
  log('ERROR', '工作流异常: ' + e.message);
  process.exit(1);
});
