# SHE dev release 0.8.18-dev.3 / core 0.4.15-dev.3

> Channel: `dev`（固定 GitHub Release tag：`dev`）
> Date: 2026-12-11
> Companion: `0.8.18-dev.3`
> Core: `0.4.15-dev.3`

## 本版重点

### 1. Qwen Code 0 ACP 多 Session 并行

- Qwen Code 0 生产 sidecar 从 `qwen serve` HTTP/SSE 切换为长驻 `qwen --acp`；
- 保留 `SHE_QWEN_CODE0_BACKEND=daemon-http` 兼容路径；
- 不同 ACP Session 可以并行 prompt；
- 同一 Session 仍只允许一个 active prompt，第二个请求返回 `conflict`；
- 新增 `SHE_QWEN_CODE0_MAX_CONCURRENT_PROMPTS`：
  - 默认 `2`；
  - 设为 `1` 完全回退串行；
- 并发开启时 capabilities 声明 `prompt.concurrent`；
- control-plane Qwen 诊断新增 `prompt-concurrency`。

### 2. Session-scoped Team MCP token

- 每个 Qwen ACP Session 生成独立随机 Bearer token；
- token 注入 `session/new` / `session/load` 的 `mcpServers.headers`；
- Team MCP server 按 token 路由到绑定 Session 的 active prompt；
- create/load 完成前支持 pending token；
- resume 轮换 token；
- dispose、close、ACP 进程退出时撤销 token；
- 非法 token、未绑定 token、无 active prompt 均 fail closed。

### 3. 真实 Docker E2E

本版已验证 qwen-code-0 worker：

- session create / get / resume / dispose；
- prompt 与 Team MCP `team_context` bridge；
- cancel probe；
- sidecar restart 后 session resume；
- restart 后 Team MCP bridge；
- 两个不同 Session 并发 prompt。

并发探针结果：

```text
baseline single-session: ~6160 ms
two concurrent sessions: ~6334 ms
ratio: 1.03
```

两个并发 prompt 各含两次 mock provider 调用；若串行执行应接近 baseline 的 2 倍，实测约 1.03 倍，证明不同 ACP Session 重叠执行。

## 升级说明

- Companion/Core 可直接通过 dev 通道更新。
- Qwen Code 0 用户必须重新构建 `qwen-code-0` worker 镜像并重建 Sandbox，才能获得 ACP 并发 sidecar。
- 需要完全串行时设置：
  `SHE_QWEN_CODE0_MAX_CONCURRENT_PROMPTS=1`
- 端到端并行仍需同时满足：
  - Agent `concurrencyLimit >= 2`；
  - Topic policy 推荐 `per-session`；
  - Task 落在不同 AgentSession。
- 旧 HTTP daemon runtime 仍可显式启用：
  `SHE_QWEN_CODE0_BACKEND=daemon-http`
  该兼容路径仍为串行。

## 验证

```text
tsc -b                              ✓
vitest run                          ✓ 162 files / 796 tests
apps/pwa vue-tsc                    ✓
qwen-code0 sidecar asset build      ✓
git diff --check                    ✓
core bundle smoke                   ✓
companion bundle verify             ✓
Docker qwen E2E + concurrency       ✓
Docker qwen E2E + restart           ✓
```

完整记录：

- `docs/20261211-实施-QwenCode0-ACP并行.md`
- `docs/CODE-AUDIT-2026-12-11-QWEN-ACP-Concurrency.md`
- `docs/AGENT-RUNTIME-RECIPES.md`

## 产物

由 `scripts/build-dev-release.sh artifacts/dev` 生成，发布到固定 dev release：

```text
she-core-0.4.15-dev.3.tar.gz
she-companion-0.8.18-dev.3.tar.gz
she-launcher.mjs
core/core-release-manifest.json
companion/companion-release-manifest.json
```

## 校验值

```text
sha256 core:      eac02f5e057d54d6da9c8afafa9768b1ad9dc327fd9ef493523f0658127f2212  she-core-0.4.15-dev.3.tar.gz
sha256 companion: 578f163aeb6180915596ad3d4aa1c9667863ed101d7ec73d68faa2583fa0ad5b  she-companion-0.8.18-dev.3.tar.gz
sha256 launcher:  ce8f843be06cc54919ef03b1794254a29243203a83e8d89c50307da8e3b286ef  she-launcher.mjs
buildId:          20261211193252
source commit:    30487567663cfbac2900311d213ad6de6d4be856
```

## 安装产物验证

```text
core bundle smoke       ✓
companion bundle verify ✓
```
