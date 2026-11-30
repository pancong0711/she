# SHE core 0.3.9 发布说明

> Release：`v0.3.9-core.1`
> 日期：2026-11-30

## Topic / Binding / AgentSession 写 API

- 新增 `TopicManagementService`：
  - 创建/更新/归档 Topic；
  - 创建/软解绑 ConversationBinding；
  - 创建/恢复/关闭 AgentSession；
  - 校验 active conversationKey 唯一性、session 状态迁移与必填字段。
- control-plane 新增：
  - `POST /v1/topics`
  - `PATCH /v1/topics/:id`
  - `POST /v1/topics/:id/archive`
  - `POST /v1/topics/:id/bindings`
  - `DELETE /v1/bindings/:id`
  - `POST /v1/topics/:id/sessions`
  - `POST /v1/sessions/:id/resume`
  - `POST /v1/sessions/:id/close`
- 新增 `topic.updated`、`conversation_binding.changed`、`agent_session.changed` 审计事件。
- `@she/client` 同步增加写方法；CLI 增加 topic/session/binding 写命令。
- Topic 归档只改状态，不删除 task/artifact/session 历史。

## 验证

```text
tsc -b                         ✓
Vitest                         ✓ 45 files / 160 tests
core bundle build              ✓
```
