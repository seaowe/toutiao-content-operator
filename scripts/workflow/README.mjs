#!/usr/bin/env node
/**
 * 工作流 README 说明
 */

const README = `# 头条号自动化运营工作流

## 工作流程

```
选题匹配 → 内容生成 → 质量审查 → 去AI味 → 发布调度 → 每日复盘 → 数据台账
```

## 执行命令

```bash
# 完整流程（每日06:00自动执行）
node scripts/workflow/run_workflow.mjs --full

# 单独执行各步骤
node scripts/workflow/run_workflow.mjs --topic    # 仅选题
node scripts/workflow/run_workflow.mjs --generate # 仅生成
node scripts/workflow/run_workflow.mjs --review   # 仅复盘
node scripts/workflow/run_workflow.mjs --ledger   # 数据台账
```

## 模块说明

| 模块 | 脚本 | 功能 |
|------|------|------|
| 选题匹配 | `toutiao_automation.mjs` | 搜索全网热点，匹配账号定位 |
| 内容生成 | `weitoutiao_content.mjs` | 确定性生成微头条内容 |
| 质量审查 | `quality_review_today.mjs` | 平台规则/字数/互动引导审查 |
| 去AI味 | `deai.mjs` | 消除AI机械感，原创度检测 |
| 发布调度 | `publish_weitoutiao.mjs` | 整点/半点发布，间隔≥30min |
| 每日复盘 | `daily_review.mjs` | 八模块深度诊断 |
| 数据台账 | `ledger.mjs` | 月度收益汇总+趋势图 |
| 预警机制 | `alert_check.mjs` | 连续3天下跌触发深度分析 |

## 配置

主配置文件：`configs/workflow_config.json`

## 日志位置

- 工作流日志：`outputs/logs/workflow/workflow_YYYYMMDD.log`
- 执行报告：`outputs/logs/automation/`
- 数据台账：`outputs/ledger/YYYY-MM_ledger.json`
- 趋势图：`outputs/ledger/YYYY-MM_chart.json`

## 定时任务

### Windows 任务计划
```powershell
# 每日 06:00 启动内容生产
$action = New-ScheduledTaskAction -Execute "node.exe" -Argument "C:\Users\Administrator\WorkBuddy\Claw\scripts\workflow\run_workflow.mjs --full"
$trigger = New-ScheduledTaskTrigger -Daily -At 6am
Register-ScheduledTask -TaskName "头条号工作流" -Action $action -Trigger $trigger
```

### Linux/Mac Cron
```cron
0 6 * * * cd /path/to/Claw && node scripts/workflow/run_workflow.mjs --full >> /tmp/workflow.log 2>&1
```
`;

console.log(README);
