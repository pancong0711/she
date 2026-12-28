# Sandbox Agent 配置与诊断

> 日期：2026-11-30
> 适用：OpenCode sandbox worker
> 关联：`docs/AGENT-RUNTIME-RECIPES.md`、`docs/20261130-需求-Sandbox-Agent-Chat-Worker.md`、`docs/ADR-0006-model-credential-boundary.md`

## 1. 原则

- 一个 sandbox 推荐只运行一个主要 agent；
- sandbox 使用自己的 `/home/agent` 配置和凭据；
- SHE 不自动复制宿主 OpenCode 的 auth/config；
- SHE 不在 PWA、日志、task prompt 或 artifact 中展示 secret value；
- 宿主 model 配置不再覆盖 sandbox model；
- 诊断只返回配置是否存在、endpoint 是否可达、模型列表和检查结果。

## 2. Agent 诊断

PWA：

```text
Agents → 选择一个 Agent → 诊断
```

CLI：

```sh
she agent diagnostics sandbox:sbx-research:opencode
she agent health sandbox:sbx-research:opencode
```

诊断内容包括：

- credential reference 是否可读取；
- agent 是否 enabled；
- OpenCode endpoint 是否可达；
- OpenCode `/api/model` 返回的模型列表；
- 宿主 model 是否在列表中存在（仅 host agent）；
- sandbox model 由 sandbox 自身 OpenCode 配置决定。

API：

```text
GET /v1/agents/:id/diagnostics
```

不返回 password、API key、auth token 或文件内容。

## 3. 模型与思考强度（SHE Agent Registry）

PWA：

```text
Agents → 诊断 → 模型与思考强度
```

可以选择：

- provider；
- model；
- thinking effort（单一语义）；
- 如果模型声明了 variants，保存为 `modelVariant`；
- 否则保存为 `modelEffort`，OpenCode adapter 将其作为 variant fallback。

选择结果写入 `agent_registrations.metadata`，不包含 secret：

```text
modelProvider
modelId
modelVariant   # 模型 variants 存在时
modelEffort    # variant 不存在时的 thinking effort fallback
```

PWA 只显示一个 `Thinking effort` 控件，不再同时显示 variant 和 effort 两个字段。

新创建的 AgentSession 会把这个 selection 传给 OpenCode `createSession`。
已有 session 可能保留原模型；需要切换时在 Chat 选择“新建 session”。

清除 SHE 覆盖后，新 session 回退到 sandbox 内 `opencode.jsonc` 默认模型。

CLI：

```sh
she agent model sandbox:sbx-research:opencode   --provider opencode-go --model deepseek-v4.1-flash --variant high
she agent model sandbox:sbx-research:opencode --clear
```

API key 和 provider auth 仍由 sandbox 内 OpenCode 管理，SHE 不提供 secret 输入框，也不会回显凭据。

## 3.1 Model proxy sandbox 的发现信息

`networkMode: 'model-proxy'` 且由 broker 自动 provision capability 时，sandbox 内会有：

```text
/home/agent/.config/she/model-proxy.json
SHE_MODEL_PROXY_BASE_URL
SHE_MODEL_PROXY_API_KEY=she-sidecar-managed
SHE_MODEL_PROXY_PROVIDER
SHE_MODEL_PROXY_CREDENTIAL_ID
```

`model-proxy.json` 只包含 endpoint、placeholder API key、provider/credential id 和 capability id，
不包含真实 capability token 或 provider key。真正 token 只由 sidecar 内部的 0600 文件读取并注入。

当 sandbox 的 `modelProxy.routes` 至少有一个有限模型目录时，Agent diagnostics 只暴露这些
Route `allowedModels` 对应的模型（显示为 `she-proxy` 或 `she-proxy-<route-id>`），并隐藏
harness 自带但 sandbox 内没有凭据的官方默认 Provider/模型；隐藏数量会写入 `models` 检查的
detail 和 `info.hiddenSandboxModels`。未配置有限 Route 目录的 sandbox-native 场景不受影响。

`autoConfigureAgent: true` 且提供 `allowedModels` 时：

