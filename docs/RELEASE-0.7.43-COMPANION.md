# SHE companion 0.7.43（SHE App Shell）发布说明

> Release：`v0.7.43-companion.1`
> 日期：2026-11-30

## Topic preferred AgentSession

- Topics 详情显示服务端持久化的：

```text
agentId → preferred sessionId
```

- Chat 打开 `#/chat/:topicId` 时读取 `TopicDetailView.preferredSessions`；
- 优先恢复该 Topic + Agent 的 preferred session；
- preference 不可用时回退到最近未关闭 session；
- 显式“新建 session”行为保持不变；
- Task 历史中的 `agentSessionId` 不会随 preference 更新而改变。

## 文档

- 更新 `docs/TOPIC-SESSION-RELATION.md`，补充 schema v7 preference 语义；
- 更新 `docs/STORE-SQLITE.md`；
- 更新 `docs/ADR-0003-sqlite-unit-of-work.md`。

## 验证

```text
tsc -b                         ✓
vue-tsc --noEmit               ✓
Vitest                         ✓ 55 files / 234 tests
PWA production build           ✓
Companion bundle               ✓
```
