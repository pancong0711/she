# SHE core 0.3.6 发布说明

> Release：`v0.3.6-core.1`
> 日期：2026-11-30

## 变更

- SQLite v3 migration：
  - `conversation_bindings`
  - `agent_sessions`
  - topics 增加 description/defaultAgentId/concurrencyPolicy/tags
  - tasks 增加 agentId/scheduleId/parentTaskId/laneKey/sessionMode
- `@she/core` 新增 Topic/Session/Binding 类型和 repositories。
- `TaskService` 支持显式 `topicId` 和执行 target。
- Control-plane 新增只读管理 API：
  - `GET /v1/topics`
  - `GET /v1/topics/:id`
  - `GET /v1/topics/:id/bindings`
  - `GET /v1/topics/:id/sessions`
- `@she/client` 新增 topics/topic/topicSessions/topicBindings。
- 旧 Topic/Task 数据兼容，现有 gateway/task 行为不变。