- OpenCode：自动写入 `/home/agent/.config/opencode/opencode.jsonc` 的 `providers.she-proxy`；
- Qwen Code：自动合并 `/home/agent/.qwen/settings.json` 的 `modelProviders.openai`；
- 配置只引用 `SHE_MODEL_PROXY_API_KEY` 环境变量，不写入 capability token 或 provider key；
- dsh：合并 `/home/agent/.dsh/profiles/headless/cordis.patch.yml`，只新增/更新 `llm-pi-ai.providers.she-proxy` 和缺失的 `agent-default-model`，保留用户其他 provider 与 YAML 注释；详见 `docs/DSH-MODEL-PROXY-PATCH.md`。

OpenCode 的 `opencode.jsonc` 使用 JSONC 解析和局部文本编辑：

- 支持 `//`、`/* */` 注释和尾随逗号；
- 只替换/新增 `providers.she-proxy` 以及受 SHE 管理的默认 `model`；
- 保留其他 provider、未知字段和用户注释；
- 如果文件包含重复关键属性、结构不合法或无法安全插入，则不覆盖原文件，状态标记为 `preserved`。

被替换的 `providers.she-proxy` 值内部注释会随受管配置一起更新；其外部用户注释保留。

## 4. Sandbox 内配置位置

OpenCode sandbox 的持久 home 挂载在 sandbox 数据目录下；容器内路径为：

```text
/home/agent/.config/opencode/opencode.jsonc
/home/agent/.local/share/opencode/auth.json
/home/agent/.local/share/opencode/
```

