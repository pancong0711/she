# SHE dev release 0.8.37-dev.1 / core 0.4.34-dev.1

> Channel: `dev`
> Companion: `0.8.37-dev.1`
> Core: `0.4.34-dev.1`
> 主题：Model Access 路由协议/认证建模，以及 Claude Code / Codex 接入边界加固
> 状态：已发布到 GitHub Release `dev`；Pages dev 通道已更新并完成在线 SHA-256 复核。

## 发布内容

本版把 Claude Code、Codex 与 OpenAI-compatible harness 对上游协议和宿主认证头的不同要求，
从“运行期失败后排查”前移到 Provider Route 元数据、PWA 配置、Broker 校验与 Agent writer。
所有新增字段均为 optional，历史无协议/无认证方式的 Route、credential 与 capability 继续按旧行为运行。

### 1. Provider Route 协议与认证建模

- `apps/pwa/src/model-proxy-presets.ts`、`apps/pwa/src/model-proxy-protocols.ts`、`apps/pwa/src/pages/ModelAccessPage.vue`：
  - Provider Route 支持 optional `apiProtocols`（`openai-chat` / `openai-responses` / `anthropic-messages`，可多选）和
    `authMode`（`bearer` / `x-api-key`）；
  - 校验拒绝空数组、未知协议、重复协议和未知认证模式；
  - 新增 API Key 时可直接选择 Base URL 预设、协议、认证模式与自定义 Base URL，同时仍允许先创建 Key、稍后再配置 Route；
  - 已有 API Key 的“模型与 Provider 设置”增加接口协议多选与认证头模式选择；选择预设会自动带出 Base URL、协议与认证方式；
  - 新增 Anthropic 官方预设 `https://api.anthropic.com`（`anthropic-messages` + `x-api-key`）；保留 GLM / Z.AI Anthropic Messages
    预设（`anthropic-messages` + `bearer`）；OpenAI 预设同时标记 `openai-chat` + `openai-responses`；
  - `provider` 到预设映射补齐 Anthropic / Z.AI Anthropic 显式别名；自由文本 `zhipu` 仍映射 OpenAI-compatible 预设，
    不会被误标为 Anthropic。
- `packages/protocol`、`packages/credential-store`、`apps/companion/credentials.mjs`、`apps/broker` 与 control-plane capability view：
  - `apiProtocols` / `authMode` 在 credential 文件、broker assignment/rebind、capability 持久化与 view 中全链路透传；
  - 旧文件缺字段时保持兼容。

### 2. 宿主 model-proxy 认证注入

- `packages/model-proxy/src/index.ts` 按 capability 的 `authMode` 注入真实 provider 凭据：
  - `bearer`（默认）：`Authorization: Bearer <secret>`；
  - `x-api-key`：移除 sandbox 传来的同名 `x-api-key` 占位头，再注入 `x-api-key: <secret>`；
- 真实 secret 仍只保存在宿主 credential store，不进入 sandbox 配置、capability 持久化文件或请求日志。

### 3. Agent Recipe / Broker 兼容性约束

- 新增集中规则模块 `apps/broker/src/model-proxy-protocol.ts`：
  - `claude-code-acp` 需要 `anthropic-messages`，最多 1 条 Provider Route；
  - `codex-acp` 需要 `openai-responses`，最多 1 条 Provider Route；
  - dsh / opencode / qwen-code-0 / kimi / mcode / pi 使用 `openai-chat`；
  - 历史未声明 `apiProtocols` 的 Route 不阻断，避免升级后破坏已有 sandbox。
- `apps/companion/sandbox-agent-recipes.mjs` 的 `modelProxySupport` 暴露 `protocols` 与 `maxRoutes`；
- PWA 创建/转换 sandbox 前校验协议和 Route 数，Team 快捷创建过滤不兼容 Route；
- Broker `assertModelProxySpec` 对显式协议 fail-closed；Claude Code / Codex writer 遇到显式协议不匹配返回 `failed`，
  不写错误配置。

