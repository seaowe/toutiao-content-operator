#!/usr/bin/env node
/**
 * 去AI味工作流模块
 * 对生成内容进行去AI味检测和净化
 */

import fs from 'fs';
import path from 'path';
import { cleanText, selfCheckReport } from '../deai.mjs';

const ROOT = 'C:/Users/Administrator/WorkBuddy/Claw';
const DATE = process.argv[2] || new Date().toISOString().slice(0, 10); // YYYY-MM-DD
const OUTPUT_DIR = path.join(ROOT, 'outputs/analytics');

function runDeAIWorkflow() {
  console.log(`[deai] 开始去AI味工作流 - ${DATE}`);
  
  // 读取今日生成内容
  const contentFile = path.join(OUTPUT_DIR, `content_${DATE}.json`);
  if (!fs.existsSync(contentFile)) {
    console.log('[deai] 无内容文件，跳过');
    return;
  }
  
  const contents = JSON.parse(fs.readFileSync(contentFile, 'utf8'));
  let totalFixed = 0;
  
  for (const item of contents) {
    const report = selfCheckReport(item.title, [item.body]);
    const cleaned = cleanText(item.body);
    
    if (report.score < 1.0 || item.body !== cleaned) {
      item.body = cleaned;
      totalFixed++;
      console.log(`  [${item.type}] ${item.title}: 原始度 ${report.score} → 已净化`);
    } else {
      console.log(`  [${item.type}] ${item.title}: 通过 (${report.score})`);
    }
  }
  
  // 保存净化后内容
  fs.writeFileSync(contentFile, JSON.stringify(contents, null, 2), 'utf8');
  console.log(`[deai] 完成: 净化 ${totalFixed} 条，通过 ${contents.length - totalFixed} 条`);
}

runDeAIWorkflow();
