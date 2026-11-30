# SHE core 0.3.20 发布说明

> Release：`v0.3.20-core.1`
> 日期：2026-11-30

## 数据完整性与事务基础

- SQLite 新增只读 `integrityReport()`，检查：
  - tasks → topics；
  - agent_sessions → topics；
  - conversation_bindings → topics；
  - schedules → topics；
  - schedule_runs → schedules；
  - artifacts → tasks；
  - leases → tasks。
- 新增 `GET /v1/admin/store-integrity`。
- `@she/client` 新增 `storeIntegrity()`。
- CLI 新增：

```sh
she store integrity
```

- 新增 `docs/ADR-0003-sqlite-unit-of-work.md`：
  - 明确拒绝 naive `BEGIN/COMMIT`；
  - 设计 `SqliteDatabaseExecutor`、async mutex、AsyncLocalStorage transaction context；
  - 记录 repository 和 application service 的后续接入方式。

## 验证

```text
tsc -b                         ✓
Vitest                         ✓ 55 files / 218 tests
core bundle build              ✓
```
