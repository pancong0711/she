# SHE dev release 0.8.53-dev.1 / core 0.4.50-dev.1

> Channel: `dev`
> Companion: `0.8.53-dev.1`
> Core: `0.4.50-dev.1`
> 主题：修复入站附件 connector 归属校验误判与 legacy connector token 迁移遗漏
> 状态：已发布到 GitHub Release `dev`；Pages dev 通道、Release asset digest 与产物 SHA-256 已复核，CI / Platform Smoke / Pages workflow 均通过。

## 发布内容

本版修复 feishu4dsh 0.29.0 上传入站附件后在 SHE 提交任务阶段被误判为 `attachment ... does not belong to this connector` 的问题，并加固 companion 的 legacy connector token 迁移。

### 1. 入站附件归属校验修复

- 根因：控制面在 message / command 提交时使用客户端自报的 `message.connectorId` 作为附件所有权依据；但 owner 认证（包括无 token 本地安装和仍使用 full owner token 的旧 connector）上传的附件没有绑定 `connectorId`，导致 `stored.connectorId !== message.connectorId` 被误判为跨 connector 引用。
- 修复：
  - `ControlPlaneAuthContext` 从 gateway HTTP server 透传到 `SheCommandService` 的 message / `/submit` 提交回调；
  - 新增 `attachmentConnectorScope(auth)`，仅 connector scoped token 认证会产生附件归属边界；owner 认证不再被客户端自报 `connectorId` 约束；
  - connector scoped token 的跨 connector 附件引用仍保持 `forbidden` 隔离。
- 同步新增开发/联调说明：`docs/20261221-修复-入站附件连接器归属校验.md`。

### 2. Companion legacy connector token 迁移加固

- 不再只匹配 `SHE_TOKEN_FILE=<controlTokenFile>` 的精确路径字符串；
- 按解析后的 token 文件内容识别 owner token，覆盖不同路径、复制文件和符号链接；
- 支持 `export`、引号等 env 写法以及缺失 `SHE_TOKEN_FILE` 时继承默认 owner token 的场景；
- 仅更新 `SHE_TOKEN_FILE` 为 connector scoped token 文件，保留 connector 其他凭据与配置不变。

### 3. 基线继承

- 继承 `0.8.52-dev.1` / core `0.4.49-dev.1` 的全部内容；
- feishu4dsh connector pin 保持 `0.29.0`，`@she/client 0.1.5`、`@she/protocol 0.1.3` 不变；
- 不修改 `@she/protocol` / `@she/client`、SQLite schema 或 gateway.v1 既有契约。

## 验证

```text
pnpm typecheck                           ✓
pnpm test                                ✓ 212 个测试文件 / 1118 个测试
pnpm notices:check                       ✓
pnpm security:check                      ✓ release hygiene ok: 1286 files scanned
pnpm release:check-versions              ✓ companion=0.8.53-dev.1 core=0.4.50-dev.1
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ 0.4.50-dev.1 (control=ok, broker=ok)
verify-companion-bundle                  ✓ 0.8.53-dev.1
release hygiene (tracked + generated)    ✓ 1423 files scanned
```

## 产物校验值

```text
sha256 core:      0c29564925744fffbb652e7b8a65a36743b00851b0bbdbbdde34efb26ff8a6ed
bytes core:       418632

sha256 companion: a038f19c5053603b4277e8e117ff4221e1555d47313fab9069dd03992318b7e5
bytes companion:  3181115

sha256 launcher:  7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997
bytes launcher:   37987

sha256 companion manifest: cd6392fe990a17443fc51186851ebee2ce25de3aae4ca621a2a7cdb8e8cfa937
sha256 core manifest:      2339996e753fd0f56100231af1f1b741611eec42ea1a56791e6513c6511c730a
sha256 runtime images:     dde450ceebc981ccfb32569734ce83f04be57671938df26df6a6f89abca21918

sha256 install-companion.sh:   0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
sha256 install-companion.ps1:  e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75

buildId:           20261221124109
source commit:     fea594af459da4f14381646d330cc289b8c722aa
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

- 本地构建与校验完成：core/companion bundle smoke、companion bundle verify、PWA build 与 release hygiene（1423 files）通过；
- GitHub fixed Release `dev` 已更新为 `SHE dev 0.8.53-dev.1`（prerelease），上传 core/companion bundle、launcher、manifests、`runtime-image-manifest.json`、installers、`DEV-RELEASE-0.8.53-dev.1.md` 与 `DEV-RELEASE.md`；Release asset digest 与本地 staging 一致；
- Pages dev 在线复核通过：`/dev/core-release-manifest.json` 与 `/dev/companion-release-manifest.json` 返回 `0.4.50-dev.1` / `0.8.53-dev.1`，在线 core/companion bundle 与 launcher SHA-256 均与下方校验值一致；
- GitHub Actions（发布提交 `902b579`）：CI run `50730258163` success、Platform Smoke run `50730257996` success、Pages run `50730258011` success；
- 本次发布已完成去敏检查：无真实凭据、租户 ID、附件 ID 或开发者本地路径进入提交、发布说明与发布资产。

## 兼容性

- 不修改 SQLite schema、gateway.v1 既有必填字段、model-proxy capability/token 持久化格式或 connector pin；
- companion `0.8.53-dev.1`、core `0.4.50-dev.1`；
- 已配置 connector scoped token 的隔离语义不变；owner / tokenless 本地安装恢复入站附件可用性；
- 真实飞书/钉钉租户端到端附件验收仍待具备租户凭据的环境完成。

## 已知限制

- 真实租户 zip/图片、超限、失败提示与沙箱 `/inbox/attachments/<taskId>/` 联调仍需在具备真实凭据的环境完成；
- `$SHE_HOME/state/attachments/` 尚无 TTL/配额清理；
- MCode MiniMax-M4 经 aliyun-qwen 转发仍返回 400，本轮未修改 MCode 转发逻辑。
