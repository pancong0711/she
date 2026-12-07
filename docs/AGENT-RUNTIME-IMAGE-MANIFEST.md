# Agent Runtime Sidecar Image Manifest

> 日期：2026-12-10
> 状态：OpenCode / Qwen Code 0 / dsh 本地镜像已构建并 smoke；Qoder 镜像需在可访问 Qoder 静态安装源的环境构建。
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
| OpenCode | `she-opencode-worker:0.1.0` | `sha256:ed0d151a0e8fed4be2f63c43518e45dcf1e43a1f385cf7bff38371c67af8094a` | 4101 | 2.4.2 | health + session |
| Qwen Code 0 | `she-qwen-code0-worker:0.1.0` | `sha256:3749441d58bba3e637ae82b4bd4613c4a7715558df1b7a02b8762d4d0cf8a3ef` | 4102 | 0.29.5 | health + session（mock provider） |
| dsh | `she-dsh-worker:0.1.0` | `sha256:3365421af576c044b5728493e8d429b463778c01b3880d13e58dbe18cd43ec0b` | 4103 | 0.2.2-rc.5 | health + session |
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

- 已存在镜像：启动容器，校验 `/v1/health`、`/v1/capabilities`、session create/dispose；
- 缺失镜像：标记 `skipped`；
- `SHE_E2E_REQUIRE_ALL=1`：缺失镜像视为失败；
- `SHE_E2E_KEEP=1`：保留容器用于排查。

Qwen Code 0 用例会在容器内启动本地 mock OpenAI provider，只是为了允许 daemon 创建 session，不会写入宿主凭据。

## 发布约束

- manifest 中的 `imageId` 是当前 Docker 内容寻址 ID；
- 正式发布应额外把镜像推送到受控 registry，并记录 `RepoDigests`；
- 本地 tag 本身不作为不可变发布标识；
- 更新 runtime 版本时必须同步更新 recipe、builder 脚本和本 manifest。
