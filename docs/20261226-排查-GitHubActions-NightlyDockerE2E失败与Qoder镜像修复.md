# GitHub Actions Nightly Docker E2E 失败排查与 Qoder 镜像修复

> 日期：2026-12-26
> 相关运行：`Nightly Docker E2E` run `51921041789`
> 修复版本：Companion `0.8.71-dev.1` / Core `0.4.68-dev.1`
> 发布记录：`docs/DEV-RELEASE-0.8.71-dev.1.md`

## 1. 背景

用户收到 GitHub Actions `Run failed` 邮件，要求确认失败来源、是否由 PWA 发布触发，并了解 GitHub Actions、临时 runner 与费用。排查后确认：

- 最新失败不是 `Pages`（PWA 发布）workflow，而是定时任务 `Nightly Docker E2E`；
- 失败发生在 Qoder worker 镜像构建阶段，与 `0.8.70-dev.1` 发版提交及 PWA Pages 发布无关；
- 该 nightly 自 2026-12-17 加入后已连续 10 次因同一原因失败，此前没有成功记录。

## 2. 失败事实

| 项目 | 内容 |
| --- | --- |
| Workflow | `Nightly Docker E2E`（`.github/workflows/nightly-docker-e2e.yml`） |
| Run ID | `51921041789` |
| 创建 / 失败时间 | `2026-12-26T08:20:48Z` / `2026-12-26T08:26:59Z` |
| 触发提交 | `6757492c3a71e1a7ff576f5016cb1011428d951f` |
| 失败 job | `Runtime sidecars and model proxy` |
| 失败 step | `Build sandbox and runtime images` |
| Run URL | <https://github.com/pancong0711/she/actions/runs/51921041789> |
| 后续 step | `Runtime sidecar Docker smoke`、`Model-proxy Docker smoke` 均被跳过 |

失败命令链：

```text
.github/workflows/nightly-docker-e2e.yml
  -> pnpm qoder:worker-image
  -> scripts/build-qoder-worker-image.sh
  -> docker build ... FROM node:24-bookworm
  -> useradd --create-home --uid 1000 agent
  -> useradd: UID 1000 is not unique (exit code 4)
```

同一 step 中 sandbox fallback、model-proxy、OpenCode、Qwen Code 0、dsh 镜像均已构建成功，Qoder 失败后 workflow 中止。

## 3. GitHub Actions 与费用说明

### 3.1 GitHub Actions 是什么

GitHub Actions 是仓库内 `.github/workflows/*.yml` 定义的云端自动化服务。workflow 由事件触发（`push`、`pull_request`、`schedule`、`workflow_dispatch` 等），每个 job 会分配一台临时 runner 执行 step。

本项目相关 workflow 相互独立：

- `CI`：push / PR 上运行 release hygiene、版本一致性、typecheck、test、构建与 PWA 布局 smoke；
- `Pages`：push main 时构建 PWA 并部署 GitHub Pages；
- `Platform Smoke`：Windows / macOS 冒烟；
- `Nightly Docker E2E`：每日定时构建全部 sandbox/runtime 镜像并运行真实 Docker sidecar smoke。

### 3.2 临时 runner

`runs-on: ubuntu-latest` 的 job 启动时由 GitHub 分配一台全新的临时 Ubuntu VM，执行 step 后销毁；不会保留宿主文件、Docker 镜像或进程。因此 nightly 每次都需要重新构建镜像，不能依赖上一次 run 的本地状态。

### 3.3 费用

`pancong0711/she` 是 public 仓库，GitHub 对 public 仓库使用标准 GitHub-hosted runner 通常不收费；private 仓库才按分钟数/套餐额度计费或按超额计费。无论是否计费，失败任务都会消耗相应 runner 时间。

### 3.4 与 PWA 发布的关系

本次失败的 run 属于 `Nightly Docker E2E`，不是 `Pages`。`0.8.70-dev.1` 发布提交 `111b1e2a` 触发的 `CI`、`Pages` 均通过；`Platform Smoke` 的 Windows job 通过，macOS job 当时被取消。PWA Pages 发布与 nightly Qoder 镜像构建没有依赖关系。

## 4. 根因

`scripts/build-qoder-worker-image.sh` 使用 `node:24-bookworm` 作为基础镜像，而该镜像已经内置 UID 1000 的 `node` 用户。Dockerfile 随后执行：

```dockerfile
useradd --create-home --uid 1000 agent
```

Linux 不允许两个用户共享同一 UID，`useradd` 返回退出码 4，整个镜像构建失败。

同仓库 `scripts/build-opencode-worker-image.sh` 已经采用正确模式：在 `useradd` 前先移除基础镜像的 `node` 用户：

```dockerfile
&& (userdel -r node 2>/dev/null || true) \
&& useradd --create-home --uid 1000 agent
```

Qoder 脚本遗漏了该处理。

## 5. 修复内容

### 5.1 Qoder worker 镜像

- 在 `useradd` 前执行 `(userdel -r node 2>/dev/null || true)`，与 OpenCode 保持一致；
- 增加 `SHE_QODER_NPM_REGISTRY`（默认 `https://registry.npmmirror.com`），避免 npm 官方源 DNS/网络波动阻断镜像构建；
- 修正 `/usr/local/bin/qodercn` 指向不存在的 `/opt/she/qoder-runtime/.local/bin/qodercn` 的问题：官方安装器只提供 `qoderclicn`，现将 `qodercn` 作为 `qoderclicn` 的兼容别名；
- 修复 launcher 生成时 `$@` 被外层 heredoc 展开的问题，生成的 `/usr/local/bin/she-qoder-bridge` 现在正确保留位置参数。

