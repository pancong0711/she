# Agent Work Queue 与并发

> 日期：2026-12-09
> 状态：Slice 3 主路径已实现
> 关联：`docs/20261209-规划-真正FlatTeam与动态Agent管理.md`、`docs/TASKS.md`
> 后续演进：`docs/20261221-设计-Agent异步任务队列与并发调度.md`（等待态释放执行槽、隔离 Session 并行与队列/并发分离）；其中 waiting/reply/approval、每 Agent queued 上限与控制路径已于 2026-12-22 M11.6 落地。

## 1. 目标

每个 Agent 同时执行的 turn 数有上限；超过上限的任务必须保持 `queued`，不能在
claim 后无限等待全局锁。队列必须可查询、可观测。

## 2. 并发来源

```text
configuredConcurrency = Agent.concurrencyLimit
                        或 SHE_AGENT_DEFAULT_CONCURRENCY
                        或 host availableParallelism()
effectiveConcurrency  = min(configuredConcurrency, 64)
```

- `Agent.concurrencyLimit` 通过 `PATCH /v1/agents/:id` 配置；
- `null` 清除覆盖并回退 CPU 默认；
- 同一 `AgentSession` 永远不允许并发 prompt；
- 同一 Agent 的多个 Task 只有在不同 AgentSession / lane 时才可能并行。

## 3. 调度流程

```text
TaskWorker
  → TaskQueue candidate
      ├─ 同 AgentSession 已占用？跳过
      ├─ 同 Workspace 写锁已占用？跳过
      ├─ AgentSession 已 active？跳过
      ├─ SQLite countActiveByAgent >= effectiveConcurrency？跳过
      ├─ AgentWorkScheduler.reserve(task)
      │    └─ 本进程 slot 达上限？返回 false，任务保持 queued
      └─ claim + dispatching
  → TaskRunner
  → AgentTurnCoordinator(limit = scheduler.effectiveConcurrency(agent))
  → release slot in finally
```

TaskQueue 在 claim 前做 reservation，因此容量不足时不会先 claim 再阻塞。
调度 reservation 是进程内瞬态状态；queued/running Task 事实仍持久化在 SQLite。
跨 Workspace/跨 control-plane 的硬并发上限通过同一 SQLite 事务内的
`countActiveByAgent` 检查保证：只有 dispatching/submitted/running 计数，不把
queued 任务计入。control-plane 重启后旧 lease 由 lease recovery 处理，未 claim
的 queued 任务继续排队。

## 4. API

```http
GET /v1/agents/:id/work
GET /v1/agents/:id/tasks?limit=200&offset=0
```

`AgentWorkView`：

```ts
{
  agentId: string
  configuredConcurrency: number
  effectiveConcurrency: number
  running: AgentWorkItemView[]
  queued: AgentWorkItemView[]   // queuePosition 从 1 开始
  waiting?: AgentWorkItemView[] // waiting_*：保留 Session、不占 Agent 执行槽
  activeWaits?: TaskWaitView[]  // 持久化等待登记
  maxQueuedTasks?: number       // 每 Agent queued 上限（默认 5）
  queueFull?: boolean
  recent: AgentWorkItemView[]
  updatedAt: number
}
```

## 5. 事件

```text
agent.work.started
agent.work.finished
```

payload 包含 `agentId/taskId/topicId/state/running/limit`。

## 6. PWA / CLI / Client

- PWA Agents 页面显示当前 Agent 的 configured/effective 并发、running/queued 数量、
  queued 任务和 queuePosition，并可调整并发上限；
- `@she/client` 增加 `agentWork()` / `agentTasks()`；
- CLI/agent 查询能力后续继续补充。

## 7. 边界

- 进程内 reservation 用于事件、work view 与 AgentTurnCoordinator 限流；
- 跨进程并发上限由 SQLite 事务内的 active task 计数保证；
- 多控制面实例的 work view 事件仍是各自进程视图，统一查询以 Task repository 为准；
- 同一 AgentSession 串行由 TaskQueue + AgentTurnCoordinator per-session 锁共同保证；
- waiting_reply / waiting_approval 任务释放 Agent turn 槽但继续占用 Session；相同 Session 的
  mailbox 投递会释放 claim 等待，不会并发 prompt；
- 每 Agent `maxQueuedTasks`（`SHE_AGENT_MAX_QUEUED_TASKS`，默认 5，0=不限）只统计 queued；
  超限返回 `agent_queue_full` 与 `retryAfterMs`；
- claim loop 数量 `SHE_WORKER_CONCURRENCY` 与单 Agent 并发是两个不同维度。
