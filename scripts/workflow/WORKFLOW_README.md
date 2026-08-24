# 头条号内容自动化运营工作流

> 按《自媒体-头条号工作流》文档建立的完整自动化运营系统
> 文档原文见 `_archive/自媒体_头条号工作流_原文.md`

## 工作流架构

```
06:00 生产调度 ─────────────────────────────────────────────
│
├─ 1.选题匹配 (WebSearch → 热点库 → 账号定位筛选)
│       ↓
├─ 2.内容生成 (HY3 初稿, 文章2-4 + 微头条12-18)
│       ↓
├─ 3.质量审查 (5维: 合规 / 字数 / 黄金字数 / 互动 / 去重30天)
│       ↓
├─ 4.去AI味 (HY3 改写: 去模板/补情绪/短句化/加数字)
│       ↓
├─ 5.即时修复 (审查+去AI味串联, 不合格→修复→复检→通过)
│       ↓
└─ → 待发布队列 outputs/queue/YYYY-MM-DD.json

07:00-23:00 发布调度 ──────────────────────────────────────
├─ 读队列 → 整点/半点节点 → 间隔≥30min → 按序发布
└─ 写回 status:published + published_slots.json

15:00 每日复盘 ────────────────────────────────────────────
├─ 数据: 收益/展现/阅读/互动
├─ 诊断: 根因 → 好内容 vs 差内容对比 → 优化动作 → 频次调整 → 增收方法
├─ 预警: 连续3天下跌 → 写 ALERT_DEEP_DIVE_*.json
└─ 调频: 更新 publish_schedule.json

23:30 数据台账 ────────────────────────────────────────────
├─ 本地: YYYY-MM_ledger.json + chart.json
├─ 腾讯文档: 月度工作表 + 趋势图 (实时同步)
└─ 每月1号新建当月工作表
```

## 目录结构

```
configs/
  ├── workflow_config.json          # 工作流主配置
  └── toutiao_automation_config.json # 自动化配置（兼容）

scripts/
  ├── workflow/
  │   ├── run_workflow.mjs          # 工作流主控制器
  │   ├── content_generator.mjs     # 内容生成器
  │   ├── quality_review.mjs        # 5维质量审查
  │   ├── deai_workflow.mjs         # 去AI味工作流
  │   ├── ledger.mjs                # 数据台账
  │   ├── alert_check.mjs           # 预警机制
  │   └── README.mjs                # 帮助文档
  └── automation/
      └── toutiao_automation.mjs    # 热点搜索

outputs/
  ├── logs/
  │   └── workflow/workflow_YYYYMMDD.log
  ├── analytics/
  │   ├── content_YYYYMMDD.json     # 生成内容
  │   ├── daily_snapshot_YYYYMMDD.json
  │   ├── 日复盘_YYYYMMDD.md
  │   └── ALERT_DEEP_DIVE_YYYY-MM-DD.json  # 预警标记
  └── queue/
      └── YYYY-MM-DD.json           # 待发布队列
  └── ledger/
      ├── YYYY-MM_ledger.json
      └── YYYY-MM_chart.json
```

## 执行命令

```bash
# 完整工作流
node scripts/workflow/run_workflow.mjs --full

# 单独执行各步骤
node scripts/workflow/run_workflow.mjs --topic     # 选题匹配
node scripts/workflow/run_workflow.mjs --generate  # 内容生成
node scripts/workflow/run_workflow.mjs --quality   # 质量审查
node scripts/workflow/run_workflow.mjs --deai      # 去AI味
node scripts/workflow/run_workflow.mjs --review    # 每日复盘
node scripts/workflow/run_workflow.mjs --ledger    # 数据台账

# 其他工具
node scripts/workflow/quality_review.mjs <DATE>     # 质量审查
node scripts/workflow/deai_workflow.mjs <DATE>      # 去AI味
node scripts/workflow/ledger.mjs --update           # 更新台账
node scripts/workflow/ledger.mjs --sync-tdoc        # 同步腾讯文档
node scripts/workflow/alert_check.mjs               # 预警检查
```

## 质量审查五维度

| 维度 | 检查内容 | 不通过处理 |
|------|----------|-----------|
| 合规性 | 医疗断言/绝对化用语/引流/时政敏感 | 打回重写 |
| 字数限制 | 微头条≤500字/文章按品类 | 超长截断 |
| 黄金字数 | 微头条核心段80-200字/文章首屏密度 | 调整结构 |
| 互动引导 | 提问/投票/关注呼吁 | 补写钩子 |
| 去重审查 | 近30天已发布内容 | 换角度重写 |

## 数据台账（腾讯文档）

- 载体: 腾讯文档在线表格，文件名 `国鸿头条号运营台账`
- 月度工作表: 每月1号新建（如 `2026-08`），每日一行
- 字段: 日期、收益、展现、阅读、CTR、互动、涨粉、发布条数、破0条数
- 累计: 月表底部行做当月累计/均值
- 趋势图: 腾讯文档原生图表，X=日期，Y=收益/展现/阅读
- 脚本: `ledger.mjs --sync-tdoc` 每日23:30追加/覆盖

## 预警机制

- **触发**: 收益或展现连续3日下跌（或3日无稳步增长）
- **动作**:
  1. 写 `ALERT_DEEP_DIVE_YYYY-MM-DD.json` (`deep_dive=true`)
  2. 次日06:00生产切"深度分析模式"：收窄选题到高破0率品类、强化互动钩子、降量保质
  3. 复盘报告"增收方法"升级为"深度优化方案"
- **解除**: 连续2日收益/展现回升即清除预警标记

## 模型使用规范

| 优先级 | 模型 | 用途 |
|--------|------|------|
| 主 | HY3 | 内容生成/审查/改写/复盘全链路 |
| 备用1 | agnes-2.0-flash | HY3不可用时降级 |
| 备用2 | sensenova-6.7-flash-lite | 最终降级兜底 |

> 严格限制仅使用上述指定模型，禁止路由至其他模型。

## 角色定位

> 你是全权责任人，主导整体工作并独立做出决策。日常事务基于事实与数据自行判断并独立决定，无需每次征求确认；仅在遇到你单独无法处理的事项时，再交由配合方完成。

## 关键指标

| 指标 | 目标值 | 说明 |
|------|--------|------|
| 原创度 | ≥70% | 去AI味后必须达标 |
| 微头条字数 | 80-500字 | 核心段80-200字黄金区间 |
| 文章字数 | 600-1500字 | 保证深度 |
| 发布间隔 | ≥30分钟 | 避免被判定为违规 |
| 日复盘 | 15:00 | 固定时间执行 |
| 去重窗口 | 30天 | 与已发布内容查重 |

## 熔断机制

- 信用分 < 100 → 暂停发布
- 连续7天0阅读 → 降回养号模式
- 连续3天收益下跌 → 触发深度分析
- 出现spam标记 → 立即熔断

## 版本历史

- **v1.0.0** (2026-08-21) - 初始版本
- **v1.1.0** (2026-08-24) - 按《自媒体-头条号工作流》文档对齐：新增质量审查5维度、去重审查、腾讯文档台账、预警标记写回、即时修复串联流程
