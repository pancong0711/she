# SHE core 0.3.11 发布说明

> Release：`v0.3.11-core.1`
> 日期：2026-11-30

## Lane queue 与并发 worker

- TaskService 提交时按 Topic concurrencyPolicy 推导 laneKey：
  - serial；
  - per-agent；
  - per-session；
  - parallel。
- TopicQueue 支持不同 lane 并行 claim；
- 强制同一 AgentSession 不并发；
- Topic.activeTaskId 在多个 active task 下保持正确的代表 task；
- TaskWorker 新增 concurrency，多 loop claim，重复 lane 安全；
- companion worker config 新增 `concurrency`，映射到 `SHE_WORKER_CONCURRENCY`。

## 修复

- 生产 ID 改为时间有序 + 随机熵，避免 core 重启后 task/session id 碰撞。

## 验证

```text
tsc -b                         ✓
Vitest                         ✓ 48 files / 174 tests
core bundle build              ✓
```
