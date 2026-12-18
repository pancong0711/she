# SHE dev release 0.8.36-dev.1 / core 0.4.33-dev.1

> Channel: `dev`
> Companion: `0.8.36-dev.1`
> Core: `0.4.33-dev.1`
> 主题：修复 Sandbox Agent 创建请求缺失 local action header，并加固 PWA 本地动作请求
> 状态：已发布到 GitHub Release `dev`；Pages dev 通道已更新并完成在线 SHA-256 复核。

## 发布内容

本版修复 Sandboxes 创建页在镜像构建成功后创建 sandbox 被 companion 拒绝的问题，并统一
PWA 中所有手写状态变更 `fetch` 的本地动作请求头。该问题同时影响 Codex ACP 与 Claude Code ACP
等所有受管 Sandbox Agent recipe；不改变镜像、runtime、协议或模型代理行为。

### 修复：Sandbox Agent 创建报 `missing local action header`

- 根因：companion 对所有非 GET/HEAD 的 `/api/*` 与代理 `/broker/v1/*` 请求强制校验
  `x-she-local-action: 1`；PWA 的 `createSandbox()`、`pullSandboxImage()`、`execSandbox()`
  使用裸 `fetch`，只设置了 `accept` / `content-type`，遗漏本地动作头。镜像构建走
  `startJob('agent-image-build')`，该路径已带请求头，因此表现为“镜像构建成功，但创建 sandbox
  失败”；
- `apps/pwa/src/api/broker.ts`：
  - `createSandbox()` 改用 `localActionHeaders()`，修复 `POST /broker/v1/sandboxes`；
  - `pullSandboxImage()` 改用 `{ ...localActionHeaders(), accept: 'application/x-ndjson' }`；
  - `execSandbox()` 改用 `localActionHeaders()`，修复容器内 Agent bootstrap 验证与手动 exec；
- `apps/pwa/src/api/jobs.ts`：
  - `startJob()` 统一改用 `localActionHeaders()`，不再手写请求头；从非 loopback PWA 来源触发
    `agent-image-build` 等任务时也会携带 `x-she-pairing-token`；
- Claude Code 相关路径排查：
  - `claude-code-acp` 与 `codex-acp` 共用 Sandboxes 创建页的镜像构建、镜像校验、sandbox 创建
    和 bootstrap exec 链路，本次修复覆盖其所有缺失请求头；
  - 检查 `resolveSandboxAgentVersion`、`checkSandboxAgentImage`、`recordSandboxAgentInstall`、
    Team 快捷创建 `createTeamAgent` 等 Claude Code 可触发路径，均使用 `localActionHeaders()`
    或 `mutateResult()`，未发现其它独立遗漏。

### 回归保护

- 新增 `apps/pwa/tests/local-action-headers.spec.ts`：
  - 验证 `createSandbox`、`execSandbox`、`pullSandboxImage` 携带
    `x-she-local-action: 1` 与 pairing token；
  - 验证 `startJob('agent-image-build')` 携带本地动作头与 pairing token；
- `apps/pwa/tests/architecture.spec.ts` 新增静态检查：PWA 源码内所有字面量
  `POST/PUT/PATCH/DELETE` `fetch` 调用必须使用 `localActionHeaders()`。

### 兼容性

- 不修改 `she-agent-runtime.v1`、sandbox broker v1、companion API 或 model-proxy 契约；
- 不修改 Agent ID 格式、recipe 版本、worker 镜像或 sidecar 行为；
- 不修改 OpenCode / dsh / Kimi / MCode / Qwen / Claude Code / Codex 的 runtime 与模型配置逻辑。

## 预期结果

升级 Companion + Core 并重启后：

- Sandboxes 创建页选择 `codex-acp` 或 `claude-code-acp`，完成镜像构建后可正常调用
  `POST /broker/v1/sandboxes` 创建容器，不再出现 `missing local action header`；
- 镜像拉取、容器内 bootstrap 验证、手动 exec 与镜像构建 job 在 loopback 和受支持的非 loopback
  PWA 来源下均携带正确本地动作头；