### 4. 协议感知的模型刷新

- `apps/companion/credentials.mjs`：
  - OpenAI Chat / Responses 路由刷新 `<baseUrl>/models`；
  - Anthropic Messages 路由刷新 `<baseUrl>/v1/models`，若 Base URL 已以 `/v1` 结尾则不重复拼接，并附带
    `anthropic-version: 2023-06-01`；
  - 按 `authMode` 注入认证头；模型解析兼容 `id` / `name` / `display_name`；
  - 上游不支持模型列表时返回可读错误并提示手动填写模型 ID，不破坏已有模型目录。

### 5. Docker E2E 断言修正

- `scripts/e2e-model-proxy.mjs` 仍有旧的无 `/__she/routes/default` 前缀断言，与多 Route sidecar endpoint 不一致；
  本版同步修正并重新跑通 `pnpm e2e:model-proxy`。

## 预期结果

升级 Companion + Core 并重启后：

- Model Access 可为每条 Provider Route 明确选择协议与认证方式，预设选择会自动带出相关字段；
- Claude Code 选择 `openai-chat` Route 时在创建/转换前给出可读错误；`anthropic-messages` + `x-api-key` 路由可由宿主代理正确注入；
- Codex 选择 `openai-chat` Route 时在 PWA 与 Broker 双侧被拒绝；`openai-responses` Route 正常配置与运行；
- Anthropic 路由的模型列表刷新请求 `/v1/models` 且携带正确认证头，`display_name` 可进入模型目录；
- 历史 Route、capability 与 sandbox 无需重建即可继续运行。

## 验证

```text
pnpm build                               ✓
pnpm typecheck                           ✓
pnpm test                                ✓ 206 files / 1038 tests
pnpm --filter @she/pwa build             ✓
pnpm notices:check                       ✓
pnpm security:check                      ✓
pnpm e2e:model-proxy                     ✓ capability rotate/recover/assign, detach/reattach, JSONC merge, convert, recreate
build-dev-release.sh                     ✓ core smoke + companion bundle + PWA build + hygiene
```

新增/强化测试：

```text
packages/credential-store/tests/credential-store.spec.ts   ✓ protocol/auth 持久化与非法值拒绝
packages/model-proxy/tests/proxy.spec.ts                    ✓ x-api-key 注入与 capability 持久化
apps/companion/tests/credentials.spec.ts                    ✓ Anthropic /v1/models、认证头、display_name
apps/broker/tests/sandbox-model-proxy.spec.ts               ✓ 显式协议 fail-closed 与历史兼容
apps/broker/tests/model-proxy-provisioner.spec.ts            ✓ apiProtocols/authMode 透传
apps/broker/tests/agent-model-proxy-config.spec.ts          ✓ Claude/Codex 显式协议不匹配不写配置
apps/pwa/tests/sandbox-model-proxy.spec.ts                  ✓ Route 元数据透传与 recipe 兼容性校验
apps/pwa/tests/model-route-assignment.spec.ts               ✓ assignment 同步协议与认证模式
apps/companion/tests/sandbox-agent-recipes.spec.ts          ✓ recipe protocol/maxRoutes 约束
```

## 产物校验值

