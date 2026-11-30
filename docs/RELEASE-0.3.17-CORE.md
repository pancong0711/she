# SHE core 0.3.17 发布说明

> Release：`v0.3.17-core.1`
> 日期：2026-11-30

## 模块化基础

- control-plane 新增 HTTP 结构模块：
  - `http/errors.ts`：统一 `ControlPlaneHttpError` 与 domain error 映射；
  - `http/respond.ts`：统一 JSON envelope/response helper；
  - `http/validation.ts`：请求 body 校验与 bounded query 解析。
- `server.ts` 从约 1258 行降至约 1085 行，后续 routes 拆分有了稳定基础。
- 新增架构 import 边界测试，约束 protocol/core/control/store/client/companion 的依赖方向。
- 新增 `docs/ARCHITECTURE.md`，记录宏观模块边界、依赖规则和后续拆分目标。

## PWA 兼容

- Companion 0.7.31 包含新的页面模块化 PWA。
- Core API 保持兼容；无数据库 schema 变更。

## 验证

```text
tsc -b                         ✓
Vitest                         ✓ 55 files / 212 tests
core bundle build              ✓
```
