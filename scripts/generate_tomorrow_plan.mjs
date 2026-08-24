// generate_tomorrow_plan.mjs — 输出 08-15 4 条确定性选题（基于08-14复盘TOP1共性：具体数字+全国民生+场景提问）
// 系列感知的 OPENERS/CLOSERS 已生效；本脚本读取 publish_schedule.json 的 weitoutiao_hours 与 article slot，
// 验证明天 4 条内容 + 给 AGNES 配图 prompt。
import fs from 'fs';
import path from 'path';
import { generate } from './weitoutiao_content.mjs';

const OUT_DIR = 'C:/Users/Administrator/WorkBuddy/Claw/outputs';
const SCHED = JSON.parse(fs.readFileSync('C:/Users/Administrator/WorkBuddy/Claw/scripts/publish_schedule.json', 'utf8'));
const HOURS = (SCHED.weitoutiao_hours || [8, 12, 16, 20]);
const ARTICLE_SLOT = 5; // 10:30

const TOMORROW = '2026-08-15';

function slotToTime(slot) {
  return ['00:30','02:30','04:30','06:30','08:30','10:30','12:30','14:30','16:30','18:30','20:30','22:30'][slot];
}

console.log('===========================================');
console.log('08-15 发布计划（基于 08-14 复盘 TOP1 TOP2 共性整改）');
console.log('微头条档 [' + HOURS.join(',') + ']  文章档 slot[' + ARTICLE_SLOT + ']=' + slotToTime(ARTICLE_SLOT));
console.log('===========================================');

console.log('\n──── 微头条 4 条 ────');
for (const h of HOURS) {
  const c = generate(TOMORROW, h);
  const fullText = c.paragraphs.join('\n');
  console.log('\n【' + h + ':00】 系列=' + c.series + '  标题(视觉标题/opener)=' + c.title);
  console.log('  字数: ' + fullText.length + '字');
  console.log('  正文:');
  for (const p of c.paragraphs) console.log('    - ' + p.slice(0, 90) + (p.length > 90 ? '...' : ''));
  console.log('  配图: AGNES 候选 prompt = "a realistic photo about ' + c.series + ' in rural farm setting, natural sunlight, photographic, no text, no watermark"');
}

console.log('\n──── 文章 slot[' + ARTICLE_SLOT + ']=' + slotToTime(ARTICLE_SLOT) + ' ────');
// 文章用 article_content.mjs; 这里只验证大方向
console.log('  选题方向: 菜价周报（复盘 TOP1 公性、菜价条已破 0 读）— 写一篇1500-2000字数据型综述');
console.log('  封面: AGNES prompt = "vegetable market price sign with fresh produce, photographic, no text watermark"');
