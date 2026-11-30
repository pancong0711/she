# SHE companion 0.7.41（SHE App Shell）发布说明

> Release：`v0.7.41-companion.1`
> 日期：2026-11-30

## PWA 页面与 API 模块化

- 拆出剩余主页面：
  - `ChatPage.vue`；
  - `SandboxesPage.vue`；
  - `SettingsPage.vue`；
  - `SetupPage.vue`。
- `App.vue` 从约 2760 行降至约 600 行，只保留 shell、导航、深链、全局刷新和跨页面事件。
- 新增 API 域：
  - `api/companion.ts`；
  - `api/packages.ts`；
  - `api/constants.ts`；
  - `api/admin.ts`。
- `api.ts` 保留为兼容 facade，不删除旧导入路径。

## 模型选择与 effort

- 新增可复用 `AgentModelSelector`：
  - 从 OpenCode `/api/model` 读取模型列表；
  - 选择 provider/model；
  - 选择 variant；
  - 配置 effort；
  - 清除 SHE override。
- Agents 诊断与 Chat 页面均使用同一模型选择器。
- Chat 顶部显示当前 Agent 的 SHE model override，并可直接打开模型配置。
- Worker Settings 增加 effort 字段；`SHE_AGENT_MODEL_EFFORT` 会传给 core worker。
- 仍不接收、不存储、不回显 provider API key。

## Store 运维面板

- Settings 增加只读 store 诊断：
  - relationship invariants；
  - transaction stats；
  - slow transaction 最长时间和最近时间；
  - 一致性备份创建入口。

## 凭据边界设计

- 新增 `docs/ADR-0006-model-credential-boundary.md`。
- 明确不采用“每轮把 raw API key 注入 sandbox”的方案。
- 目标方案是宿主侧 credential broker / egress proxy：sandbox 只获得可撤销的 opaque capability，
  provider key 由宿主代理注入，且 sandbox 直接 egress 被限制。

## 验证

```text
tsc -b                         ✓
vue-tsc --noEmit               ✓
Vitest                         ✓ 55 files / 230 tests
PWA production build           ✓
Core bundle                    ✓
Companion bundle               ✓
```
