# SHE dev release 0.8.17-dev.4 / core 0.4.14-dev.4

> Channel: `dev`（固定 GitHub Release tag：`dev`）
> Date: 2026-12-11
> Companion: `0.8.17-dev.4`
> Core: `0.4.14-dev.4`
> 状态：全功能 dev 基线 + 持续审核修复。

## 修复

- Group Restore signed actor 能力补齐到 `@she/client`；
- Leader ApprovalGrant 对 shell 网络命令执行 `allowNetwork` 检查；
- Backup snapshot 校验改为流式 SHA-256；
- Connector envFile 绝对路径/包含关系改为跨平台实现，读取拒绝 symlink；
- 保持 feishu4dsh connector 0.27.2 复核结论：当前 tarball 缺少 `lib/`，暂不 pin。

## 验证

```text
tsc -b                          ✓
vitest run                      ✓ 161 files / 783 tests
apps/pwa vue-tsc                ✓
apps/pwa vite build             ✓
core bundle smoke               ✓
companion bundle verify         ✓
```

## Release assets

```text
Build ID: 20261211114500
Release commit: 5f32952224678ee4811f1cfc3a7d71f3ef8a1e90

she-core-0.4.14-dev.4.tar.gz
sha256: 89f1313d83e38aa9d2873f64256d0d75113f52083019cfcb6ca85bfc42db1f3d
bytes: 341776

she-companion-0.8.17-dev.4.tar.gz
sha256: 034df97fd17d06cce64bbfef6b7fb2d0ff51e50b09e21d366c65fa14be617236
bytes: 964932

she-launcher.mjs
sha256: ce8f843be06cc54919ef03b1794254a29243203a83e8d89c50307da8e3b286ef
bytes: 36006
```

## 已知边界

- bundled feishu4dsh connector 仍为已审核的 `0.26.3`；等待 feishu4dsh 修复 0.27.2 发布物。
- 真实 Feishu App、真实百度账号、真实 Docker 审批 E2E 仍需后续验证。
