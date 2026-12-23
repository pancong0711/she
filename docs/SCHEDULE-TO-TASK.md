# Schedule → Task

> 日期：2026-11-30
> 状态：WP6 首版
> 代码：
> - `packages/core/src/domain.ts`
> - `packages/control/src/schedule-service.ts`
> - `packages/control/src/schedule-time.ts`
> - `packages/store-sqlite/src/schema.ts`
> - `apps/control-plane/src/main.ts`
> - `apps/control-plane/src/server.ts`
> - `apps/pwa/src/components/SchedulePanel.vue`
> - `packages/cli/src/index.ts`

## 1. 定位

Schedule 是 Task 的定时触发源，不是第二套任务执行链路。

```text
Schedule (durable)
  → occurrence claim (scheduleId + scheduledFor 唯一)
  → TaskSubmissionService
  → TaskService (idempotency + lane + event)
  → TaskWorker (lease + AgentSession + artifact)
```

每次触发都生成标准 Task，并写入 `task.scheduleId`。因此 Schedule 任务同样走：

- AgentInstance / AgentSession target；
- Workspace 写锁 / TeamGroup 范围；
- worker claim / lease / cancel / retry；
- task event timeline 与 artifact。

> 2026-12-23 更新：Topic 已降级为可选标签。Schedule 的硬目标为
> `Workspace` + 可选 `TeamGroup` + Agent/Session；Topic 状态（pause/archive）
> 不再级联暂停 Schedule，Schedule 创建与运行也不再要求 active Topic。
> 调度并发由 TaskQueue 的 Session/Agent/Workspace 规则负责；legacy
> TopicQueue 与 `SHE_QUEUE_MODE=legacy` 已在 Phase 4.1d 移除。

## 2. 持久化模型

SQLite schema 升级到 **v5**，新增：

```text
schedules
schedule_runs
scheduler_leases
```

`schedule_runs` 对 `(schedule_id, scheduled_for)` 建唯一约束。scheduler 每次先
claim occurrence，再派发 Task；core 重启后保留 due schedule、run history 和 lease。

`schedule_runs.status`：

```text
claimed    已认领，正在派发
dispatched 已生成标准 Task
failed     派发失败，错误保留在 run 与 schedule.lastError
skipped    missedRunPolicy=skip 时跳过
```

## 3. 触发类型

```ts
type ScheduleTrigger =
  | { type: 'once'; at: number }
  | { type: 'interval'; everyMs: number; startAt?: number }
  | { type: 'cron'; expression: string; timezone: string }
```

Cron 使用标准五段式：

```text
minute hour day-of-month month day-of-week
```

支持 `*`、数字、范围、列表和步长，例如：

```text
0 9 * * 1-5     工作日 09:00
*/15 * * * *    每 15 分钟
0 9 1 * *       每月 1 日 09:00
```

时区使用 IANA 名称，例如 `Asia/Shanghai`、`UTC`。interval 最小为 1 秒；
产品 UI 以分钟输入。

## 4. missedRunPolicy

```text
run_once  默认：恢复后补派发一次当前 due occurrence
skip      超过宽限期仍未运行则记录 skipped run，并推进到下一次 occurrence
```

一次性 schedule 在派发后进入 `completed`。周期 schedule 始终保持 `active`
并计算下一次 `nextRunAt`；暂停时为 `paused`。

## 5. scheduler leader

`SchedulerLoop` 通过 `scheduler_leases` 的原子 lease 竞争 leader：

- lease id：`scheduler:leader`；
- 默认 TTL：30 秒；
- 默认 tick：5 秒；
- 只有 leader 执行 `tickDue()`；
- 进程退出时释放 lease，异常退出后 lease 到期可被其他进程接管。

发生频率、是否启用：

```text
SHE_SCHEDULER_ENABLED=0
SHE_SCHEDULER_POLL_MS=5000
SHE_SCHEDULER_LEASE_TTL_MS=30000
```

## 6. 幂等

同一 occurrence 的 Task 提交使用：

```text
idempotencyKey = schedule:<scheduleId>:<scheduledFor>
```

即使 scheduler 在 claim 后崩溃、重启后重复处理同一个 run，`TaskService` 也会
返回原 Task。`TaskSubmissionService` 在创建新 AgentSession 前先检查
idempotency key，避免重复派发产生孤儿 session。

## 7. API

```text
GET   /v1/schedules?topicId=&workspaceId=&teamGroupId=&status=&limit=&offset=
POST  /v1/schedules
GET   /v1/schedules/:id
PATCH /v1/schedules/:id
POST  /v1/schedules/:id/pause
POST  /v1/schedules/:id/resume
POST  /v1/schedules/:id/run-now
GET   /v1/schedules/:id/runs
```

创建请求示例：

```json
{
  "workspaceId": "workspace-project-1",
  "teamGroupId": "team-000001",
  "title": "每日报告",
  "request": "汇总昨天的工作并生成报告",
  "trigger": {
    "type": "cron",
    "expression": "0 9 * * 1-5",
    "timezone": "Asia/Shanghai"
  },
  "agentId": "sandbox:research:opencode",
  "sessionMode": "new",
  "missedRunPolicy": "run_once"
}
```

## 8. CLI

```sh
she schedule list [--topic <topic-id>] [--workspace <workspace-id>] [--team <team-group-id>]
she schedule get <schedule-id>
she schedule create --prompt "..." \
  --cron "0 9 * * 1-5" --timezone Asia/Shanghai \
  [--topic <topic-id>] [--workspace <workspace-id>] [--team <team-group-id>] \
  [--agent <agent-id>] [--mode new|reuse|resume] [--missed-policy run_once|skip]
she schedule create --prompt "..." --every 15m
she schedule create --prompt "..." --at 2026-12-01T09:00:00+08:00
she schedule update <schedule-id> [--topic ...] [--workspace ...] [--team ...] [--prompt ...] [--cron ...] [--every ...] [--at ...]
she schedule pause <schedule-id>
she schedule resume <schedule-id>
she schedule run-now <schedule-id>
she schedule runs <schedule-id>
```

`--at` 接受 epoch milliseconds 或可被 `Date.parse` 解析的时间字符串。
`--every` 接受 `30s`、`15m`、`2h`、`1d` 等格式。

## 9. PWA

新增 **Schedules** 页面：

- 创建 cron / interval / once schedule；
- 选择 Workspace / 可选 Team / 可选 Topic 标签 / Agent / sessionMode 和 missedRunPolicy（主筛选与创建目标已切到 Workspace/Team，见 TP3.3）；
- 查看状态、next/last run、last task、last task status 和 last error；
- pause/resume/run-now；
- 查看每次 occurrence 的 run history，显示 Task 当前状态，并可跳转 Task 详情。

## 10. 已知边界

- runner 只负责派发标准 Task，不跟踪 Task 最终成功/失败；以 taskId 跳转 Task 详情查看执行结果；
- Topic 仅作标签/筛选，pause/archive 不级联暂停 Schedule；显式 `pause` 仍是唯一暂停来源；
- 所有 Task 提交均将 Topic 视为标签：paused/archived Topic 不阻断直接交互提交，也不阻断 Schedule/WorkTask 派发；
- cron 解析为 SHE 内置实现，不支持秒级字段和 cron 扩展宏（`@daily` 等）；
- 多 host 部署依赖共享 SQLite；更大规模应换成独立调度协调存储；
- Schedule prompt 需要持久化，因此不像一次性 task request 一样在消费后删除；
- 后续需要补 Schedule 深链、task status 聚合到 run history、审计事件导出。
