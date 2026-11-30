# ADR-0003：SQLite Unit-of-Work 与完整性边界

> 日期：2026-11-30
> 状态：Accepted，Executor / UnitOfWork / worker / queue / lifecycle 接入已完成
> 关联：
> - `docs/STORE-SQLITE.md`
> - `docs/ARCHITECTURE.md`
> - `packages/store-sqlite/src/sqlite-store.ts`

## 1. 背景

SHE 的领域写操作通常跨多个 repository：

```text
TaskService.submit
  topic.save
  task.save
  request.put
  event.append

ScheduleService.dispatchRun
  scheduleRun.save
  task submit（跨 service）
  schedule.save
  event.append
```

目前每个 repository 方法自行提交 SQLite。进程在中途失败时，存在部分写入的可能。

## 2. 为什么不能直接加 BEGIN/COMMIT

`node:sqlite` 的 `DatabaseSync` 是按连接共享的。虽然 JS 是单线程，repository 方法是
`async`，在 `await` 边界其他请求可能插入执行。如果简单实现：

```ts
db.exec('BEGIN IMMEDIATE')
await repoA.save()
await repoB.save()
db.exec('COMMIT')
```

其他请求可能在同一连接、同一事务中执行，造成：

- 无关写入被包含进当前事务；
- 事务 owner 不明确；
- 回滚范围不可控；
- 读操作观察到未提交数据。

因此不能为了“看起来有事务”而直接使用 naive BEGIN/COMMIT。

## 3. 已实现设计

### 3.1 SqliteDatabaseExecutor（已实现）

`packages/store-sqlite/src/executor.ts` 已实现统一 SQLite 执行器：

```ts
interface SqliteDatabaseExecutor {
  read<T>(fn: () => T | Promise<T>): Promise<T>
  write<T>(fn: () => T | Promise<T>): Promise<T>
  transaction<T>(fn: () => Promise<T>): Promise<T>
}
```

实现结果：

- async mutex 串行化 read/write/transaction；
- `AsyncLocalStorage` 持有 execution context；
- transaction context 内嵌套 repository 调用不会重复加锁；
- 普通 read/write context 内调用其他 repository 方法也不会死锁；
- transaction 内部再次 `store.run()` 复用外层事务；
- 异常抛出时执行 `ROLLBACK`；
- `EventStore.append()` 和 scheduler lease claim 在已有事务中不重复 `BEGIN`。

### 3.2 Repository 改造（已完成）

所有 repository 构造函数改为接收 `SqliteDatabaseExecutor`，而不是裸 `DatabaseSync`：

```text
SqliteTopicRepository(executor)
SqliteTaskRepository(executor)
SqliteScheduleRepository(executor)
...
```

每个方法使用 executor 的 read/write context：

```ts
async save(task) {
  return await this.executor.write(async () => {
    this.db.prepare(...).run(...)
  })
}
```

`SqliteStore` 已实现 `UnitOfWork.run()`，并在构造 repository 时共享单例 executor。

### 3.3 Application Service 使用（已完成首版）

`TaskService`、`TopicManagementService`、`TaskSubmissionService`、`ScheduleService`
已接入可选 `unitOfWork`，在命令方法中包裹：

```ts
return await this.deps.unitOfWork.run(async () => {
  await topics.save(...)
  await tasks.save(...)
  await requests.put(...)
  await events.append(...)
  return result
})
```

## 4. 当前补偿控制

除 UnitOfWork 外，系统仍保留：

- Task idempotency key；
- Schedule occurrence unique claim；
- scheduler leader lease；
- task lease / recovery；
- EventStore 幂等 eventId；
- `SqliteStore.integrityReport()` 只读孤儿数据诊断；
- `GET /v1/admin/store-integrity`；
- CLI `she store integrity`。

这些不能替代事务，但可以降低重复派发和部分写入造成的业务影响。

## 5. 完整性诊断

当前 `integrityReport()` 检查：

```text
tasks.topic_id
agent_sessions.topic_id
conversation_bindings.topic_id
schedules.topic_id
schedule_runs.schedule_id
artifacts.task_id
leases.task_id
```

输出只包含计数和检查项，不修改数据。

## 6. 当前测试与后续步骤

已增加：

- commit/rollback 测试；
- 并发 transaction 串行化测试；
- nested transaction 测试；
- EventStore.append 在 transaction 内工作；
- TaskService 在 event 持久化失败时完整回滚 topic/task 写入；
- scheduler lease 与 schedule run claim 回归测试。

已进一步完成：

1. TopicQueue claim/heartbeat/recover/release 全部接入 UnitOfWork；
2. TaskLifecycle cancel/retry 接入 UnitOfWork；
3. TaskWorker 通过 queue/TaskRunner 使用共享 UnitOfWork；
4. TaskRunner artifact/event 持久化使用 UnitOfWork；
5. v6 migration 增加 aggregate relationship triggers；
6. `integrityReport()` 保留用于 legacy orphan 数据诊断；
7. 慢事务统计、回调、API 和 CLI；
8. `VACUUM INTO` 一致性备份；
9. populated v5 → v7 migration upgrade test；
10. v7 Topic + Agent preferred AgentSession 表、trigger 与 integrity 检查。

已进一步完成：

1. 嵌套 transaction 使用 SQLite SAVEPOINT / RELEASE / ROLLBACK TO；
2. 慢事务 stats、callback、API、CLI；
3. backup retention 与 offline restore 脚本；
4. v5→v6 trigger invariant migration test；
5. TopicQueue/TaskLifecycle/TaskRunner/worker 的 UnitOfWork 扩围。

仍待：

1. 更细的 transaction 指标导出；
2. foreign keys 全面替代 triggers 的评估；
3. restore 后自动健康检查。

## 7. 决策

**不采用 naive BEGIN/COMMIT。**  
在 executor 和 context 设计完成前，优先使用幂等、消息/事件补偿和完整性诊断，避免引入
难以验证的“伪事务”。
