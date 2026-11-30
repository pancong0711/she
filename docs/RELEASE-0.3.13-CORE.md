# SHE core 0.3.13 发布说明

> Release：`v0.3.13-core.1`
> 日期：2026-11-30

## Task 生命周期首版

- 新增 `GET /v1/tasks`、`GET /v1/tasks/:id`；
- Task detail 聚合 Topic、AgentSession、artifacts 和事件时间线；
- 新增 `POST /v1/tasks/:id/cancel`、`POST /v1/tasks/:id/retry`；
- retry 创建全新 Task，不覆盖历史；
- retry 仅允许 terminal task；原始 request 不存在时要求显式提供；
- 运行中任务支持 in-process AbortSignal，取消后通知 adapter interrupt；
- EventStore 新增 `listByAggregate()`，InMemory/SQLite 对齐；
- `@she/client` 增加 tasks/task/cancelTask/retryTask；
- CLI 增加 task cancel/retry，task get 改为返回完整详情。

## 验证

```text
tsc -b                         ✓
Vitest                         ✓ 50 files / 182 tests
core bundle build              ✓
```
