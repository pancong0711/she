# Agent Runtime Recipes：让 sandbox 自带 agent

> 状态：设计稿 v0.1
> 关联：`docs/SANDBOXES.md`、`docs/SANDBOX-IMAGES.md`、`docs/AGENT-MIGRATION.md`

## 1. 结论

Sandbox 默认是空容器，这是刻意设计，不是遗漏。

SHE 创建 sandbox 时只决定：

```text
镜像 + 命令 + 网络策略 + cgroup 资源 + 受约束挂载
```

它不会在容器启动时向 rootfs 执行 `apt install` / `npm install`，原因：

- broker 以 `--read-only` 启动容器，运行期安装会失败或污染镜像层；
- 每次启动联网安装不可复现，且受 registry/网络/版本漂移影响；
- 自动猜测 agent 包名、版本和启动参数会形成不可审计的供应链边界；
- 模型/飞书凭据不应被写进镜像。

正确方向是 **Agent Runtime Recipe**：预先构建一个版本锁定、可校验的 agent 镜像，sandbox 只消费该镜像。

```text
Recipe 定义
  → 构建/校验镜像（固定 digest）
  → Sandboxes 选择镜像
  → broker 用受限参数创建容器
  → agent 通过 workspace / inbox / outbox 与 SHE 交互
```

## 2. 基础镜像怎么选

| 基础镜像 | 有 bash | 有 Node/npm | 有 git/curl | 适用性 |
|---|---:|---:|---:|---|
| `node:24-bookworm` | 是 | 是 | 是（full 镜像） | 推荐作为 Node agent 的预构建基底 |
| `node:24-bookworm-slim` | 是 | 是 | 通常没有 | 可做小镜像，但 Dockerfile 要补工具 |
| `ubuntu:24.04` | 是 | 否 | 需安装 | 通用 Linux / 非 Node agent；Node 需自行安装 |
| `debian:bookworm-slim` | 是 | 否 | 通常没有 | 轻量通用基底 |
| `alpine:3.20` | 默认只有 `sh`/busybox | 否 | 否 | 只有明确适配 musl 的 recipe 才用 |
| `python:3.12-slim` | 是 | 否 | 需安装 | Python agent 基底 |

所以：

- 不是“必须 Ubuntu”才能跑 agent；
- Node agent 用 **Node full** 通常比 Ubuntu 更省事；
- slim 镜像不是“没有 bash”，但可能缺 git/curl/编译工具；
- Alpine 的主要风险不是“没有 npm”，而是默认无 bash、musl/glibc 不兼容以及包管理差异。

## 3. Recipe schema（建议）

```ts
interface AgentRuntimeRecipe {
  schema: 1
  id: string                    // e.g. opencode
  version: string               // semver，不放 latest
  displayName: string
  baseImage: string             // 必须能解析到 digest
  imageDigest?: string          // sha256:...
  build: {
    dockerfile: string          // 仅构建期执行
    contextFiles?: Record<string, string>
  }
  runtime: {
    command: string[]           // 容器启动命令
    user?: string               // 非 root
    env?: Record<string, string>
    healthcheck?: string[]      // 可选
  }
  mounts: {
    workspace: 'rw'
    credentials: 'ro' | 'none'
    legacy?: 'ro'
  }
  network: {
    mode: 'none' | 'egress'
    allowedHosts?: string[]     // 将来由 egress proxy 强制
  }
  resources: {
    cpus: number
    memoryMb: number
    pids: number
  }
  credentialPolicy: {
    storage: 'user-file' | 'sandbox-home-ro' | 'none'
    secretInImage: false
  }
}
```

首版可以先只实现“静态 recipe 目录 + 生成 Dockerfile + 复制/构建说明”，不要声称已经一键安装任意 agent。

## 4. 当前已实现：创建时 bootstrap 到 writable home

当前版本采用“预构建镜像优先，创建时 bootstrap 作为可用折中”的方式。

Sandbox 表单可选择以下固定版本 recipe：

