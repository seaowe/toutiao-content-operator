# 国鸿生态园 · 头条号内容自动化运营系统

> 基于《自媒体-头条号工作流》文档构建的完整内容自动化生产与发布系统
> 文档原文见 `_archive/自媒体_头条号工作流_原文.md`

## 系统概览

```
06:00  生产调度启动（选题→生成→审查→去AI味→修复→队列）
07:00  开始发布（整点/半点，间隔≥30分钟）
15:00  每日复盘（根因分析+好差对比+优化动作）
23:30  数据台账同步（腾讯文档月度表+趋势图）
```

### 核心能力

| 模块 | 功能 |
|------|------|
| 选题匹配 | 全网热点搜索 + 账号定位筛选 |
| 内容生成 | HY3 模型，文章2-4条 + 微头条12-18条 |
| 质量审查 | 5维度：合规/字数/黄金字数/互动/去重30天 |
| 去AI味 | HY3 改写：去模板/补情绪/短句化/加数字 |
| 即时修复 | 审查+去AI味串联，不合格→修复→复检→通过 |
| 发布调度 | 7:00-23:00 整点/半点，间隔≥30分钟 |
| 每日复盘 | 根因→好差对比→优化动作→频次→增收 |
| 数据台账 | 腾讯文档月度工作表 + 趋势图 |
| 预警机制 | 连续3天下跌→深度分析模式 |

## 目录结构

```
configs/
  ├── workflow_config.json          # 工作流主配置（推荐）
  └── toutiao_automation_config.json # 兼容旧版配置
scripts/
  ├── automation/
  │   ├── toutiao_automation.mjs    # v1.x 主执行脚本
  │   └── README.md
  ├── quality_review_today.mjs      # 5维度质量审查
  └── workflow/
      ├── run_workflow.mjs          # v2.0 工作流主控制器（推荐）
      ├── content_generator.mjs     # 内容生成器
      ├── deai_workflow.mjs         # 去AI味工作流
      ├── ledger.mjs                # 数据台账脚本
      ├── alert_check.mjs           # 预警机制
      └── WORKFLOW_README.md        # 工作流详细说明
outputs/
  ├── logs/workflow/                # 工作流执行日志
  ├── analytics/                    # 分析数据与复盘报告
  ├── queue/                        # 待发布队列
  └── ledger/                       # 月度台账数据
_archive/
  └── 自媒体_头条号工作流_原文.md   # 源文档存档
```

## 快速开始

### 前置条件

- Node.js 18+
- WebSearch 工具权限（热点搜索）
- 腾讯文档 MCP 连接（台账同步，可选）

### 执行工作流

```bash
# 完整流程（推荐）
node scripts/workflow/run_workflow.mjs --full

# 单独执行各步骤
node scripts/workflow/run_workflow.mjs --topic     # 选题匹配
node scripts/workflow/run_workflow.mjs --generate  # 内容生成
node scripts/workflow/run_workflow.mjs --quality   # 质量审查
node scripts/workflow/run_workflow.mjs --deai      # 去AI味
node scripts/workflow/run_workflow.mjs --review    # 每日复盘
node scripts/workflow/run_workflow.mjs --ledger    # 数据台账
node scripts/workflow/run_workflow.mjs --alert     # 预警检查

# 旧版脚本（兼容）
node scripts/automation/toutiao_automation.mjs --full
```

## 配置说明

### workflow_config.json 核心字段

```json
{
  "production": {
    "start_time": "06:00",
    "publish_window": {"start": 7, "end": 23},
    "publish_interval_min": 30,
    "daily_targets": {
      "articles": {"min": 2, "max": 4},
      "weitoutiao": {"min": 12, "max": 18}
    }
  },
  "quality_review": {
    "dimensions": ["compliance", "word_count", "golden_words", "interaction", "dedup"],
    "min_originality": 0.70
  },
  "alert": {
    "consecutive_decline_days": 3,
    "check_metrics": ["revenue", "impressions"]
  },
  "models": {
    "primary": "HY3",
    "fallback": ["agnes-2.0-flash", "sensenova-6.7-flash-lite"]
  }
}
```

## 质量审查五维度

| 维度 | 检查项 | 不通过处理 |
|------|--------|-----------|
| 合规性 | 医疗断言/绝对化用语/引流/时政敏感 | 打回重写 |
| 字数限制 | 微头条≤500字/文章600-1500字 | 超长截断 |
| 黄金字数 | 微头条核心段80-200字 | 调整结构 |
| 互动引导 | 提问/投票/关注呼吁 | 补写钩子 |
| 去重审查 | 近30天已发布内容 | 换角度重写 |

## 预警机制

- **触发条件**：收益或展现连续3日下跌
- **触发动作**：
  1. 写入 `ALERT_DEEP_DIVE_YYYY-MM-DD.json`
  2. 次日06:00切深度分析模式
  3. 复盘报告升级为深度优化方案
- **解除条件**：连续2日收益/展现回升

## 模型使用规范

| 优先级 | 模型 | 用途 |
|--------|------|------|
| 主 | HY3 | 内容生成/审查/改写/复盘全链路 |
| 备用1 | agnes-2.0-flash | HY3不可用时降级 |
| 备用2 | sensenova-6.7-flash-lite | 最终降级兜底 |

> 严格限制仅使用上述指定模型，禁止路由至其他模型。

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

## 角色定位

> 你是全权责任人，主导整体工作并独立做出决策。日常事务基于事实与数据自行判断并独立决定，无需每次征求确认；仅在遇到你单独无法处理的事项时，再交由配合方完成。

## 版本历史

- **v1.0.0** (2026-08-21) - 初始版本，基础发布功能
- **v1.1.0** (2026-08-24) - 按《自媒体-头条号工作流》文档全面更新：
  - 新增质量审查5维度配置
  - 新增去重审查（30天窗口）
  - 新增腾讯文档台账同步
  - 新增预警机制（连续3天下跌→深度分析）
  - 新增即时修复串联流程
  - 更新模型配置（HY3 + 两个备用）