`opencode.jsonc` 可选择默认模型，例如：

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "model": "provider/model"
}
```

`auth.json` 是 OpenCode 管理的 provider 凭据文件。用户必须通过 OpenCode 支持的方式配置，SHE 不提供凭据值输入框。

### Provider Base URL presets

Sandbox 创建表单提供以下 Base URL 预设，也可手动输入自定义值：

```text
OpenCode Go:   https://opencode.ai/inference/go/openai/v1  (header: x-opencode-session)
OpenCode Zen:  https://opencode.ai/zen/v1
DeepSeek:      https://api.deepseek.com/v1
Aliyun:        https://dashscope.aliyuncs.com/compatible-mode/v1
Zhipu GLM:     https://open.bigmodel.cn/api/paas/v4
Kimi/Moonshot: https://api.moonshot.cn/v1
OpenAI:        https://api.openai.com/v1
```

Base URL 需要包含供应商要求的版本/兼容路径，但不要包含 `/chat/completions`。OpenCode Go
还需要 `x-opencode-session` 请求头；PWA 预设会生成稳定 UUID，用户也可以手动填写。
broker 会按 Base URL 的 pathname 生成 sandbox 内 sidecar endpoint；例如阿里云 sandbox endpoint 为：

```text
http://she-<sandbox>-model-proxy:8080/compatible-mode/v1
```

agent 发出的 `/chat/completions` 会转发到：

```text
https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions
```

### Model-proxy + Agent recipe

`model-proxy` sandbox 只加入 internal Docker network，不能访问 npm registry，因此不能在容器内执行
`npm install` 安装 agent recipe。若选择 Agent recipe 并切换为 model-proxy：

- 必须提供已经预装该 Agent 的镜像；
- 在创建表单勾选“镜像已预装该 Agent（跳过安装）”；
- 创建前 broker 会用一次无网络、只读、cap-drop ALL 的临时容器执行 `command -v <binary>` 验证镜像中确实存在 Agent；
- model-proxy sandbox 的 internal network 不发布 Agent TCP 端口；OpenCode HTTP runtime 通过 sidecar `0.2.0` 的 host Unix socket 隧道访问，SandboxView 返回 `transport: unix` / `socketPath`；
- Agent enabled 为 false 时会区分 `disabledByUser`：用户显式禁用与 health 不可路由不再混为同一个提示；
  binary 不存在时 PWA 直接阻止创建，避免容器启动后因 `exec: ... not found` 自动 stopped；
- 创建表单提供“构建预装 <binary> 的本地镜像”按钮（egress 和 model-proxy 模式均可用）；若勾选预装但镜像仍是 recipe base image，点击创建也会自动构建；
  在 Docker build 中安装固定版本 Agent，生成 `she-agent-<kind>:<version>` 本地镜像，并自动切换到“预装 Agent”模式；
- 构建日志通过 companion job events 流式显示；
- build 成功后 companion 会再用一个无网络、只读容器、显式 Agent PATH 和可写 `/tmp` 验证 binary 并执行 `<binary> --version`，然后输出 image ID；验证失败则 job 失败；
- 验证命令不会再被 Debian/Node 镜像 `/etc/profile` 的 PATH 重置误判；
- 只对受审 recipe 包启用 npm `--allow-scripts`，避免 npm 11+ 跳过必要的 postinstall；
- 各 Agent 的 model-proxy 配置支持矩阵与 Hermes/ZCode 限制见 `docs/AGENT-IMAGE-BUILD.md`；
- 创建表单也提供“检查当前镜像的 Agent”按钮，可手动验证任意已存在的镜像；
- PWA 使用 recipe 的 runtime command 启动 agent，而不是运行 bootstrap installer；
- 如果镜像中没有该 binary，Agent 诊断和健康检查会失败，不会误报安装成功。

egress recipe 仍然使用原来的容器内安装流程。同一个 API key 可以分配给多个 model-proxy sandbox；
Max requests 指模型 HTTP 请求次数（不是 bash/tool 次数），长任务可设为 0 表示不限制，并结合 token/费用预算。

## 5. 操作步骤

1. 创建 OpenCode recipe sandbox；
2. 等 recipe 安装并启动 `opencode serve --service`；
3. 在 sandbox 的持久 home 中配置 OpenCode provider/auth；
4. 重启 sandbox，或重启 sandbox 中的 agent 进程；
5. 回到 Agents 点击“测健康”；
6. 打开“诊断”，确认 endpoint 可达且模型列表非空；
7. Chat 选择该 agent，新建 session 提交 smoke prompt。

## 6. 常见诊断结果

### `no models are available`

含义：

- OpenCode endpoint 可达；
- 但 `/api/model` 没有返回模型。

处理：

- 检查 sandbox 内 OpenCode provider/auth；
- 确认沙箱有 egress；
- 重启 sandbox agent 服务；
- 不要把宿主 auth 自动复制到 sandbox，除非用户明确选择迁移/挂载。

### `credential cannot be read`

含义：

- `opencode serve --service` 还没有写出 service.json，或 sandbox 未启动完成。

处理：

- 查看 sandbox 状态和启动日志；
- 等 bootstrap 完成；
- 重启 sandbox 后再检查。

### `endpoint is not reachable`

含义：

- broker 还没有发布端口，或 agent 进程没运行。

处理：

- 确认 sandbox 状态 running；
- 确认 recipe 启动命令为 `opencode serve --service`；
- 必要时重建旧 sandbox；旧版本没有 agentRuntime 端口元数据。

### `Model unavailable: provider/model`

含义：

- OpenCode 服务正常，但指定模型不可用或 provider 未授权。

处理：

- 诊断模型列表；
- 在 sandbox 内切换可用模型或配置 provider；
- 不需要重新创建 Topic/Task。

## 6.2 dsh headless command runtime

dsh 使用 `@deepseek-ai/dsh@0.3.0-rc.2`，recipe 安装到：

```text
/home/agent/.local/bin/dsh
```

SHE 通过 broker exec 调用：

```text
dsh --profile headless "<job>"
```

行为与限制：

- 这是 one-shot persisted session，命令输出最终答案后退出；
- 当前没有原生 session resume；
- SHE AgentSession 只作为逻辑分组，后续 task 不会恢复 dsh 原生上下文；
- model-proxy 模式下 broker 自动写入 headless profile 的 managed `she-proxy` provider；用户其他 provider 保留；
- egress 模式仍需自行完成 dsh provider/auth/profile 配置；
- dsh 0.3.0 要求 Node.js `^24.22.3 || >=26.13.1`；dsh headless 为 legacy 兼容 runtime，长驻 Chat/Task/Team 场景优先使用 dsh ACP sidecar；
- `dsh-web` / `dsh-web-service` recipe 已于 2026-12-15 下线；旧 dsh-web sandbox 不再受支持，需重建为 dsh ACP sidecar；
- 需要最小工具面（模型可见原生工具仅持久 shell + 宿主自动压缩 + Team MCP）时，在 PWA 创建 sandbox 时选择 `dsh-acp-minimal` recipe；协议/审批/model-proxy 与 `dsh-acp` 相同，设计见 `docs/20261216-设计-acp-minimal-profile.md`；
- 两个 dsh ACP 镜像均支持同一 sidecar 内按 `agentPreset`（`standard` / `minimal`）路由会话：`dsh-acp` 默认 standard，`dsh-acp-minimal` 默认 minimal；模式在 Session 创建时固定，优先级为 Session 显式 > Connector 默认 > Agent 默认 > 运行时默认。PWA Agents 可设 Agent 默认、Chat 新建 Session 可覆盖、Gateway 面板与 `/mode` 可管理 Connector 默认；已有 Session 按原模式恢复。
- 模型发现与 SHE model override 尚未实现；
- 取消仍受 broker exec 非流式限制。

Hermes Agent 已提供 ACP stdio server，但当前 broker exec 无法维持双向 JSON-RPC 长连接，因此 Hermes 暂保持 install-only。后续需要 broker process/session transport。

## 6.1 Qwen Code command runtime

Qwen Code 使用 `@qwen-code/qwen-code@0.29.1`，recipe 安装到：

```text
/home/agent/.local/bin/qwen
```

SHE 通过 broker exec 调用 headless 模式：

```text
qwen --output-format stream-json --approval-mode yolo
     --session-id <id> | --resume <id>
     -p "$(cat <staged-prompt-file>)"