| Agent | npm 包 | 固定版本 | binary | SHE 能力 |
|---|---|---|---|---|
| OpenCode | `@opencode/cli` | `2.4.2` | `opencode` | Chat/Task routable + model discovery + session resume + Team MCP |
| **dsh ACP sidecar（Secretary/Worker 推荐）** | `@deepseek-ai/dsh` | `0.3.0-rc.2` | `dsh` | Chat/Task routable（ACP runtime sidecar；HTTP/UDS + SSE；cancel/resume/model discovery；Team MCP；session 级 MCP token；默认 2 路 session prompt 并发；model-proxy） |
| **dsh ACP minimal sidecar（精简工具面）** | `@deepseek-ai/dsh` | `0.3.0-rc.2` | `dsh` | Chat/Task routable；与 dsh ACP 同协议同能力，但启动时附加 `acp-minimal` overlay：模型可见原生工具仅持久 bash + 自动压缩 + Team MCP，适合降低工具/上下文干扰 |
| **Qwen Code 0（ACP sidecar / Team MCP）** | `@qwen-code/qwen-code` | `0.29.5` | `qwen` | Chat/Task routable（长驻 `qwen --acp` + runtime sidecar；model discovery/session resume/cancel；session 级 MCP token；默认 2 路 session prompt 并发；model-proxy） |
| **Kimi Code ACP sidecar（no-subagent）** | `@moonshot-ai/kimi-code` | `2.10.1` | `kimi` | Chat/Task routable（长驻官方 `kimi acp` + runtime sidecar；session resume/cancel/permission；models discovery/override；HTTP Team MCP；默认 2 路 session 并发；官方 `[tools] disabled=["Agent","AgentSwarm"]` worker 策略；config.toml model-proxy） |
| **MiniMax Code（MCode）ACP sidecar（standard / no-subagent）** | `@minimax-ai/code` | `0.8.8` | `mcode` | Chat/Task routable（`mcode-acp` official standard 与 `mcode-acp-no-subagent`；长驻官方 `mcode acp` + runtime sidecar；session resume/cancel/permission；models catalog + `session/set_config_option(model)`；HTTP Team MCP；默认 2 路 session 并发；`~/.minimax/config.yaml` custom_provider model-proxy） |
| **Claude Code ACP sidecar（GLM / Anthropic Messages）** | `@agentclientprotocol/claude-agent-acp` | `0.118.1` | `claude-agent-acp` | Chat/Task routable（ACP adapter 基于官方 Claude Agent SDK；session resume/close、configOptions/model、cancel、permission、HTTP Team MCP；默认 2 路 session 并发；`~/.claude/settings.json` 单路由 Anthropic Messages model-proxy，`model`/`availableModels` 暴露全部 allowedModels 并支持 SHE 切换） |
| **OpenAI Codex ACP sidecar（Responses API）** | `@agentclientprotocol/codex-acp` | `2.16.1` | `codex-acp` | Chat/Task routable（Codex App Server 的 ACP 桥接；session new/resume/close、configOptions/model、cancel、permission、HTTP Team MCP；默认 2 路 session 并发；`~/.codex/config.toml` + `model_catalog_json` 单路由 OpenAI Responses model-proxy，全部 allowedModels 可由 SHE 列出并切换） |
| dsh headless command（legacy） | `@deepseek-ai/dsh` | `0.3.0-rc.2` | `dsh` | Chat/Task routable（one-shot；无原生 session resume；无 host Team MCP） |
| Hermes Agent | `hermes-agent` | `0.23.4` | `hermes` | install-only |
| Pi coding agent | `@mariozechner/pi-coding-agent` | `0.73.1` | `pi` | install-only |
| Qwen Code | `@qwen-code/qwen-code` | `0.29.1` | `qwen` | Chat/Task routable（command runtime；model discovery 尚未实现） |
| ZCode ACP bridge | `zcode-acp-server` | `0.98.0` | `zcode-acp` | bridge-only；需要官方 ZCode runtime（本次未接入，等待分发可行性确认） |

