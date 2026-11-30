# SHE companion 0.7.27（SHE App Shell）发布说明

> Release：`v0.7.27-companion.1`
> 日期：2026-11-30

## Task 生命周期 UI

- Tasks 页面升级为管理视图：
  - target、sandbox、AgentSession、lane、sessionMode；
  - 取消 queued/running task；
  - 重试为新的 task；
  - artifact 列表；
  - 持久化事件时间线，含 cursor/type/payload JSON 预览。
- Chat/任务失败后仍保留 Task 详情入口，可诊断 provider、session 和事件。
- Agent Registry 管理动作保持不变：测健康、启用/禁用、重命名。

## 验证

```text
tsc -b                         ✓
vue-tsc --noEmit               ✓
Vitest                         ✓ 50 files / 182 tests
PWA production build           ✓
```
