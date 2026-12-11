# SHE dev release 0.8.17-dev.5 / core 0.4.14-dev.4

> Channel: `dev`（固定 GitHub Release tag：`dev`）
> Date: 2026-12-11
> Companion: `0.8.17-dev.5`
> Core: `0.4.14-dev.4`（本版无 core 变更）
> 状态：feishu4dsh connector 0.27.3 已验证并 pin。

## feishu4dsh connector 0.27.3

已确认上游 `connector-v0.27.3` 修复 0.27.2 发布物问题：

```text
feishu4dsh-0.27.3.tgz
sha256: 34060ccd6e133bafb1d11f6927dc6496f150ad766f1a928f57479d98178ea6cf
package/lib 文件数: 276
feishu4dsh-gateway --version: 0.27.3
dingtalk4dsh-gateway --version: 0.27.3
```

SHE companion 已：

- pin connector 0.27.3；
- pin `@she/client 0.1.4` 与 `@she/protocol 0.1.3`；
- 同时校验 client/protocol 实际解析版本；
- 清理 connector 内旧的 nested client/protocol；
- PWA Gateway 面板显示 client/protocol 实际/目标版本；
- 完成 clean prefix npm 安装验证。

## 验证

```text
tsc -b                          ✓
vitest run                      ✓ 161 files / 784 tests
apps/pwa vue-tsc                ✓
apps/pwa vite build             ✓
companion bundle verify         ✓
clean connector npm install     ✓
```

## Release assets

```text
Build ID: 20261211130900
Release source commit: 7bf1108e7c266930bead0d5663d266747a22a71c

she-companion-0.8.17-dev.5.tar.gz
sha256: a2163495c2213f2a2f16c59bc2c2a91b6d5e9b0ce836ec6faede6d078bfdb3c7
bytes: 1679434

she-launcher.mjs
sha256: ce8f843be06cc54919ef03b1794254a29243203a83e8d89c50307da8e3b286ef
bytes: 36006
```

Core 继续使用已验证的：

```text
she-core-0.4.14-dev.4.tar.gz
sha256: 89f1313d83e38aa9d2873f64256d0d75113f52083019cfcb6ca85bfc42db1f3d
```

## 已知边界

- feishu4dsh 卡片/日志仍需确保使用脱敏后的 approval card view；
- 真实 Feishu App、真实百度账号、真实 Docker 审批 E2E 仍需后续验证。