> `install-only` 表示只完成 npm 安装与二进制验证，**不等于**进入 SHE Agent Registry。
> SHE 推荐的 runtime 顺序是 **OpenCode → dsh ACP sidecar（含 minimal 变体） → Qwen Code 0 → Kimi ACP no-subagent → MCode ACP（standard）/ MCode ACP no-subagent → Claude Code ACP（GLM / Anthropic Messages） → OpenAI Codex ACP（Responses API）**。上述 ACP runtime 都使用 Host-mediated Team MCP；dsh ACP 通过长驻 `dsh --profile acp` + SHE runtime sidecar 提供 session/prompt/cancel/resume/model discovery，并通过 model-proxy 把真实 API key 留在宿主。dsh ACP 为每个 ACP session 分配独立 MCP token，因此不同 AgentSession 可以并行；默认 `SHE_DSH_MAX_CONCURRENT_PROMPTS=2`，设为 1 回退串行。Qwen Code 0 sidecar 同样改为长驻 `qwen --acp`，在 `session/new` / `session/load` 中注入 session-scoped Team MCP token，默认 `SHE_QWEN_CODE0_MAX_CONCURRENT_PROMPTS=2`，设为 1 回退串行。SHE 侧还需 Agent concurrencyLimit >= 2 和 per-session Topic policy 才能形成端到端并行。旧 dsh headless command 与 Qwen daemon-http sidecar（`SHE_QWEN_CODE0_BACKEND=daemon-http`）继续保留用于兼容场景。**dsh ACP minimal**：PWA 可直接选择 `dsh-acp-minimal` recipe（与 `dsh-acp` 同源同协议，独立 image 标签与 `she-dsh-acp-minimal-start` launcher）；两个 dsh ACP 镜像都内置 overlay（`/opt/she/dsh-acp/acp-minimal.cordis.patch.yml`）与双后端路由（`SHE_DSH_DEFAULT_MODE` + `SHE_DSH_MINIMAL_PATCH_PATH`），同一 sidecar 可按 `agentPreset` 为新建会话选择 standard/minimal（已有会话按创建模式恢复）：优先级为 Session 显式覆盖 > Connector 默认 > Agent 默认 > 运行时默认。PWA Agents 诊断面板可设 Agent 默认、Chat 新建 Session 可逐次覆盖、Gateway 面板可设 Connector 默认，Connector 会话内也可用 `/mode [standard|minimal|default]` 查看/设置默认值。minimal 组合会禁用宿主面工具行（fs/search/skills/goal/plan/subagent/workflow/todo/web/plugin-manager 等），仅保留持久 bash（Windows 为 pwsh）+ 宿主自动压缩 + 固定 persona，Team MCP 仍按 session token 注入。注意 dsh 不会为自定义 profile 名自动套用 acp 模板（只会从 `dsh-base` 起步、不挂 ACP server），所以 minimal 以 overlay 而非独立 profile 目录实现；she-proxy provider 仍写在 `profiles/acp/cordis.patch.yml`。设计背景见 `docs/20261216-设计-acp-minimal-profile.md`。**dsh-web / dsh-web-service recipe 已于 2026-12-15 下线**，不再作为 SHE 管理的 runtime。Qwen Code 1.0 preview 尚未接入。
>
> dsh 0.3.0-rc.2 要求 Node.js `^24.22.3 || >=26.13.1`。安装 dsh recipe 时会启用 npm `engine-strict`，Node 不满足要求会直接安装失败。
>
> **2026-12-17 复核更新（官方原味优先 + Worker 自完成）**：Kimi/MCode/Qwen/ZCode 不交付 SHE 自造 minimal/agent profile。
>
> **Kimi Code ACP（`kimi-acp-no-subagent`）**：官方 `@moonshot-ai/kimi-code@2.10.1` 提供 `kimi acp`（stdio JSON-RPC/NDJSON）；SHE 启动 `she-kimi-sidecar-start`，在 `session/new` / `session/resume` 注入 session-scoped HTTP Team MCP，并支持 model discovery、`session/set_config_option(model)`、cancel、permission 与重启 resume。worker 禁委派仅通过官方 `config.toml [tools] disabled = ["Agent", "AgentSwarm"]`；sidecar 启动时按 `SHE_KIMI_WORKER_POLICY=no-subagent` 幂等合并，保留用户既有 `enabled/disabled` 与其它配置，不改 system prompt / 其它官方工具 / compaction / modes。Kimi 2.10.1 要求 Node.js `>=24.15.0`；recipe 启用 `engine-strict`，默认 2 路跨 session 并发。`model-proxy` 下 broker 合并 `[providers.she-proxy]`、模型别名与官方 `[tools]` 策略，使用 `api_key_env=SHE_MODEL_PROXY_API_KEY`，保留用户其它 provider/默认模型。
>
> **MiniMax Code（MCode）ACP（`mcode-acp`）**：官方 `@minimax-ai/code@0.8.8` 提供 `mcode acp`；worker 镜像必须允许 `@minimax-ai/code` 与 `better-sqlite3` 的 install scripts（native SQLite）。支持 session lazy/new、resume/close、prompt stream、cancel、permission、models catalog 与 `session/set_config_option(model)`；Team MCP 通过 HTTP `mcpServers` 注入；MCode 将 `mcp__she_team__*` 列入 PTC 可用工具，通过 `run_code` 调用并在需要时用 `tool_search` 发现参数。`model-proxy` 下 broker 在 `~/.minimax/config.yaml` 写入 `custom_provider` 路由（`apiKey` 使用 `${SHE_MODEL_PROXY_API_KEY}` 引用并把 `defaultModel` 指向 managed provider），并支持多路由写入。`mcode-acp-no-subagent` 已通过真实 `mcode acp` 0.8.8 探针并锁版本：sidecar 启动时按 `SHE_MCODE_WORKER_POLICY=no-subagent` 幂等合并 `agents.default.features.delegation:false`，保留用户其它配置；真实 tool schema 中 `task`/`task_append` 消失，PTC/Team MCP/model catalog/restart resume 保留。Qwen 0.29.5 stdio ACP 不支持 `session/close`（-32601），`closeOnDispose` / `closeCatalogSession` 保持 `false`。
>
> **Claude Code ACP（`claude-code-acp`）**：使用 `@agentclientprotocol/claude-agent-acp@0.118.1` 将官方 Claude Agent SDK/Claude Code 工具封装为 ACP（非 Anthropic 官方 ACP 入口，需锁版本并审供应链）。GLM Coding Plan 官方支持 Claude Code：`ANTHROPIC_BASE_URL` 指向 `https://open.bigmodel.cn/api/anthropic` 或 `https://api.z.ai/api/anthropic`，`ANTHROPIC_AUTH_TOKEN` 使用 GLM key。SHE sidecar 复用共享 ACP backend/sidecar/driver/registry；broker 在 `~/.claude/settings.json` 写入 `model=首个 allowedModel`、`availableModels=全部 allowedModels` 与单路由 Anthropic Messages env（末尾 `/v1` 归一化，多路由保持 preserved），真实 key 留在宿主。ACP `configOptions.model` 暴露真实模型 ID（过滤 synthetic `default`），SHE Agents 模型选择器可列出，并由 SHE 传入模型触发 `session/set_config_option(model)` 切换。Team MCP 通过 HTTP `mcpServers` 注入，Claude Code 经 `ToolSearch` 发现 `mcp__she_team__*`。no-subagent 的 `_meta.claudeCode.options.disallowedTools` 已探针验证可移除 `Agent`，但 recipe 尚未暴露。
>
> **OpenAI Codex ACP（`codex-acp`）**：使用 `@agentclientprotocol/codex-acp@2.16.1` 将 OpenAI Codex App Server 桥接为 stdio ACP，底层依赖 `@openai/codex`（平台二进制，镜像体积较大）。SHE 复用共享 ACP backend/sidecar/driver/registry 与 Team MCP token 路由；支持 `session/new`、`session/resume`、`session/close`、`session/set_config_option(model)`、cancel、permission、model discovery 和重启 resume。`model-proxy` 下 broker 在 `~/.codex/config.toml` 写入单路由 `[model_providers.she-proxy]`（`wire_api="responses"`、`env_key="SHE_MODEL_PROXY_API_KEY"`）、顶层 `model_provider/model/review_model/model_catalog_json`，并生成 `~/.codex/she-model-catalog.json`：每个 allowedModel 一个 `visibility=list` 条目，带 route model 名称/effort；Codex ACP `configOptions.model` 因此可列出全部 allowedModels，SHE 切换时经 `session/set_config_option(model)` 生效。只有 OpenAI 原生 Responses 路由（`openai`/`azure`/`azure-openai` 且协议未声明或含 `openai-responses`）写入官方 base instructions；其它路由（Chat-only 适配、Aliyun/Kimi/第三方/未知 provider）写入 1,182 chars 的模型无关紧凑模板（含证据 grounding、反编造、反吹捧/夸大、unverified/uncertain、不可信内容与权限拒绝约束）。Responses→Chat 适配器合并相邻 system/developer 消息、保留 `finish_reason` 终态并支持 legacy `function_call`。Codex 仅支持单一顶层 provider，多路由保持 `preserved`；真实 provider key 留在宿主。sidecar 默认 `NO_BROWSER=1`、`INITIAL_AGENT_MODE=agent-full-access`（SHE 容器本身是外部隔离边界；Codex 自带 bundled bwrap 在 rootless/cap-drop 容器内无法创建嵌套 user namespace，可通过同名环境变量显式覆盖），不注入 SHE 自造 `agentPreset`；默认 2 路跨 session 并发。运行配对建议：Kimi 模型优先 Kimi Code ACP，Aliyun/Qwen 等 Chat-only 模型优先 Chat 原生 harness，Codex 优先 OpenAI Responses 原生模型或经过真实 tool-calling 验证的路由；Codex 与 Chat 原生 harness 的早停率应按 `runtime + provider + model` 分开观测。
>
> 共享 runtime 结构已收敛：`AcpSessionBackend`（dsh/Qwen/Kimi/MCode）、`AcpRuntimeSidecar` + `SessionTeamMcpHost`、`SidecarSandboxDriver` + driver registry、`runtime-worker-registry.mjs` 与 broker `model-proxy-writers/*`。
>
> **DWS 通道不需要专用 sandbox 镜像**：`dws-cli` 与 `dws-she-bridge` 全部运行在宿主侧，由 companion 一键安装/解析并通过 Unix socket 调用 SHE；sandbox 侧直接使用普通 `codex-acp`（UI 显示为 `codex`）即可，不需要把 dws 或钉钉凭据带进容器。Sandboxes 创建页与 Sandbox 工具面板只直接展示 `opencode`、`dsh-minimal`、`dsh-standard`、`codex` 四个常用 Agent 镜像，其余 recipe 收进可滚轮的“更多 Agent 镜像”下拉菜单。

