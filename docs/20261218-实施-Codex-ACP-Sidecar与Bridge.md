# 实施记录：OpenAI Codex ACP Sidecar / Bridge 接入

> 日期：2026-12-18 ｜ 状态：已实施并通过本地真实 harness、真实 Docker worker 镜像与 runtime sidecar E2E
> 范围：仅新增 Codex sidecar/bridge；不改 Kimi/MCode/Claude/Qwen/dsh 既有 recipe 行为，不改 `kimi-acp-standard` 等其它路线
> 关联：
> - `docs/AGENT-RUNTIME-RECIPES.md`
> - `docs/AGENT-IMAGE-BUILD.md`
> - `docs/SANDBOX-AGENT-CONFIG.md`
> - `docs/TASKS.md`

## 1. 结论与边界

Codex 使用 `@agentclientprotocol/codex-acp@2.16.1` 将 OpenAI Codex App Server
桥接为 stdio ACP，再由 SHE 共享 ACP runtime sidecar 暴露
`she-agent-runtime.v1`。底层由该包依赖 `@openai/codex`（平台二进制、Codex
App Server 与本机工具执行）；SHE 不反向工程 Codex 内部引擎，也不注入自造
`agentPreset` / minimal profile。

- 新增 runtime kind：`codex`
- sidecar container port / health：`4107` / `/v1/health`
- worker image：`she-codex-acp-worker:0.1.0`
- launcher：`she-codex-sidecar-start`
- sidecar asset：`apps/companion/runtime-assets/codex-acp-sidecar.mjs`
- 默认跨 session 并发：`SHE_CODEX_MAX_CONCURRENT_PROMPTS=2`
- Team MCP：通过 `session/new` / `session/resume` 的 HTTP `mcpServers` 注入
  `she_team`，按 session token 路由到 SHE 宿主；Codex 0.178 在模型 Responses
  工具面中以 `mcp__she_team` namespace 暴露 `team_context` 等工具。

## 2. 实现内容

### 2.1 Adapter 包

新增 `@she/agent-codex`：

- `CODEX_ACP_PROFILE`：`adapterId='codex'`、默认二进制 `codex-acp`、
  `session/resume`、`closeOnDispose=true`、`closeCatalogSession=true`；
  敏感环境变量脱敏覆盖 `SHE_MODEL_PROXY_API_KEY`、`OPENAI_API_KEY`、
  `CODEX_API_KEY`。
- `CodexAcpBackend`：复用共享 `AcpSessionBackend`，不复制 ACP 状态机。
- `CodexRuntimeSidecar`：复用共享 `AcpRuntimeSidecar` 与 `SessionTeamMcpHost`，
  `teamMcpLabel='Codex'`。
- `bin.ts`：读取 `SHE_CODEX_*` 环境变量、默认 `NO_BROWSER=1`，监听 sidecar
  HTTP/UDS 端口 4107。

### 2.2 Control-plane 接线

- 新增 `CodexSandboxDriver`（kind `codex`、port 4107、subject `Codex`）：
  - model-proxy / egress-proxy 归类 `managed` / `host-model-proxy` / `host-only`；
  - egress 归类 `custom` / `sandbox-native-account` / `long-lived-secret-in-sandbox`；
  - 诊断检查 credential、model-proxy `~/.codex/config.toml`、runtime、models、
    Team MCP、并发与官方 configOptions。
- 注册到 `driver-registry.ts` 与 `HOST_MEDIATED_TEAM_TOOL_KINDS`。
- Agent capability profile 自动将 Codex sidecar 识别为 host-mediated Team MCP
  可协调 runtime。

### 2.3 Model-proxy writer

新增 broker `configureCodex`，写入 `~/.codex/config.toml`：

```toml
model_provider = "she-proxy"
model = "<first-allowed-model>"

[model_providers.she-proxy]
name = "SHE Model Proxy"
base_url = "<she model-proxy route endpoint>"
env_key = "SHE_MODEL_PROXY_API_KEY"
wire_api = "responses"
```

- 只引用 `SHE_MODEL_PROXY_API_KEY` 占位环境变量；真实 provider key 与 capability
  token 不写入配置。
- 保留用户其它配置、评论、非 SHE provider 表；若用户已选非 SHE 的
  `model_provider`，保留其 `model_provider` / `model` 并在 detail 中说明。
- 幂等合并：重复运行只替换 `[model_providers.she-proxy]` 与受管顶层字段，不产生重复表。
- Codex 只有单一顶层 `model_provider`，因此多 route 时返回 `preserved`（不静默截断），
  需要多路由时应分 sandbox。
- 上游必须兼容 OpenAI Responses API（`wire_api="responses"`）。

### 2.4 Recipe 与镜像

- `apps/companion/sandbox-agent-recipes.mjs` 新增 `codex-acp`
  （`@agentclientprotocol/codex-acp@2.16.1`，runtime-worker）。
- `apps/companion/runtime-worker-registry.mjs` 新增 Codex runtime entry、
  `CODEX_ACP_START_SCRIPT`、port 4107、mock kind `codex`、E2E tool schema 期望。
- 新增脚本：
  - `scripts/build-codex-runtime-asset.sh`
  - `scripts/build-codex-worker-image.sh`
- `package.json` 增加 `codex:worker-image` 与 `runtime:assets` 步骤；
  `tsconfig.json`、`pnpm-lock.yaml` 注册 `@she/agent-codex`。
- PWA `TEAM_AGENT_RECIPE_IDS` 暴露 `codex-acp` 快捷创建入口。

