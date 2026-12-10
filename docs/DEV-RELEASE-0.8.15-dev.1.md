# SHE dev release 0.8.15-dev.1 / core 0.4.12-dev.1

> Channel: `dev`（固定 GitHub Release tag：`dev`）
> Date: 2026-12-09
> Companion: `0.8.15-dev.1`
> Core: `0.4.12-dev.1`
> 状态：已发布到 GitHub Release `dev`；Pages dev 通道已更新并完成 SHA-256 复核。

## 为什么单独发新版

之前 `0.8.13-dev.1/2` 和 `0.8.14-dev.N` 的部分客户端运行的是旧版本比较逻辑：

```text
0.8.14-dev.2 -> 0.8.14-dev.4
```

旧逻辑忽略 `-dev.N`，会把两者判为相同，因此点击检查更新后不会出现更新按钮。

为了让这些旧客户端也能检测到修复，本次把更新修复作为新的 minor dev 版本发布：

```text
0.8.15-dev.1 / core 0.4.12-dev.1
```

旧客户端即使仍使用旧比较逻辑，也能看到：

```text
0.8.15 > 0.8.14
```

## 包含的修复

- PWA 更新中心：
  - “检查全部更新”直接填充 App Shell 和 Core 的安装按钮；
  - 检查 App Shell 更新不要求 Companion 已 supervised；
  - 未 supervised 时明确说明原因并禁用自更新按钮，而不是静默隐藏。
- Companion/launcher/Core 更新比较支持 semver prerelease：
  - `0.8.15-dev.2 > 0.8.15-dev.1`；
  - stable 版本高于同号 prerelease。
- Qwen Code 0：
  - 修复真实 `qwen serve` 的 `data.update.sessionUpdate` 嵌套事件解析；
  - prompt 正常产生非空文本和任务报告；
  - Docker E2E 强制检查 text-delta。
- Pages 部署保持 stable launcher 固定，不再被 dev launcher 覆盖。

## Release assets

```text
Build ID: 20261210083019
Release commit: cd4b12cc88b74d84aed5d1047b66e83a3c1f117f

she-core-0.4.12-dev.1.tar.gz
sha256: 865e0aa6692c7f89323f1cb07e1b9b6a116ab4a7dd3497ddaeb48f99b1a82862
bytes: 275531

she-companion-0.8.15-dev.1.tar.gz
sha256: 72906af05e0d1774379072f799fac14ca40d2cba9dc2da114e9ef760a15372ab
bytes: 945584

she-launcher.mjs
sha256: ce8f843be06cc54919ef03b1794254a29243203a83e8d89c50307da8e3b286ef

runtime-image-manifest.json
sha256: c63889de27702389b1b417e3676810dbbbe0c57b8f4cec206188256d1b68d8c7
```

Qwen Code 0 worker image：

```text
image: she-qwen-code0-worker:0.1.0
imageId: sha256:8b9a7fa2797e0200180e783b9b1902697c23dce44b17773916c92798a60f054f
port: 4102
```

## 升级说明

- 当前 Companion 如果显示 `supervised=false`，页面仍不能自更新；需要先从安装版 launcher 启动一次，或手动安装 Companion bundle。
- 更新 Companion/Core 后，Qwen Code 0 worker 镜像仍需重建，旧容器需重建/重新创建。

## 验证

```text
pnpm typecheck                          ✓
pnpm test                               ✓
PWA update-center action regression     ✓
Qwen 0 prompt text/Team MCP/cancel/restart ✓
CI / Pages                              ✓
```