安装命令只在容器内执行，并写入可写 bind mount：

```text
/home/agent/.local
```

不会写入只读 rootfs。容器命令：

```sh
npm install -g --prefix /home/agent/.local <pkg>@<version>
command -v <binary>
exec sleep infinity
```

这解决了“创建完 sandbox 里面没有 agent”的即时需求，同时保持：

- 版本固定；
- 不使用 `latest`；
- 不在宿主执行；
- 不接触宿主凭据；
- 安装和验证结果可通过 broker exec 审计；
- 镜像仍是最终可替换的 recipe 载体。

生产级方案仍应把同样的安装步骤固化到 Docker image，并锁定 image digest。

当前预构建镜像构建器已在实际 PWA/companion 中实现。以下细节是本轮审计后修正的：

- 验证容器必须显式设置 PATH，否则 Debian / Node 官方镜像的登录 shell `/etc/profile` 会重置 PATH，产生“binary 不存在”的假阴性；
- 预构建镜像不能把 Agent 只装到 `/home/agent`：sandbox 会用持久 home 挂载覆盖该路径，必须安装到 `/opt/she/agents/<id>/<version>` 并在 `/usr/local/bin/<binary>` 暴露命令；
- 验证容器会用空 tmpfs 覆盖 `/home/agent` 模拟真实 sandbox；只存在于镜像 home 层的 binary 会被正确判为不可用；
- 验证不仅执行 `command -v`，还会用可写 `HOME=/tmp` 执行 `<binary> --version`；
- npm 11+ 默认可能跳过包生命周期脚本，安装脚本会特性检测并只对受审 recipe 包启用 `--allow-scripts`；
- 不可只依赖 `command -v`；Hermes 与 ZCode 有额外运行时/网络限制，见 `docs/AGENT-IMAGE-BUILD.md`。

