# SHE dev release 0.8.65-dev.1 / core 0.4.62-dev.1

> Channel: `dev`
> Companion: `0.8.65-dev.1`
> Core: `0.4.62-dev.1`
> 主题：feishu4dsh connector 0.30.1 与按 release 的 SHE package 校验
> 状态：准备发布。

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

待构建与校验后写入。

## 产物校验值

待构建后写入。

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

- 准备发布。

## 兼容性与已知限制

- 本次不修改 gateway.v1 必填字段或 wire 契约；R86/R87 相关字段保持 additive optional，旧 connector 可继续使用旧 packages 与结构兼容层。
- connector 0.30.1 依赖已发布 `v0.1.6-packages.1`；旧 pinned connector 安装时按各自 release 的 package 版本校验，不会因最新 allowlist 版本而失败。
- 真实租户跨窗口联合验证仍待真机执行：双飞书话题共享 Team/Topic、PWA+飞书同 Agent、重连 replay（终态/artifact/审批卡不重复）、Feishu+DingTalk 共享 task-fold。
- core `0.4.62-dev.1` 仅随 dev 通道统一版本号，无新增 schema 或运行时代码变更。
