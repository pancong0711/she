# SHE core 0.3.21 发布说明

> Release：`v0.3.21-core.1`
> 日期：2026-11-30

## SQLite UnitOfWork 基础实现

- 新增 `SqliteDatabaseExecutor`：
  - async mutex 串行化 SQLite 访问；
  - `AsyncLocalStorage` 保存 transaction context；
  - read/write 支持重入，避免 repository 嵌套调用死锁；
  - `transaction()` 支持嵌套复用外层事务；
  - 异常时 rollback。
- `SqliteStore` 实现 `UnitOfWork.run()` / `transaction()`。
- 所有 SQLite repository 改为共享 executor。
- `EventStore.append()` 在事务内不再重复 `BEGIN IMMEDIATE`。
- scheduler lease 的 `tryAcquire()` 支持事务内复用。
- TaskService、TopicManagementService、TaskSubmissionService、ScheduleService 接入 UnitOfWork。
- 新增测试：
  - 多 repository commit/rollback；
  - 并发 transaction 串行化；
  - nested transaction；
  - EventStore append within transaction；
  - event 持久化失败时 Task aggregate 完整回滚。

## 文档

- `docs/ADR-0003-sqlite-unit-of-work.md` 更新为已实现状态；
- `docs/STORE-SQLITE.md` 补充 UnitOfWork 用法；
- `docs/ARCHITECTURE.md` 更新事务边界说明。

## 验证

```text
tsc -b                         ✓
Vitest                         ✓ 55 files / 221 tests
core bundle build              ✓
```