## 5. 预构建镜像示例

```dockerfile
FROM node:24-bookworm

RUN apt-get update \
 && apt-get install -y --no-install-recommends git curl ca-certificates \
 && rm -rf /var/lib/apt/lists/*

# 必须锁定 agent 版本；此包名和版本需由 recipe 维护者审核
RUN npm install -g your-agent-package@1.2.3

RUN useradd --create-home --uid 1000 agent
USER agent
WORKDIR /workspace

CMD ["sleep", "infinity"]
```

构建：

```sh
docker build -t she-agent-example:1.2.3 .
docker image inspect she-agent-example:1.2.3 --format '{{index .RepoDigests 0}}'
```

首次使用时用户在 Sandboxes 选择 `she-agent-example:1.2.3`，或填 `名称@sha256:<digest>`。
`docker digest` 比 tag 更适合作为生产默认值。

## 6. 可选：受审计的一键构建

如果后续要让 PWA 生成镜像，应由 broker 而不是 companion 执行 Docker：

1. 用户选择 recipe 并确认构建；
2. companion 把 recipe 和 Dockerfile 交给受信 broker job；
3. broker 创建临时 build context，仅允许 recipe 白名单内指令；
4. 构建结束后返回本地 image ID/digest；
5. 用户确认后才把新镜像用于 sandbox；
6. 构建日志、退出码、镜像名和 digest 进入审计记录；
7. 失败不覆盖现有镜像，不自动删除用户已有镜像。

