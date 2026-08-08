---
name: toutiao-content-operator
description: toutiao-content-operator - 去AI味检测、八模块数据复盘、自动调频决策
version: 1.1.0
author: seaowe
category: productivity
tags:
  - 头条号
  - 去AI味
  - 数据复盘
  - 自动调频
  - 内容运营
license: MIT
---

# toutiao-content-operator

## 核心能力

### 1. 去AI味引擎
- 检测27个AI高频套话词（首先、其次、综上所述等）
- 识别5类AI结构套路
- 原创度评分模型（0-1），≥70%才能打开收益开关
- 自动净化兜底

### 2. 八模块数据复盘
- 强制诊断：流量数据→好内容→差内容→根因→增收方法→内容优化→频次调整→目标对齐
- 输出可执行改稿指令
- 质量红线：任一模块缺失=不及格

### 3. 自动调频器
- 信用分下降→熔断
- 连续0阅读→降频
- 破0阅读→加码
- 护栏：微头条3-10条/天，文章1-5篇/天

## 使用方式

### 命令
- `/guohong-toutiao deai-check <文本>` - 检测AI味
- `/guohong-toutiao review` - 生成数据复盘
- `/guohong-toutiao adjust` - 调频决策

### 示例
- 检测："首先其次综上所述，这道菜很赋能"
- 复盘：每日15:00自动触发
- 调频：数据驱动，护栏保护

## 定价

- 基础版：¥9.9（去AI味 + 内容生成）
- 专业版：¥19（基础版 + 数据复盘）
- 企业版：¥59/月（全功能 + API + 定制）
