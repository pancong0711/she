# SHE core 0.3.28 发布说明

> Release：`v0.3.28-core.1`
> 日期：2026-11-30

## SQLite schema v7：Topic + Agent preferred session

新增表：

```text
topic_agent_session_preferences
  topic_id
  agent_id
  session_id
  updated_at
  PRIMARY KEY(topic_id, agent_id)
```

约束：

- trigger 强制 preferred session 必须属于同一 Topic 和 Agent；
- integrityReport 增加 preference 关系检查；
- schema v7 可从未应用 v7 的数据库自动迁移；
- populated v5 → v7 升级测试通过。

## TaskSubmissionService

- 新增可选 `TopicAgentSessionPreferenceRepository` 依赖；
- `sessionMode=reuse/resume` 且未显式指定 session 时：
  1. 优先使用 preferred session；
  2. preference 无效或状态不满足时回退到最近 session；
- 每次任务解析出实际 session 后更新 preference；
- Task 的 `agentSessionId` 保持不变。

## TopicDetailView

新增可选字段：

```ts
preferredSessions?: readonly TopicAgentSessionPreferenceView[]
```

PWA 和 CLI 可按 Agent 查看 preferred session。

## 验证

```text
tsc -b                         ✓
Vitest                         ✓ 55 files / 234 tests
core bundle build              ✓
```
