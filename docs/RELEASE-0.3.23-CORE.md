# SHE core 0.3.23 发布说明

> Release：`v0.3.23-core.1`
> 日期：2026-11-30

## 事务、备份与可观测性

- nested transaction 使用 SQLite savepoint；
- 慢事务 stats/API/CLI 保留；
- backup retention：`SHE_BACKUP_RETENTION`；
- offline restore：`scripts/restore-store.mjs`；
- Event Inspector API：
  - `GET /v1/admin/events`
  - `@she/client.inspectEvents()`
- Task detail 增加 lease 信息；
- control-plane 新增 `routes/events.ts`，artifact/admin/gateway/route 拆分继续保留；
- v5→v6 migration、backup、savepoint 和 queue rollback 测试通过。

## 验证

```text
tsc -b                         ✓
Vitest                         ✓ 55 files / 228 tests
core bundle build              ✓
```