- 原有依赖 `mutateResult()` 的 PWA 状态变更行为保持不变。

## 验证

```text
pnpm build                               ✓
pnpm typecheck                           ✓
pnpm test                                ✓ 206 files / 1026 tests
pnpm notices:check                       ✓
pnpm security:check                      ✓
build-dev-release.sh                     ✓ core smoke + companion bundle + PWA build + hygiene
```

新增回归测试：

```text
apps/pwa/tests/local-action-headers.spec.ts   ✓ create/exec/pull + startJob headers
apps/pwa/tests/architecture.spec.ts           ✓ mutation fetch local-action guard
```

## 产物校验值

```text
sha256 core:      8c8e229daba9ebf6bb179db19f7dedd926ea911e63a0dbef0b4f089f16c3a898
bytes core:       391334

sha256 companion: a1f575ad8e07cc85657ff018c8ef85af6e12dd3b9c6fc4c327bebd8f2c8eac56
bytes companion:  1907451

sha256 launcher:  ce8f843be06cc54919ef03b1794254a29243203a83e8d89c50307da8e3b286ef
bytes launcher:   36006

buildId:          20261218175008
source commit:    6779ae5d763ba5ce98b182c824c15c47c7e929ee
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

## 兼容性

- 兼容 Companion `0.8.35-dev.1` / Core `0.4.32-dev.1` 的 state、config 与 sandbox registry；
- 本次仅修复 PWA 请求头，不要求重建已有 sandbox 或 worker 镜像；
- Claude Code / Codex 现有单 Provider Route 限制与上游协议要求保持不变。

## 已知限制

- 本次验证为源码回归测试、全量 Vitest、typecheck 与 release bundle 构建；未重新执行真实
  Docker E2E（本次未修改镜像、sidecar、broker 或 runtime 代码）；
- 非 loopback PWA 来源仍需在浏览器完成 installation pairing token 配对，才能执行本地状态变更。

## 发布状态

- GitHub fixed Release `dev` assets 已上传并覆盖最新 manifests、core/companion bundle、
  launcher、`runtime-image-manifest.json`、`DEV-RELEASE-0.8.36-dev.1.md` 与
  `DEV-RELEASE.md`；Release 标题与正文已更新为 `SHE dev 0.8.36-dev.1`；
- Pages dev 通道部署成功（workflow run `50271411048`，manifest publish commit `a4d4c18`）；
- CI workflow run `50271411032`：success（Node 22 / Node 24）；
- Platform Smoke workflow run `50271411098`：success；
- 已在线复核 Pages dev 的 manifests、core/companion bundle 与 launcher，以及 GitHub Release
  assets 的 size / SHA-256 digest，均与本地构建产物一致：
  - `https://pancong0711.github.io/she/dev/companion-release-manifest.json`
  - `https://pancong0711.github.io/she/dev/core-release-manifest.json`
  - `https://pancong0711.github.io/she/dev/she-companion-0.8.36-dev.1.tar.gz`
  - `https://pancong0711.github.io/she/dev/she-core-0.4.33-dev.1.tar.gz`
  - `https://pancong0711.github.io/she/dev/she-launcher.mjs`
  - `https://github.com/pancong0711/she/releases/download/dev/companion-release-manifest.json`
  - `https://github.com/pancong0711/she/releases/download/dev/core-release-manifest.json`
- 线上 SHA-256：
  - companion bundle `a1f575ad8e07cc85657ff018c8ef85af6e12dd3b9c6fc4c327bebd8f2c8eac56`（1907451 bytes）
  - core bundle `8c8e229daba9ebf6bb179db19f7dedd926ea911e63a0dbef0b4f089f16c3a898`（391334 bytes）
  - launcher `ce8f843be06cc54919ef03b1794254a29243203a83e8d89c50307da8e3b286ef`（36006 bytes）
- 远端 `main`、`feat/connector-access-simplification` 与 `dev` tag 指向最终发布验证 commit。
