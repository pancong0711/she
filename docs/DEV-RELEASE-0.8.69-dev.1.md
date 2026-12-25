# SHE dev release 0.8.69-dev.1 / core 0.4.66-dev.1

> Channel: `dev`
> Companion: `0.8.69-dev.1`
> Core: `0.4.66-dev.1`
> 主题：Sandbox inspect 同名容器/网络碰撞修复与 canonical Agent ID 对齐
> 状态：已发布并完成线上复核；GitHub Release `dev` 资产 digest、Pages dev 通道、Release fallback URL 与产物 SHA-256/bytes 一致，发布提交 CI / Pages / Platform Smoke 均 success。

## 发布内容

### 1. 修复 `docker inspect` 同名网络碰撞导致重建被阻断

- 现场：model-proxy / egress-proxy sandbox 在停止后执行共享挂载策略解除，旧主容器被删除，Docker 网络 `she-<sandbox>` 仍保留。由于容器名与内部网络名同为 `she-<sandbox>`，通用 `docker inspect` 在容器缺失时会回退解析到同名网络，返回不含 `State` 的 JSON。
- Broker `DockerCliRuntime.inspect()` 改用 `docker container inspect --format '{{json .}}'`，并在解析时补充 `Id` 校验；容器缺失稳定映射为 `missing`，不再误判为 `unknown`。
- 因此 `apply-settings` 的前置检查可正常进入 `pendingRecreate` 重建事务，用户点击“应用设置并重建”不会再被 `cannot inspect sandbox before apply-settings` 拦截。

### 2. canonical Agent ID 全链路对齐

- 抽出 control-plane 共享 helper `canonicalSandboxAgentId()`：存在 `agentRuntime.kind` 时始终返回 `sandbox:<sandboxName>:<runtimeKind>`，仅无 runtime 的 legacy sandbox 才回退 `SandboxView.agentId`。
- `SandboxSettingsService` 与 `SandboxBatchLifecycleService` 改为使用该 helper：busy 探针、共享挂载刷新、session invalidation 与批量目标解析不再把 recipe ID（如 `codex-acp`）当成运行时 Agent ID。
- Broker `sharedResourceDeleteBlockers()` 统一返回 canonical Agent ID，使共享资源删除阻塞项、写锁匹配、`detachPolicy()` 的 Agent 解析与 PWA 展示一致。

### 3. `lastError` 与 inspect 结构校验加固

- `SandboxView.lastError` 仅在容器 `error`、非零退出码或 inspect 返回 `unknown` 时填充；正常停止的 `exited` / `created` 状态不再显示为“Last container error”。
- `DockerCliRuntime.inspect()` 在 `State` 校验基础上补充容器 `Id` 校验，防御未来非容器 JSON 或残缺响应。
- `scripts/e2e-model-proxy.mjs` 的 sidecar 存在性检查改为显式 `docker container inspect`。

## 审核结论

本轮聚焦 Sandbox inspect / recreate / apply-settings / shared-workspace 身份链路审核，共确认并修复：

| 问题 | 级别 | 状态 | 位置 |
| --- | --- | --- | --- |
| 同名容器/网络碰撞使 `inspect` 返回网络 JSON，阻断 `pendingRecreate` 重建 | P1 | 已修复 | `apps/broker/src/docker-runtime.ts` |
| `apply-settings` / batch 使用 recipe ID 作为 canonical Agent ID | P1 | 已修复 | `apps/control-plane/src/sandbox-agent-id.ts`、`sandbox-settings-service.ts`、`sandbox-batch-lifecycle-service.ts` |
| 共享资源删除阻塞项返回 recipe ID，与共享挂载 canonical ID 不一致 | P1 | 已修复 | `apps/broker/src/service.ts` |
| 正常停止状态被投影为 `lastError` | P2 | 已修复 | `apps/broker/src/service.ts` |
| inspect 缺少容器 `Id` 校验 | P2 | 已修复 | `apps/broker/src/docker-runtime.ts` |

未发现新的凭据/能力边界、SSRF、SQLite schema 或协议破坏性变更；既有安全整改项保持不回退。

## 验证