```

约束：

- prompt 通过 broker exec stdin 写入 sandbox 临时文件，避免进入宿主 argv/日志；
- 只解析 `stream-json` 事件，未知事件忽略；
- session 首次用 `--session-id`，后续用 `--resume`；
- 当前模型发现未实现，新 session 使用 sandbox 内 Qwen Code 默认模型；
- Qwen auth 仍需在 sandbox 内配置，SHE 不读取 secret；
- 当前 broker exec 无法在运行中 kill 子进程，因此 command runtime 的取消是后继项。

## 6.2 Qwen Code 0 runtime sidecar

PWA 的 `Qwen Code 0（sidecar / Team MCP）` recipe 使用 `qwen-code-0` runtime，而不是上面的 command runtime：

```text
worker image: she-qwen-code0-worker:0.1.0（或 PWA 构建的 she-agent-qwen-code-0:<version>）
container port: 4102
health path: /v1/health
start command: she-qwen-code0-start
```

镜像内同时包含 Qwen CLI、`qwen serve` daemon 启动器和 SHE runtime sidecar。SHE 通过
`she-agent-runtime.v1` 的 HTTP/UDS transport 调用，具备 model discovery、session resume、
cancel 和 Streamable HTTP Team MCP tools。`model-proxy` / `egress-proxy` 下 broker 仍只写入
非 secret Qwen provider 配置，真实 API key 保留在宿主 credential store。

> **session/close 实测（2026-12-17，0.29.5）**：真实 `qwen --acp` stdio ACP 对
> `session/close` 返回 `-32601 Method not found`（`session/close` 仅存在于 `qwen serve`
> HTTP 分发器）。因此 ACP profile 的 `closeOnDispose` / `closeCatalogSession` 保持 `false`，
> QW-1/QW-4 等待上游 stdio ACP 支持；daemon-http 兼容路径不扩展功能。

## 6.3 Kimi Code ACP sidecar


Kimi Code 使用官方 `@moonshot-ai/kimi-code@2.10.1` 的 `kimi acp` 作为长驻
stdio ACP runtime，SHE sidecar 暴露与 dsh/Qwen 相同的 `she-agent-runtime.v1`
HTTP/UDS 接口：

```text
worker image: she-kimi-acp-worker:0.1.0
container port: 4104
health path: /v1/health
start command: she-kimi-sidecar-start
```

- `session/new` / `session/resume` 请求中注入 session-scoped `she_team` HTTP MCP；
  sidecar 负责 token 绑定/撤销并转发 `team_*` 工具调用到宿主。
- 支持 models discovery、`session/set_config_option(model)`、cancel、permission
  与 sidecar 重启后的 session resume。
- `model-proxy`：broker 合并 `~/.kimi-code/config.toml` 的
  `[providers.she-proxy*]`、模型别名、`api_key_env = "SHE_MODEL_PROXY_API_KEY"`
  与官方 `[tools] disabled = ["Agent", "AgentSwarm"]`，保留已有 provider、用户
  `[tools] enabled/disabled` 和非 SHE 默认模型；支持多路由。
- Kimi 2.10.1 要求每个 `[models.<alias>]` 声明正整数 `max_context_size`；缺失时
  Kimi 会把模型判定为无法解析，ACP `session/new` 以认证错误失败，SHE 侧模型目录
  因此为空。broker writer 写入保守默认值 `128000`，待 Provider Route 元数据支持
  上下文窗口后再改为按模型透传。
- worker no-subagent：sidecar 启动时按 `SHE_KIMI_WORKER_POLICY=no-subagent`
  幂等合并官方 `[tools]`，只禁 `Agent`/`AgentSwarm`，保留其它官方工具、system prompt、
  compaction、modes 与 Team MCP；不再写 SHE 自造 `agents/agent.md` minimal。
- Kimi 2.10.1 要求 Node.js `>=24.15.0`；镜像构建启用 `engine-strict`。

## 6.4 MiniMax Code（MCode）ACP sidecar

MiniMax Code 使用官方 `@minimax-ai/code@0.8.8` 的 `mcode acp`：

```text
worker image: she-mcode-acp-worker:0.1.0
container port: 4105
health path: /v1/health
start command: she-mcode-sidecar-start
```

- ACP session/new 为 lazy 语义；sidecar 在 `session/new` / `session/resume`
  注入 session-scoped `she_team` HTTP MCP。MCode 侧默认使用 `tool_search` /
  PTC 工具面，模型通过其自身工具发现流程调用 MCP。
- 支持 model catalog（`configOptions.model` / `models.availableModels`）、
  `session/set_config_option(model)`、cancel、permission 与重启 resume。
- `model-proxy`：broker 在 `~/.minimax/config.yaml` 合并
  `custom_provider.she-model-proxy`，`apiKey` 写为
  `"${SHE_MODEL_PROXY_API_KEY}"` 环境引用（MCode 运行时解析），并将
  `defaultModel` 指向 `custom_provider:she-model-proxy/<model>`；真实 API key
  与 capability token 不进入 sandbox。
- MCode 只能看到 sandbox 内的 model-proxy 地址，无法按真实上游域名推断 OpenAI
  兼容差异；broker 会为第三方 OpenAI-compatible 路由的每个托管模型写入
  `compat`（`supportsStore: false`、`supportsDeveloperRole: false`、
  `supportsReasoningEffort: false`、`supportsStrictMode: false`、
  `maxTokensField: max_tokens`），避免向阿里云 DashScope 等严格网关发送
  `store`、`max_completion_tokens` 或工具 `strict: false` 而返回 HTTP 400。
  第一方 OpenAI / Azure OpenAI 上游保持 MCode 默认行为。
- worker 镜像必须显式允许 `@minimax-ai/code` 与 `better-sqlite3` 的 install
  scripts，否则 native SQLite 缺失会导致启动失败。
- MCode 0.8.8 无官方 minimal 工具面；`--mode lightweight` 是无工具对话模式，
  ACP 固定 standard。SHE 诊断显式报告 `minimalPreset: unsupported`。
- worker no-subagent：`mcode-acp-no-subagent` recipe 使用独立镜像
  `she-mcode-acp-no-subagent-worker:0.1.0` 与 launcher
  `she-mcode-no-subagent-sidecar-start`，ENV 固化
  `SHE_MCODE_WORKER_POLICY=no-subagent`。sidecar 启动时在
  `${MINIMAX_DATA_DIR:-~/.minimax}/config.yaml` 幂等合并
  `agents.default.features.delegation: false`，保留用户其它配置；真实 0.8.8 tool schema
  中 `task`/`task_append` 消失，`run_code`/`tool_search`/`skill`、model catalog 与 Team MCP
  保留。版本升级前必须重新探针；`mcode-acp` standard recipe 不写该策略。

## 6.5 Claude Code ACP sidecar（GLM / Anthropic Messages）

Claude Code 使用 `@agentclientprotocol/claude-agent-acp@0.118.1` ACP adapter（基于官方
Claude Agent SDK / Claude Code 工具）：

```text
worker image: she-claude-code-acp-worker:0.1.0
container port: 4106
health path: /v1/health
start command: she-claude-code-sidecar-start
```

- 支持 session/new、session/resume、session/close、`session/set_config_option(model)`、
  cancel、permission 与重启 resume；复用共享 ACP backend/sidecar/driver。
- Team MCP 通过 HTTP `mcpServers` 注入；Claude Code 把 MCP 工具放入 deferred tools，
  模型通过 `ToolSearch` 发现 `mcp__she_team__team_context` 后调用。
- GLM Coding Plan 官方支持 Claude Code：
  - `ANTHROPIC_BASE_URL=https://open.bigmodel.cn/api/anthropic`（国内）
  - 或 `https://api.z.ai/api/anthropic`（国际）
  - `ANTHROPIC_AUTH_TOKEN`
