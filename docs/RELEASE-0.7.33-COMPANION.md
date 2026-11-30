# SHE companion 0.7.33（SHE App Shell）发布说明

> Release：`v0.7.33-companion.1`
> 日期：2026-11-30

## 模块化与安全规则

- Companion 使用 core 0.3.19：control-plane routes 已按领域拆分。
- 新增 `docs/CREDENTIAL-OPERATIONS-LOG.md`：
  - 记录临时 GitHub deploy key 事件；
  - 说明 deploy key 与个人 SSH key 的权限边界；
  - 明确后续必须先取得授权；
  - 提供审计命令。
- `SECURITY.md` 同步增加凭据操作授权规则。
- PWA 功能保持不变。

## 验证

```text
tsc -b                         ✓
vue-tsc --noEmit               ✓
Vitest                         ✓ 55 files / 216 tests
PWA production build           ✓
```
