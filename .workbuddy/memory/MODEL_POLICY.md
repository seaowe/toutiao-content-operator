# 模型使用规范（MODEL POLICY）

> 生效时间：2026-08-08 ｜ 适用范围：国鸿集团全部自动化任务、脚本、内容生成链路
> 决策人：子渊（用户）｜ 执行人：国鸿（首席策划师 / 本助理）

## 一、核心规则（硬性）

1. **主力模型唯一：HY3。** 所有任务、对话、内容生成、自动化运行，默认且优先使用 HY3。
2. **备用模型唯一：agnes-2.0-flash。** 仅在 **HY3 不可用或异常**（超时、5xx、连接失败、返回为空且重试后仍失败）时，方可降级调用。
3. **白名单仅此两项：** `{HY3, agnes-2.0-flash}`。**禁止调用除上述两模型外的任何其他模型。**
4. **下列模型一律禁止**（含历史曾用）：sensenova / sensechat / 商汤全系、agnes-2.5-flash（已被 2.0 取代）、agnes 其他版本、deepseek / AITC-DeepSeek / DeepSeek 全系、glm / 智谱全系（glm-4.x、glm-5.x）、gpt / openai / chatgpt、claude / anthropic、qwen / 通义、kimi / moonshot、ernie / 文心、gemini / google、llama / mistral 等。
5. **禁止外部 LLM 端点 / 密钥：** `open.bigmodel.cn`、`cmecloud`、`sensenova`、`zai-org`、`api.openai.com` 等非授权端点，以及 `.zhipu_key`、`.env` 中的外部 LLM Key，一律不得存在于运行环境。

## 二、硬性拦截机制（代码层）

- `model_guard.mjs` / `model_guard.py` 为唯一模型调用入口封装：
  - `assertModel(model)` —— 任何显式模型请求前调用，非白名单直接抛错阻断。
  - `resolveModel()` —— 默认返回 HY3；仅当 `hy3Unavailable=true` 时返回 agnes-2.0-flash。
  - `guardedCall(model, fn)` —— 包裹一次调用：先 assert，捕获 HY3 异常后**自动降级** agnes-2.0-flash 并告警。
- 所有新建脚本若需调用模型，**必须**经由上述封装，不得裸写 `fetch(.../chat/completions)` 或硬编码非白名单模型名。
- 已隔离（_quarantine_forbidden_models/）的 `test_glm*.mjs` 与 `.zhipu_key` 为历史违规，不得恢复。

## 三、监控与告警机制

- **每日定时审计**：`scripts/model_audit.mjs` 扫描所有脚本/配置目录：
  - 代码文件（.mjs/.py/.js/.json）中的 forbidden 模型标识符、外部 LLM 端点、外部密钥文件；
  - 文档（.md）中的 forbidden 模型引用仅作**提示**，不计入阻断；
  - 各 automation 的 modelId 必须为空（=默认 HY3）或显式 HY3。
- **告警**：发现违规立即在审计报告中标记 `VIOLATION`，写入 `outputs/analytics/model_audit_<date>.json`，并在自动化输出中高亮；疑似活跃违规（代码中存在外部端点调用）立即创建阻断标记并通知用户。
- **阻断**：活跃违规脚本隔离至 `_quarantine_forbidden_models/`；外部密钥文件删除。

## 四、TOKEN 消耗定期审查

- 每周一 15:30「供应链部门周报」同源审查：核对各模型 TOKEN 消耗记录，确认除 HY3 / agnes-2.0-flash 外无其它模型消耗。
- 发现非白名单消耗即视为事故，回溯调用来源并修复拦截。

## 五、范围说明

- 本规范针对 **LLM / 文本生成** 模态的模型调用与 TOKEN 消耗。
- **图像生成 / 视频生成**（ImageGen、VideoGen 等多模态技能）及其依赖的专用模型（如图像文本编码器 qwen 系列）**不在本规范约束范围**，由平台对应模态独立管理；如需纳入，另行裁定。
- 文档中出现的友商模型对比文字（README、部署方案）仅为说明性内容，不产生 TOKEN 消耗，不视为违规，但建议加「历史参考」标注。

## 六、违规定义与处置

| 等级 | 情形 | 处置 |
|------|------|------|
| 阻断级 | 代码中存在非白名单模型端点调用 / 外部密钥 | 立即隔离脚本 + 删除密钥 + 告警 |
| 告警级 | 文档/注释中出现 forbidden 模型名 | 标注，不阻断 |
| 审查级 | TOKEN 记录出现非白名单消耗 | 事故回溯 |