### 5.2 Qoder runtime sidecar 会话恢复

本地真实 Docker 验证进一步发现：`QoderSdkBackend.resumeSession()` 在首次 prompt 前就把 `qoderSessionId` 设为 SHE session id，导致首次 prompt 传入 `--resume <不存在的 transcript>`，报：

```text
daemon resume/fork 找不到源会话 transcript
```

修复为：空闲 resume 只恢复会话状态，不伪造 Qoder transcript id；首次 prompt 仍以 `--session-id` 创建新 transcript，后续 prompt 才在拿到真实 SDK session id 后使用 `--resume`。新增对应回归测试。

### 5.3 真实 Docker E2E 口径

Qoder 使用 sandbox-native 账号登录（`requiresUserLogin: true`），无凭据的 GitHub Actions nightly 无法执行真实 Qoder prompt。为避免“只修 useradd 就宣称 Nightly 全绿”，E2E 调整为：

- Qoder 镜像仍参与 nightly：构建、启动、`/v1/health`、capabilities、session create/get/resume/delete 均必须通过；
- 额外校验运行容器内 `uid=1000(agent)`、`qodercn` 与 `qoderclicn` 命令存在；
- 未显式提供 `SHE_E2E_QODER_PROMPT=1` 时跳过 Qoder 真实 prompt，并在结果中明确标记 `promptSkipped: qoder-sandbox-login-required`；
- Qoder 当前是单进程 bridge，没有独立可重启 sidecar，结果中显式标记 `restartSkipped: runtime-sidecar-not-separate`；
- 在已配置 Qoder sandbox 登录态的环境中可设置 `SHE_E2E_QODER_PROMPT=1` 运行真实 prompt 验证。

## 6. 回归测试

- `packages/adapters/agent-qoder/tests/runtime-sidecar.spec.ts`：覆盖空闲 `resumeSession` 后首次 prompt 使用 `sessionId` 而非 `resume`；
- `apps/companion/tests/qoder-worker-image.spec.ts`：断言 Qoder/OpenCode 脚本先删除 `node` 用户再创建 UID 1000 `agent`，并覆盖 npm mirror 与 launcher 参数转义；
- 本地 Docker 构建与 smoke 结果见 `docs/DEV-RELEASE-0.8.71-dev.1.md` 的“验证”章节。

## 7. Nightly 后续暴露问题与修复

修复 Qoder 镜像并触发 Nightly 后，又暴露出两个被原有构建失败长期掩盖的 CI/E2E 问题：

1. `Build sandbox and runtime images` 只构建了部分 runtime 镜像，而 `e2e:runtime-sidecars` 要求全部 10 个镜像；首次重跑报 `required runtime image is missing: she-dsh-acp-minimal-worker:0.1.0`。
   - 修复：workflow 补齐 `dsh-acp-minimal`、Kimi、MCode、MCode no-subagent、Claude Code、Codex 镜像构建；新增 `apps/companion/tests/nightly-docker-e2e.spec.ts` 防止 workflow 与 E2E 镜像集合再次漂移。
2. `e2e:model-proxy` 在 GitHub-hosted rootful Docker runner 上失败：runner 进程 UID 非 0，而 sandbox 主容器使用默认 root（且 `--cap-drop ALL`），无法遍历 broker 创建的 0700 宿主 home 挂载目录。
   - 修复：`scripts/e2e-model-proxy.mjs` 检测 rootless Docker；在 rootful runner 上基于测试镜像派生一个 `USER <runner uid>:<gid>` 的临时镜像，使 bind mount 读写与 rootless 基线一致，并补充失败诊断输出。

## 8. 最终验证与发布

- 本地：`pnpm typecheck`、`pnpm test`（251 files / 1545 tests）、`pnpm release:check-versions`、`pnpm security:check`、`pnpm notices:check`、`pnpm qoder:worker-image`、`e2e:runtime-sidecars`（10/10）、`e2e:model-proxy` 与 `build-dev-release.sh` 全部通过；
- GitHub Actions（最终提交 `c8a04fb7`）：CI run `51947040959`、Pages run `51947040902`、Platform Smoke run `51947040940`（macOS + Windows）、Nightly Docker E2E run `51947056100`（全部镜像构建 + runtime sidecar smoke + model-proxy smoke）均 success；
- 发布：companion `0.8.71-dev.1` / core `0.4.68-dev.1` 已更新到固定 GitHub Release `dev` 与 Pages dev 通道；在线 manifest、bundle、launcher 与 Release asset SHA-256/bytes 一致。详见 `docs/DEV-RELEASE-0.8.71-dev.1.md`。

## 9. 后续防回归

- Nightly 的 `Build sandbox and runtime images` 现在完整构建 E2E 所需的全部 runtime 镜像；回归测试会校验 workflow 与 package scripts 对齐；
- E2E 内置 Qoder UID/用户名与 CLI 可执行检查，若后续改动破坏基础镜像用户约定会立即失败；
- `e2e:model-proxy` 兼容 rootful/rootless Docker 的宿主 UID 映射差异；
- 真实 Qoder prompt 仍需在具备 sandbox 登录态/PAT/Service Account 的环境中单独验收，不应在无凭据 CI 中伪装为已覆盖。
