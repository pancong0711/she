# SHE companion 0.7.38（SHE App Shell）发布说明

> Release：`v0.7.38-companion.1`
> 日期：2026-11-30

## Sandbox 生命周期与 Workspace 语义

- Sandboxes 页面新增：
  - Start；
  - Stop；
  - Restart；
  - 删除 Sandbox。
- 删除流程支持：
  - 默认保留 sandbox 持久数据；
  - 显式勾选永久删除数据；
  - 明确外部 Workspace 不会删除。
- Workspaces 页面语义收敛：
  - 明确为可被 Sandbox 选用的安全目录 Grant；
  - 不自动授权给所有 sandbox agent；
  - 显示哪些 sandbox 正在使用 grant；
  - 删除被使用 grant 时提示运行中挂载不会自动卸载。
- Agents 诊断新增模型与思考强度选择：
  - provider/model；
  - variant；
  - effort；
  - 清除 SHE 覆盖。
- API key 仍只在 sandbox 内 OpenCode 配置，PWA 不接收 secret。

## 验证

```text
tsc -b                         ✓
vue-tsc --noEmit               ✓
Vitest                         ✓ 55 files / 228 tests
PWA production build           ✓
```
