# 实施记录：Claude Code ACP 适配与 GLM 接入

> 日期：2026-12-17 ｜ 状态：ACP 适配、driver、worker recipe、model-proxy writer 与真实 Docker E2E 已落地；真实 GLM 账号与多路由全链路仍待后续验收

## 1. GLM 对 Claude Code 的支持确认

已核对 Z.AI / 智谱 GLM Coding Plan 官方文档：

- <https://docs.z.ai/devpack/tool/claude>
- <https://docs.bigmodel.cn/cn/coding-plan/tool/claude>

官方文档给出 Claude Code 的独立配置页：

- 安装：`npm install -g @anthropic-ai/claude-code`
- 中国站：`ANTHROPIC_BASE_URL=https://open.bigmodel.cn/api/anthropic`
- 国际站：`ANTHROPIC_BASE_URL=https://api.z.ai/api/anthropic`
- 认证：`ANTHROPIC_AUTH_TOKEN=<GLM Coding Plan API Key>`
- 模型映射：`ANTHROPIC_DEFAULT_HAIKU_MODEL` / `SONNET` / `OPUS` / `FABLE`
- 建议：`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`、`API_TIMEOUT_MS`

结论：Claude Code 是 GLM Coding Plan **官方支持并推荐的客户端之一**，并非只有 ZCode 一条路。
ZCode 仍按原 gate 暂停；Claude Code 可以先满足 GLM 用户需求。

## 2. ACP adapter 选择与供应链

官方 Claude Code 目前不提供与 `kimi acp` / `mcode acp` 同级的原生 ACP stdio 入口。
ACP 协议生态中的适配器为：

- 原包：`@zed-industries/claude-code-acp@0.16.2`（npm 已标记 deprecated，提示改名）
- 现行包：`@agentclientprotocol/claude-agent-acp@0.118.1`
  - 许可证：Apache-2.0
  - 依赖：`@agentclientprotocol/sdk@2.15.0`、`@anthropic-ai/claude-agent-sdk@0.3.347`、`diff`、`zod`
  - binary：`claude-agent-acp`
  - 上游：<https://github.com/agentclientprotocol/claude-agent-acp>
  - 实现方式：使用 Anthropic 官方 Claude Agent SDK / 内置 native Claude CLI 运行 Claude Code 工具与模型请求

注意：它不是 Anthropic 官方 ACP 入口；`@anthropic-ai/claude-agent-sdk` 及其内置 Claude CLI 适用
Anthropic 法律条款。已在 `THIRD_PARTY_NOTICES.md` 记录。

当前 worker 镜像锁版本：

```text
@agentclientprotocol/claude-agent-acp@0.118.1
```

## 3. 可行性探针结果

在真实 Node + `@agentclientprotocol/claude-agent-acp@0.118.1` + mock Anthropic Messages
服务上执行了 ACP 探针：

- `initialize` 返回 protocolVersion 1；支持 `loadSession`、session resume/close/options、
  `mcpCapabilities: http/sse/acp`；
- `session/new` 返回 `configOptions` 与 modes：
  - model options 为 `default/opus/fable/sonnet/haiku`，由 `ANTHROPIC_DEFAULT_*_MODEL` 映射；
  - `session/set_config_option` (`configId=model`) 可用；
- `session/resume` 可用，并重新返回 modes/configOptions；
- `session/close` 可用（返回 `{}`）；
- `session/cancel` 已由真实 Docker E2E cancel 探针验证；
- HTTP `mcpServers` 注入可用：adapter 会对 Team MCP 发起
  `server/discover` → `initialize` → `notifications/initialized` → `tools/list`，并携带
  `Authorization: Bearer <session-token>`；
- Claude Code 默认把 MCP 工具放入 deferred tools：模型工具面里先出现 `ToolSearch`；
  查询 `team_context` 后，下一次模型请求的工具列表出现 `mcp__she_team__team_context`，
  调用后触发 Team MCP `tools/call`；
- `session/new` 的 `_meta.claudeCode.options.disallowedTools: ["Agent"]` 实测会让模型工具列表
  移除 `Agent`（保留其它工具）。这验证了未来 no-subagent recipe 的官方配置面，但本轮尚未暴露
  `claude-code-acp-no-subagent` recipe，需进一步定义是否同时禁用 `Workflow` 等派生能力；
