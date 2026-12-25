# SHE dev release 0.8.65-dev.1 / core 0.4.62-dev.1

> Channel: `dev`
> Companion: `0.8.65-dev.1`
> Core: `0.4.62-dev.1`
> 主题：feishu4dsh connector 0.30.1 与按 release 的 SHE package 校验
> 状态：已发布到 GitHub Release `dev`；Pages dev 通道、connector 0.30.1 镜像、Release asset digest 与产物 SHA-256 已复核，CI / Platform Smoke / Pages workflow 均通过。

## 发布内容

### 1. feishu4dsh connector 0.30.1 immutable pin

- `apps/companion/feishu4dsh-connector-release.mjs` 新增 **0.30.1** allowlist 发布：
  - `feishu4dsh-0.30.1.tgz`：739,768 bytes，SHA-256 `846033a74ecf8a20193d98ea4775b2c396941ea394e690b15667900afee264b5`；
  - `@she/client 0.1.6`：SHA-256 `ece643b6367fb1ed06f02cc218854ff1ef4e5b54eedd5a6aaeb56c4720e51cec`（`v0.1.6-packages.1`）；
  - `@she/protocol 0.1.4`：SHA-256 `6456df3b787dca58f83e7aaec8d03913ea7944615cfcee4dcde72fe87bcd6f40`（`v0.1.6-packages.1`）。
- `LATEST_FEISHU4DSH_CONNECTOR_VERSION` / `DEFAULT_FEISHU4DSH_CONNECTOR_VERSION` 推进到 `0.30.1`；
- `SHE_CONNECTOR_CLIENT_VERSION` / `SHE_CONNECTOR_PROTOCOL_VERSION` 改为由最新 pinned release 派生，避免多处版本常量漂移；
- connector 0.30.1 已纳入 R86 Origin 冲突 fail-closed、R87 artifact 身份/Origin 与 artifact-first Worker 回归，并委托 pinned `@she/protocol` canonical `task-terminal` helper；SHE 侧无需新增 gateway.v1 契约修复。

### 2. 每个 pinned release 绑定自己的 SHE package 版本

- 每个 allowlist release 新增 `sheClientVersion` / `sheProtocolVersion` 字段，覆盖 `0.30.1` 到 `0.24.2`：
  - `0.30.1` -> `@she/client 0.1.6` / `@she/protocol 0.1.4`；
  - `0.30.0`、`0.29.0` -> `0.1.5` / `0.1.3`；
  - `0.27.3` -> `0.1.4` / `0.1.3`；
  - `0.26.3`、`0.26.2`、`0.26.0` -> `0.1.3` / `0.1.2`；
  - `0.24.2` -> `0.1.2` / `0.1.1`。
- `apps/companion/server.mjs` 的安装快路径与安装后校验改为按**请求安装的 release**校验，不再用全局最新版本误判旧 pinned connector：
  - 新增纯函数 `connectorInstallMatchesRelease()` 与 `connectorPackageMismatch()`；
  - 状态接口继续展示最新已验证版本作为 target，旧版本安装后会被识别为需要升级，符合预期。

### 3. 测试、mock 与文档

- `apps/companion/tests/feishu4dsh-connector-release.spec.ts` 扩充到 10 条，覆盖 0.30.1 资产 SHA、全部 pinned release 的 package 版本一致性、安装匹配与按 release 校验；
- `scripts/pwa-layout-mock-api.mjs` 同步到 connector `0.30.1`、`@she/client 0.1.6`、`@she/protocol 0.1.4`；
- 新增 `docs/20261225-审核-feishu4dsh-0.30.1与SHE-companion配合开发.md` 与实现记录 §43。

## 验证

```text
pnpm release:check-versions              ✓ companion=0.8.65-dev.1 core=0.4.62-dev.1
pnpm security:check                      ✓ release hygiene ok
pnpm notices:check                       ✓
pnpm typecheck                           ✓
pnpm test                                ✓ 248 个测试文件 / 1502 个测试
pnpm pwa:build                           ✓
git diff --check                         ✓
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ 0.4.62-dev.1 (control=ok, broker=ok)
verify-companion-bundle                  ✓ 0.8.65-dev.1
connector asset staging                  ✓ 0.30.1 / @she/client 0.1.6 / @she/protocol 0.1.4 SHA-256 校验通过
runtime image manifest                   ✓ 9/10 present (qoder missing in local Docker)
release hygiene (tracked + generated)    ✓ 1562 files scanned
```

