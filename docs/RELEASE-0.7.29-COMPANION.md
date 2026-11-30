# SHE companion 0.7.29（SHE App Shell）发布说明

> Release：`v0.7.29-companion.1`
> 日期：2026-11-30

## Schedules 管理页

- 新增 Schedules 导航和页面：
  - 创建 cron / interval / once schedule；
  - 选择 Topic、Agent、sessionMode、missedRunPolicy；
  - 查看 next/last run、last task、last error；
  - pause / resume / run-now；
  - 查看每次 occurrence 的 run history 与 taskId。
- PWA 通过 companion 转发新增的 `/v1/schedules` API。
- 文档新增 `docs/SCHEDULE-TO-TASK.md`。

## 验证

```text
tsc -b                         ✓
vue-tsc --noEmit               ✓
Vitest                         ✓ 53 files / 199 tests
PWA production build           ✓
```
