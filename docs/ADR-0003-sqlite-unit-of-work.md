# ADR-0003：SQLite Unit-of-Work 与完整性边界

> 日期：2026-11-30
> 状态：Accepted，基础诊断已实现；事务执行器待实现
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

## 3. 目标设计

### 3.1 SqliteDatabaseExecutor

引入统一 SQLite 执行器：

```ts
interface SqliteDatabaseExecutor {
  read<T>(fn: () => T | Promise<T>): Promise<T>
  write<T>(fn: () => T | Promise<T>): Promise<T>
  transaction<T>(fn: () => Promise<T>): Promise<T>
}
```

实现要求：

- 使用一个全局 async mutex 串行化写操作；
- 使用 `AsyncLocalStorage` 识别当前是否处于 transaction context；
- transaction 内部写操作复用当前 context，不重复加锁；
- transaction 外写操作等待当前 transaction 完成；
- rollback 必须覆盖 transaction context 内所有 await；
- 读操作可选择在 transaction 内直读，外读使用快照/串行策略；
- 禁止在 transaction 内启动另一个独立 transaction，除非实现 savepoint。

### 3.2 Repository 改造

所有 repository 构造函数改为接收 `SqliteDatabaseExecutor`，而不是裸 `DatabaseSync`：

```text
SqliteTopicRepository(executor)
SqliteTaskRepository(executor)
SqliteScheduleRepository(executor)
...
```

每个方法：

```ts
async save(task) {
  return await this.executor.write(() => {
    this.db.prepare(...).run(...)
  })
}
```

### 3.3 Application Service 使用

`TaskService`、`ScheduleService`、`TopicManagementService` 等 application service 增加可选
`unitOfWork` 依赖，在需要原子性的命令中包裹：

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

在事务执行器落地前，系统已具备：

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

## 6. 后续步骤

1. 实现 `SqliteDatabaseExecutor`；
2. repository 全部改为 executor；
3. 增加 transaction context 并发测试；
4. 为 TaskService/ScheduleService 接入 UnitOfWork；
5. 评估 foreign keys / triggers；
6. 增加数据库备份/恢复与 migration 升级测试。

## 7. 决策

**不采用 naive BEGIN/COMMIT。**  
在 executor 和 context 设计完成前，优先使用幂等、消息/事件补偿和完整性诊断，避免引入
难以验证的“伪事务”。
