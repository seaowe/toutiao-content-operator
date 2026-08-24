#!/usr/bin/env node
/**
 * 高质量内容生成器（增强版）
 * 使用现有 weitoutiao_content.mjs 的内容库，结合热点生成更高质量文案
 */

import { generate } from '../weitoutiao_content.mjs';
import fs from 'fs';
import path from 'path';

const ROOT = 'C:/Users/Administrator/WorkBuddy/Claw';
// 保持 YYYY-MM-DD 格式，与 weitoutiao_content.mjs 内部解析兼容
const DATE = process.argv[2] || new Date().toISOString().slice(0, 10);
const OUTPUT_DIR = path.join(ROOT, 'outputs/analytics');
const SCHEDULE = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/publish_schedule.json'), 'utf8'));

if (!fs.existsSync(OUTPUT_DIR)) {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
}

function main() {
  console.log(`[generate] 开始生成 ${DATE} 的内容`);
  
  const slots = SCHEDULE.weitoutiao_hours || [8, 10, 12, 15, 20];
  const contents = [];
  
  slots.forEach(slot => {
    try {
      const content = generate(DATE, slot, []);
      if (content) {
        content.slot = slot;
        content.date = DATE;
        content.generated_at = new Date().toISOString();
        contents.push(content);
        console.log(`  [${slot}:00] ${content.title} (${content.series})`);
      } else {
        console.log(`  [${slot}:00] 生成失败，跳过`);
      }
    } catch (e) {
      console.log(`  [${slot}:00] 异常: ${e.message}`);
      console.log(`    ${e.stack.split('\n')[1]}`);
    }
  });
  
  // 保存
  const outputFile = path.join(OUTPUT_DIR, `content_${DATE}.json`);
  fs.writeFileSync(outputFile, JSON.stringify(contents, null, 2), 'utf8');
  
  console.log(`[generate] 完成: ${contents.length} 条内容`);
  console.log(`[generate] 输出: ${outputFile}`);
}

main();
