# SHE dev release 0.8.79-dev.1 / core 0.4.76-dev.1

> Channel: `dev`
> Companion: `0.8.79-dev.1`
> Core: `0.4.76-dev.1`
> 主题：Codex ACP 外部沙箱模式适配（内置 bwrap 冲突修复）
> 状态：已发布到 GitHub Release `dev`；Pages dev 通道已更新并完成 SHA-256/bytes 复核。

## 发布内容

本版本建立在已发布的 `0.8.78-dev.1` 之上，修复 SHE 沙箱内 Codex ACP 默认执行 shell 命令时因 Codex bundled `bwrap` 无法创建嵌套 user namespace 而失败的问题。

### 1. 根因

- SHE broker 以 rootless Docker 和安全参数运行 agent 主容器：`--read-only`、`--cap-drop ALL`、`--security-opt no-new-privileges`，并受容器 AppArmor/seccomp 与 rootless uid map 约束。容器内不允许再创建嵌套 user namespace，`unshare --user` 返回 `Operation not permitted`。
- Codex CLI 的 Linux 内部沙箱（`read-only` / `workspace-write`，以及 Codex ACP 默认 `agent` 模式）会调用平台包内 bundled `bwrap`。该 `bwrap` 不在 PATH 上，只在 Codex 内部沙箱启用时被调用；在 rootless/cap-drop 容器内会报：
  `bwrap: No permissions to create a new namespace, likely because the kernel does not allow non-privileged user namespaces.`
- SHE 容器本身已经是外部 OS 隔离边界，不应在容器内再嵌套一层不可用的 bwrap。文件挂载与 `rw` 权限、`git pull` 授权均不是该问题的原因。
- DSH worker 镜像不包含 bwrap，`@deepseek-ai/dsh-sandbox-local` 的 Linux runner chain 已按 `bwrap -> landlock` 探测并使用 Landlock fallback，因此 DSH 不需要改动。

### 2. 修复

- `apps/companion/runtime-worker-registry.mjs`：
  - Codex `runtimeEnvironment` 增加 `ENV INITIAL_AGENT_MODE=agent-full-access`；
  - `CODEX_ACP_START_SCRIPT` 增加 `export INITIAL_AGENT_MODE="${INITIAL_AGENT_MODE:-agent-full-access}"`，支持运维显式覆盖；
  - 增加注释说明 SHE 容器为外部隔离边界。
- `apps/companion/sandbox-agent-recipes.mjs`：Codex recipe notes 说明 bundled bwrap 冲突与默认外部沙箱模式。
- 文档：
  - 更新 `docs/SANDBOX-AGENT-CONFIG.md` §6.6 与 `docs/AGENT-RUNTIME-RECIPES.md` Codex 段；
  - 新增实施与验证记录 `docs/20261228-修复-Codex沙箱内置bwrap与SHE容器冲突.md`。
- 测试：
  - `apps/companion/tests/runtime-worker-build.spec.ts`；
  - `apps/companion/tests/sandbox-agent-image-build.spec.ts`；
  - `apps/companion/tests/sandbox-agent-recipes.spec.ts`。
  以上测试断言 Dockerfile、launcher 和 recipe 均包含默认 `agent-full-access` 与显式覆盖语义。

### 3. 安全边界与不变量

- 不修改 DSH、不放宽 Docker AppArmor/seccomp、不增加 `CAP_SYS_ADMIN`、不修改宿主
  `kernel.unprivileged_userns_clone`。
- bwrap 失败时不回退到宿主非沙箱执行；SHE 容器边界（只读 rootfs、全部 capability 丢弃、
  `no-new-privileges`、受限挂载和网络模式）始终保留。
- Codex `agent-full-access` 模式表示不再叠加 Codex 内部 bwrap 沙箱；命令仍被限制在 SHE 容器及其
  已授权挂载/网络策略内。

### 4. 兼容性与部署

- 需重新构建 `she-codex-acp-worker:0.1.0` 并重建已有 Codex sandbox；仅刷新 model-proxy 配置
  不会重建容器。
- `INITIAL_AGENT_MODE` 只控制 ACP 新会话初始模式；人工或协议切回 `read-only` /
  `workspace-write` 仍会调用 Codex 内部 bwrap，在 rootless/cap-drop 容器内可能继续失败。
- 其它 runtime 与 model-proxy 协议行为不变。

## 验证

