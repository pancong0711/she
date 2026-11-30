# SHE core 0.3.12 发布说明

> Release：`v0.3.12-core.1`
> 日期：2026-11-30

## Persistent Agent Registry（WP3 首版）

- SQLite schema v4 新增 `agent_registrations`；
- InMemory/SQLite repository 对齐；
- host/sandbox AgentInstance 动态发现后持久化；
- 保留 enabled、displayName 覆盖、health、version、detail、lastSeenAt；
- sandbox 缺失时保留记录并标记 unavailable；
- 同一 sandbox 仅允许一个主要 agent registry 记录；
- 新增 API：
  - `GET /v1/agent-registry`
  - `PATCH /v1/agents/:id`
  - `POST /v1/agents/:id/health`
- `@she/client` 增加 `updateAgent()`、`refreshAgentHealth()`；
- CLI 增加 agent health/enable/disable。

## 验证

```text
tsc -b                         ✓
Vitest                         ✓ 48 files / 176 tests
core bundle build              ✓
```
