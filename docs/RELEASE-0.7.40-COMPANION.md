# SHE companion 0.7.40（SHE App Shell）发布说明

> Release：`v0.7.40-companion.1`
> 日期：2026-11-30

## Workspace Grant 可追踪性

- Sandbox 创建时携带结构化 Workspace Grant ID。
- Sandboxes 卡片显示 workspace source、ro/rw 和 grant ID。
- Workspaces 页面可按 grant ID/source 显示 used-by sandbox。
- 删除被引用 Grant 时提示：运行中容器不会被自动卸载，需要重建 Sandbox。

## 验证

```text
tsc -b                         ✓
vue-tsc --noEmit               ✓
Vitest                         ✓ 55 files / 228 tests
PWA production build           ✓
```