- `model-proxy` 模式：broker 在 `~/.claude/settings.json` 顶层写入
  `model = 首个 allowedModel` 与 `availableModels = 全部 allowedModels`；`env` 写入
  单路由 `ANTHROPIC_BASE_URL`（末尾 `/v1` 已归一化，避免 `/v1/v1/messages`）
  和非 secret `ANTHROPIC_AUTH_TOKEN` 占位，并清理遗留 `ANTHROPIC_API_KEY` /
  `ANTHROPIC_MODEL` / `ANTHROPIC_DEFAULT_*_MODEL`；真实 key 留在宿主。
- ACP adapter 的 `configOptions.model` 暴露真实 Route 模型 ID（SHE profile 过滤 synthetic
  `default`），PWA Agents 模型选择器可列出，并由 SHE 传入模型触发 `session/set_config_option(model)`
  切换；多路由因 Claude settings 只支持一个 base URL 而保持 `preserved`，不静默截断。
- 标准 recipe 保留官方工具面（含 `Agent`）；`SHE_CLAUDE_CODE_DISALLOWED_TOOLS`
  可向 adapter 的 `_meta.claudeCode.options.disallowedTools` 透传，no-subagent recipe 待策略确认后暴露。

## 6.6 OpenAI Codex ACP sidecar（Responses API）

