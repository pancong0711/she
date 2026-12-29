# SHE dev release 0.8.85-dev.1 / core 0.4.82-dev.1

> Channel: `dev`
> Companion: `0.8.85-dev.1`
> Core: `0.4.82-dev.1`
> 主题：同步 feishu4dsh connector 0.31.2（钉钉入站 HTTP 签名下载修复）
> 状态：已发布并完成 GitHub Release `dev` 资产与 Pages dev 在线 manifest/bundle/connector mirror 复核；CI、Pages 与 Platform Smoke 均 success。

## 发布内容

本版本建立在已发布的 `0.8.84-dev.1` 之上，将 SHE companion 的 feishu4dsh connector pin 从 `0.31.1` 推进到上游已发布并通过核对的 `0.31.2`。

### 1. feishu4dsh connector 0.31.2 接入

- 上游发布 `connector-v0.31.2`（`bb0dec0` + `5055f17` + `43e4015`），GitHub Release 资产已核对：
  - `feishu4dsh-0.31.2.tgz`：790,051 bytes，SHA-256 `0e109441471c53678a3e16bc1554c3b52cafd938cda8693e9ae3ef780465939a`；
  - `SHA256SUMS-feishu4dsh-0.31.2.txt` 与 `compatibility-0.31.2.json` 均已上线。
- `apps/companion/feishu4dsh-connector-release.mjs` 新增 `0.31.2` immutable pin，`LATEST_FEISHU4DSH_CONNECTOR_VERSION` 推进到 `0.31.2`，保留 `0.31.1` 及更早 pinned release。
- 0.31.2 修复钉钉真实租户入站文件/图片/音视频因 `http://` OSS 签名链接被硬性判非法而无法进入 SHE/DSH 的问题：
  - 接受 HTTP(S) 签名链接，拒绝其它 scheme 与内嵌凭据，并执行 host 白名单；
  - `http://` 优先升级 HTTPS，HTTPS 安装/网络/非 2xx 失败时回退原 HTTP；
  - 重定向改为 `redirect: 'manual'`，最多 5 跳，逐跳校验 host 白名单；
  - 入站下载 `robotCode` 回退顺序为 payload → `DINGTALK_ROBOT_CODE` → `DINGTALK_CLIENT_ID`（AppKey）。
- 同步更新 `apps/companion/tests/feishu4dsh-connector-release.spec.ts` 与 `scripts/pwa-layout-mock-api.mjs`，并新增 `docs/20261229-协同-feishu4dsh-0.31.2与SHE-connector接入.md` 记录上游核对与兼容边界。

### 2. 未改变的部分

- 不修改 SHE Core 业务逻辑、Gateway/Companion/PWA 协议或 SQLite schema；Core 版本仅随 dev 发布序列递增。
- feishu4dsh 0.31.2 与 0.31.1 使用相同 SHE packages：`v0.1.6-packages.1`（`@she/client 0.1.6` / `@she/protocol 0.1.4`），gateway protocol 继续为 `gateway.v1`。
- 仍不自动安装上游未审核版本；`latest` 只解析到 `FEISHU4DSH_CONNECTOR_RELEASES` 中经过 SHE 校验的 pin。

## 兼容性与部署

- 无数据库迁移、无 API/协议变更；旧库与已安装 connector 0.31.1 可直接升级。
- companion bundle 内嵌 `connector-assets/0.31.2/`（`feishu4dsh-0.31.2.tgz`、`she-client-0.1.6.tgz`、`she-protocol-0.1.4.tgz`），同时保留更早 pinned release 资产；Pages 工作流按 pin 镜像 `/connectors/0.31.2/`。
- Dev 渠道：Companion `0.8.85-dev.1` / Core `0.4.82-dev.1`。

## 验证

```text
上游针对性回归（可写副本）               ✓ 4 files / 41 tests
pnpm release:check-versions              ✓ companion=0.8.85-dev.1 core=0.4.82-dev.1
pnpm notices:check                       ✓
pnpm security:check                      ✓ release hygiene ok: 1476 files scanned
pnpm typecheck                           ✓
pnpm test                                ✓ 258 files / 1613 tests
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ 0.4.82-dev.1 (control=ok, broker=ok)
companion bundle verify                  ✓ 0.8.85-dev.1
runtime image manifest                   ✓ 10/10 present
release hygiene (tracked + generated)    ✓ 1628 files scanned
```

生成物内容核对：

