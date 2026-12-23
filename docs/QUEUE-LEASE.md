# 任务队列与租约

> 日期：2026-12-23（Phase 4.1d 更新；原 TopicQueue 已移除）
> 代码：
> - `packages/core/src/lease.ts`
> - `packages/core/src/ports.ts`
> - `packages/control/src/task-queue.ts`
> - `packages/control/tests/task-queue.spec.ts`

## 1. 调度边界

Topic 已降级为可选标签，不再承载队列、lane 或并发策略。任务调度由 scope-based
`TaskQueue` 负责，硬屏障为：

```text
AgentSession：同一 Session 同时最多一个 occupying task（含 waiting）
Workspace：同一 Workspace 同时最多一个活跃写任务（read-only / personal-shared-folder 不占锁）
Agent：per-Agent 并发上限与槽位预留
Task：一个 task 最多一个有效 lease
```

不同 Workspace、不同 AgentSession 的任务可以并行。Topic 标签不参与 claim。

## 2. 任务与租约生命周期

```text
queued
  │ claimNext
  ▼
dispatching + lease
  │ worker 开始执行并 heartbeat
  ▼
submitted / running / waiting_*
  │
  ├─ succeeded / failed / interrupted / cancelled
  └─ lease 到期 → needs_attention
```

租约是一条带所有者和过期时间的授权：

```ts
interface TaskLease {
  id: string
  taskId: string
  topicId?: string   // 可选标签快照；v37 起可空
  ownerId: string
  acquiredAt: number
  heartbeatAt: number
  expiresAt: number
  ttlMs: number
}
```

规则：

1. 一个 active task 最多一个有效 lease；
2. 只有 lease owner 可以 heartbeat；
3. lease 过期后不能心跳续命，必须走恢复；
4. 恢复不会自动重新派发，而是把 task 标记为 `needs_attention`；
5. lease 过期任务可能已产生副作用，是否重试需要人工/策略决策；
6. 任务进入 terminal 状态后释放 lease，下一个 eligible 任务可以 claim。

## 3. `TaskQueue` API

```ts
const queue = new TaskQueue({
  clock,
  ids,
  topics,
  tasks,
  artifacts,
  events,
  leases,
}, { defaultLeaseTtlMs: 5 * 60_000, workspaceWriteLock: true })

const claimed = await queue.claimNext({
  ownerId: 'worker-a',
  leaseTtlMs: 120_000,
  agentConcurrencyLimit: agentId => limitFor(agentId),
  reserveAgentSlot: task => scheduler.reserve(task),
})

const renewed = await queue.heartbeat(claimed.lease.id, 'worker-a')
const recovered = await queue.recoverExpiredLeases()
```

### `claimNext()`

返回 `undefined` 的情况：

- 没有 queued/ready task，或所有候选都被屏障挡住；
- 候选 task 的 AgentSession 已占用；
- 候选 task 是 Workspace 写任务且同 Workspace 写锁已占用；
- per-Agent 并发已满或槽位预留失败；
- task 已有未过期 lease。

claim 与 lease 写入位于同一 SQLite UnitOfWork 事务；事务失败不会留下
`dispatching` 状态。`workspaceWriteLock: false`（`SHE_QUEUE_WORKSPACE_LOCK=0`）
可关闭 Workspace 写锁，但 Session/Agent 屏障始终保留。

### `heartbeat()`

- 只接受 lease owner；
- 已过期 lease 返回 `lease_expired`；
- 成功后 `expiresAt = now + lease.ttlMs`。

### `releaseLease()`

任务完成或失败后，owner 释放 lease。非 owner 释放返回 `forbidden`。

### `recoverExpiredLeases()`

扫描过期 lease：

| 情况 | 行为 |
|---|---|
| task 仍 active | task → `needs_attention`，事件记录 `lease_expired` |
| task 已 terminal | 仅回收 lease |
| task 不存在 | 仅回收 lease，返回诊断记录 |

过期任务本身不会被静默重新执行。

## 4. 错误码

| code | 场景 |
|---|---|
| `invalid_request` | ownerId/ttl 非法 |
| `not_found` | heartbeat 的 lease 不存在 |
| `forbidden` | 非 lease owner 尝试 heartbeat/release |
| `lease_expired` | 已过期 lease 尝试 heartbeat |
| `invalid_transition` | TaskService 状态迁移非法 |
| `conflict` | 资源/幂等冲突 |

## 5. 事件

claim 时通过 `TaskService.transitionTask()` 写入：

```text
task.status_changed: queued -> dispatching
```

恢复时写入：

```text
task.status_changed: active -> needs_attention
reason: lease_expired
```

事件统一进入 EventStore，后续由 gateway、PWA、CLI 通过 cursor 消费。

## 6. 迁移说明

- `TopicQueue` 与 `SHE_QUEUE_MODE=legacy` 已在 Phase 4.1d 移除；
- `TaskWorker` 只走全局 `TaskQueue`；
- SQLite v37 将 `leases.topic_id` 放宽为可空，支持 label-free task lease；
- v39 删除 `topics.conversation_key`，租约与 Topic 标签完全解耦。