- `@anthropic-ai/claude-agent-sdk` 的平台包包含约 313MB native Claude CLI，worker 镜像体积会
  明显高于纯 Node CLI。

## 4. SHE 侧实现

### 4.1 ACP adapter 包

新增 `@she/agent-claude-code`：

- `CLAUDE_CODE_ACP_PROFILE`：
  - `adapterId: claude-code`、binary `claude-agent-acp`
  - `resumeMethod: session/resume`
  - `closeOnDispose: true`、`closeCatalogSession: true`（探针已验证 `session/close`）
  - 不声明 `officialPresets`，不把 Claude modes 伪装为 SHE preset；
  - 敏感环境变量脱敏覆盖 `SHE_MODEL_PROXY_API_KEY`、`ANTHROPIC_AUTH_TOKEN`、`ANTHROPIC_API_KEY`；
- 复用共享 `AcpSessionBackend`、`AcpRuntimeSidecar`、`SessionTeamMcpHost`，仅保留 profile 差异；
- 共享 `AcpRuntimeBackendOptions` 新增 `acpSessionMeta`，作为 ACP `_meta` 透传到
  `session/new` / `session/resume`；Claude sidecar 可通过
  `SHE_CLAUDE_CODE_DISALLOWED_TOOLS=Agent,...` 传入 `_meta.claudeCode.options.disallowedTools`。

### 4.2 Sidecar 入口

`packages/adapters/agent-claude-code/src/bin.ts` 负责：

- `SHE_CLAUDE_CODE_BINARY_PATH`（默认 `claude-agent-acp`）
- `SHE_CLAUDE_CODE_SIDECAR_PORT`（默认 4106）
- `SHE_CLAUDE_CODE_MAX_CONCURRENT_PROMPTS`（默认 2）
- `SHE_CLAUDE_CODE_TEAM_TOOLS`（默认开启）
- `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`、`DISABLE_AUTOUPDATER=1` 默认值
- model-proxy 环境中若未显式设置 `ANTHROPIC_AUTH_TOKEN`，用非 secret 的
  `SHE_MODEL_PROXY_API_KEY` 占位；真实 capability 与 provider key 不进入 sandbox。

### 4.3 Worker recipe / 镜像 / driver

- recipe：`claude-code-acp`，锁定 `@agentclientprotocol/claude-agent-acp@0.118.1`；
- 镜像：`she-claude-code-acp-worker:0.1.0`；
- launcher：`she-claude-code-sidecar-start`；
- 端口：4106，health `/v1/health`；
- 新增 `scripts/build-claude-code-runtime-asset.sh`、
  `scripts/build-claude-code-worker-image.sh`、`pnpm claude-code:worker-image`；
- `runtime-worker-registry.mjs` 单点接入 image/launcher/ENV/checks/E2E/manifest；
- control-plane 新增 `ClaudeCodeSandboxDriver`，注册到 driver registry 与
  `HOST_MEDIATED_TEAM_TOOL_KINDS`；
- PWA `TEAM_AGENT_RECIPE_IDS` 与推荐顺序加入 `claude-code-acp`。

### 4.4 Model-proxy writer

新增 `apps/broker/src/model-proxy-writers/claude-code.ts`：

- 目标文件：`~/.claude/settings.json`
- 单路由时写入 `env`：
  - `ANTHROPIC_BASE_URL` = SHE route endpoint（含上游 Anthropic 路径，如 `/api/anthropic`）
  - `ANTHROPIC_AUTH_TOKEN` = `she-sidecar-managed`（非 secret；模型代理 sidecar 覆盖 Authorization）
  - `ANTHROPIC_DEFAULT_HAIKU_MODEL` / `SONNET` / `OPUS` / `FABLE` = 首个 managed model
  - `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`
- 删除用户 settings 中遗留的 `ANTHROPIC_API_KEY`，避免真实 key 被带入 model-proxy 请求；
- 保留其它 settings 与 env；
- 多路由：Claude settings 只有一个 `ANTHROPIC_BASE_URL`，当前返回 `preserved` 并明确告警，
  不静默丢弃后续路由；