这一阶段仍需：

- 锁定基础镜像 digest；
- 锁定 npm/PyPI 包版本；
- 可选 registry mirror；
- 网络代理/白名单；
- SBOM/漏洞扫描；
- 失败回滚；
- 不在 build args 中放 secret。

## 7. 与 worker 的关系

当前第一版闭环：

```text
Chat 选择 agent instance
  → Task(agentId, agentSessionId, sandboxName)
  → worker 按 agentId 解析 host/sandbox adapter
  → sandbox OpenCode loopback endpoint
  → /workspace 内执行 prompt
  → AgentSession 保存 externalSessionId
```

规则：

- OpenCode recipe 安装后自动执行 `opencode serve --service --hostname 0.0.0.0 --port 4096`；
- broker 只发布 `127.0.0.1:<随机端口>`，不发布公网端口；
- 推荐一个 sandbox 只运行一个主要 agent；
- host OpenCode 与 sandbox OpenCode 使用不同实例 id；
- 多 agent 默认通过多个 sandbox 实现隔离，再由 SHE 统一编排；
- 未知 agent/镜像不会自动注册为 worker；
- OpenCode/Qwen/dsh 等受支持 runtime 在 model-proxy 模式下由 broker 写入非 secret provider 配置；其他 agent 或 egress 模式仍需在 sandbox 内配置，SHE 不复制宿主 secret；
- 旧 sandbox 若没有 agentRuntime 端口元数据，需要重建或后续显式升级。

路线：

```text
Agent Runtime Recipe
  → sandbox 中自动运行 agent server
  → broker 发布 loopback endpoint
  → runtime agent registry + health
  → Chat/Task target
  → worker 按 target 路由
  → AgentSession 复用/恢复
  → 多 sandbox agent 协同
```

## 7.1 Driver 模块边界

```text
apps/control-plane/src/agent-runtime-manager.ts
  Agent Registry / registration persistence / host runtime / routing

apps/control-plane/src/agent-runtime/driver.ts
  SandboxAgentRuntimeDriver contract

apps/control-plane/src/agent-runtime/opencode-driver.ts
  OpenCode HTTP runtime + service credential + /api/model diagnostics

apps/control-plane/src/agent-runtime/qwen-code-driver.ts
  Qwen Code command runtime + broker exec diagnostics

apps/control-plane/src/agent-runtime/dsh-driver.ts
  dsh ACP sidecar runtime

apps/control-plane/src/agent-runtime/dsh-command-driver.ts
  legacy dsh headless command runtime

apps/control-plane/src/agent-runtime/kimi-driver.ts
  Kimi Code ACP sidecar runtime + model-proxy / minimal-preset diagnostics

apps/control-plane/src/agent-runtime/mcode-driver.ts
  MiniMax Code (MCode) ACP sidecar runtime + model-proxy diagnostics
```

新增 agent 时应新增 driver 与 recipe，而不是继续在 manager 中增加大段 `if (kind === ...)`。

## 8. 验收

