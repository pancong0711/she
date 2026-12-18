# SHE dev release 0.8.35-dev.1 / core 0.4.32-dev.1

> Channel: `dev`
> Companion: `0.8.35-dev.1`
> Core: `0.4.32-dev.1`
> 主题：OpenAI Codex ACP 接入、Claude Code / Codex 多模型列表与 SHE 模型切换
> 状态：已构建并通过发布卫生扫描；GitHub Release / Pages 发布记录见文末

## 发布内容

本版在 0.8.34-dev.1 基础上新增 Codex ACP runtime，并强化 Claude Code 与 Codex 的模型发现、
模型使用与 SHE 侧模型切换能力；其它 harness（OpenCode / dsh / Kimi / MCode / Qwen）既有
模型行为未改动。

### 新 Harness：OpenAI Codex ACP（`codex-acp`）

- 新增 `@she/agent-codex` 适配包：
  - `CODEX_ACP_PROFILE`（`adapterId=codex`、binary `codex-acp`、`session/resume`、
    `closeOnDispose/closeCatalogSession=true`）；
  - `CodexAcpBackend`、`CodexRuntimeSidecar`、独立 `codex-acp-sidecar.mjs` entrypoint；
  - 复用共享 `AcpSessionBackend` / `AcpRuntimeSidecar` / `SessionTeamMcpHost`；
- 锁定 `@agentclientprotocol/codex-acp@2.16.1`，将 Codex App Server 桥接为 stdio ACP
  （底层依赖 `@openai/codex`）；不依赖 Codex ChatGPT token plan，可使用宿主 model-proxy 配置的
  外部 `baseUrl + apiKey`；
- 新增 `she-codex-acp-worker:0.1.0` runtime-worker 镜像、`she-codex-sidecar-start` launcher、
  sidecar 端口 `4107`、builder/asset 脚本与 `runtime-worker-registry.mjs` 接入；
- control-plane 新增 `CodexSandboxDriver` 并注册到 driver registry / host-mediated Team MCP kinds；
- PWA Team 快捷创建与 runtime recipe 目录加入 `codex-acp`；
- E2E mock provider 增加 OpenAI Responses API SSE、`mcp__she_team` namespace function call
  与 Codex 模型切换断言。

### Claude Code / Codex 模型列表与切换

**Claude Code**

- `model-proxy` writer 在 `~/.claude/settings.json` 顶层写入：
  - `model = 首个 allowedModel`；
  - `availableModels = [...allowedModels]`；
- `env` 写入 `ANTHROPIC_BASE_URL`（末尾 `/v1` 归一化，避免 `/v1/v1/messages`）与非 secret
  `ANTHROPIC_AUTH_TOKEN` 占位，并清理旧 `ANTHROPIC_API_KEY` / `ANTHROPIC_MODEL` /
  `ANTHROPIC_DEFAULT_*_MODEL`；真实 provider key 留在宿主；
- Claude ACP profile 过滤 synthetic `default`，SHE `/v1/models` 返回真实 Route 模型；
- SHE Agents 模型选择器可选择 Route 模型，sidecar 通过 `session/set_config_option(model)` 切换；
  真实请求体 `model` 精确为所选模型 ID；
- 保留单 Provider Route 限制：多路由保持 fail-closed `preserved`；上游需兼容 Anthropic Messages。

**Codex**

- `model-proxy` writer 在 `~/.codex/config.toml` 写入：
  - `model_provider = "she-proxy"`、`model = 首个 allowedModel`；
  - `model_catalog_json = "/home/agent/.codex/she-model-catalog.json"`；
  - `review_model = 首个 allowedModel`（默认 `agent` 模式自动审批 guardian 改用外接模型）；
  - `[model_providers.she-proxy]`：`base_url`、`env_key="SHE_MODEL_PROXY_API_KEY"`、
    `wire_api="responses"`；
