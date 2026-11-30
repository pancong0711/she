# SHE companion 0.7.20（SHE App Shell）发布说明

> Release：`v0.7.20-companion.1`
> 日期：2026-11-30

## 新增

- PWA 新增 **Topics** 导航和 Topic 基础详情：
  - Topic 标题、workspace、并发策略、更新时间；
  - Conversation bindings；
  - Agent sessions；
  - Topic 下 tasks；
- 读取新的 control-plane `/v1/topics`、`/v1/topics/:id`、
  `/v1/topics/:id/bindings`、`/v1/topics/:id/sessions`。
- 新增只读 `she` CLI 的基础能力：
  - `she status`
  - `she topic list/get`
  - `she session list --topic`
  - `she task list/get`
  - `she agent list`
  - `she sandbox list/exec`
  - `--json` 稳定输出。

## 配套

- Core 0.3.6 增加 Topic/Binding/AgentSession 存储模型。
- 本版仍以展示和只读管理为主；创建 Topic、写 session、schedule 在后续版本。