- [x] Node full / Ubuntu / slim / Alpine 的 shell/工具差异有文档；
- [x] agent/bridge recipe 与 sandbox exec（Kimi ACP no-subagent、MCode ACP standard + MCode ACP no-subagent；移除 Kimi SHE minimal）；
- [x] recipe capability 标签：chat-routable / install-only / bridge-only；
- [x] 安装到 `/home/agent/.local`，不写只读 rootfs；
- [x] PWA 创建时选择 recipe、卡片内安装/验证/执行命令；
- [ ] image digest 锁定与预构建镜像发布；
- [x] Qwen Code command-mode AgentRuntimeDriver（headless stream-json / --session-id / --resume）；
- [ ] Qwen Code model discovery 和 auth 配置向导；
- [x] dsh command-mode AgentRuntimeDriver（headless one-shot）；
- [x] dsh-web-service HTTP/SSE runtime 已下线（2026-12-15 移除 recipe、web adapter 与 HTTP driver 分支）；
- [x] dsh ACP sidecar runtime（长驻 stdio ACP、session/resume/cancel/model discovery、Team MCP、UDS tunnel）;
- [x] broker 为 dsh `headless/acp` 两个 profile 写入 model-proxy provider（acp-minimal 复用 acp profile + overlay）；
- [x] PWA recipe：dsh ACP sidecar runtime-worker 镜像与 sidecar 资产构建；
- [x] PWA recipe：`dsh-acp-minimal` 变体（minimal launcher + overlay 镜像内固化）与真实 Docker E2E（prompt/Team MCP/cancel/restart-resume，工具面仅 bash + MCP）；
- [x] 同一 dsh ACP sidecar 内 standard/minimal 双后端按 `agentPreset` 路由；PWA Agents 页可设置 Agent 默认模式、Chat 新会话可覆盖、Connector 可设默认并以 `/mode` 管理；真实 Docker E2E mixed-mode 与重启恢复验证（minimal=['bash'] / standard=23 tools）；
- [x] Qwen Code 0 ACP sidecar：session-scoped Team MCP token、默认 2 路 session 并发、串行回退；
- [ ] DingTalk/Feishu → dsh ACP Secretary → `team_delegate_task` 的真实端到端验收；
- [ ] dsh ACP 更多交互类型（当前 permission interaction）；
- [ ] Hermes ACP process transport；
- [x] Kimi Code ACP AgentRuntimeDriver + 官方 `[tools]` no-subagent 策略 + 多路由 model-proxy writer（本地真实 `kimi acp` 与 Docker E2E 验证 Agent/AgentSwarm 消失、其它工具与 MCP 保留；镜像构建、Team MCP、并发、cancel、restart-resume 全部通过）；
- [x] MiniMax Code (MCode) ACP AgentRuntimeDriver + 多路由 custom_provider model-proxy writer（本地真实 `mcode acp` 与 Docker E2E 通过，含 PTC Team MCP、并发、cancel、restart-resume；`mcode-acp-no-subagent` recipe 已接入并锁 0.8.8，tool schema 断言 `task`/`task_append` 消失）；
- [x] Claude Code ACP AgentRuntimeDriver + `claude-code-acp` recipe/worker image + 单路由 Anthropic Messages model-proxy writer（`model`/`availableModels` 多模型列表与 SHE 切换；真实 Docker E2E 使用 mock Anthropic 服务通过 prompt/Team MCP/cancel/restart-resume/并发/model list+switch；真实 GLM 账号与多路由全链路待验收）；
- [x] OpenAI Codex ACP AgentRuntimeDriver + `codex-acp` recipe/worker image + 单路由 OpenAI Responses model-proxy writer（`model_catalog_json` 多模型目录、官方 base instructions、`review_model`、SHE 模型切换；Codex App Server bridge、configOptions/model、Team MCP namespace 注入、cancel、restart-resume、并发与 model list+switch E2E 覆盖）；
- [ ] ZCode AgentRuntimeDriver（等待官方 ZCode runtime 分发与认证边界确认）；
- [ ] 新增 recipe 不需要修改 broker 核心逻辑；
- [ ] 镜像必须可追溯到固定 digest；
- [ ] secret 不进入 Dockerfile、build args、镜像层或日志；
- [x] OpenCode sandbox agent 自动启动并通过 loopback endpoint 注册；
- [x] Chat 可选择 host/sandbox agent 与 AgentSession；
- [ ] 真实 sandbox OpenCode provider 凭据配置向导；
- [ ] 多 agent lane 与并发调度；
- [ ] sandbox 仍使用 broker 的固定路径和受限挂载；
- [ ] 创建失败不留下半成品容器或目录；
- [ ] 不自动猜测未知 agent 的安装包/版本/启动命令。
