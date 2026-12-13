# SHE dev release 0.8.18-dev.2 / core 0.4.15-dev.2

> Channel: `dev`（固定 GitHub Release tag：`dev`）
> Date: 2026-12-11
> Companion: `0.8.18-dev.2`
> Core: `0.4.15-dev.2`

## 本版重点

### 1. dsh ACP 多 Session 并行

- 移除 dsh ACP sidecar 的全局 `promptTail`，改为并发槽：
  - `SHE_DSH_MAX_CONCURRENT_PROMPTS=2` 为默认值；
  - 设为 `1` 可完全回退旧版串行行为；
- 不同 Session 的 prompt 可并行；
- 同一 Session 仍保持一次仅一个 active prompt，第二个请求返回 `conflict`；
- 并发开启时 runtime capabilities 声明 `prompt.concurrent`；
- control-plane dsh ACP 诊断新增 `prompt-concurrency` / `promptConcurrency`。

### 2. Session-scoped Team MCP token

- 每个 dsh ACP Session 创建独立随机 Bearer token；
- token 注入该 Session 的 `session/new` / `session/resume` 的 `mcpServers`；
- Team MCP server 通过 token 将工具调用路由到绑定 Session 的 active prompt；
- 初始化阶段的 `initialize` / `tools/list` 使用 pending token；
- resume 轮换 token；
- dispose、close、ACP 进程退出时撤销 token；
- 非法 token、未绑定 token、无 active prompt 均 fail closed。

### 3. 回归与兼容边界

- 新增并发 Session、token 路由、resume token 轮换、串行回退测试；
- 不改变 Gateway 协议、control-plane API、dsh-web、dsh headless command runtime；
- 旧 sandbox 不会自动获得新 sidecar 行为，必须重建或重新创建 Sandbox。

## 升级说明

- Companion/Core 可直接通过 dev 通道更新。
- dsh ACP 用户必须重新构建 `dsh-acp` worker 镜像并重建 Sandbox，才能获得并发 sidecar。
- 需要完全串行时设置：
  `SHE_DSH_MAX_CONCURRENT_PROMPTS=1`
- 端到端并行仍需同时满足：
  - Agent `concurrencyLimit >= 2`；
  - Topic policy 推荐 `per-session`；
  - Task 落在不同 AgentSession。

## 验证

```text
tsc -b                              ✓
vitest run                          ✓ 161 files / 790 tests
apps/pwa vue-tsc                    ✓
dsh-acp sidecar asset build/check   ✓
git diff --check                    ✓
core bundle smoke                   ✓
companion bundle verify             ✓
```

真实 Docker E2E（双 Session 并行、Team 工具归属、cancel 隔离、model-proxy key 边界）尚未执行，列为后续验收项。

完整审核记录：

- `docs/CODE-AUDIT-2026-12-11-DSH-ACP-Concurrency.md`
- `docs/20261211-实施-dsh-ACP多Session并行.md`

## 产物

由 `scripts/build-dev-release.sh artifacts/dev` 生成，发布到固定 dev release：

```text
she-core-0.4.15-dev.2.tar.gz
she-companion-0.8.18-dev.2.tar.gz
she-launcher.mjs
core/core-release-manifest.json
companion/companion-release-manifest.json
```

## 校验值

```text
sha256 core:      0fee634025919cdc5b0f827b12fd4b5ad22d4d932a24924ceabb30a066327da7  she-core-0.4.15-dev.2.tar.gz
sha256 companion: 2b19d39abf76ee5d80af6122534a593f7aa42822942076dcd3d93b578577933e  she-companion-0.8.18-dev.2.tar.gz
sha256 launcher:  ce8f843be06cc54919ef03b1794254a29243203a83e8d89c50307da8e3b286ef  she-launcher.mjs
buildId:          20261211190457
source commit:    bae9bd965e08aead469404eaf0e3d015780beb66
```

## 安装产物验证

```text
core bundle smoke       ✓
companion bundle verify ✓
```
