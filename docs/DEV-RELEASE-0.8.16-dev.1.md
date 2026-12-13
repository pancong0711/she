# SHE dev release 0.8.16-dev.1 / core 0.4.13-dev.1

> Channel: `dev`（固定 GitHub Release tag：`dev`）
> Date: 2026-12-10
> Companion: `0.8.16-dev.1`
> Core: `0.4.13-dev.1`
> 状态：已构建并通过本地门禁，等待发布到 GitHub Release `dev` 与 Pages dev 通道。

## 主题

**Group 工作区备份（百度网盘）Phase 1 收尾**

本次 dev 版本在最新 `origin/main`（0.8.15-dev.1）基础上合入独立备份线，包含：

- Baidu PCS TypeScript client；
- OAuth authorization-code / refresh；
- 分块上传、下载、远端 stat/删除；
- `/apps/RemoteSync` remote root 强制约束；
- 每个 Group 独立 token、加密 key、remoteRoot；
- 客户端 AES-256-GCM 快照加密；
- 去重 object、catalog.sqlite、manifest；
- TeamGroup workspace source resolver；
- GroupBackupService 统一执行状态机；
- control-plane API；
- CLI `/backup` 命令；
- PWA Group 备份页面；
- Gateway `/backup` 命令；
- Leader/Secretary Team MCP tools；
- WorkerDataLease backupHold；
- 用户批准 restore request；
- 远端下载、解密、verify、恢复到隔离新目录；
- restore pathPrefix 支持。

## 审核修复

合入最新 dev 时额外修复：

- 百度下载后校验远端 size 与实际下载字节数；
- 暂不支持 incremental 模式时明确拒绝，不静默按 full 执行；
- restore approve/reject HTTP 入口要求 user actor；
- Team restore request 默认 `restore-to-new-path`；
- Group backup SQLite hold indexes 使用 `IF NOT EXISTS`，数据库可重复打开；
- restore `pathPrefix` 持久化并传递到实际恢复；
- 旧 group-backup DB 自动 ALTER 增加 `path_prefix`；
- backup 测试 describe 嵌套结构修正；
- `SheClient.requestJson` 增加可选额外 header，支持 backup channel header。

## 验证

```text
tsc -b                  ✓
vitest run              ✓ 111 files / 570 tests
apps/pwa vue-tsc        ✓
apps/pwa vite build     ✓
core bundle smoke       ✓
companion bundle verify ✓
```

真实百度账号删除权限、断点续传和 PWA/CLI 手工联调仍需后续执行。

## Release assets

```text
Build ID: 20261210231000
Release commit: b0ec61b58be834e50135d038066e1d1dd47633ca

she-core-0.4.13-dev.1.tar.gz
sha256: edc52559c1a51db420c88b5623a45c1997bf0267595ad574a4f227d8645e59fb
bytes: 300272

she-companion-0.8.16-dev.1.tar.gz
sha256: 9ec6bff9326bbe442b85687fcb69153f5aabb566a929568f450a74f7dd643df1
bytes: 949187

she-launcher.mjs
sha256: ce8f843be06cc54919ef03b1794254a29243203a83e8d89c50307da8e3b286ef
bytes: 36006
```

## 升级说明

- dev 通道测试机可直接通过 PWA 更新到 `0.8.16-dev.1`。
- 百度备份需要配置：
  - `SHE_BAIDU_CLIENT_ID`
  - `SHE_BAIDU_CLIENT_SECRET`
  - 可选 `SHE_BAIDU_REDIRECT_URI`
- Group backup 独立数据库默认：
  - `state/group-backups.db`
- staging 目录默认：
  - `state/group-backup-staging`
