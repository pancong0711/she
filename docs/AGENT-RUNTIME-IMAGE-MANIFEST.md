# Agent Runtime Sidecar Image Manifest

> 日期：2026-12-13
> 状态：下表 Image ID 为 2026-12-12 构建结果；2026-12-13 的 streaming、MCP auth、session-store 和 per-turn model 修复尚未重进镜像，实机测试前必须重建并更新本表。Qoder 镜像仍需在可访问 Qoder 静态安装源的环境构建。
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
| OpenCode | `she-opencode-worker:0.1.0` | `sha256:e5282c3bdc71fd34ac28d38a7f80992dc7cd6b16b8c8cf55379604bea8b146c6` | 4101 | 2.4.2 | health + session；重启 resume 修复验证 |
| Qwen Code 0 | `she-qwen-code0-worker:0.1.0` | `sha256:b3d12403514dabda746106e20ab7b9b285ccbc53b2e9b8f11c61f7db2ae59f7b` | 4102 | 0.29.5 | health + session（mock provider） |
| dsh | `she-dsh-worker:0.1.0` | `sha256:fcf627e589044c7e869eb6927b0f8ba5364222736cf8427092411d40f1e5c1e1` | 4103 | 0.2.2-rc.5 | health + session |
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
- `SHE_E2E_PROMPT=1`：额外执行真实 prompt，并要求收到 `turn-end: completed`。

Qwen Code 0 用例会在容器内启动本地 mock OpenAI provider。设置 `SHE_E2E_PROMPT=1` 后，该 provider 也会用于真实 prompt smoke；不会写入宿主凭据。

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