- 生成 `~/.codex/she-model-catalog.json`：
  - 每个 allowedModel 一个 `visibility="list"` 条目，支持 displayName 与 reasoning efforts；
  - `base_instructions` 复用 `@openai/codex@0.178.0` 官方 bundled 模板，保持 Codex 官方提示与
    工具行为；
  - 不含任何 secret；
- Codex ACP `/v1/models` 返回全部 Route 模型，SHE 切换后通过
  `session/set_config_option(model)` 生效，Responses 请求精确发送所选模型；
- 保留单 Provider Route 限制：多路由 `preserved`；上游需兼容 OpenAI Responses API。

### PWA / 文档 / 第三方声明

- PWA 模型选择器与 Sandboxes 自动配置文案更新，明确受管 Agent 与 sidecar 模型目录；
- 更新 `docs/AGENT-RUNTIME-RECIPES.md`、`docs/SANDBOX-AGENT-CONFIG.md`、
  `docs/AGENT-IMAGE-BUILD.md`、`docs/20261217-实施-ClaudeCode-ACP与GLM接入.md`；
- 新增：
  - `docs/20261218-实施-Codex-ACP-Sidecar与Bridge.md`
  - `docs/20261218-设计-ClaudeCode-Codex模型列表与切换.md`
- `THIRD_PARTY_NOTICES.md` 新增 `@agentclientprotocol/codex-acp@2.16.1` 与
  `@openai/codex@0.178.0`；
- 不修改既有 Agent ID 格式、`she-agent-runtime.v1` 协议与其它 harness 行为。

## 预期结果

升级 Companion + Core 并重启后：

- Sandboxes 创建页可选择 `codex-acp` recipe 与 `she-codex-acp-worker:0.1.0`；
- Claude Code 与 Codex 的 Agent 诊断 `/v1/models` 返回 Provider Route 中全部 allowedModels；
- 在 Model Access 为单个 Provider Route 勾选多个模型后，SHE Agents 模型选择器可直接列出并设置
  Agent 默认模型；后续 prompt 使用所选模型，model-proxy allowlist 仍作为硬边界；
- Claude Code 使用 Anthropic Messages 兼容上游（如 GLM/Z.AI `/api/anthropic`），Codex 使用
  OpenAI Responses 兼容上游；真实 provider key 不进入 sandbox；
- 其它 harness（OpenCode / dsh / Kimi / MCode / Qwen）行为保持兼容。

## 验证

```text
pnpm build                               ✓
pnpm typecheck                           ✓
pnpm test                                ✓ 205 files / 1023 tests
pnpm notices:check                       ✓
pnpm security:check                      ✓
Docker E2E 9-runtime matrix              ✓
  opencode / qwen-code-0 / dsh / dsh-acp-minimal / kimi /
  mcode / mcode-no-subagent / claude-code / codex
Claude/Codex model list + switch E2E     ✓
real writer + real adapter probe         ✓
build-dev-release.sh                     ✓ core smoke + companion bundle + PWA build + hygiene
```

Claude/Codex Docker E2E 额外断言：

- `/v1/models` 返回 `acp/mock-model` 与 `acp/mock-model-2`（Claude 不包含 synthetic `default`）；
- prompt 指定 `model=acp/mock-model-2` 后，mock 上游实际收到 `model=mock-model-2`；
- 重启 sidecar 后 resume 与 Team MCP 仍正常；
- 并发 ratio = `1.00`。

真实 writer + 真实 adapter + 实际 sidecar 本地探针额外验证：

- Claude：`availableModels` 真实模型列表，create/switch 后 Anthropic `/v1/messages` 请求精确使用
  `claude-model-b` / `claude-model-a`；
- Codex：`model_catalog_json` 真实模型列表，`model_catalog_json` 加载成功，切换后 Responses
  请求精确使用 `codex-model-b` / `codex-model-a`，developer base instructions 保持
  `You are Codex...`。

## 产物校验值