- core bundle `control-plane.mjs` 通过 smoke 并标记 `VERSION=0.4.82-dev.1`；
- companion bundle `VERSION=0.8.85-dev.1`，PWA 构建资源包含 `0.8.85-dev.1`；
- companion bundle 内嵌 `connector-assets/0.31.2/feishu4dsh-0.31.2.tgz`，解包后 SHA-256 为 `0e109441…`，与 pin 一致；
- `apps/companion/feishu4dsh-connector-release.mjs` 已包含 `0.31.2` pin，`LATEST_FEISHU4DSH_CONNECTOR_VERSION = '0.31.2'`；
- 定向单测 `apps/companion/tests/feishu4dsh-connector-release.spec.ts`：10 tests 通过。

## 产物校验值

```text
sha256 core:                    2856caa412dcdf398762228efc00f95e5f957b8b48e4858f47b50af7b66d9488
bytes core:                     558021

sha256 companion:               2bf2f40d27939ad6253694d9d092420fc7602a46f8cd0acd4e9276341b6a36c4
bytes companion:                6361474

sha256 launcher:                7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997
bytes launcher:                 37987

sha256 companion manifest:      f40f6d6a6b2a78d9ea3df5de901924beb769d560058a8b6bb15c986618d26eb8
bytes companion manifest:       1201

sha256 core manifest:           2af8ffae6bb3cc79d2c9cb5f70e594527ccb2bb9fd04e4c5248e1fcad886f4ce
bytes core manifest:            773

sha256 runtime images:          211f3d1ea244df2bb905749d8635092814c12f581fc05f752c1ae661440e0e34
bytes runtime images:           9115

sha256 install-companion.sh:    0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
bytes install-companion.sh:     3455

sha256 install-companion.ps1:   e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75
bytes install-companion.ps1:    2776

buildId:            20261229203559
source commit:      552fa7804165026f83515788aafed42bc048d994
```

## 安装与更新

Dev manifests：

```text
https://github.com/pancong0711/she/releases/download/dev/core-release-manifest.json
https://github.com/pancong0711/she/releases/download/dev/companion-release-manifest.json
```

Pages dev channel：

```text
https://pancong0711.github.io/she/dev/core-release-manifest.json
https://pancong0711.github.io/she/dev/companion-release-manifest.json
```

Release URL：

```text
https://github.com/pancong0711/she/releases/tag/dev
```

## 发布状态

- 本地构建与门禁通过：版本一致性、tracked release hygiene（1477 files）、第三方 notices、typecheck、完整测试（258 files / 1613 tests）、dev release bundle、core bundle smoke、companion bundle verify、runtime image manifest（10/10）与生成产物 release hygiene（1628 files）均通过；
- GitHub fixed Release `dev` 已更新为 `SHE dev 0.8.85-dev.1`（prerelease，target `main`），上传 core/companion bundle、launcher、dev manifests、`runtime-image-manifest.json`、installers、`DEV-RELEASE-0.8.85-dev.1.md` 与 `DEV-RELEASE.md` 共 10 个资产；Release asset size 与 SHA-256 digest 和本地 staging 逐一一致；
- Pages dev 在线复核通过：`/dev/core-release-manifest.json` 与 `/dev/companion-release-manifest.json` 与仓库提交内容一致，返回 `0.4.82-dev.1` / `0.8.85-dev.1`（buildId `20261229203559`，source commit `552fa780`）；在线 core/companion bundle 与 launcher 的 SHA-256/bytes 均与 manifest 一致；在线解压 companion bundle 确认 `VERSION=0.8.85-dev.1`、`LATEST_FEISHU4DSH_CONNECTOR_VERSION = '0.31.2'`、PWA 构建版本为 `0.8.85-dev.1`，且内嵌 `connector-assets/0.31.2/feishu4dsh-0.31.2.tgz` 的 SHA-256 为 `0e109441…`；
- Pages connector mirror 在线复核通过：`/connectors/0.31.2/feishu4dsh-0.31.2.tgz` 790,051 bytes / SHA-256 `0e109441…`、`she-client-0.1.6.tgz` 41,727 bytes / `ece643b6…`、`she-protocol-0.1.4.tgz` 88,021 bytes / `6456df3b…`，均与 pin 一致；
- GitHub Actions：CI run `52522338596` success（Node 22/24 均通过）、Pages run `52522338670` success、Platform Smoke run `52522338539`（Windows + macOS）均 success；
- 发布前与发布后已完成去敏检查：tracked + generated release hygiene、提交 diff 与发布说明未发现真实凭据、租户 ID、附件 ID、内部工单或开发者本地路径。
