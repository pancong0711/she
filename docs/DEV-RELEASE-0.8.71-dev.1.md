# SHE dev release 0.8.71-dev.1 / core 0.4.68-dev.1

> Channel: `dev`
> Companion: `0.8.71-dev.1`
> Core: `0.4.68-dev.1`
> 主题：Nightly Docker E2E Qoder worker 镜像构建修复与 runtime smoke 加固
> 状态：待发布。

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
pnpm security:check                      ✓
pnpm notices:check                       ✓
pnpm typecheck                           ✓
pnpm test                                ✓ 251 files / 1545 tests
pnpm pwa:build                           ✓
git diff --check                         ✓
pnpm qoder:worker-image                  ✓ uid=1000(agent), qodercn/qoderclicn present
Qoder Docker E2E                         ✓ image/health/session lifecycle/UID checks; prompt/restart skipped explicitly
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ 0.4.68-dev.1 (control=ok, broker=ok)
verify-companion-bundle                  ✓ 0.8.71-dev.1
runtime image manifest                   ✓ __RUNTIME_SUMMARY__
release hygiene (tracked + generated)    ✓ __HYGIENE_SUMMARY__
```

## 产物校验值

```text
sha256 core:      __CORE_SHA__
bytes core:       __CORE_BYTES__

sha256 companion: __COMPANION_SHA__
bytes companion:  __COMPANION_BYTES__

sha256 launcher:  __LAUNCHER_SHA__
bytes launcher:   __LAUNCHER_BYTES__

sha256 companion manifest: __COMPANION_MANIFEST_SHA__
bytes companion manifest:  __COMPANION_MANIFEST_BYTES__

sha256 core manifest:      __CORE_MANIFEST_SHA__
bytes core manifest:       __CORE_MANIFEST_BYTES__

sha256 runtime images:     __RUNTIME_MANIFEST_SHA__
bytes runtime images:      __RUNTIME_MANIFEST_BYTES__

sha256 install-companion.sh:   __INSTALL_SH_SHA__
sha256 install-companion.ps1:  __INSTALL_PS1_SHA__

buildId:           __BUILD_ID__
source commit:     __SOURCE_COMMIT__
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

- 待发布后复核。

## 兼容性与已知限制

- 不修改 SQLite schema、Companion API、Gateway API、Agent Runtime Protocol 或既有 sandbox image identity pin 语义。
- Qoder 仍是 `sandbox-native-account` 运行时，真实 prompt 需要 sandbox 内 Qoder 登录态/PAT/Service Account；无凭据 CI 只验证镜像构建、启动、健康、会话生命周期与 UID/CLI 不变量。
- `SHE_E2E_QODER_PROMPT=1` 仅用于已配置 Qoder 凭据的环境；未设置时 Qoder 结果明确带 `promptSkipped`，不会被记为真实 prompt 已通过。
- Qoder bridge 当前为单进程 sidecar，E2E 不执行独立 sidecar 重启探针；结果中保留 `restartSkipped` 说明。
- core `0.4.68-dev.1` 随 dev 通道统一版本号并包含本次 Qoder runtime sidecar 修复。
