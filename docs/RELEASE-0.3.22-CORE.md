# SHE core 0.3.22 发布说明

> Release：`v0.3.22-core.1`
> 日期：2026-11-30

## 事务、完整性与可观测性

- UnitOfWork 扩展至：
  - TopicQueue claim/heartbeat/recover/release；
  - TaskLifecycle cancel/retry；
  - TaskRunner artifact/event 持久化；
  - worker 通过共享 UnitOfWork 运行。
- SQLite schema v6 aggregate relationship triggers：
  - tasks → topics；
  - agent_sessions → topics；
  - conversation_bindings → topics；
  - schedules → topics；
  - schedule_runs → schedules；
  - artifacts → tasks；
  - leases → tasks。
- 慢事务观测：
  - `SHE_SLOW_TRANSACTION_MS`；
  - `GET /v1/admin/store-stats`；
  - `she store stats`。
- 一致备份：
  - `VACUUM INTO`；
  - `POST /v1/admin/store-backup`；
  - `she store backup`。
- 新增 populated v5 → v6 migration upgrade test。
- control-plane 进一步拆出 artifacts/admin/gateway routes；`server.ts` 约 553 行。

## 验证

```text
tsc -b                         ✓
Vitest                         ✓ 55 files / 225 tests
core bundle build              ✓
```
