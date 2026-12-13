# SHE dev release 0.8.14-dev.2 / core 0.4.11-dev.2

> Channel: `dev`（固定 GitHub Release tag：`dev`）
> Date: 2026-12-09
> Companion: `0.8.14-dev.2`
> Core: `0.4.11-dev.2`
> 状态：已发布到 GitHub Release `dev`；Pages dev 通道已更新并完成 SHA-256 复核。

## 本次变更

- 基于最新 `0.8.14-dev.1` 源码线发布，确认 Qwen Code 0 PWA/runtime 更新已在该线中：
  - `qwen-code-0` recipe 位于 OpenCode、dsh、dsh-web 之后；
  - runtime-worker worker 镜像使用 rootless-home 兼容配置；
  - runtime image manifest 中的 Qwen Code 0 worker 为修复后的镜像。
- 修复 PWA 更新中心：
  - “检查全部更新”现在会同步填充 App Shell 和 Core 的更新检查状态；
  - 检查到新版本后直接显示安装/更新按钮，不再要求用户额外点一次单项检查；
  - Companion 不是由 launcher/supervisor 启动时，明确显示 `supervised=false` 原因，并将安装按钮置灰，而不是静默隐藏。

## 验证

```text
pnpm typecheck                 ✓
pnpm test                      ✓
Qwen Code 0 runtime worker     ✓
PWA update button regression   ✓
```

## Release assets

```text
Build ID: 20261209221822
Release commit: fd6b12c11b6c078a9fcdb9cc7432d78a1e8bddeb

she-core-0.4.11-dev.2.tar.gz
sha256: ca2d3df1824e217a4ed527e3faad8a20a0b96b01ca325a35287f890f6cbe3f11
bytes: 275542

she-companion-0.8.14-dev.2.tar.gz
sha256: 2eff4b259413a3811278de4b0603c09ac59c3bb048790dc4743c24a9771cbdeb
bytes: 944744

she-launcher.mjs
sha256: 75d0a79127c7379e8d4e3d22ea54228834c7833d3fa8a9583e94d1a05c4ca978
bytes: 34777

runtime-image-manifest.json
sha256: bec2badabef3c830a525eb74bd93ae2665260f630e72e524008b4109f66bf06e
```

Qwen Code 0 worker image（已包含在最新 runtime manifest）：

```text
image: she-qwen-code0-worker:0.1.0
imageId: sha256:a657472ac2891df2dc5a3eb1f4a161f8993d03be78cc4283037d7ee639ab8207
port: 4102
```

## 升级说明

- 当前停留在 `0.8.13-dev.1` 且没有更新按钮的环境，如果 `/api/health` 返回 `supervised=false`，页面内仍不能自更新；需要先通过安装版 launcher 启动 Companion，或手动安装 Companion bundle。
- 更新到本版本后，更新中心会在“检查全部更新”后直接显示可用的 App Shell / Core 更新按钮。
