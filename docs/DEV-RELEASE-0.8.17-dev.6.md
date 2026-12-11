# SHE dev release 0.8.17-dev.6 / core 0.4.14-dev.5

> Channel: `dev`（固定 GitHub Release tag：`dev`）
> Date: 2026-12-11
> Companion: `0.8.17-dev.6`
> Core: `0.4.14-dev.5`
> 状态：全功能 dev 基线；feishu4dsh connector 0.27.3 已 pin；shell 网络范围加固。

## 修复

- ApprovalGrant shell 网络范围检测扫描所有命令 token，覆盖 `env nc` 等首 token 绕过；
- feishu4dsh connector 0.27.3 保持 pinned；
- companion 同时校验 `@she/client 0.1.4` 和 `@she/protocol 0.1.3`；
- PWA Gateway 面板显示 client/protocol 实际与目标版本。

## 验证

```text
tsc -b                          ✓
vitest run                      ✓ 161 files / 784 tests
apps/pwa vue-tsc                ✓
apps/pwa vite build             ✓
core bundle smoke               ✓
companion bundle verify         ✓
clean connector npm install     ✓
```

## Release assets

```text
Build ID: 20261211135300
Release source commit: e8aa42fe15c024ca98ff7c48810ba1567e5ac020

she-core-0.4.14-dev.5.tar.gz
sha256: 0fa434b9ab09a2d1d6b505a2bacd754b6ed54b20ac629f9b76951790465063a0
bytes: 341784

she-companion-0.8.17-dev.6.tar.gz
sha256: 33b4f292d0e1b154b68d8fab899b255055c055cf9d0c9ac3641cda7ef3e2d051
bytes: 1679465

she-launcher.mjs
sha256: ce8f843be06cc54919ef03b1794254a29243203a83e8d89c50307da8e3b286ef
bytes: 36006
```

## 已知边界

- feishu4dsh 审批卡片/日志仍需确保使用脱敏后的 approval card view；
- 真实 Feishu App、真实百度账号、真实 Docker 审批 E2E 仍需后续验证。
