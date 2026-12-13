# SHE dev release 0.8.14-dev.3 / core 0.4.11-dev.3

> Channel: `dev`（固定 GitHub Release tag：`dev`）
> Date: 2026-12-09
> Companion: `0.8.14-dev.3`
> Core: `0.4.11-dev.3`
> 状态：已发布到 GitHub Release `dev`；Pages dev 通道已更新并完成 SHA-256 复核。

## 根因

同一 minor/patch 线上的 dev 版本此前无法升级：

```text
0.8.13-dev.1 -> 0.8.13-dev.2
0.4.11-dev.1 -> 0.4.11-dev.2
```

`compareVersions()` 只比较前三段数字，忽略了 `-dev.N` prerelease 标识：

```ts
0.8.13-dev.1 === 0.8.13-dev.2
```

当运行中的 Companion 没有 `SHE_BUILD_ID` 时，更新检查会退回 semver 比较，因此返回 `needsUpdate=false`，更新按钮不会出现。跨大版本能升级是因为前三段数字不同；同一版本线上的 dev 增量则被吞掉。

## 修复

- `compareVersions()` 现在按 semver prerelease 规则比较：
  - `0.8.13-dev.2 > 0.8.13-dev.1`
  - `0.8.13 > 0.8.13-dev.2`
  - `0.8.13-dev.10 > 0.8.13-dev.2`
- 同步修复 Companion server、launcher 和 Core 更新检查共用的版本比较。
- 保留 PWA 更新中心修复：检查全部更新直接显示 App/Core 更新按钮；未 supervised 时明确提示。
- Qwen Code 0 相关 PWA/runtime worker 修复继续包含在 0.8.14 dev 线中。

## Release assets

```text
Build ID: 20261209224400
Release commit: 1f0243103f72e19952838c63e51ee4a0cd54c54b

she-core-0.4.11-dev.3.tar.gz
sha256: 3e0ffa90606f7fa1b208f50567ec810ebbcc87d0e6402159fee2c943206951dc
bytes: 275530

she-companion-0.8.14-dev.3.tar.gz
sha256: f968421457e2e8602c9234c7cf566a34dcc5e23ad8aa342256f5babaedb7d347
bytes: 945576

she-launcher.mjs
sha256: ce8f843be06cc54919ef03b1794254a29243203a83e8d89c50307da8e3b286ef
bytes: 36K

runtime-image-manifest.json
sha256: 4ff94903ee105886d9844ac0d0dff6adc03a1e7ff047138a05616d8549533f5c
```

Qwen Code 0 worker image（继续包含在最新 runtime manifest）：

```text
image: she-qwen-code0-worker:0.1.0
imageId: sha256:a657472ac2891df2dc5a3eb1f4a161f8993d03be78cc4283037d7ee639ab8207
port: 4102
```

## 验证

```text
pnpm typecheck                 ✓
pnpm test                      ✓
same-line dev version compare  ✓
PWA update action regression   ✓
Qwen Code 0 runtime worker     ✓
```
