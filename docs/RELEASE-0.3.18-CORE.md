# SHE core 0.3.18 发布说明

> Release：`v0.3.18-core.1`
> 日期：2026-11-30

## 存储与查询模块化

- SQLite repository 按 aggregate 拆分：
  - topic / conversation binding；
  - agent registration / agent session；
  - task / artifact / lease；
  - schedule / schedule run / scheduler lease；
  - event store / task request store。
- `sqlite-store.ts` 从约 1274 行降至约 144 行，只保留 migration 与 composition root。
- Task/Schedule 列表改为 SQL `LIMIT/OFFSET`，不再把全部历史加载到内存后切片。
- AgentSession/Task 增加 `summarizeByTopic()` 聚合：
  - Topic 列表不再加载所有 tasks/sessions；
  - 保持 agents/sessions/tasks/runningTasks 统计。
- 新增 architecture boundary tests，禁止 repository 反向依赖 composition root。

## 验证

```text
tsc -b                         ✓
Vitest                         ✓ 55 files / 215 tests
core bundle build              ✓
```
