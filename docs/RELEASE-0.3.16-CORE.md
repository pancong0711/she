# SHE core 0.3.16 发布说明

> Release：`v0.3.16-core.1`
> 日期：2026-11-30

## 全局优化 Wave 1

- Topic paused/archived 后拒绝新 Task；
- Schedule 只允许 active Topic，Topic 暂停/归档自动 pause 关联 schedules；
- scheduler tick 发现 Topic 非 active 自动暂停 schedule 并记录原因；
- Task 提交校验目标 Agent 的 `agent.prompt` capability；
- Schedule detail/run history 聚合 Task 当前状态；
- `GET /v1/tasks` 与 `GET /v1/schedules` 增加 limit/offset 边界；
- gateway snapshot Task 上限 500；
- Topic 列表改为批量读取 sessions/tasks，消除 N+1；
- AgentSession repository 增加 listAll，session 列表不再按 Topic 遍历；
- CLI `task list` 改用分页 API，支持 `--limit` / `--offset`。

## 文档

- 新增 `docs/20261130-全局优化升级计划.md`；
- 更新 Schedule、CLI、control-plane API 文档。

## 验证

```text
tsc -b                         ✓
Vitest                         ✓ 54 files / 206 tests
core bundle build              ✓
```
