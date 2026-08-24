# 项目记忆 - 国鸿生态园头条号自动化运营系统

## 系统架构

### 核心工作流 (scripts/workflow/)
- `run_workflow.mjs` - 主控制器，支持 --generate / --review / --ledger 命令
- `content_generator.mjs` - 内容生成器（调用 weitoutiao_content.mjs）
- `deai_workflow.mjs` - 去AI味处理
- `ledger.mjs` - 数据台账管理
- `alert_check.mjs` - 预警检查

### 生产脚本 (scripts/)
- `weitoutiao_content.mjs` - 确定性内容生成器（核心）
- `publish_weitoutiao.mjs` - 微头条发布
- `publish_article.mjs` - 文章发布
- `deai.mjs` - 去AI味引擎
- `quality_review_today.mjs` - 每日质量审查
- `adjust_frequency.mjs` - 发布频率调整
- `alert.mjs` - 预警系统
- `ledger.mjs` - 数据台账
- `fetch_analytics.mjs` - 数据分析获取
- `sync_ops_metrics.mjs` - 运营指标同步

### 配置文件 (configs/)
- `workflow_config.json` - 工作流主配置
- `toutiao_automation_config.json` - 自动化配置

### 数据文件
- `scripts/publish_schedule.json` - 发布排程（当前: 5微+1文，SUPPRESSION_RECOVERY_RAMP模式）
- `scripts/published_slots.json` - 已发布槽位记录（227条已发布，5条跳过）
- `scripts/freq_state.json` - 频率状态
- `scripts/last_publish.json` - 上次发布信息
- `scripts/hotspots/` - 热点数据（按日期）
- `scripts/weitoutiao_images/` - 微头条配图（33张）
- `scripts/covers/` - 文章封面图

## 2026-08-22 开源项目评估决策

| 项目 | Stars | 决策 | 理由 |
|------|-------|------|------|
| open-design | 88K | **清除** | 与现有 ardot 设计技能重叠，且依赖外部 coding agent，不契合国鸿头条运营 |
| OpenViking | 29K | **保留参考** | L0/L1/L2分层+文件系统范式思路有价值，但部署复杂度高（四语言），当前规模不需要 |
| ModLens | - | **安装** | 为 dsh 文本模型补视觉能力，可直接用，安装到 dsh headless profile |
| voyager | 20K | **清除** | 浏览器扩展（Chrome/Firefox/Safari），与 dsh 无集成点，无业务价值 |
| archify | 14K | **安装** | 架构图生成 Skill，用于国鸿供应链平台方案文档、系统设计、流程图输出 |

## 关键决策记录

### 2026-08-21 工作流修复
- **问题**: `BUILDERS[seriesKey] is not a function` 错误
- **根因**: 日期格式不匹配（`YYYYMMDD` vs `YYYY-MM-DD`）
- **修复**: 统一使用 `YYYY-MM-DD` 格式
- **清理**: 删除58个.bak文件、15个调试脚本、3个.cjs文件、2个temp目录

### 发布频率策略
- 当前: 5微+1文（抑制期恢复阶段）
- 篇均展现: 105（恢复中， baseline 841）
- 触发条件: 连续2天≥400→8档；连续2天≥600→10档
- 回退条件: 任一天<50 或 spam标记→立即回3档

### 内容生成器
- 10个系列: price, buy, farm, solar, brand, kids, recipe, breaking, ip, weekend
- 工作日顺序: WEEKDAY_ORDER
- 周末顺序: WEEKEND_ORDER
- 去AI味: 原创度≥0.70，AI味词=0

## 执行命令

```bash
# 内容生成
node scripts/workflow/run_workflow.mjs --generate

# 质量审查
node scripts/quality_review_today.mjs YYYY-MM-DD

# 数据台账
node scripts/workflow/ledger.mjs --summary

# 完整工作流（需修复publish依赖）
node scripts/workflow/run_workflow.mjs --full
```

## 输出目录
- `outputs/analytics/` - 生成内容、质量报告
- `outputs/ledger/` - 月度台账
- `outputs/logs/workflow/` - 工作流日志
- `outputs/logs/automation/` - 自动化日志

## dsh 配置与修复
- **EPERM 修复**：修补 `~/.workbuddy/binaries/node/versions/22.22.2/node_modules/@deepseek-ai/dsh/lib/profile-boot-DG5t9aNs.js`，将 `prepareProfile` 中的 `writeFileSync(cordis.yml)` 改为 try-catch，EPERM 时静默跳过（备份在 `.bak`）
- **archify-dsh**：已安装到 headless profile，`cordis.patch.yml` 已写入
- **Web UI**：port 3081 正常运行
- **待解决**：`AGNES_API_KEY` 未设置，headless 模式因此静默退出（exit 1）

## 重要文件路径
- 工作流配置: `configs/workflow_config.json`
- 发布排程: `scripts/publish_schedule.json`
- 已发布记录: `scripts/published_slots.json`
- 热点数据: `scripts/hotspots/YYYY-MM-DD.json`
