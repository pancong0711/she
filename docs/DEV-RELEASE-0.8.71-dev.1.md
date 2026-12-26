# SHE dev release 0.8.71-dev.1 / core 0.4.68-dev.1

> Channel: `dev`
> Companion: `0.8.71-dev.1`
> Core: `0.4.68-dev.1`
> 主题：Nightly Docker E2E Qoder worker 镜像构建修复与 runtime smoke 加固
> 状态：已发布并完成 Pages/Release 产物复核；GitHub Release `dev` 资产 digest、Pages dev 通道与产物 SHA-256/bytes 一致，CI / Pages / Platform Smoke / Nightly Docker E2E 均 success。

## 发布内容

### 1. 修复 Nightly Docker E2E Qoder 镜像构建失败

- 现场：GitHub Actions `Nightly Docker E2E` run `51921041789` 在 `Build sandbox and runtime images` step 的 `pnpm qoder:worker-image` 失败；该 workflow 自 2026-12-17 加入后已连续 10 次因同一原因失败。
- 根因：Qoder 镜像使用 `node:24-bookworm`，基础镜像已存在 UID 1000 的 `node` 用户；Dockerfile 直接执行 `useradd --create-home --uid 1000 agent`，报 `useradd: UID 1000 is not unique`（退出码 4）。
- 修复：在创建 `agent` 前执行 `(userdel -r node 2>/dev/null || true)`，与 OpenCode worker 镜像脚本一致；新增 `SHE_QODER_NPM_REGISTRY`（默认 `https://registry.npmmirror.com`）降低 npm 源波动影响。
- 同时修复两个镜像内细节：`/usr/local/bin/qodercn` 现在作为 `qoderclicn` 的兼容别名（官方安装器只提供后者）；`she-qoder-bridge` launcher 的 `$@` 不再被构建期 heredoc 提前展开。

### 2. 修复 Qoder runtime sidecar 空闲 resume 后首次 prompt 失败

- 本地真实 Docker 验证发现：`QoderSdkBackend.resumeSession()` 在首次 prompt 前将 `qoderSessionId` 设为 SHE session id，导致首次 prompt 传入 `--resume <不存在的 transcript>` 并报 `daemon resume/fork 找不到源会话 transcript`。
- 修复：空闲 resume 只更新会话状态，不伪造 Qoder transcript id；首次 prompt 使用 `sessionId` 创建新 transcript，后续 prompt 才在获得真实 SDK session id 后使用 `resume`。

### 3. 加固真实 Docker E2E 口径

- Qoder 镜像在 nightly 中必须通过构建、容器启动、`/v1/health`、capabilities、session create/get/resume/delete；额外校验运行容器内 `uid=1000(agent)` 与 `qodercn` / `qoderclicn` 命令存在。
- 无凭据 nightly 不执行 Qoder 真实 prompt，输出显式 `promptSkipped: qoder-sandbox-login-required`；Qoder 单进程 bridge 不执行独立 sidecar 重启探针，输出 `restartSkipped: runtime-sidecar-not-separate`。
- 已配置 Qoder sandbox 登录态/PAT/Service Account 的环境可设置 `SHE_E2E_QODER_PROMPT=1` 运行真实 prompt 验证。

### 4. 文档与排查记录

- 新增 `docs/20261226-排查-GitHubActions-NightlyDockerE2E失败与Qoder镜像修复.md`，记录本次失败 run、GitHub Actions 临时 runner/费用/PWA 关系说明、根因、修复与 E2E 口径。

## 审核结论

| 问题 | 级别 | 状态 | 位置 |
| --- | --- | --- | --- |
| Qoder worker 镜像 `useradd --uid 1000` 与基础镜像 `node` 用户冲突，Nightly 连续失败 | P1 | 已修复 | `scripts/build-qoder-worker-image.sh` |
| Qoder 空闲 resume 后首次 prompt 错误使用 `--resume` 导致 transcript 不存在 | P1 | 已修复 | `packages/adapters/agent-qoder/src/backend.ts` |
| 官方安装器缺少 `qodercn` 命令，镜像内 symlink 悬空 | P2 | 已修复 | `scripts/build-qoder-worker-image.sh` |
| launcher 生成时 `$@` 被构建期展开 | P2 | 已修复 | `scripts/build-qoder-worker-image.sh` |
| 无凭据 nightly 可能对 Qoder 真实 prompt 产生误导或失败 | P2 | 已修复 | `scripts/e2e-runtime-sidecars.mjs` |
| 缺少 Qoder 镜像用户/脚本与 resume 回归覆盖 | P2 | 已修复 | `apps/companion/tests/qoder-worker-image.spec.ts`、`packages/adapters/agent-qoder/tests/runtime-sidecar.spec.ts` |

审核确认：无 SQLite schema、Companion/Gateway/Agent Runtime protocol 或 wire contract 变更；镜像仍未烘焙任何凭据。

## 验证

```text
pnpm release:check-versions              ✓ companion=0.8.71-dev.1 core=0.4.68-dev.1
pnpm security:check                      ✓ release hygiene ok (1436 tracked files)
pnpm notices:check                       ✓
pnpm typecheck                           ✓
pnpm test                                ✓ 251 files / 1545 tests
pnpm pwa:build                           ✓
git diff --check                         ✓
pnpm qoder:worker-image                  ✓ uid=1000(agent), qodercn/qoderclicn present
Qoder Docker E2E                         ✓ image/health/session lifecycle/UID checks; prompt/restart skipped explicitly
e2e:runtime-sidecars (local 10/10)       ✓ 10/10 runtimes ok (Qoder prompt/restart explicitly skipped)
e2e:model-proxy                          ✓ rootless local + rootful runner UID compatibility
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ 0.4.68-dev.1 (control=ok, broker=ok)
verify-companion-bundle                  ✓ 0.8.71-dev.1
runtime image manifest                   ✓ 10/10 present (qoder present)
release hygiene (tracked + generated)    ✓ 1580 files scanned
```

