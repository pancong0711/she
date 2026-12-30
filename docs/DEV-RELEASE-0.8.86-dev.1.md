# SHE dev release 0.8.86-dev.1 / core 0.4.83-dev.1

> Channel: `dev`
> Companion: `0.8.86-dev.1`
> Core: `0.4.83-dev.1`
> 主题：dsh 多 Provider Route 生命周期加固（route 变化会话失效、Model Access 自动重启与配置健壮性）
> 状态：已发布并完成 GitHub Release `dev` 资产与 Pages dev 在线 manifest/bundle/connector mirror 复核；CI、Pages 与 Platform Smoke 均 success。

## 发布内容

本版本建立在已发布的 `0.8.85-dev.1` 之上，依据 dsh 多 API Key 调查报告 §2.6，补齐 dsh 多 route 的 P1/P2 行为并加固通用 model-proxy 配置边界。

### 1. dsh route 变化与长驻进程重载

- **route/provider/model 集变化使旧 session 失效**：
  - `applySettings` 比较 writer 实际输入的 provider-key + model-set 稳定签名；
  - 单 route ↔ 多 route（`she-proxy` ↔ `she-proxy-<routeId>`）、模型增删等变化返回 `sessionsInvalidated: true`，由 control-plane 清除旧 `externalSessionId`，下一任务自动新建 dsh session；
  - 仅 quota、Base URL、credential 或 default* 字段变化且 provider/model 集不变时保持 `sessionsInvalidated: false`，避免无谓清除会话。
- **dsh 长驻 ACP 进程重载配置**：
  - dsh 只在进程启动时读取 `cordis.patch.yml`；`assignModelProxyCredential` 在运行中的 dsh sandbox 配置确有变化且 writer 状态为 `configured`/`merged` 时自动重启主容器；
  - 仅 quota 或同配置的 host credential 替换不重启；
  - assign 路径增加 managed Agent config 快照，失败时随 capability/registry 事务回滚。
- PWA Sandboxes 重建说明同步说明 Provider Route/模型集合变化会清除旧 session。

### 2. model-proxy 配置与安全边界加固

- **`allowedPathPrefixes` 传递与 rebind 重新派生**：
  - broker provisioner 的 issue / rebind 请求透传 `allowedPathPrefixes`；
  - capability rebind 支持显式前缀；未显式提供且 upstream Base URL 变化时按新 URL path 重新派生默认前缀，避免保留旧前缀导致 403；
  - 同 URL 重绑保留现有 allowlist；assign 成功与回滚路径透传目标 route 前缀。
- **`defaultRouteId` / `defaultModelId`**：
  - Broker 构造 `ModelProxyWriterContext.defaultRoute/defaultModel`；
  - dsh 的 `agent-default-model` 与 `acp` 默认同时使用该选择；OpenCode/Kimi/MCode/Qwen 多 route writer 同步支持；非法值安全回退首条 route 的首个模型；
  - Broker `assertModelProxySpec` 增加 `defaultModelId` 校验；Model Access 修改 allowedModels 后自动清理已失效默认值，避免合法重绑被拒绝。
- **dsh 多 route 可读性与健壮性**：
  - 多 route provider `displayName` 唯一（`SHE model proxy · <routeId>`），单 route 保持 `SHE model proxy`；
  - dsh `reasoningEfforts` 过滤到 dsh 0.3.0 支持集合（`off/minimal/low/medium/high/xhigh/max`）；空集、纯未知或仅 `off` 时省略字段，避免模型被 dsh 判为 invalid。
- **文档与 recipe 文案**：更新 dsh recipe、`docs/DSH-MODEL-PROXY-PATCH.md`、新增 `docs/20261229-实施-dsh多APIKey兼容P1与P2补强.md`。

### 3. 未改变的部分

- 不改变 dsh 单/多 route 的 provider key 约定：单 route `she-proxy`，多 route `she-proxy-<routeId>`；
- 不引入 Codex/Claude 的 `routeId@model` alias，不改变 dsh 原生多 provider + ACP JSON tuple 选择语义；
- 无数据库迁移；gateway/agent/sandbox 既有线协议不变；仅 `RebindModelProxyCapabilityRequest` 增加可选 `allowedPathPrefixes` 字段，向后兼容。

## 兼容性与部署

- 无数据库迁移；旧库、已安装 companion 与 connector 资产可直接升级；
- 多 route dsh sandbox 若增减 route 或模型，control-plane 会自动失效旧 SHE AgentSession 的 runtime 会话，下一次任务创建新 dsh session；
- Model Access 对运行中的 dsh sandbox 修改模型代理配置时会自动重启主容器；仅修改 quota 不重启；
- Dev 渠道：Companion `0.8.86-dev.1` / Core `0.4.83-dev.1`。