- `normalizeAgentKind` 支持 `claude` / `claude-code` / `claude-code-acp` / `claude-agent-acp`；
- PWA Model Access 新增 Zhipu / Z.AI 的 Anthropic Messages endpoint preset。

## 5. 验证结果

```text
pnpm typecheck                         ✓
pnpm test                              ✓ 202 files / 1008 tests
pnpm runtime:assets                    ✓ incl. claude-code-sidecar.mjs
scripts/build-claude-code-worker-image.sh ✓ she-claude-code-acp-worker:0.1.0
```

真实 Docker E2E（使用 mock Anthropic Messages 服务）：

```bash
SHE_E2E_RUNTIME=claude-code \
SHE_E2E_PROMPT=1 SHE_E2E_RESTART=1 SHE_E2E_CONCURRENCY=1 \
SHE_E2E_REQUIRE_ALL=1 node scripts/e2e-runtime-sidecars.mjs
```

结果：`status=ok`

- health / session create / prompt / cancel / restart-resume 全部通过；
- Team MCP：通过 Claude Code `ToolSearch` 发现 `mcp__she_team__team_context`，调用后进入
  SHE host tool-request 往返；重启后 Team MCP 再次可用；
- 跨 session 并发 ratio `1.00`；
- native tool schema 抓取包含 `Agent`、`Bash`、`Edit`、`Read`、`Write`、`ToolSearch`、
  `DeferredToolPlaceholder` 等标准工具面，确认未由 SHE 改写；
- E2E 同时修复了自动审批选项：Claude adapter 的 permission options 以 reject 在前，
  测试助手改为优先匹配 allow/approve 选项，而不是盲取第一项；
- 随后重跑包含 Kimi / MCode standard / MCode no-subagent / Qwen / dsh / Claude Code 的完整矩阵，全部通过。

## 6. 已知限制与后续

1. **真实 GLM 账号验收**：本轮 mock E2E 未使用真实 GLM API key；仍需用真实 GLM Coding Plan
   账号验证模型列表、流式工具调用、quota 与 `ANTHROPIC_DEFAULT_*_MODEL` 映射。
2. **Model-proxy 全链路 Docker E2E**：writer 已单测并有 settings 输出校验，但尚未在真实
   model-proxy sidecar + 真实 GLM 上游下跑完整容器链路；当前 E2E 直连容器内 mock Anthropic。
3. **多路由**：Claude Code 目前一个 settings 只能配置一个 `ANTHROPIC_BASE_URL`，多路由保持
   `preserved`；后续可评估 adapter providers 扩展或 per-route sandbox。
4. **no-subagent recipe**：已探针验证 `_meta.claudeCode.options.disallowedTools` 能移除 `Agent`，
   但尚未决定是否同时禁用 `Workflow` 等派生能力，因此本轮不暴露 no-subagent recipe。
5. **供应链与许可证**：adapter 为第三方 Apache-2.0，底层 Claude Agent SDK / native Claude CLI
   使用 Anthropic 条款；版本升级必须重新审核并重新跑 ACP/tool schema 探针。
6. **镜像体积**：native Claude CLI 约 313MB，worker 镜像构建时间和体积明显增加。
7. **模型选项语义**：Claude configOptions 的 `default/opus/fable/sonnet/haiku` 是角色别名，
   最终模型由 `ANTHROPIC_DEFAULT_*_MODEL` 决定；SHE 当前将别名作为可选项暴露，后续可考虑更直观的
   展示或映射。

## 7. 2026-12-18 更新：模型列表与 SHE 切换

`model-proxy` writer 已升级为：

- `~/.claude/settings.json` 顶层写入 `model`（首个 allowedModel）和
  `availableModels`（全部 allowedModels）；
- `ANTHROPIC_BASE_URL` 对末尾 `/v1` 归一化，避免 Claude SDK 追加 `/v1/messages`
  时形成 `/v1/v1/messages`；
- `env` 清理 `ANTHROPIC_MODEL` / `ANTHROPIC_DEFAULT_*_MODEL`，保留用户其它 settings/env；
- Claude ACP profile 过滤 synthetic `default`，使 SHE Agent/Chat 模型选择器只显示真实 Route 模型；
- 保持单 Provider Route 限制；多路由仍 fail-closed `preserved`。

详见 `docs/20261218-设计-ClaudeCode-Codex模型列表与切换.md`。
