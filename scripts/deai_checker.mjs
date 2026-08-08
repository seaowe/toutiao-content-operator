#!/usr/bin/env node
/**
 * 国鸿头条号运营专家 Skill —— 去AI味模块
 * 
 * 核心能力1：原创度检测与净化
 * - 检测27个AI高频套话词
 * - 检测AI抽象高频词（赋能/抓手/底层逻辑等）
 * - 检测5类结构套路（二元对比/否定列举/反问自答等）
 * - 启发式原创度评分（0-1）
 * - 兜底净化：原创度<70%自动去味
 * 
 * 使用方式：
 *   node deai_checker.mjs --check "要检测的文本"
 *   node deai_checker.mjs --strip "要净化的文本"
 *   node deai_checker.mjs --score "要评分的文本"
 */

import { aiTellCount, aiVocabCount, structuralHitCount, estimateOriginality, stripTells, ensureOriginal } from './deai.mjs';

const args = process.argv.slice(2);
const mode = args[0] || '--help';
const text = args[1] || '';

if (mode === '--help' || !text) {
  console.log(`
去AI味检测工具

用法：
  node deai_checker.mjs --check "<文本>"     检测AI味指标
  node deai_checker.mjs --strip "<文本>"     自动去味
  node deai_checker.mjs --score "<文本>"     评分原创度
  node deai_checker.mjs --ensure '<JSON>'    兜底净化（原创度<70%时自动去味）

示例：
  node deai_checker.mjs --check "首先其次综上所述"
  node deai_checker.mjs --score "今年猪价涨了，你家买肉了吗？"
`);
  process.exit(0);
}

if (mode === '--check') {
  const tells = aiTellCount(text);
  const vocab = aiVocabCount(text);
  const structs = structuralHitCount(text);
  console.log('=== AI味检测 ===');
  console.log(`AI套话词命中: ${tells} 个`);
  console.log(`AI高频词命中: ${vocab} 个`);
  console.log(`结构套路命中: ${structs.join(', ') || '无'}`);
  console.log(`综合评分: ${estimateOriginality(text, [text]).toFixed(2)}`);
}

if (mode === '--strip') {
  const cleaned = stripTells(text);
  console.log('=== 去味后文本 ===');
  console.log(cleaned);
}

if (mode === '--score') {
  const score = estimateOriginality('', [text]);
  console.log('=== 原创度评分 ===');
  console.log(`评分: ${score.toFixed(2)} (${(score * 100).toFixed(0)}%)`);
  console.log(score >= 0.7 ? '✅ 达标（≥70%）' : '❌ 未达标（<70%），建议去味');
}

if (mode === '--ensure') {
  try {
    const content = JSON.parse(text);
    const result = ensureOriginal(content, 0.7);
    console.log(JSON.stringify(result, null, 2));
  } catch (e) {
    console.error('JSON解析失败:', e.message);
  }
}
