# SHE companion 0.7.32（SHE App Shell）发布说明

> Release：`v0.7.32-companion.1`
> 日期：2026-11-30

## 全局优化 Wave 3 基础

- PWA API 分域：
  - 新增 `api/http.ts`：companion base URL、网络错误和 JSON request primitives；
  - 新增 `api/core.ts`：Topic/Task/Session/Agent/Schedule/Artifact API；
  - `api.ts` 保留兼容 facade。
- 架构测试新增：
  - PWA API domain 不得引用 API facade；
  - SQLite repository 不得引用 composition root。
- `docs/ARCHITECTURE.md` 同步更新模块图与边界规则。

## 验证

```text
tsc -b                         ✓
vue-tsc --noEmit               ✓
Vitest                         ✓ 55 files / 215 tests
PWA production build           ✓
```
