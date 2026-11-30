# SHE core 0.3.26 发布说明

> Release：`v0.3.26-core.1`
> 日期：2026-11-30

## Workspace Grant 结构

- `SandboxSpec` 新增可选 `workspaceGrant { id, label }`。
- Broker `SandboxView.workspaceMount` 优先从结构化 workspaceGrant 回溯 authorizationId/label。
- 兼容旧 sandbox 的 label 回溯：
  - `she.workspace.authorization`
  - `she.workspace.label`
- PWA 创建 sandbox 时同时发送结构化 grant 与兼容 label。
- 为后续 WorkspaceGrant ↔ SandboxBinding 表提供稳定 ID 输入。

## 验证

```text
tsc -b                         ✓
Vitest                         ✓ 55 files / 228 tests
core bundle build              ✓
```
