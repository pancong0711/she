# SHE companion 0.7.31（SHE App Shell）发布说明

> Release：`v0.7.31-companion.1`
> 日期：2026-11-30

## PWA 页面模块化基础

- 新增页面模块：
  - `DashboardPage.vue`
  - `TopicsPage.vue`
  - `TasksPage.vue`
  - `AgentsPage.vue`
- Topic/Task/Agent 页面自己加载所需数据，不再依赖 App shell 内部状态；
- `App.vue` 从约 3680 行降至约 2880 行；
- 新增 `format.ts` 共享格式化函数；
- 新增 hash route 深链；
- Schedules 页面增加可见时 5 秒实时刷新；
- 新增 `docs/ARCHITECTURE.md`；
- 新增架构 import 边界测试。

## 验证

```text
tsc -b                         ✓
vue-tsc --noEmit               ✓
Vitest                         ✓ 55 files / 212 tests
PWA production build           ✓
```