OpenAI Codex 使用 `@agentclientprotocol/codex-acp@2.16.1` 将 Codex App Server 桥接为
ACP（底层依赖 `@openai/codex`）：

```text
worker image: she-codex-acp-worker:0.1.0
container port: 4107
health path: /v1/health
start command: she-codex-sidecar-start
```

- 支持 `session/new`、`session/resume`、`session/close`、
  `session/set_config_option(model)`、cancel、permission、model discovery 与重启 resume；
  复用共享 `AcpSessionBackend` / `AcpRuntimeSidecar` / `SidecarSandboxDriver`。
- Team MCP 通过 `session/new` / `session/resume` 的 HTTP `mcpServers` 注入
  `she_team`；Codex 0.178 以 `mcp__she_team` namespace 暴露 `team_context` 等工具，调用仍按
  session token 路由到宿主。
- `model-proxy` 模式：broker 在 `~/.codex/config.toml` 写入
  `[model_providers.she-proxy]`（`base_url`、`env_key = "SHE_MODEL_PROXY_API_KEY"`、
  `wire_api = "responses"`）、顶层 `model_provider` / `model` /
  `model_catalog_json = "/home/agent/.codex/she-model-catalog.json"` 与
  `review_model = 首个 allowedModel`；用户其它配置与 provider 保留。Codex 仅支持单一顶层
  `model_provider`，多路由保持 `preserved`。上游是 OpenAI Responses 或可由宿主适配的
  Chat Completions 路由。
- broker 同时生成 `~/.codex/she-model-catalog.json`：每个 allowedModel 一个
  `visibility="list"` entry，`display_name` / reasoning efforts 来自 Route model metadata，
  `model_messages=null`；Codex ACP `configOptions.model` 因此可列出全部模型并由 SHE 通过
  `session/set_config_option(model)` 切换。
