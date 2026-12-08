# Agent Runtime Sidecar Image Manifest

> 日期：2026-12-13
> 状态：OpenCode / Qwen Code 0 / dsh 已按 2026-12-13 修复代码重建，并通过本机真实 Docker prompt / Team MCP / cancel / restart+resume E2E。Qoder 镜像仍需在可访问 Qoder 静态安装源的环境构建。
> 生成命令：

```sh
pnpm runtime:image-manifest
# 或
node scripts/runtime-image-manifest.mjs
```

输出：

```text
artifacts/runtime-images/runtime-image-manifest.json
```

## 当前本地镜像

| Runtime | Image | Image ID | Sidecar Port | Runtime Version | E2E |
|---|---|---|---:|---|---|
| OpenCode | `she-opencode-worker:0.1.0` | `sha256:7e9ef16c3f9beea1878849350a858572b19b0815dc2e9d3c029475b81849c7fe` | 4101 | 2.4.2 | prompt / Team MCP / cancel / restart+resume ✓ |
| Qwen Code 0 | `she-qwen-code0-worker:0.1.0` | `sha256:c99b771b32d7e48022be2d63535647721b43d99642300faf05bd2f4f36c85dcb` | 4102 | 0.29.5 | prompt / Team MCP bridge / cancel / restart+resume ✓ |
| dsh | `she-dsh-worker:0.1.0` | `sha256:5cb8e507be28cbb5db7ac1f3c86716d24d1132c8f9e32265c930ca984b6e612b` | 4103 | 0.2.2-rc.5 | prompt / Team MCP / cancel / restart+resume ✓ |
| Qoder CN | `she-qoder-worker:0.1.0` | pending | 4100 | SDK 1.0.61 / CLI 1.1.96 | 镜像未构建 |

## 构建命令

```sh
pnpm opencode:worker-image
pnpm qwen0:worker-image
pnpm dsh:worker-image
pnpm qoder:worker-image
```

可覆盖基础镜像和 registry：

```sh
SHE_OPENCODE_BASE_IMAGE=docker.1panel.live/library/node:24-bookworm \
SHE_OPENCODE_NPM_REGISTRY=https://registry.npmmirror.com \
pnpm opencode:worker-image
```

## Multi-runtime E2E

```sh
pnpm e2e:runtime-sidecars
```

默认行为：

- 已存在镜像：启动容器，校验 `/v1/health`、`/v1/capabilities`、session create/get/resume/dispose；
- 缺失镜像：标记 `skipped`；
- `SHE_E2E_REQUIRE_ALL=1`：缺失镜像视为失败；
- `SHE_E2E_KEEP=1`：保留容器用于排查；
- `SHE_E2E_PROMPT=1`：额外执行真实 prompt、Team MCP round-trip 和 cancel probe；
- `SHE_E2E_RESTART=1`：重启 sidecar、resume 原 session，并验证 restart 后新 session 的 Team MCP。

OpenCode / Qwen Code 0 / dsh 启用 `SHE_E2E_PROMPT=1` 时都会在容器内启动本地 mock OpenAI provider，并配置对应 runtime 的 provider/MCP 路径；不会写入宿主凭据。Qwen 的 mock model 会模拟 `tool_search -> tool_call -> team_context` deferred MCP 桥。

2026-12-13 新增 sidecar 状态文件/环境变量：

```text
/home/agent/.local/state/she/opencode-sessions.json
/home/agent/.local/state/she/qwen-code0-sessions.json
/home/agent/.local/state/she/dsh-sessions.json

SHE_OPENCODE_SESSION_STATE
SHE_QWEN_CODE0_SESSION_STATE
SHE_DSH_SESSION_STATE
```

Qwen/dsh 本地 Team MCP endpoint 需要 sidecar 实例 token；token 只在进程内生成并注入 MCP 配置，不写入状态文件。

## 发布约束

- manifest 中的 `imageId` 是当前 Docker 内容寻址 ID；
- 正式发布应额外把镜像推送到受控 registry，并记录 `RepoDigests`；
- 本地 tag 本身不作为不可变发布标识；
- 更新 runtime 版本时必须同步更新 recipe、builder 脚本和本 manifest。