```text
pnpm release:check-versions              ✓ companion=0.8.79-dev.1 core=0.4.76-dev.1
pnpm notices:check                       ✓
pnpm security:check                      ✓ release hygiene ok: 1463 files scanned
pnpm typecheck                           ✓
pnpm test                                ✓ 255 files / 1594 tests
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ 0.4.76-dev.1 (control=ok, broker=ok)
companion bundle verify                  ✓ 0.8.79-dev.1
runtime image manifest                   ✓ 10/10 present
release hygiene (tracked + generated)    ✓ 1609 files scanned
```

Docker 等价安全参数探针：

- 在 `she-codex-acp-worker:0.1.0` 容器内使用 SHE 同级参数（只读 rootfs、`--cap-drop ALL`、
  `no-new-privileges`）：
  - Codex 默认 ACP 模式 `agent`：`exec_command` 状态 `failed`，对应 bundled bwrap 无法创建
    user namespace；
  - 设置 `INITIAL_AGENT_MODE=agent-full-access` 后：同一 `exec_command` 状态 `completed`。
- 生成的 companion bundle 内已包含 `INITIAL_AGENT_MODE` 的 launch/Dockerfile 配置，且
  `verify-companion-bundle.mjs` 校验通过。

新增/更新回归覆盖：

- `runtime-worker-build.spec.ts`：Codex runtime-worker Dockerfile 与 launcher 环境变量；
- `sandbox-agent-image-build.spec.ts`：Codex worker 镜像构建契约；
- `sandbox-agent-recipes.spec.ts`：Codex recipe 说明与默认外部沙箱模式。

## 产物校验值

```text
sha256 core:                    eb0f397b99c56881a5544d91e38b012c5286156e1b7a5e9ac77680b4dd6e5a63
bytes core:                     555298

sha256 companion:               9c5ec0ccd97741c82d68797035dfd524ad57ede0c2edce18aad537d495fcf7be
bytes companion:                4521870

sha256 launcher:                7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997
bytes launcher:                 37987

sha256 companion manifest:      51e7aea6388126a7fdf09915586d80a36f68cbd411f96dff3e9e8a8eb0170315
bytes companion manifest:       1201

sha256 core manifest:           77b8f3fda3e8e16f2a181a739100983fee8b198c5c6683ac83718085455a5cf3
bytes core manifest:            773

sha256 runtime images:          1f0a028f4953bff7342f41186f56aaea3ee52daebf8657b6f4575bb1b9c32c31
bytes runtime images:           9115

sha256 install-companion.sh:    0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
sha256 install-companion.ps1:   e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75

buildId:            20261228142649
source commit:      5822410ea8c41f5a4d508904f6d42d9be8e58cf0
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

- 本地构建与门禁通过：版本一致性、tracked release hygiene（1463 files）、第三方 notices、typecheck、完整测试（255 files / 1594 tests）、PWA build、dev release bundle、core bundle smoke、companion bundle verify、runtime image manifest（10/10）与生成产物 release hygiene（1609 files）均通过；
- GitHub fixed Release `dev` 已更新为 `SHE dev 0.8.79-dev.1`（prerelease），上传 core/companion bundle、launcher、dev manifests、`runtime-image-manifest.json`、installers、`DEV-RELEASE-0.8.79-dev.1.md` 与 `DEV-RELEASE.md` 共 10 个资产；Release asset size 与 SHA-256 digest 和本地 staging 逐一一致；
- Pages dev 在线复核通过：`/dev/core-release-manifest.json` 与 `/dev/companion-release-manifest.json` 返回 `0.4.76-dev.1` / `0.8.79-dev.1`（buildId `20261228142649`，source commit `5822410e`），在线 core/companion bundle 与 launcher 的 SHA-256/bytes 均与 manifest 一致；
- GitHub Actions：发布 manifests 提交 `2ecc4f9c` 的 CI run `52239841918` success、Pages run `52239841860` success；Platform Smoke run `52239841951` 的 Windows job success，macOS job 在复核时仍处于 GitHub macOS runner 排队状态（非代码失败）；
- 发布产物由 `5822410e` 构建；后续 `2ecc4f9c` 仅更新 dev 通道 manifest 的 buildId/commit/产物摘要，不改变 bundle 内容；
- 发布前已完成去敏检查：tracked + generated release hygiene、提交 diff 与发布说明未发现真实凭据、租户 ID、附件 ID、内部工单或开发者本地路径。