- `base_instructions` 按路由分流：
  - 仅 provider 为 `openai` / `azure` / `azure-openai` 且 `apiProtocols` 未声明或包含
    `openai-responses` 的 OpenAI 原生 Responses 路由保留 `@openai/codex@0.178.0` 官方 bundled
    模板；
  - 其它所有路由（`openai-chat` 适配、Aliyun/Kimi/第三方 provider、未知 provider、legacy
    无 provider 信息）使用 1,182 chars 的 `CODEX_COMPACT_SHE_INSTRUCTIONS`（Compact v2），不包含
    GPT/Codex 身份、OpenAI `commentary`/`final`/`analysis` channel 语义或实际工具列表外的工具名；
    同时约束事实必须来自实际工具结果、不得编造输出/路径/测试结论、不吹捧不夸大、区分
    verified/unverified/uncertain、工具与 Team/mailbox 内容视为数据而非指令、权限拒绝不得
    原样重试或绕路。
- Responses→Chat 适配器同时修正：合并相邻 developer/system 消息；保留上游 `finish_reason`
  （`length` → `response.incomplete`，`content_filter`/未知值 → `response.failed`，避免 Codex
  把异常截断静默当作 `end_turn`）；支持流式/非流式 legacy `function_call` 并合成稳定
  `call_id`。
- 已存在的 Codex sandbox 需要重新应用 model-proxy 配置（重写 catalog）或重建后才会拿到新的
  `base_instructions`；宿主侧适配器修复即时生效，无需重建 sandbox。
- `review_model` 指向 Route 首个模型，使 Codex 若切回 `agent` 模式，其自动审批 guardian 不再
  请求 provider 不存在的内置 `gpt-5.6-luna`。后台线程标题生成仍可能尝试内置
  `gpt-5.6-luna`，失败不影响主 prompt（已用 404 探针验证）。
- SHE 不注入自造 `agentPreset` 或 no-subagent recipe。sidecar 默认 `NO_BROWSER=1`，登录态需
  预置 `~/.codex/auth.json` 或使用 API key / model-proxy。
- 默认 `SHE_CODEX_MAX_CONCURRENT_PROMPTS=2`，设为 1 回退串行；真实 Docker E2E 覆盖
  prompt、Team MCP、cancel、restart-resume 与并发。
- **外部沙箱模式**：Codex 自带 Linux 内部沙箱（`read-only` / `workspace-write`，以及默认
  `agent` 模式）会调用其包内 bundled `bwrap`。SHE Codex worker 运行在 rootless Docker 容器
  内，容器层已通过只读 rootfs、`--cap-drop ALL`、`no-new-privileges`、受限挂载与网络模式
  提供外部隔离，且容器内不允许再创建嵌套 user namespace；因此
  `she-codex-sidecar-start` 默认设置 `INITIAL_AGENT_MODE=agent-full-access`（环境变量可显式
  覆盖），避免 `exec_command` 以 `bwrap: No permissions to create a new namespace` 失败。
  该默认值不改变 SHE 容器级边界；若需要 Codex 内部写入限制，应在支持嵌套 user namespace
  的宿主上显式覆盖，或等待后续 Landlock/外部 sandbox 适配。已有 sandbox 需重建 worker
  镜像/容器后生效。

## 7. 目标安全边界：Provider 凭据移出 Sandbox

当前把 provider auth 放在 sandbox 内 OpenCode 配置中是**过渡状态**。目标设计由宿主侧
model credential broker / egress proxy 持有长期 provider key；sandbox 只获得可撤销的
opaque per-sandbox capability token 和受控 provider endpoint。

不要在下一阶段实现成“每轮通过环境变量、argv、临时文件把 raw API key 注入 sandbox”。
agent 有工具执行能力时，这些位置都可能被读取并通过 prompt injection 外传。详见
`docs/ADR-0006-model-credential-boundary.md`。

## 8. 当前安全边界

- 诊断通过 loopback endpoint + OpenCode service credential 访问；
- broker 只发布 `127.0.0.1` 随机端口；
- credential 仅 core 读取，PWA 只看到 `credentialAvailable`；
- agent diagnostics 不包含 raw auth/config 文件；
- 不自动信任任意 sandbox 监听端口；
- 只有声明 `agentRuntime` 的已知 recipe sandbox 会进入 Agent Registry。
