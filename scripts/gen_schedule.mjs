import { generate } from './weitoutiao_content.mjs';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, '..', '微头条排期表_2026-07-17起.md');

const DAYS = parseInt(process.argv[2] || '30', 10);
const start = new Date('2026-07-17T00:00:00');

let md = '# 国鸿生态园头条号 · 微头条排期表\n\n';
md += `> 生成规则：以「日期 + 整点」为种子确定性生成，**同一时刻固定不重复**（可重跑幂等）；相邻整点来自不同系列（选购/亲子/节气/农场/品牌/食谱/周末/IP），周末自动偏向亲子与周末特别。\n`;
md += `> 发布时段：每天 6:00–23:00 每个整点 1 条（共 18 条/天）。首发 + 引用AI 默认勾选。\n`;
md += `> 排期起始：2026-07-17（周五）。本表覆盖 ${DAYS} 天。\n\n`;

const seriesCount = {};
for (let i = 0; i < DAYS; i++) {
  const d = new Date(start.getTime() + i * 86400000);
  const ds = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  const wd = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()];
  const isWE = (d.getDay() === 0 || d.getDay() === 6);
  md += `## ${ds} ${wd}${isWE ? ' · 周末' : ''}\n\n`;
  md += '| 时间 | 系列 | 选题标题 |\n|------|------|----------|\n';
  for (let h = 6; h <= 23; h++) {
    const c = generate(ds, h);
    seriesCount[c.series] = (seriesCount[c.series] || 0) + 1;
    md += `| ${String(h).padStart(2, '0')}:00 | ${c.series} | ${c.title} |\n`;
  }
  md += '\n';
}

md += '---\n\n## 系列分布统计（' + DAYS + ' 天）\n\n';
for (const k of Object.keys(seriesCount).sort((a, b) => seriesCount[b] - seriesCount[a])) {
  md += `- ${k}：${seriesCount[k]} 条\n`;
}

fs.writeFileSync(OUT, md);
console.log('排期表已生成：', OUT, `(${DAYS} 天)`);