### 2.5 E2E 与测试

- 新增 `packages/adapters/agent-codex/tests/acp-backend.spec.ts`、
  `apps/control-plane/tests/codex-driver.spec.ts`。
- 扩展 broker writer、companion recipe/image-build/worker-build、control-plane
  capability profile 与 PWA team-agent 测试。
- `scripts/e2e-runtime-sidecars.mjs`:
  - 增加 Codex mock provider 配置（`config.toml`、`wire_api=responses`）；
  - mock provider 增加 OpenAI Responses API SSE 分支，支持 Responses 文本、
    `mcp__she_team` namespace function call 与 concurrency/slow 探针；
  - Codex E2E 以 `INITIAL_AGENT_MODE=agent-full-access` 运行，避免 Auto review
    guardian 模型审查干扰 mock Team MCP 探针；生产 sidecar 仍保留 Codex 官方默认模式。
- 更新 `THIRD_PARTY_NOTICES.md`（`@agentclientprotocol/codex-acp`、`@openai/codex`）。

## 3. 验证结果

### 3.1 静态与单测

- `pnpm build`（tsc + 全部 runtime assets）：通过。
- `pnpm typecheck`（server + PWA vue-tsc）：通过。
- `vitest run`：205 files / 1020 tests 全部通过。
- `pnpm notices:check`：通过。
- `pnpm security:check`：通过（1225 files scanned）。

### 3.2 本地真实 Codex ACP + 真实 SHE sidecar E2E

使用真实 `@agentclientprotocol/codex-acp@2.16.1`、`@openai/codex@0.178.0`、
mock OpenAI Responses 上游与打包后的 `codex-acp-sidecar.mjs`，验证：

| 场景 | 结果 |
|---|---|
| health / capabilities / models | 通过；`adapterId=codex`，模型目录包含配置模型与官方模型，port 4107 |
| session 创建 + 模型选择 | 通过；`session/new` + `session/set_config_option(model)` |
| prompt / text-delta / usage / turn-end | 通过 |
| Team MCP `team_context` | 通过；Codex 以 `mcp__she_team` namespace 调用，sidecar 正确发出 `tool-request` 并按 session token 回填 |
| cancel | 通过；慢 prompt 取消后 `turn-end.reason=cancelled` |
| sidecar 重启 + `session/resume` | 通过；Codex thread 与 SHE session state 均恢复 |
| 两 session 并发 | 通过；`elapsedMs≈1.56s`（单请求延迟 1.5s），两 session 实际重叠 |

### 3.3 真实 Docker worker E2E

构建 `she-codex-acp-worker:0.1.0` 后执行：

```sh
SHE_E2E_RUNTIME=codex SHE_E2E_PROMPT=1 SHE_E2E_RESTART=1 SHE_E2E_CONCURRENCY=1 \
  node scripts/e2e-runtime-sidecars.mjs
```

结果：`status=ok`，`adapterId=codex`、`version=2.16.1`；prompt、Team MCP、
cancel、restart-resume、重启后 Team MCP、跨 session 并发均通过；
baseline/concurrent ratio = `1.0`。

同时回归执行 Kimi / MCode no-subagent / Claude Code Docker E2E，全部通过，
确认共享 E2E mock provider 修改未破坏既有 harness。

> 说明：本机 Docker Hub 访问超时，worker 镜像使用本机已有镜像源
> `docker.1panel.live/library/node:24-bookworm` 作为 base image 完成构建；
> recipe 默认 `node:24-bookworm` 保持不变。

## 4. 未做/后续

- 未改动 `kimi-acp-standard`、Kimi/MCode/Claude/Qwen/dsh 既有 recipe 行为。
- 未发布 companion/core 版本，未更新 release artifacts。
- Codex 真实 ChatGPT/API-key 账号与真实 Responses provider 公网链路尚未在本环境验收。
- Codex 多 provider 并行路由受顶层 `model_provider` 限制，后续如官方提供按模型 provider
  或 model catalog 接口再扩展；当前多路由保持 `preserved` fail-closed。
- Codex 默认 `agent` 模式的 guardian 自动审查会额外调用配置的模型；这是官方 harness
  行为，SHE 仅在 E2E mock 中固定 `INITIAL_AGENT_MODE` 以稳定验证 Team MCP。生产体验与
  审批面板联动可在后续单独评估。

## 5. 2026-12-18 后续增强：模型列表与 SHE 切换

按 `docs/20261218-设计-ClaudeCode-Codex模型列表与切换.md` 完成：

- Codex model-proxy writer 新增 `~/.codex/she-model-catalog.json`（固定容器路径
  `/home/agent/.codex/she-model-catalog.json`），按 Route `allowedModels` 生成
  `visibility="list"` 模型目录，支持 `display_name` 与 reasoning efforts，并复用
  `@openai/codex@0.178.0` 官方 base instructions 模板；
- `~/.codex/config.toml` 新增 `model_catalog_json` 与 `review_model`（使默认 `agent` 模式
  自动审批 guardian 使用配置的外接模型）；
- Codex ACP sidecar `/v1/models` 返回全部 Route 模型，`session/set_config_option(model)`
  切换后 Responses 请求精确使用所选模型 ID；
- 与 Claude Code 一样，不依赖 Codex ChatGPT token plan，继续使用宿主 model-proxy 的外部
  `baseUrl + apiKey`；
- 真实 Docker E2E 增加 model list + switch 断言，Claude/Codex 均通过。