## 产物校验值

```text
sha256 core:      de0bff95d69f0b60042ba453be19f89a3888d47f7934912346ed98f5c864f99d
bytes core:       543253

sha256 companion: 425b0d723113d0c1bca9a86bc9dd27abadf439fbeb16f545da9b3d1ca10ff77d
bytes companion:  3632162

sha256 launcher:  7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997
bytes launcher:   37987

sha256 companion manifest: e664a9e7e8fcdfe49ac7ddb90db3b3da7ce8419c032472a08254c602644e5eab
bytes companion manifest:  1201

sha256 core manifest:      0770f9b318958ae17dd5fe5955187b59f7fc5f983e8eccf55a2888dcd8adac37
bytes core manifest:       773

sha256 runtime images:     1cc0de471fda186c760cfca077ee6a6f3080958061399dbee3d3df8ea58b1673
bytes runtime images:      9115

sha256 install-companion.sh:   0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
sha256 install-companion.ps1:  e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75

buildId:           20261226193313
source commit:     1030b8f192ce750efd2ddcea9e7bc5e9b01ed523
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

- 本地构建与校验完成：`pnpm release:check-versions`、`pnpm security:check`（1436 tracked files）、`pnpm notices:check`、`pnpm typecheck`、`pnpm test`（251 files / 1545 tests）、`pnpm pwa:build`、`build-dev-release.sh`、core bundle smoke、companion bundle verify、runtime image manifest（10/10 present）与 release hygiene（1580 files，含生成产物）均通过；
- Qoder worker 镜像本地真实构建与检查通过：`uid=1000(agent)`、`qodercn` / `qoderclicn` 可执行、launcher 保留 `$@`；Qoder Docker E2E 通过健康/能力/会话生命周期与 UID/CLI 断言，并按口径显式输出 `promptSkipped: qoder-sandbox-login-required` 与 `restartSkipped: runtime-sidecar-not-separate`；
- 本地 `e2e:runtime-sidecars` 全矩阵 10/10 runtime 通过，`e2e:model-proxy` 在 rootless 本地与 rootful runner UID 兼容逻辑下通过；
- GitHub fixed Release `dev` 已更新为 `SHE dev 0.8.71-dev.1`（prerelease），上传 core/companion bundle、launcher、dev manifests、`runtime-image-manifest.json`、installers、`DEV-RELEASE-0.8.71-dev.1.md` 与 `DEV-RELEASE.md` 共 10 个资产；Release asset digest 与本地 staging 逐一一致；
- Pages dev 在线复核通过：`/dev/core-release-manifest.json` 与 `/dev/companion-release-manifest.json` 返回 `0.4.68-dev.1` / `0.8.71-dev.1`（buildId `20261226193313`，source commit `1030b8f1`），在线 core/companion bundle、launcher 的 SHA-256/bytes 与下方校验值一致；
- Pages workflow 通过 GitHub Release fallback URL 下载并校验了本版本 bundle/launcher，Release 资产 digest 与 Pages 在线产物一致；
- GitHub Actions：发布 manifests 提交 `85feca9e` 的 CI run `51942121430` 与 Pages run `51942121470` 均 success；随后 `9040d74b` 补齐 nightly 全部 runtime 镜像构建、`c8a04fb7` 修复 rootful runner 下 model-proxy E2E 的容器 UID 兼容；最终 `c8a04fb7` 的 CI run `51947040959`、Pages run `51947040902`、Platform Smoke run `51947040940`（macOS + Windows）与 Nightly Docker E2E run `51947056100`（全部镜像构建 + runtime sidecar smoke + model-proxy smoke）均 success；
- 发布产物由 `1030b8f1` 构建；后续 `9040d74b` / `c8a04fb7` 仅调整 nightly workflow、E2E 脚本与回归测试，不改变已发布 bundle 内容；
- 发布前去敏检查通过：tracked + generated release hygiene（1580 files）通过，提交 diff、发布说明与解压 bundle 文本未发现真实凭据、租户 ID、附件 ID、内部工单或开发者本地路径。

## 兼容性与已知限制

- 不修改 SQLite schema、Companion API、Gateway API、Agent Runtime Protocol 或既有 sandbox image identity pin 语义。
- Qoder 仍是 `sandbox-native-account` 运行时，真实 prompt 需要 sandbox 内 Qoder 登录态/PAT/Service Account；无凭据 CI 只验证镜像构建、启动、健康、会话生命周期与 UID/CLI 不变量。
- `SHE_E2E_QODER_PROMPT=1` 仅用于已配置 Qoder 凭据的环境；未设置时 Qoder 结果明确带 `promptSkipped`，不会被记为真实 prompt 已通过。
- Qoder bridge 当前为单进程 sidecar，E2E 不执行独立 sidecar 重启探针；结果中保留 `restartSkipped` 说明。
- core `0.4.68-dev.1` 随 dev 通道统一版本号并包含本次 Qoder runtime sidecar 修复。
