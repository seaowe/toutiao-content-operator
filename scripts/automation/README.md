# 国鸿头条号自动化内容运营系统 v2.0

## 系统概述

自动化内容运营系统是一套完整的内容生产与发布解决方案，支持：
- 全网热点自动搜索
- 基于账号定位的内容创作
- 复盘数据驱动的优化决策
- 动态频率调整
- 定时窗口自动发布
- 结构化执行日志

## 目录结构

```
configs/
  └── toutiao_automation_config.json  # 主配置文件
scripts/
  └── automation/
      ├── toutiao_automation.mjs      # 主执行脚本
      └── README.md                   # 本文档
outputs/
  ├── logs/automation/                # 执行日志
  │   ├── 2026-08-06.log              # 每日日志
  │   └── 执行报告_2026-08-06.json    # 执行报告
  ├── hotspots/                       # 热点数据
  │   └── 2026-08-06.json
  └── 评论草稿/                       # 种子评论草稿
      ├── 评论草稿_2026-08-06_weitoutiao.md
      └── 评论草稿_2026-08-06_article.md
```

## 配置说明

### 账号定位参数
```json
{
  "account": {
    "name": "国鸿生态园",
    "category": "三农",
    "tone": "务实亲民、专业可信、有温度",
    "target_audience": "南昌及周边城市中高端家庭消费者",
    "brand_keywords": ["国鸿", "有机", "生态园", "南昌", "蒋巷"]
  }
}
```

### 热点搜索范围
```json
{
  "hotspot": {
    "sources": [
      {"name": "微博热搜", "enabled": true},
      {"name": "百度热搜", "enabled": true},
      {"name": "头条热榜", "enabled": true}
    ],
    "search_range": {
      "categories": ["社会", "民生", "三农", "健康", "本地"],
      "keywords": ["食品安全", "有机", "猪肉", "南昌"]
    }
  }
}
```

### 发布时间窗口
```json
{
  "publish": {
    "schedule": {
      "weitoutiao": {"hours": [8, 9, 12, 15, 18, 20]},
      "article": {"slots": [{"hour": 10, "minute": 30}, ...]}
    }
  }
}
```

### 复盘报告数据源
```json
{
  "review": {
    "data_sources": [
      {"path": "outputs/analytics/日复盘_YYYY-MM-DD.md", "type": "daily_review"},
      {"path": "outputs/analytics/daily_snapshot_YYYY-MM-DD.json", "type": "daily_snapshot"}
    ]
  }
}
```

## 执行方式

### 手动运行
```bash
# 完整执行
node scripts/automation/toutiao_automation.mjs --full

# 仅搜索热点
node scripts/automation/toutiao_automation.mjs --hotspots

# 解析复盘
node scripts/automation/toutiao_automation.mjs --review 2026-08-05

# 查看今日槽位
node scripts/automation/toutiao_automation.mjs --slots
```

### 定时运行
配置 cron 任务（Linux/Mac）：
```cron
0 3 * * * cd /path/to/Claw && node scripts/automation/toutiao_automation.mjs --full >> /tmp/toutiao_automation.log 2>&1
```

配置 Windows 任务计划程序：
- 触发器：每日 03:00
- 操作：`node.exe scripts/automation/toutiao_automation.mjs --full`
- 工作目录：`C:\Users\Administrator\WorkBuddy\Claw`

## 执行流程

```
┌─────────────────┐
│  启动执行流程   │
└────────┬────────┘
         ↓
┌─────────────────┐
│  1. 搜索热点    │ → 聚合微博/百度/头条热榜
└────────┬────────┘
         ↓
┌─────────────────┐
│  2. 解析复盘    │ → 读取昨日数据，调频决策
└────────┬────────┘
         ↓
┌─────────────────┐
│  3. 生成内容    │ → 基于热点+定位创作
└────────┬────────┘
         ↓
┌─────────────────┐
│  4. 去AI味检测  │ → 原创度评分 ≥70%
└────────┬────────┘
         ↓
┌─────────────────┐
│  5. 执行发布    │ → 浏览器自动化发布
└────────┬────────┘
         ↓
┌─────────────────┐
│  6. 输出日志    │ → 结构化执行报告
└─────────────────┘
```

## 决策逻辑

### 调频决策矩阵
| 条件 | 决策 | 说明 |
|------|------|------|
| 信用分 < 100 | PAUSE | 熔断停更 |
| 连续0阅读 ≥ 7天 | DOWN | 降回养号模式 |
| 连续破0阅读 ≥ 3天 | UP | 加码放量 |
| 其他 | HOLD | 维持现状 |

### 内容质量标准
- **去AI味阈值**：≥70%
- **字数要求**：微头条 150-300字，文章 600-900字
- **必备元素**：热点钩子 + 观点立场 + 国鸿做法 + 互动问句
- **合规铁律**：引用AI勾选，取消头条首发

## 日志说明

### 执行日志
```
✅ [2026-08-06 03:00:01] 配置加载成功
✅ [2026-08-06 03:00:02] 发布排程加载成功
✅ [2026-08-06 03:00:15] 热点搜索完成，共20条
✅ [2026-08-06 03:00:20] 复盘报告解析完成: 展现2872, 阅读0, 信用分100
✅ [2026-08-06 03:00:21] 调频决策：HOLD - 数据正常
✅ [2026-08-06 03:00:22] 今日槽位：9 个
✅ [2026-08-06 03:01:05] 内容生成完成，去AI味得分: 0.85
✅ [2026-08-06 03:01:06] 发布成功（模拟）
...
✅ [2026-08-06 03:15:30] 总耗时：929 秒
✅ [2026-08-06 03:15:30] 成功：9 / 失败：0
```

### 执行报告（JSON）
```json
{
  "date": "2026-08-06",
  "start_time": "2026-08-06T03:00:01.000Z",
  "end_time": "2026-08-06T03:15:30.000Z",
  "duration_seconds": 929,
  "frequency_decision": {"decision": "HOLD", "reason": "数据正常"},
  "hotspots_count": 20,
  "slots_count": 9,
  "results": [...]
}
```

## 与现有系统关系

### 替代关系
- ✅ 替代 `scripts/publish_weitoutiao.mjs`
- ✅ 替代 `scripts/run_article_slot.mjs`
- ✅ 替代 `scripts/adjust_frequency.mjs`
- ✅ 替代 `scripts/publish_monitor.mjs`

### 兼容关系
- ✅ 读取 `scripts/publish_schedule.json`（现有排程配置）
- ✅ 读取 `outputs/analytics/日复盘_*.md`（现有复盘报告）
- ✅ 读取 `scripts/hotspots/*.json`（现有热点数据）
- ✅ 写入 `outputs/评论草稿/`（兼容现有流程）

## 注意事项

1. **首次运行**：需手动运行 `--hotspots` 测试热点搜索是否正常
2. **真实发布**：当前为模拟发布，需接入浏览器自动化才能真实发布
3. **API 密钥**：热点搜索需配置 WebSearch 工具权限
4. **定时任务**：建议配置为每日 03:00 执行，避开业务高峰

## 版本历史

- **v2.0.0** (2026-08-06)：完整重构，支持全流程自动化
- **v1.0.0** (2026-07-28)：初始版本，基础发布功能
