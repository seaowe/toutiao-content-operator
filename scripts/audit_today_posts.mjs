// audit_today_posts.mjs — 今日 3 条内容深度质量审查 + 去 AI 味自检
import { selfCheckReport, estimateOriginality } from './deai.mjs';

const posts = [
  {
    hour: 8, series: 'FARM·病虫害防治',
    title: '三伏天厨房搭配，换还是不换？',
    paras: [
      '黄板、诱捕灯、天敌昆虫多管齐下，能物理就不用药。',
      '叶子干净，孩子摘了敢直接洗了吃。',
      '这些法子看着慢，但产出的东西经得起化验；我们敢让孩子直接摘了洗了吃，底气就在这套标准里。',
      '农业没有捷径，把每一步做对，味道自己会说话；国鸿用数据管地，定期测土测水，懂土才能种出稳当的菜。',
      '下次来国鸿生态园，你最想先比对哪样？'
    ]
  },
  {
    hour: 9, series: 'SOLAR·立秋',
    title: '同样一块肉，有人卖贵一倍还踩坑。',
    paras: [
      '立秋贴秋膘要缓，先润燥，银耳百合先喝起来。',
      '国鸿当日鲜配的银耳、百合、梨，应着节气上桌最舒服。',
      '老人常说不时不食，不是矫情是经验；反季菜靠催，口感养分都打折，国鸿按节气排种植，什么季节上什么菜。',
      '节气菜讲究个鲜，当天采当天吃，营养和口味都在顶峰；老人常说不时不食，顺着节气吃身体少闹毛病。',
      '你觉得哪一点最实用？告诉我。'
    ]
  },
  {
    hour: 12, series: 'BREAKING·生鲜电商洗牌',
    title: '最近农业圈吵翻天的那件事，说句实话。',
    paras: [
      '生鲜电商洗牌最近热度很高，说说国鸿的看法。',
      '烧钱换市场的时代过去了。最后活下来的，是有供应链根基的。',
      '热度会过去，但把地种好这件事，国鸿一天没停过；喧嚣里最该守住的，是老百姓碗里的安心，这点不含糊。',
      '农业不是快生意，慢工出细活，我们认这个理；从田间到餐桌每一步有记录，出了问题一追到底，不玩虚的。',
      '觉得有用，转发给家里常买菜的那位看看？'
    ]
  }
];

for (const p of posts) {
  const r = selfCheckReport(p.title, p.paras, 0.7);
  console.log('═══════════════════════════════════════════');
  console.log(`时间=${p.hour}:00 系列=${p.series}`);
  console.log(`标题(微头条首句即视觉标题): ${p.title}`);
  console.log(`原创度分: ${r.score.toFixed(3)}  L4通过: ${r.L4.pass}  总评: ${r.summary}`);
  console.log(`L1 硬规则: pass=${r.L1.pass}  banned=${r.L1.details.bannedWords}  punct=${r.L1.details.punctViolation}  notButTrio=${r.L1.details.notButTrio}  struct=${r.L1.details.structTells}`);
  console.log(`L2 风格: pass=${r.L2.pass}  hook=${r.L2.details.openingHook}  colloq=${r.L2.details.colloqUsed}  punctClean=${r.L2.details.punctClean}`);
  console.log(`L3 内容: pass=${r.L3.pass}  number=${r.L3.details.hasNumber}  local=${r.L3.details.hasLocal}  view=${r.L3.details.hasViewpoint}`);
}