## 验证

```text
pnpm release:check-versions              ✓ companion=0.8.86-dev.1 core=0.4.83-dev.1
pnpm notices:check                       ✓
pnpm security:check                      ✓ release hygiene ok: 1478 files scanned
pnpm typecheck                           ✓
pnpm test                                ✓ 258 files / 1622 tests
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ 0.4.83-dev.1 (control=ok, broker=ok)
companion bundle verify                  ✓ 0.8.86-dev.1
runtime image manifest                   ✓ 10/10 present
release hygiene (tracked + generated)    ✓ 1630 files scanned
```

生成物内容核对：

- core bundle `VERSION=0.4.83-dev.1`，解包 smoke 通过，control-plane 与 broker health 均 ok；
- companion bundle `VERSION=0.8.86-dev.1`，PWA 构建资源包含 `0.8.86-dev.1`；
- companion bundle 内嵌 connector 资产与 0.8.85-dev.1 相同，继续固定 feishu4dsh connector 0.31.2；
- 定向回归覆盖 route 集变化会话失效、quota-only 不失效、dsh assign 重启、失效默认模型清理、default* 回退、efforts 过滤与 `allowedPathPrefixes` 重绑定。

## 产物校验值

```text
sha256 core:                    fd8dfefab5de5b898f7620727a0ab147a81126194e23c97ac47e740577295435
bytes core:                     559809

sha256 companion:               23e5add84d0133a655b68628c7d8ee9f5b0c3d39a003104cea245b2f8459523e
bytes companion:                6361655

sha256 launcher:                7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997
bytes launcher:                 37987

sha256 companion manifest:      a99befce66256da958590a8e9d01bbf9864df534bbf191dce5818a803497858c
bytes companion manifest:       1201

sha256 core manifest:           e516de4a02c0b79d3417b510ca056f225328450bd25efc588b93b8cfa707c5e1
bytes core manifest:            773

sha256 runtime images:          8dbc3851e2dbba9ec1998c84ad4bcb0d7174a036250c391de11afb09ee841a83
bytes runtime images:           9115

sha256 install-companion.sh:    0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
bytes install-companion.sh:     3455

sha256 install-companion.ps1:   e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75
bytes install-companion.ps1:    2776

buildId:            20261230090014
source commit:      934706ebc3c2a95507c25258f2d8fd051012da69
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

- 本地构建与门禁通过：版本一致性、tracked release hygiene（1478 files）、第三方 notices、typecheck、完整测试（258 files / 1622 tests）、dev release bundle、core bundle smoke、companion bundle verify、runtime image manifest（10/10）与生成产物 release hygiene（1630 files）均通过；
- GitHub fixed Release `dev` 已更新为 `SHE dev 0.8.86-dev.1`（prerelease，target `main`），上传 core/companion bundle、launcher、dev manifests、`runtime-image-manifest.json`、installers、`DEV-RELEASE-0.8.86-dev.1.md` 与 `DEV-RELEASE.md` 共 10 个资产；Release asset size 与 SHA-256 digest 和本地 staging 逐一一致；
- Pages dev 在线复核通过：`/dev/core-release-manifest.json` 与 `/dev/companion-release-manifest.json` 与仓库提交内容一致，返回 `0.4.83-dev.1` / `0.8.86-dev.1`（buildId `20261230090014`，source commit `934706eb`）；在线 core/companion bundle 与 launcher 的 SHA-256/bytes 均与 manifest 一致；在线解压 companion bundle 确认 `VERSION=0.8.86-dev.1`、PWA 构建版本为 `0.8.86-dev.1`，并内嵌 connector `0.31.2` 资产；
- Pages connector mirror 在线复核通过：`/connectors/0.31.2/feishu4dsh-0.31.2.tgz` 790,051 bytes / SHA-256 `0e109441471c53678a3e16bc1554c3b52cafd938cda8693e9ae3ef780465939a`，与固定在 0.8.85-dev.1 的 connector pin 一致；
- GitHub Actions：CI run `52651137017` success（Node 22/24 均通过）、Pages run `52651137045` success、Platform Smoke run `52651136868`（macOS + Windows）均 success；
- 发布前与发布后已完成去敏检查：tracked + generated release hygiene（1478 / 1630 files）、提交 diff 与发布说明未发现真实凭据、租户 ID、附件 ID、内部工单或开发者本地路径。