```text
sha256 core:      44dc0ef1e113b109cdb6d57f7ad18ca3ec949611db9ca58e43f933b202dd58df
bytes core:       391339

sha256 companion: 22e6a64d4d54efcc9c7109310e20ff16ec8e6f2fd6d815472f792eca080c6249
bytes companion:  1908466

sha256 launcher:  ce8f843be06cc54919ef03b1794254a29243203a83e8d89c50307da8e3b286ef
bytes launcher:   36006

buildId:          20261218142350
source commit:    56f6082b38240a0315c6fd506c326509daccfde1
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

- 不修改 `she-agent-runtime.v1` HTTP/UDS 契约、错误码枚举与 Session 事件格式；
- 不修改既有 Agent ID 格式 `sandbox:<sandboxName>:<runtimeKind>`；
- 不改变 OpenCode / dsh / Kimi / MCode / Qwen 既有模型发现与切换行为；
- Claude Code / Codex 的模型目录和 SHE 切换仅作用于 model-proxy managed-config 场景；直连
  sandbox-native 账号时仍由 harness 自身配置决定；
- Claude Code / Codex 单 Provider Route 限制保留，多路由 fail-closed `preserved`。

## 已知限制

- Claude Code 上游必须兼容 Anthropic Messages API；认证头当前为 Bearer，官方 Anthropic
  `x-api-key` 仍待路由级认证头扩展；
- Codex 上游必须兼容 OpenAI Responses API；
- Codex 后台线程标题生成仍可能请求内置 `gpt-5.6-luna`；model-proxy allowlist 会拒绝该辅助
  模型，但不影响主 prompt 完成（已用 404 探针验证）；
- 真实 GLM / OpenAI 等第三方 provider 账号下的完整 model-proxy 全链路仍未在本环境使用真实
  API key 联调，本版使用 mock Anthropic/Responses 服务验证协议与模型切换；
- runtime worker 镜像未推送公共 registry，本版 Docker E2E 使用本地构建镜像。

## 发布状态

- GitHub fixed Release `dev` assets 已上传并覆盖最新 manifests、core/companion bundle、
  launcher、`runtime-image-manifest.json`、`DEV-RELEASE-0.8.35-dev.1.md` 与
  `DEV-RELEASE.md`；Release 标题与正文已更新为 `SHE dev 0.8.35-dev.1`；
- Pages dev 通道部署成功（workflow run `50240133533`，publish commit `1f0be5d`）；
- CI workflow run `50240133576`：success（Node 22 / Node 24）；
- Platform Smoke workflow run `50240133502`：success；
- 已在线复核 Pages dev 的 manifests、core/companion bundle 与 launcher，以及 GitHub Release
  assets 的 size/SHA-256 digest，均与本地构建产物一致：
  - `https://pancong0711.github.io/she/dev/companion-release-manifest.json`
  - `https://pancong0711.github.io/she/dev/core-release-manifest.json`
  - `https://github.com/pancong0711/she/releases/download/dev/core-release-manifest.json`
  - `https://github.com/pancong0711/she/releases/download/dev/companion-release-manifest.json`
  - `https://pancong0711.github.io/she/dev/she-companion-0.8.35-dev.1.tar.gz`
  - `https://pancong0711.github.io/she/dev/she-core-0.4.32-dev.1.tar.gz`
  - `https://pancong0711.github.io/she/dev/she-launcher.mjs`
- 线上 SHA-256：
  - companion bundle `22e6a64d4d54efcc9c7109310e20ff16ec8e6f2fd6d815472f792eca080c6249`（1908466 bytes）
  - core bundle `44dc0ef1e113b109cdb6d57f7ad18ca3ec949611db9ca58e43f933b202dd58df`（391339 bytes）
  - launcher `ce8f843be06cc54919ef03b1794254a29243203a83e8d89c50307da8e3b286ef`（36006 bytes）
- 远端 `main`、`feat/connector-access-simplification` 与 `dev` tag 指向最终发布验证 commit。