```text
sha256 core:      587af9aedc81c4a7657eb9e8ac096ed8d8511c977f3fb7ba4134e03f6cf363d3
bytes core:       393382

sha256 companion: 0dec93c0acc0baed82674d1adf0fc42c9c5985328e6a9e9778b3fe258ccfb7f4
bytes companion:  1910782

sha256 launcher:  ce8f843be06cc54919ef03b1794254a29243203a83e8d89c50307da8e3b286ef
bytes launcher:   36006

buildId:          20261218210149
source commit:    16f478f258eb7d674235fc74022986d1d0f75e9f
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

- 兼容 Companion `0.8.36-dev.1` / Core `0.4.33-dev.1` 的 state、config、credential 与 sandbox registry；
- 所有新增 Route / capability 字段均为 optional；历史无协议 Route 继续走旧刷新与运行行为；
- 不修改 sandbox broker v1、model-proxy sidecar token、Agent ID 或 runtime worker 镜像；
- Anthropic `x-api-key` 仅由宿主 model-proxy 注入；sandbox 内仍只有非 secret 占位。

## 已知限制

- 真实 Anthropic / OpenAI / GLM 生产账号及 Codex / Claude Code 真实模型切换仍需在升级后用实际账号验收；
- 同一条 API Key 同时用于 OpenAI 与 Anthropic 两个端点仍需要保存两条 Provider Route（本轮仅通过 `apiProtocols` /`authMode`
  消除误用，不改变 credential 主键模型）；
- model-proxy 保持透明转发，不实现 OpenAI Chat ↔ Responses ↔ Anthropic Messages 协议转换；
- 本机 `pnpm e2e:runtime-sidecars` 全矩阵未全绿：缺 `she-qoder-worker:0.1.0` 镜像，且 qwen/kimi/mcode/codex 未配置登录态返回 401；
  该结果与本次改动无关，需在具备镜像和 provider auth 的环境复验；
- 非 loopback PWA 来源仍需浏览器完成 installation pairing token 配对。

## 发布状态

- GitHub fixed Release `dev` assets 已上传并覆盖最新 manifests、core/companion bundle、launcher、
  installers、`runtime-image-manifest.json`、`DEV-RELEASE-0.8.37-dev.1.md` 与 `DEV-RELEASE.md`；
  Release 标题与正文已更新为 `SHE dev 0.8.37-dev.1`，保持 prerelease；
- Pages dev 通道部署成功（workflow run `50301099393`，source commit `59d1785`）；
- CI workflow run `50301099420`：success（Node 22 / Node 24）；
- Platform Smoke workflow run `50301099356`：success（Windows / macOS）；
- 已在线复核 Pages dev manifests 与本地产物 SHA-256 一致，并核对 GitHub Release asset digests
  与本地 bundle / launcher / manifest / runtime manifest 完全一致；Pages dev bundle HTTP 200
  content-length 与本地一致（companion 1910782、core 393382、launcher 36006），Pages workflow
  的 staging 步骤已完成逐文件 SHA-256 校验：
  - `https://pancong0711.github.io/she/dev/companion-release-manifest.json`
  - `https://pancong0711.github.io/she/dev/core-release-manifest.json`
  - `https://pancong0711.github.io/she/dev/she-companion-0.8.37-dev.1.tar.gz`
  - `https://pancong0711.github.io/she/dev/she-core-0.4.34-dev.1.tar.gz`
  - `https://pancong0711.github.io/she/dev/she-launcher.mjs`
  - `https://github.com/pancong0711/she/releases/download/dev/companion-release-manifest.json`
  - `https://github.com/pancong0711/she/releases/download/dev/core-release-manifest.json`
- 线上 SHA-256：
  - companion bundle `0dec93c0acc0baed82674d1adf0fc42c9c5985328e6a9e9778b3fe258ccfb7f4`（1910782 bytes）
  - core bundle `587af9aedc81c4a7657eb9e8ac096ed8d8511c977f3fb7ba4134e03f6cf363d3`（393382 bytes）
  - launcher `ce8f843be06cc54919ef03b1794254a29243203a83e8d89c50307da8e3b286ef`（36006 bytes）
  - companion manifest `6a3aa943094eeffd7f27a081cad12dbd8938402f6b657b1091b87b097b44af39`
  - core manifest `25650bb75ca357eb96e3706cc6783b7291f0fb2d2150b869d7c9cca130e58c96`
  - runtime image manifest `850490ab67342b688f662f3f59a3e17f0cf2eaeb797d2942d98e1a8452924fb6`
- 远端 `main`、`feat/connector-access-simplification` 与 `dev` tag 指向最终发布验证 commit。