```text
pnpm release:check-versions              ✓ companion=0.8.69-dev.1 core=0.4.66-dev.1
pnpm security:check                      ✓ release hygiene ok
pnpm notices:check                       ✓
pnpm typecheck                           ✓
pnpm test                                ✓ 249 files / 1533 tests
pnpm pwa:build                           ✓
git diff --check                         ✓
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ 0.4.66-dev.1 (control=ok, broker=ok)
verify-companion-bundle                  ✓ 0.8.69-dev.1
runtime image manifest                   ✓ 9/10 present (qoder missing in local Docker)
release hygiene (tracked + generated)    ✓ 1574 files scanned
```

## 产物校验值

```text
sha256 core:      f799bbc7f0bdc8b97e416a928c92741db1a6ff08c97577bf1c3cf9a8bd191cce
bytes core:       541862

sha256 companion: 318ee9cb650012b1022237b14e4e4945de794b4ceeade4ce34833c36f3f20cec
bytes companion:  3632300

sha256 launcher:  7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997
bytes launcher:   37987

sha256 companion manifest: 19178c13866f2c6046088759b22278e12b94396c9f9871e5d24ee07e95147e08
bytes companion manifest:  1201

sha256 core manifest:      40f1f7d5c94afa2eff61b58b6353ef47702bc7c6ddef85f4ccd4061a7a778093
bytes core manifest:       773

sha256 runtime images:     b17096f7a08f0ce83fea3d06a2f5a10c90a237a177cb22e13988e859144624da
bytes runtime images:      8585

sha256 install-companion.sh:   0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
sha256 install-companion.ps1:  e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75

buildId:           20261225190444
source commit:     be1cadaa3a0a8f16166b6c5b20e9c09f12b791e5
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

- 本地构建与校验完成：`pnpm release:check-versions`、`pnpm security:check`、`pnpm notices:check`、`pnpm typecheck`、`pnpm test`（249 files / 1533 tests）、`pnpm pwa:build`、`build-dev-release.sh`、core bundle smoke、companion bundle verify、runtime image manifest 与 release hygiene（1574 files，含生成产物）均通过；
- GitHub fixed Release `dev` 已更新为 `SHE dev 0.8.69-dev.1`（prerelease），上传 core/companion bundle、launcher、dev manifests、`runtime-image-manifest.json`、installers、`DEV-RELEASE-0.8.69-dev.1.md` 与 `DEV-RELEASE.md` 共 10 个资产；Release asset digest 与本地 staging 逐一一致；
- Pages dev 在线复核通过：`/dev/core-release-manifest.json` 与 `/dev/companion-release-manifest.json` 返回 `0.4.66-dev.1` / `0.8.69-dev.1`（buildId `20261225190444`，source commit `be1cadaa`），在线 core/companion bundle、launcher 与其 SHA-256/bytes 均与下方校验值一致；
- GitHub Release fallback URL 已复核 core/companion manifest、bundle 与 launcher 的 SHA-256/bytes，与 Pages 产物一致；
- GitHub Actions：发布提交 `2ee19e38` 的 CI run `51775828550`、Pages run `51775828513` 与 Platform Smoke run `51775828503`（`windows-latest` + `macos-latest`）均 success；
- 发布前去敏检查通过：tracked + generated release hygiene（1574 files）通过，提交 diff、发布说明与解压 bundle 文本未发现真实凭据、租户 ID、附件 ID、内部工单或开发者本地路径。

## 兼容性与已知限制

- 不修改 gateway/companion/broker 既有 SSRF、capability、credential、SQLite schema 或对外协议字段；所有修复均为内部实现修正。
- 既有 sandbox 记录、持久数据与 capability 无需迁移；`pendingRecreate` sandbox 可直接通过“应用设置并重建”恢复。
- 同名 tag 重建仍会把 tag 指向新 image ID，旧容器继续引用旧 image ID；需要并行保留旧镜像时应在构建区改用新 tag。
- 仅更新 image ID 不会更新旧镜像内的 sidecar/harness；需使用重建面板的镜像构建能力或先外部重建 worker 镜像，再重建 sandbox。
- 自动发现仅填充并提示，仍需用户确认，不绕过 broker fail-closed image pin 校验。
- core `0.4.66-dev.1` 随 dev 通道统一版本号并包含本次 broker/control-plane 修复。
