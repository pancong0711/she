# SHE dev release 0.8.14-dev.2 / core 0.4.11-dev.2

> Channel: `dev`（固定 GitHub Release tag：`dev`）
> Date: 2026-12-09
> Companion: `0.8.14-dev.2`
> Core: `0.4.11-dev.2`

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

## 升级说明

- 当前停留在 `0.8.13-dev.1` 且没有更新按钮的环境，如果 `/api/health` 返回 `supervised=false`，页面内仍不能自更新；需要先通过安装版 launcher 启动 Companion，或手动安装 Companion bundle。
- 更新到本版本后，更新中心会在“检查全部更新”后直接显示可用的 App Shell / Core 更新按钮。