## 产物校验值

```text
sha256 core:      d7a30d0311c0c0481d7b8c10b10ff02d760fdc5aa8cd27e4fdc3a8d824ef7726
bytes core:       535355

sha256 companion: dada39fe487e81bb51704c1562fdb635554c00a9de25f0a7950fb83beda7d298
bytes companion:  3628942

sha256 launcher:  7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997
bytes launcher:   37987

sha256 companion manifest: 4f75050fe73bbdec6cbde50f549cf71741a0f399bc0b8a25ff9d6a726262476f
bytes companion manifest:  1201

sha256 core manifest:      ee22619dacb8a03c954928944c2e9d1798be4ba1fa99ccf43f1fffd923c78113
bytes core manifest:       773

sha256 runtime images:     0310c0940d387aedb5fc4cebf3892722debc93ceef35f559bfa24797c796e315
bytes runtime images:      8585

sha256 install-companion.sh:   0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
sha256 install-companion.ps1:  e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75

buildId:           20261225103823
source commit:     454e4e1fc24e578eaeab985e75e743a3479a4947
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

- 本地构建与校验完成：`pnpm release:check-versions`、`pnpm security:check`、`pnpm notices:check`、`pnpm typecheck`、`pnpm test`（248 files / 1502 tests）、`pnpm pwa:build`、`build-dev-release.sh`、core bundle smoke、companion bundle verify、connector asset staging 与 release hygiene（1562 files，含生成产物）均通过；companion bundle 已内嵌 connector `0.30.1` 及其 `@she/client 0.1.6` / `@she/protocol 0.1.4` 资产；
- GitHub fixed Release `dev` 已更新为 `SHE dev 0.8.65-dev.1`（prerelease），上传 core/companion bundle、launcher、dev manifests、`runtime-image-manifest.json`、installers、`DEV-RELEASE-0.8.65-dev.1.md` 与 `DEV-RELEASE.md`；Release asset digest 与本地 staging 逐一一致；
- Pages dev 在线复核通过：`/dev/core-release-manifest.json` 与 `/dev/companion-release-manifest.json` 返回 `0.4.62-dev.1` / `0.8.65-dev.1`（buildId `20261225103823`，source commit `454e4e1`），在线 core/companion bundle、launcher 与其 SHA-256/bytes 均与下方校验值一致；
- Pages `/connectors/0.30.1/` 镜像在线复核通过：`feishu4dsh-0.30.1.tgz`、`she-client-0.1.6.tgz`、`she-protocol-0.1.4.tgz` 的 SHA-256 与 companion allowlist pin 逐一一致；
- GitHub Release fallback URL 已复核 core/companion manifest、bundle 与 launcher，与 Pages 产物逐字节一致；
- GitHub Actions：发布提交 `8828b054099c3a6ca991fa3ec8efcde6f2f8f435` 的 CI run `51711005428`、Pages run `51711005412` 与 Platform Smoke run `51711005450`（`windows-latest` + `macos-latest`）均 success；
- 发布前去敏检查通过：tracked + generated release hygiene（1562 files）通过，发布说明与解压 bundle 文本未发现真实凭据、租户 ID、附件 ID、内部工单或开发者本地路径。

## 兼容性与已知限制

- 本次不修改 gateway.v1 必填字段或 wire 契约；R86/R87 相关字段保持 additive optional，旧 connector 可继续使用旧 packages 与结构兼容层。
- connector 0.30.1 依赖已发布 `v0.1.6-packages.1`；旧 pinned connector 安装时按各自 release 的 package 版本校验，不会因最新 allowlist 版本而失败。
- 真实租户跨窗口联合验证仍待真机执行：双飞书话题共享 Team/Topic、PWA+飞书同 Agent、重连 replay（终态/artifact/审批卡不重复）、Feishu+DingTalk 共享 task-fold。
- core `0.4.62-dev.1` 仅随 dev 通道统一版本号，无新增 schema 或运行时代码变更。
