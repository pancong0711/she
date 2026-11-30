# SHE companion 0.7.34（SHE App Shell）发布说明

> Release：`v0.7.34-companion.1`
> 日期：2026-11-30

## 模块与诊断

- PWA API 继续分域：
  - 新增 `api/broker.ts`；
  - `api/http.ts` 统一 local-action headers；
  - `api.ts` 保留兼容 facade。
- Companion 使用 core 0.3.20：
  - `GET /v1/admin/store-integrity`；
  - CLI `she store integrity`。
- 文档新增 `docs/ADR-0003-sqlite-unit-of-work.md`。
- 已有页面与功能保持不变。

## 验证

```text
tsc -b                         ✓
vue-tsc --noEmit               ✓
Vitest                         ✓ 55 files / 218 tests
PWA production build           ✓
```
