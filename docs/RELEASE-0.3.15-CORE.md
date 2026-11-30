# SHE core 0.3.15 发布说明

> Release：`v0.3.15-core.1`
> 日期：2026-11-30

## WP6：Schedule → Task

- SQLite schema 升级到 v5；
- 新增 `schedules`、`schedule_runs`、`scheduler_leases`；
- 支持 once / interval / cron，cron 为标准五段式并支持 IANA timezone；
- 支持 `missedRunPolicy`: `skip` / `run_once`；
- scheduler leader lease，多进程只有一个 leader 执行 due sweep；
- `(schedule_id, scheduled_for)` 唯一认领，同一 occurrence 不重复派发；
- Schedule 派发标准 Task，并持久化 `scheduleId`；
- Task 使用同一 AgentInstance / AgentSession / lane / lease / event / artifact 链路；
- run history 保存 claimed / dispatched / failed / skipped；
- 新增 API 与 scheduler health；
- `@she/client` 新增 schedules API；
- CLI 新增 `she schedule ...` 管理命令；
- 新增 `docs/SCHEDULE-TO-TASK.md`。

## 验证

```text
tsc -b                         ✓
Vitest                         ✓ 53 files / 199 tests
core bundle build              ✓
```
