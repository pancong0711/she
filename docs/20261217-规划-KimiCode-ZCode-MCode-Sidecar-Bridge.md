# 规划：KimiCode / ZCode / MCode 官方 Harness 的 Sidecar / Bridge 接入

> 日期：2026-12-17 ｜ 状态：结构重构与 R5 Docker E2E 已实施（Kimi/MCode/Qwen/dsh 全矩阵通过；Kimi no-subagent 官方配置、共享 AcpSessionBackend / Sidecar / Driver registry / runtime-worker registry / model-proxy writers 已落地；MCode no-subagent recipe、Qwen close 实测与 ZCode gate 待执行） ｜ 范围：SHE 仓库
> 目标：让 Kimi、GLM（ZCode）、MiniMax（MCode）模型运行在各自官方 harness/agent 上，
> 并把它们作为 SHE 中的 coordinator / worker 使用，保留各模型在官方 harness 上的提示词、
> 工具编排、压缩、session 与权限优化。
>
> 关联文档：
> - `docs/AGENT-RUNTIME-RECIPES.md`
> - `docs/20261217-审核-新Harness适配复用与模块化规划.md`
> - `docs/20261217-复核-KimiCode-MCode-Harness模块化与QwenCode0评估.md`
> - `docs/ADR-0007-agent-runtime-driver.md`
> - `docs/20261216-设计-acp-minimal-profile.md`
> - `docs/20261215-任务-dsh-0.3.0升级与dsh-web下线.md`
> - `docs/AGENT-IMAGE-BUILD.md`
> - `docs/SANDBOX-AGENT-CONFIG.md`
>
> 调研基线（2026-12-17）：
> - `@moonshot-ai/kimi-code@2.10.1`（npm 最新；当前 SHE recipe 仍为 2.8.1）
> - `@minimax-ai/code@0.8.8` / `@minimax-ai/code-acp@0.8.8`
> - `zcode-acp-server@0.118.1`（第三方 ACP bridge） + 官方 ZCode CLI/runtime
> - 现有 SHE ACP sidecar 基线：`@she/agent-dsh`、`@she/agent-qwen-code`

## 0.5 2026-12-17 复核决策覆盖（高于本文早期草稿）

按更新后的独立复核，采用 **官方原味优先 + Worker 自完成**：

- **Worker 自完成**：SHE 普通 worker 应自己完成任务，尽量不在 harness 内部再开 subagent 绕过 SHE Task/Topic/Team 记账；这与“Bash-only minimal 工具面”是两件事。
- **dsh**：`dsh-acp-minimal` 是 dsh 既有常用路线，继续保留，不泛化到其他 harness。
- **Kimi**：没有官方 minimal preset，但有官方 `config.toml [tools] disabled` 配置面。默认 worker recipe 改为 `kimi-acp-no-subagent`，仅禁用 `Agent`、`AgentSwarm`，保留 Kimi 官方其它工具、system prompt、compaction、modes 与 Team MCP；删除首版 SHE 自造 minimal profile / `kimi-acp-minimal` / `SHE_KIMI_AGENT_PRESET`。
- **MCode**：源码有 `agents.default.features.delegation: false` 但公开文档未承诺。先在真实 `mcode acp` 上探针验证并锁版本，通过后才提供 `mcode-acp-no-subagent`；在此之前保持 official standard，不默认宣称。
- **Qwen / ZCode**：未确认公开稳定禁用接口前保持 official standard，不新增 SHE 自造 minimal。
- 不把调用方 `agentPreset` 伪造成已生效；只有官方 ACP 明确支持的 preset/mode 才透传。
- Kimi/MCode/Qwen 的 ACP backend、sidecar、driver 全部纳入共享重构；ZCode 在 R0–R5 完成前继续暂停。

详细缺陷、模块化目标、R0–R5 与验收见 `docs/20261217-审核-新Harness适配复用与模块化规划.md` 与 `docs/20261217-复核-KimiCode-MCode-Harness模块化与QwenCode0评估.md`。本文后续早期草稿中“Kimi 自造 minimal / kimi-acp-minimal”段落均按本节覆盖。

## 1. 结论摘要

1. **三者都采用 ACP-first，不再走有损的 command/headless 主路径。**
   - Kimi Code：官方直接提供 `kimi acp`（stdio ACP），完整覆盖 core/session 方法；首选。
   - MiniMax Code（MCode）：官方直接提供 `mcode acp`（stdio ACP），并发布 `@minimax-ai/code-acp` 启动器；首选 `mcode acp`，不在运行期下载 launcher。
   - ZCode：官方 harness 是 `zcode app-server --stdio` 的内部 JSON-RPC，**没有官方 ACP 入口**；当前需经第三方 `zcode-acp-server` 转 ACP。ACP 依赖不是官方组件，必须单列风险和版本锁定。
2. **“minimal 模式”三家并不对等，不能照搬 dsh 的 overlay 结论。**
   - Kimi：**不做 SHE 自造 minimal/agent profile**。官方没有 minimal preset；worker 自完成改为官方 `config.toml [tools] disabled = ["Agent", "AgentSwarm"]`，保留官方其它工具、system prompt、compaction、modes 与 Team MCP。默认 worker recipe 改为 `kimi-acp-no-subagent`；首版 `minimal-profile.ts` / `kimi-acp-minimal` 撤出并在 R0 删除。
   - MCode：**没有公开 minimal 工具面**。`--mode lightweight` 不是编码最小面；源码有 `agents.default.features.delegation:false`，但未在公开 README 承诺。先在真实 `mcode acp` 探针验证后，才可提供 `mcode-acp-no-subagent`；验证前只做官方 standard。
   - ZCode：**没有官方 minimal 工具面**。`plan/build/edit/guarded/yolo/auto` 是计划/权限模式，不等于 dsh 的工具面精简。其 `toolDenylist` 可按工具名删减，但当前经 bridge 暴露为进程级 `ZCODE_DISALLOWED_TOOLS`（无通配符、工具名强版本相关），只能作为后续可选能力，且需双 bridge 进程才能同时提供 standard/minimal。
3. **Team MCP 三条线都可用 HTTP MCP 注入。**
   - Kimi：`mcpCapabilities.http=true`，`session/new` / `session/resume` 接受 `mcpServers`，实测可用。
   - MCode：ACP schema 接受 `http`/`sse` MCP server（`{name,type,url,headers}`），`mcpCapabilities.http=true`。
   - ZCode：`zcode-acp-server` 已把客户端 `mcpServers` 转发给 `zcode app-server`，`mcpCapabilities.http=true`、`sse=false`。
   - SHE 统一做法：每条 sidecar 内起 loopback MCP listener，按 AgentSession 下发一次性 bearer token，通过 `session/new` / `session/resume` 注入 `she_team`，不把权限判断放进 sandbox。
4. **model-proxy 能力并不对等。**
   - Kimi：已有 `configureKimi` writer（`~/.kimi-code/config.toml`，`provider=openai`、`api_key_env=SHE_MODEL_PROXY_API_KEY`）。已实测：不需要 Kimi OAuth，配置该 provider 后 `kimi acp` 可 `initialize` / `session/new` 并发现模型。
   - MCode：支持 BYOK custom provider 和 `--api-key-env`，但 SHE 尚无 writer；需先做一次真实 CLI 取证，确认 `$MINIMAX_DATA_DIR/config.yaml` 的 `custom_provider`/默认模型写法或 `mcode provider add` 非交互行为。
   - ZCode：官方 GLM Coding Plan 账号与凭据在 `~/.zcode/v2`，是否可由 host model-proxy 替代需专项验证；首版建议按 `sandbox-native-account` 边界接入并明确告警，不伪装成 managed/host-only。
5. **最大外部阻塞是 ZCode 官方 runtime 的获取与分发。**
   - 官方 ZCode CLI 不通过 npm 发布独立 runtime（`zcode-acp-server` 从桌面 app bundle / PATH / `ZCODE_BIN` 查找）。
   - 在确认可合法、可复现地在 Linux worker image 内安装/挂载官方 ZCode runtime 之前，ZCode 只能做 **bridge-only + 用户自带 runtime/凭据**，不能进入“开箱即用 recipe”推荐序列。
6. **并行线策略：本轮新开 harness 接入线，不改代码优化线正在改的共享核心文件。**
   - 先在新 adapter 包、新脚本、新 recipe、新文档内闭合；涉及 `agent-runtime-manager.ts`、`agent-capability-profile.ts`、`packages/agent-runtime`、`packages/control`、`packages/protocol` 的注册缝隙，做成极小的“接线 PR”，在优化线冻结/合并后 rebase 合入。

## 2. 调研结论

### 2.1 Kimi Code（Moonshot）

| 项目 | 结论 |
|---|---|
| 官方包 / 入口 | `@moonshot-ai/kimi-code@2.10.1`，bin `kimi`，Node engine `>=24.15.0` |
| ACP 入口 | 官方 `kimi acp`（stdio NDJSON） |
| ACP 能力 | `loadSession=true`；`session/list/resume/close/delete/fork/additionalDirectories`；`mcpCapabilities.http/sse`；`promptCapabilities.image/embeddedContext`；`session/set_mode`、`session/set_config_option`、`session/set_model`；permission 走 `session/request_permission` |
| 会话控制 | 原生 `session/resume`（无历史重放）、`session/close`、cancel；session 持久化在 `$KIMI_CODE_HOME` |
| 模型发现 / 切换 | `session/new` 返回 `configOptions`（`model`、`thinking`、`mode`）；模型列表来自 `config.toml` provider/models；支持 `session/set_config_option` 与 `session/set_model` |
| 权限模式 | ACP modes：`default` / `plan` / `auto` / `yolo`；`session/request_permission` 返回审批 |
| MCP | `session/new` / `session/resume` 接受 `http`/`sse`/`stdio` MCP；`http` 已实测 |
| Worker no-subagent 策略 | **默认 `kimi-acp-no-subagent`**：通过官方 `config.toml [tools] disabled = ["Agent", "AgentSwarm"]` 禁委派；保留官方其它工具/system prompt/compaction/modes/Team MCP。`TaskList`/`TaskOutput`/`TaskStop` 不属 subagent 派发，不一并禁用 |
| Minimal / preset 策略 | 不交付 SHE 自造 minimal；官方无 minimal preset。仅当 Kimi 官方 ACP 明确提供 preset 接口时再评估原样透传 |
| 实测注意 | `kimi acp` 不转发根命令 `--agent-file`/`--agent`；项目级 `agent.md` 优先级可覆盖 User 级，因此用官方 `[tools]` 配置而非自写 profile。`kimi-acp-no-subagent` 需真实 ACP 抓 tool schema 验证与 Project 级 agent 文件隔离 |
| Model proxy / 官方配置 | `configureKimi` 合并 managed she-proxy 与模型别名，`api_key_env=SHE_MODEL_PROXY_API_KEY`；并新增幂等 `[tools]` 合并：保留用户 `enabled/disabled`，确保 `Agent`/`AgentSwarm` 在 disabled 中，不产生重复 TOML 表 |
| 并发 | 需 spike 验证跨 session 并发；同一 session 活跃 turn 期间会出现 `turn.agent_busy`，sidecar 需映射为 conflict/retryable |

### 2.2 MiniMax Code（MCode）

| 项目 | 结论 |
|---|---|
| 官方包 / 入口 | `@minimax-ai/code@0.8.8`，bin `mcode`；ACP 启动器 `@minimax-ai/code-acp@0.8.8`；Node `>=22.19 <23 || >=24 <27`（Node 23 不支持） |
| 安装注意 | 需要原生 `better-sqlite3`，必须允许 `@minimax-ai/code` 与 `better-sqlite3` 的 install scripts；worker 镜像安装时要显式 `--allow-scripts` 并做启动 smoke |
| ACP 入口 | 官方 `mcode acp`（stdio NDJSON）；worker 镜像应直接装 `@minimax-ai/code` 调 `mcode acp`，不要在运行期经 `npx @minimax-ai/code-acp` 自引导下载 |
| ACP 能力（源码核对） | `loadSession=true`；`sessionCapabilities.list/fork/resume/close`；`mcpCapabilities.http/sse`；`promptCapabilities.image=true,audio=false,embeddedContext=false`；modes `default/plan`；configOptions `permissionMode/model/thinkingEffort/contextWindow`；扩展 `session/set_model`；metadata 声明 promptQueueing、sideQuestion |
| 会话控制 | ACP session 创建是 lazy（首次 prompt/load/resume 才物化）；`session/resume`、`session/close`、`session/cancel`；持久化在 `$MINIMAX_DATA_DIR`（默认 `~/.minimax`） |
| 权限模式 | ACP 可用 `configOptions` 设置 `permissionMode`（smart/full/off 等），工具审批通过 `session/request_permission`；`plan` 作为 mode |
| MCP | ACP `session/new` 接受 `http` / `sse` MCP server 与 headers；适合注入 `she_team` HTTP MCP |
| Worker no-subagent 候选 | 源码存在 `agents.default.features.delegation: false`（`configs/data-minimal.yaml` 使用同一结构），但 README 未公开承诺；先真实 `mcode acp` 探针确认 `task`/delegation 工具消失且 PTC/Team MCP/compaction/restart resume 正常，再决定是否提供 `mcode-acp-no-subagent` |
| Minimal | **无公开 minimal 工具面**。`--mode lightweight` 不能作为编码 minimal；验证前只做官方 standard，不作为功能缺口 |
| 模型 / provider | 支持 custom provider（`custom_provider` / `mcode provider add --base-url --api-format openai-completions --model --api-key-env`）；ACP 返回 models catalog，可 `session/set_model` |
| Model proxy | 尚无 SHE writer；需先验证 MCode 在 `custom_provider + api_key_env` 下不要求 MiniMax OAuth，并确认 `$MINIMAX_DATA_DIR/config.yaml` 的最小写法 |
| 其他 | 包体积较大（约 97MB 未解压依赖），镜像资源与启动时延需计入验收 |

### 2.3 ZCode（GLM / Zhipu）

| 项目 | 结论 |
|---|---|
| 官方 harness | 官方 ZCode CLI / desktop bundle；headless 入口是内部 JSON-RPC `zcode app-server --stdio` |
| ACP 入口 | **非官方**：`zcode-acp-server@0.118.1`（william0wang/zcode-acp，Apache-2.0，第三方社区项目）把 `zcode app-server` 翻译成 ACP |
| 运行时依赖 | `zcode-acp-server` Node `>=24`；官方 ZCode CLI 需 Node `>=22.16`；CLI 可执行文件从 `ZCODE_BIN`、PATH 或桌面 app bundle 查找；凭据位于 `~/.zcode/v2/config.json`（或 `ZCODE_HOME`） |
| ACP 能力（源码核对） | `loadSession=true`；`sessionCapabilities.list/resume/fork`（无 close/delete）；`promptCapabilities.image/embeddedContext=true`；`mcpCapabilities.http=true, sse=false`；configOptions `model/mode/thought`；`session/set_mode`、`session/set_config_option`；无 `session/set_model`；权限通过 `session/request_permission`（SHE 不宣告 elicitation.form 即可走 permission 分支） |
| 模式 | `plan / build / edit / guarded / yolo / auto` 是计划与权限模式，**不是** minimal 工具面 |
| Minimal | 无官方 minimal；`zcode-acp-server` 的 `ZCODE_DISALLOWED_TOOLS` 会转成后端 per-session `toolDenylist`，但配置在进程级、无通配符、依赖精确工具名；若要 standard/minimal 共存需双 bridge 进程，首版不做 |
| Model proxy | 首版按 sandbox-native ZCode account 边界处理。bridge 会把 GLM key 注入子进程；能否改为 host model-proxy / 自定义 base URL 必须单独立项验证，未验证前不能标注 managed |
| 分发阻塞 | 官方 ZCode runtime 没有独立 npm 包；不能假设 sandbox 可自行安装。没有官方 runtime 的镜像只能标 `bridge-only`，不能伪装成 chat-routable |

## 3. 目标架构

### 3.1 统一形态

```text
SHE control-plane
  └─ SandboxAgentRuntimeDriver（新的 kind：kimi / mcode / zcode）
       └─ broker Unix socket / loopback HTTP
            └─ sandbox 内 SHE runtime sidecar（复用 RuntimeSidecarServer + RuntimeHttpAdapter）
                 ├─ Harness ACP child process
                 │    Kimi  : kimi acp
                 │    MCode : mcode acp
                 │    ZCode : zcode-acp server --backend zcode
                 │            └─ 官方 zcode app-server --stdio
                 └─ loopback Team MCP listener（按 session token 路由 tools.host-mediated）
```

复用现有 shared 部件，不复制 ACP 传输与事件队列：

- `packages/agent-runtime/src/acp-transport.ts`：spawn、initialize、NDJSON 请求关联、关闭；
- `packages/agent-runtime/src/acp-protocol.ts`：permission options、stop reason、`session/update` → `AgentEvent`；
- `packages/agent-runtime/src/sidecar.ts`：`RuntimeSidecarServer`、HTTP/NDJSON runtime 协议；
- `packages/agent-runtime/src/event-queue.ts`、`session-store.ts`、`concurrency` limiter；
- Team MCP：沿用 dsh/Qwen 的“sidecar 本地 HTTP MCP + session bearer token”模式。

### 3.2 各 harness 的 ACP 适配差异

| 能力 | Kimi (`kimi acp`) | MCode (`mcode acp`) | ZCode (`zcode-acp-server`) |
|---|---|---|---|
| initialize | 1；完整 core/session | 1；含 models/扩展 metadata | 1；`mcpCapabilities.http=true` |
| 新建 | `session/new`（带 `cwd`、`mcpServers`） | `session/new`（lazy，带 `mcpServers`） | `session/new`（lazy placeholder） |
| 恢复 | `session/resume`（无重放） | `session/resume` | `session/resume` / `session/load` |
| 关闭 | `session/close` | `session/close` | 无 close（需 best-effort 本地清理） |
| 模型列表 | `configOptions.model.options` | 响应 `models` catalog / configOptions | `configOptions.model` + `_meta.zcode` |
| 模型切换 | `session/set_config_option(id=model)` 或 `session/set_model` | `session/set_model` 或 `session/set_config_option` | `session/set_config_option(id=model)` |
| 权限模式 | `modes: default/plan/auto/yolo`；`session/set_config_option(id=mode)` | `modes: default/plan`；configOption `permissionMode` | `modes: plan/build/edit/guarded/yolo/auto`；`session/set_mode` |
| permission 反向调用 | `session/request_permission` | `session/request_permission` | `session/request_permission`（不主动宣告 elicitation） |
| Team MCP | HTTP 注入已验证 | HTTP 注入 schema 已核对，待真机验证 | HTTP 注入，`sse=false` |
| cancel | `session/cancel` 通知 | `session/cancel` 通知 | `session/cancel` 通知 |
| 并发 | 待 spike 验证跨 session | 待 spike 验证跨 session | 待 spike 验证跨 session |

事件映射要求（三家共用）：

- `agent_message_chunk` → `text-delta`
- `agent_thought_chunk` → `reasoning-delta`
- `tool_call` / `tool_call_update` → `tool-call`（保留 tool name hint，按 toolCallId 关联）
- `usage_update` → `usage`
- 子进程 stderr 只入 bounded 诊断，不泄漏 session token / provider key
- 错误映射：`authRequired` → 可诊断认证错误；`requestCancelled` → cancelled；进程退出 → `unavailable` + retryable

### 3.3 Minimal / Agent 预设策略

**统一原则（复核后）**：官方原味优先 + Worker 自完成。Worker 禁 subagent 与 Bash-only minimal 工具面分开处理：优先使用官方配置关闭委派，保持官方 prompt/普通工具/压缩/modes；只有官方明确提供 minimal/preset 接口时才原样透传。Worker no-subagent 策略不进入共享 ACP backend，由 recipe / 官方配置 writer / sandbox 策略层实现。dsh-acp-minimal 仅保留为 dsh 既有路线。

| Harness | 首版策略 | 实现位置 |
|---|---|---|
| dsh（现状） | `acp-minimal` overlay，已上线 | 不改（dsh 既有路线，不泛化） |
| Kimi | **默认 `kimi-acp-no-subagent`**：官方 `config.toml [tools] disabled=["Agent","AgentSwarm"]` 禁委派，保留官方其它工具/prompt/压缩/modes/Team MCP；删除 SHE 自造 minimal/profile | 删除 `minimal-profile.ts`/`kimi-acp-minimal`；配置 writer 合并 `[tools]`；真实 ACP tool schema 验证 |
| MCode | 官方 standard；源码 `agents.default.features.delegation:false` 先做真机探针；通过后才提供 `mcode-acp-no-subagent`，否则不宣称 | 探针 + 锁版本 + 配置契约测试；诊断不夸大 |
| ZCode | 官方 standard 模式；`toolDenylist` 仅记录为后续实验项，需双 bridge + 版本工具名矩阵 | 保持暂停；R5 后再评估 |

Kimi 模式切换限制：
- ACP 没有会话级“选 Agent Profile”参数，`kimi acp` 也不转发根命令 `--agent` / `--agent-file`。
- 复核后不再实现 Kimi 自造 minimal：不写 home agent profile、不建 `kimi-acp-minimal`。Kimi 默认 worker recipe 通过官方 `config.toml [tools] disabled` 禁 `Agent`/`AgentSwarm`，不隐藏其它工具、不改 system prompt。共享 backend 不得把调用方 `agentPreset` 伪造成已生效。

### 3.4 Team MCP 注入

每个 sidecar 启动时：

1. 在 `127.0.0.1:0` 启动 HTTP MCP listener（`she_team`），只接受带有效 session token 的请求；
2. `createSession` 生成待绑定 token，在 `session/new` 的 `mcpServers` 中传：
   ```json
   {
     "name": "she_team",
     "type": "http",
     "url": "http://127.0.0.1:<port>/mcp",
     "headers": [{ "name": "Authorization", "value": "Bearer <one-time-session-token>" }]
   }
   ```
3. 会话创建成功后把 token 绑定到 sessionId；`resume` 时撤销旧 token、生成新 token 并随 `session/resume` 重新注入；
4. 工具调用检查 token → sessionId → 当前 active prompt 的 `context.requestTool`，等宿主返回；
5. `dispose` / cancel / 进程退出时撤销 token。

Kimi/MCode 等 harness 的 Team MCP 统一通过 `session/new` / `session/resume` 的 HTTP `mcpServers` 注入；不通过改写官方工具 allowlist 实现。worker/coordinator 的 Team 工具策略仍由 host 侧 `teamToolsPolicy` 控制。

### 3.5 Model proxy 与认证边界

| Harness | 首版认证/模型代理方案 | 验收 |
|---|---|---|
| Kimi | 升级 `configureKimi` 为**可合并 writer**：在 `~/.kimi-code/config.toml` 中管理 `providers.she-proxy` 与模型别名，`api_key_env=SHE_MODEL_PROXY_API_KEY`；保留已有 OAuth/其他 provider；仅在无默认模型时设置 `default_model`。诊断显示 `host-model-proxy` | 真实容器内 mock provider：模型列表出现、prompt 可调、模型可切换、无 raw key 落盘 |
| MCode | 新增 `configureMcode`：先通过真实 CLI 取证确定 `$MINIMAX_DATA_DIR/config.yaml` 的 custom provider 写法（或调用官方 `mcode provider add --api-key-env`），写入 `openai-completions` 路由与默认模型；确认无 MiniMax OAuth 也能启动 ACP | mock provider 下 `mcode acp` 可 session/new + models + prompt；镜像安装脚本通过 `--allow-scripts` 校验 native sqlite |
| ZCode | 若无法验证官方 runtime 的 host-model-proxy 路径，首版归类 `custom` / `sandbox-native-account`，明确要求专用 ZCode 账号、隔离 sandbox 与 egress 策略；不复制宿主 `~/.zcode` 到共享 worker | 诊断只报告真实边界；不把 ZCode 标记 managed；model-proxy 支持另立 gate |

### 3.6 Sidecar 端口、入口与状态文件（建议）

现有 sidecar 端口：4100 qoder、4101 opencode、4102 qwen-code-0、4103 dsh。建议新增：

| Harness | kind | containerPort | sidecar 入口 | session 状态文件 |
|---|---|---|---|---|
| Kimi | `kimi` | 4104 | `she-kimi-sidecar-start` | `/home/agent/.local/state/she/kimi-sessions.json` |
| MCode | `mcode` | 4105 | `she-mcode-sidecar-start` | `/home/agent/.local/state/she/mcode-sessions.json` |
| ZCode | `zcode` | 4106 | `she-zcode-sidecar-start` | `/home/agent/.local/state/she/zcode-sessions.json` |

每个 sidecar 默认监听 `0.0.0.0:<port>`，由 broker 仅发布 `127.0.0.1` 随机端口或 UDS 隧道；内部 Team MCP 监听 `127.0.0.1:0`。

## 4. 与代码优化线的并行约束

当前工作区已有一条“代码优化”线修改了共享核心与 control-plane 文件（如 `agent-runtime-manager.ts`、`agent-capability-profile.ts`、`driver.ts`、`task-runner.ts`、`topic-queue.ts`、`packages/protocol` 等）。本接入线必须按以下规则避免冲突：

### 4.1 新线先做的“零冲突区”

- 新增 adapter 包：
  - `packages/adapters/agent-kimi/`
  - `packages/adapters/agent-mcode/`
  - `packages/adapters/agent-zcode/`
- 新增 sidecar 构建脚本与 runtime asset：
  - `scripts/build-kimi-runtime-asset.sh`
  - `scripts/build-mcode-runtime-asset.sh`
  - `scripts/build-zcode-runtime-asset.sh`
  - `scripts/build-kimi-worker-image.sh`
  - `scripts/build-mcode-worker-image.sh`
  - `scripts/build-zcode-worker-image.sh`
  - `scripts/e2e-kimi-sidecar.mjs` / 扩展 `scripts/e2e-runtime-sidecars.mjs`（后者的修改延后）
- 新增 recipe 条目、构建器分支、文档与测试夹具（由本线独占合并）。

### 4.2 必须与优化线协调的“接线区”

| 文件/模块 | 需要的改动 | 协调策略 |
|---|---|---|
| `apps/control-plane/src/agent-runtime-manager.ts` | 注册三个 driver、`driverFor` 解析、`agentPreset` 白名单（如做 Kimi minimal 双模式） | 等优化线冻结后只加 import + map，不改 manager 其他逻辑；或抽 `agent-runtime/driver-registry.ts` 减小冲突 |
| `apps/control-plane/src/agent-runtime/agent-capability-profile.ts` | `supportsHostMediatedTeamTools` 增加 `kimi/mcode/zcode` | 单行/小函数改动，最后 rebase 合入 |
| `apps/control-plane/src/agent-runtime/driver.ts` | 仅当需要新增能力字段时才改；优先复用现有契约 | 首版不改 |
| `packages/protocol` / `packages/agent-runtime` | 优先复用现有 capability / `agentPreset` 字段；不为单个 harness 加协议字段 | 首版不改 |
| `apps/broker/src/agent-model-proxy-config.ts` | 升级 `configureKimi`、新增 `configureMcode` | 该文件当前未被优化线改动（基线），但仍按小 PR 独立合入 |
| `apps/companion/sandbox-agent-recipes.mjs` / `sandbox-agent-image-build.mjs` | 新 recipe、worker spec、launcher | 在独立分支完成，合入前 rebase |
| PWA Agents/Sandbox 展示 | 只在 recipe/driver API 稳定后补；避免与前端优化线交叉 | 放到最后阶段 |

### 4.3 分支与合并建议

- 从被接受的基线（`main` 或优化线最终合入点）新开独立 worktree/branch：`feat/official-harness-sidecars`。
- 当前 dirty 优化工作区不直接改；本线只新增文件，先在新 worktree 开发。
- 提交切分：
  1. `docs: plan official harness sidecar/bridge integration`（本文件）
  2. `test: add harness ACP protocol fixtures`（mock ACP child / mock provider，不依赖共享单测改文件）
  3. 按 harness 拆 PR：Kimi → MCode → ZCode
  4. 最后一个小 PR 接线 control-plane capability/manager 与 PWA recipe 展示。

## 5. 任务规划

### P0：先做 spike，关掉不确定性（建议 2–3 天）

| ID | 任务 | 产出 / 验收 |
|---|---|---|
| P0-1 | Kimi ACP 全链路 spike | 用 mock OpenAI provider 验证：`kimi acp` initialize / session/new / prompt / cancel / resume-after-restart / model list & switch / HTTP MCP Team tool / 并发；官方标准工具面与提示词不做 SHE 改写 |
| P0-2 | MCode ACP 全链路 spike | 安装 `@minimax-ai/code@0.8.8`（含 native sqlite）后验证：`mcode acp` 的 session/new/load/resume/close、HTTP MCP、模型 catalog 与 `session/set_model`、permission 往返、并发；确认 `custom_provider + api_key_env` 无 OAuth 可运行，并抓取正确 config.yaml 形状 |
| P0-3 | ZCode 可行性 gate | 确认：官方 ZCode runtime 是否可在 Linux worker image 中合法分发/离线获取；`ZCODE_BIN` 挂载方案；`zcode-acp-server@0.118.1` 锁定；HTTP MCP 注入；permission/mode；以及 host model-proxy 是否可行 |
| P0-4 | 运行资源基线 | 固定 Node 24 base、镜像体积、内存、启动时间、npm scripts allowlist；确认 Kimi/ MCode / ZCode 的 Node engine 与 `engine-strict` 策略 |
| P0-5 | 统一 mock harness 夹具 | 可复用的 mock ACP child + mock OpenAI provider，能抓取实际 tool schema、请求 model、MCP 调用与 permission；供三家回归 |

**P0 退出条件**：P0-1、P0-2 通过；P0-3 给出明确结论（可打包 / 仅自带 runtime / 暂缓）。

### P1：通用 ACP sidecar 底座（不碰优化线）

| ID | 任务 | 文件建议 | 验收 |
|---|---|---|---|
| P1-1 | 复用 shared ACP helper，提供三家共用的 sidecar 模板 | 各 adapter 内 `backend.ts`、`runtime-sidecar.ts`、`mcp-server.ts`、`bin.ts` | 不修改 dsh/qwen 实现；每个 adapter 可独立 bundle |
| P1-2 | Permission / event / usage 映射一致性测试 | `packages/adapters/agent-*/tests/` | 与 dsh 对齐：text/reasoning/tool-call/usage/permission/cancel/error |
| P1-3 | 重启恢复协议测试 | 各 adapter `tests/runtime-sidecar.spec.ts` | sidecar 重启后 session/resume 成功并重新注入 Team MCP token |
| P1-4 | 安全与脱敏测试 | token / provider key 不进入 argv/stderr/错误；session token 撤销 | 测试通过，日志无敏感值 |

### P2：Kimi ACP 接入（优先，最快闭环）

| ID | 任务 | 文件建议 | 验收 |
|---|---|---|---|
| K1 | `@she/agent-kimi` backend | `packages/adapters/agent-kimi/src/backend.ts` | 支持 initialize、session create/resume/close、prompt stream、cancel、permission、model list/override、usage；复用 `AcpProcessTransport` |
| K2 | Kimi Team MCP + sidecar | `mcp-server.ts`、`runtime-sidecar.ts`、`bin.ts` | `kimi acp` 接受 HTTP MCP，session token 绑定/撤销；capabilities 声明 `tools.host-mediated`、`models.list`、`models.prompt-override` |
| K3 | Kimi worker no-subagent 官方配置策略 | `configureKimi` 合并 `[tools].disabled=["Agent","AgentSwarm"]`（幂等、保留用户 enabled/disabled）；默认 recipe `kimi-acp-no-subagent` | 真实 `kimi acp` tool schema 仅移除 `Agent`/`AgentSwarm`；其它官方工具、Team MCP、compaction、modes 保持；R0 删除 SHE minimal |
| K4 | control-plane driver | `apps/control-plane/src/agent-runtime/kimi-driver.ts` | health/capabilities/diagnostics/models；credential boundary 正确区分 model-proxy 与 sandbox-native |
| K5 | model-proxy writer 升级 | `apps/broker/src/agent-model-proxy-config.ts` 的 `configureKimi` | 保留已有 config，合并 managed provider；真实容器 E2E 无 raw key |
| K6 | recipe + worker image + E2E | `apps/companion/sandbox-agent-recipes.mjs`（默认 `kimi-acp-no-subagent`；纯 standard 如需保留则命名 `kimi-acp-standard`）、`scripts/build-kimi-*`、`scripts/e2e-runtime-sidecars.mjs` | 镜像可构建、health ok、prompt/Team MCP/cancel/restart-resume/并发全通过；tool schema 仅少 `Agent`/`AgentSwarm` |

**Kimi 验收工具面基准**：除官方 `[tools] disabled` 指定的 `Agent`、`AgentSwarm` 外，官方默认工具面、system prompt、compaction、modes 原样保留；只注入 HTTP `she_team` MCP。若提供纯 standard 变体，应使用自解释 recipe 名。

### P3：MCode ACP 接入

| ID | 任务 | 文件建议 | 验收 |
|---|---|---|---|
| M1 | `@she/agent-mcode` backend | `packages/adapters/agent-mcode/src/backend.ts` | 支持 mcode acp 的 session create/resume/close、prompt stream、cancel、permission、models catalog、set_model、configOption（permissionMode 等） |
| M2 | MCode Team MCP + sidecar | `mcp-server.ts`、`runtime-sidecar.ts`、`bin.ts` | HTTP MCP 注入成功；token 与 session 绑定；ACP lazy session 首次物化前不丢 token |
| M3 | model-proxy writer | `agent-model-proxy-config.ts` 新增 `configureMcode` | 通过 spike 得到的稳定写法写入 custom provider + `SHE_MODEL_PROXY_API_KEY`，ACP 模型目录可见 |
| M4 | control-plane driver | `apps/control-plane/src/agent-runtime/mcode-driver.ts` | health/diagnostics 正确提示 native sqlite、auth、model-proxy 状态 |
| M5 | recipe + worker image + E2E | `mcode-acp` recipe、`scripts/build-mcode-*` | 镜像安装脚本显式允许 `@minimax-ai/code,better-sqlite3`；prompt/Team MCP/cancel/restart-resume 通过 |
| M6 | 官方模式与 no-subagent 探针 | 先做真实 `mcode acp` 探针：写 `agents.default.features.delegation:false`，抓 tool schema 确认 `task`/delegation 消失且 PTC/Team MCP/model catalog/compaction/restart resume 正常；未通过前保持 official standard | 通过后锁版本才提供 `mcode-acp-no-subagent`；诊断只展示官方真实模式/configOptions/subagent policy；未声明 `agentPreset` 不写 view |

**MCode 风险控制**：若 P0-2 发现 MCode 的 ACP 不支持跨 session 并发或 MCP 去重/权限异常，则 sidecar 默认 `maxConcurrentPrompts=1` 且能力声明不包含 `prompt.concurrent`，不得虚报。

### P4：ZCode Bridge 接入（条件执行）

> 进入条件是 P0-3 通过“可合法获取并运行官方 ZCode runtime”。否则本阶段只交付 bridge-only 包和文档，不进入推荐序列。

| ID | 任务 | 文件建议 | 验收 |
|---|---|---|---|
| Z1 | `@she/agent-zcode` bridge backend | `packages/adapters/agent-zcode/src/backend.ts` | 启动 `zcode-acp server --backend zcode` 子进程；映射 configOptions/mode/permission/events；处理无 close 的清理语义 |
| Z2 | Team MCP + sidecar | `mcp-server.ts`、`runtime-sidecar.ts`、`bin.ts` | HTTP MCP（不宣告 sse）注入；session token 重注入；ZCode 凭据不进入 SHE 日志 |
| Z3 | runtime 发现与预检 | `scripts/build-zcode-*`、driver diagnostics | 明确 `ZCODE_BIN` 来源、版本矩阵、凭据目录检查；缺失时 fail-closed 并给出可操作提示 |
| Z4 | 认证/模型代理边界 | `agent-model-proxy-config.ts` / driver | 首版明确 `sandbox-native-account`；若 P0-3 证明 host proxy 可行，再新增 writer 并升级为 managed |
| Z5 | 可选 minimal 实验（P4 之后） | 双 bridge 进程 + `ZCODE_DISALLOWED_TOOLS` | 仅在工具名矩阵稳定、真实 E2E 验证后才暴露；否则不做 |
| Z6 | recipe + E2E | `zcode-acp`（bridge-only 或带 runtime 的外部镜像 recipe） | 无官方 runtime 时保持 `bridge-only` / `runtimeStatus` 准确，不注册为 chat-routable |

### P5：SHE 集成、展示与发布

| ID | 任务 | 验收 |
|---|---|---|
| I1 | `agent-runtime-manager` / `agent-capability-profile` 接线 | 三个 kind 健康后进入 Agent Registry；失败不注册、不半成品 |
| I2 | Recipe 推荐顺序与能力标识 | 仅在 E2E 通过后从 install-only/bridge-only 升级为 chat-routable；PWA 显示真实能力 |
| I3 | PWA 诊断 | 显示 runtime version、ACP capabilities、models、Team MCP、认证边界、是否支持 minimal |
| I4 | 文档与 notices | 更新 `AGENT-RUNTIME-RECIPES.md`、`AGENT-IMAGE-BUILD.md`、`SANDBOX-AGENT-CONFIG.md`、`THIRD_PARTY_NOTICES.md`；ZCode 明确第三方 bridge 与官方 runtime 边界 |
| I5 | 回归与发布 | unit/contract + mock ACP + 真实 Docker E2E；`pnpm build` / typecheck / notices / security check 全绿 |

## 6. 验收矩阵

每个 harness 的 chat-routable 升级必须全部通过：

- [ ] 固定包版本、binary、Node version、install scripts allowlist；
- [ ] 镜像构建与 smoke：`--version` + sidecar `/v1/health`；
- [ ] ACP `initialize` 握手成功，runtime capabilities 与真实一致；
- [ ] `session/new`、`session/prompt` 流式 text/reasoning/tool-call/usage；
- [ ] cancel 幂等，终态不可被覆盖；
- [ ] permission 发起 → SHE `interaction-request` → 回答 → agent 继续；
- [ ] sidecar 重启后 `session/resume` 成功且 Team MCP 重新可用；
- [ ] `listModels`、按 prompt/session 切换模型；
- [ ] Team MCP HTTP 注入、token 绑定/撤销、worker/coordinator 工具策略生效；
- [ ] 并发能力按实测声明（未验证不声明 `prompt.concurrent`）；
- [ ] model-proxy 模式下 raw key 不落 sandbox 文件/argv/env 日志；ZCode 若为 sandbox-native 必须明确告警；
- [ ] PWA/Sandbox 诊断不把 unsupported/minimal/install-only 伪装成可用；
- [ ] 失败时不注册 Agent、不产生半成品 Task/Session；
- [ ] 版本漂移测试：mock provider 抓取 tool schema 与 ACP 响应，升级版本时先红。

## 6.5 2026-12-17 复核整合：官方原味优先 + Worker 自完成 + 先修复/复用再扩 harness（R0–R4 已实施，R5 Docker E2E 已通过）

更新后的独立复核（`docs/20261217-复核-KimiCode-MCode-Harness模块化与QwenCode0评估.md`）确认：

- **Worker 自完成策略**：普通 worker 应自己完成任务，避免 harness 内 subagent 绕过 SHE Task/Topic/Team 记账。
  - dsh：继续保留 `dsh-acp-minimal` 既有路线；
  - Kimi：默认 `kimi-acp-no-subagent`，仅通过官方 `config.toml [tools] disabled=["Agent","AgentSwarm"]` 禁委派，保留官方 prompt/其它工具/压缩/modes/Team MCP；删除首版 SHE 自造 minimal profile / `kimi-acp-minimal` / `SHE_KIMI_AGENT_PRESET`；
  - MCode：真实 `mcode acp` 0.8.8 探针已验证 `agents.default.features.delegation:false`（`task`/`task_append` 消失）；`mcode-acp-no-subagent` recipe 待后续接入并锁版本，当前保持官方 standard；
  - Qwen / ZCode：未确认公开稳定接口前保持 standard。
- **先修缺陷**：SH-1~SH-4、KM-1、KM-7 等 P0/P1 项在 R0/R4 修复并补回归。
- **再抽共享底座**：R1 `AcpSessionBackend`（迁 Kimi/MCode/dsh/Qwen）、R2 `AcpRuntimeSidecar` + `SessionTeamMcpHost`、R3 `SidecarSandboxDriver` + registry、R4 runtime-worker registry + model-proxy writer 拆分（含多路由、Kimi `[tools]` 合并、MCode delegation 预留）；Qwen ACP 同轮迁移，`daemon-http` 冻结。
- **ZCode 前置 gate**：R0–R5 完成（Kimi no-subagent / MCode Docker E2E、MCode PTC mock、Qwen close 实测、model-proxy 多路由）后才启动 ZCode；ZCode 只写薄 profile。

完整缺陷表、模块化目标与验收见 `docs/20261217-审核-新Harness适配复用与模块化规划.md`。

## 7. 里程碑与建议顺序

```text
P0 spike（Kimi / MCode 真实可跑；ZCode gate 决策）
  → P1 ACP sidecar 底座
    → P2 Kimi ACP（默认 kimi-acp-no-subagent，官方配置禁委派） ← 最快形成可验证闭环
      → P3 MCode ACP（standard；delegation 探针通过后再评估 mcode-acp-no-subagent）
        → P4 ZCode Bridge（仅在 runtime 可分发时）
          → P5 接线、PWA、E2E、发布
```

**推荐首期发布范围**：
- **可宣称 chat-routable（Docker E2E 通过后）**：Kimi ACP（默认 `kimi-acp-no-subagent`，仅官方配置禁 `Agent`/`AgentSwarm`）、MCode ACP（官方 standard；`mcode-acp-no-subagent` 需探针 gate）。
- **仅 bridge-only / 自带 runtime**：ZCode；直到官方 runtime 分发与 host model-proxy 边界有明确结论。

**不建议做的事**：
- 不把 Kimi/MCode/ZCode 继续做成 `command` one-shot runtime；
- 不把 `lightweight` / `plan` / `yolo` 命名为 minimal，也不为 Kimi/MCode/Qwen/ZCode 自造 agent profile 或 minimal；
- 不在没有真实 E2E 前把三个 recipe 放入推荐顺序；
- 不复制或猜测 ZCode 官方内部协议，坚持在可替换的 ACP adapter 后面；
- 不把官方 ZCode 账号文件或 raw API key 烘进镜像或复制进共享 sandbox。

## 8. 风险与待决策项

| 风险 | 影响 | 缓解 |
|---|---|---|
| ZCode 官方 runtime 无可独立分发的 Linux CLI | ZCode 无法开箱即用；只能挂载/自带 runtime | P0-3 gate；提供 bring-your-own-image 说明；bridge-only 不伪装完整 agent |
| `zcode-acp-server` 是第三方社区项目 | 供应链与维护风险 | 版本 pin、license/notices、源码/行为契约测试；评估上游是否转官方 |
| ZCode host model-proxy 不可行 | 无法满足“宿主凭据边界” | 首版明确 sandbox-native 边界 + dedicated account + egress 限制；单独门禁评估 |
| MCode native sqlite / npm scripts | 镜像安装失败或运行时报缺 binding | 显式 allow-scripts、启动 smoke、镜像内 `mcode --version` 与 ACP initialize 验证 |
| MCode 无 minimal / ACP 并发未知 | 不能承诺最小工具面/并行 | 能力上报按实测，unsupported 就明确展示 |
| 官方 harness modes/configOptions 演进 | 诊断/模型目录漂移 | 按官方 ACP 返回值原样透传；升级固定版本并做真实 harness 回归，不假设未声明能力 |
| ACP 上游版本/事件字段漂移 | 流式/审批/模型切换回归 | 复用 shared ACP 映射；每家保留 fixture；升级前跑协议回归 |
| 与代码优化线冲突 | 合并冲突、回归扩大 | 新包/新脚本优先；共享接线集中成小 PR，rebase 后合入；不重构 dsh/qwen |
| 长驻会话上下文/压缩策略差异 | token 成本与长任务稳定性 | 记录各 harness 压缩行为；Kimi 保留 ACP `compact` 命令/自动压缩能力；MCode/ZCode 验证自动压缩；后续补长会话 E2E |

**需要确认的产品决策**：
1. ZCode 是否接受“用户自带官方 runtime / 专用镜像”作为首期形态，还是要等官方可分发 CLI？
2. `zcode-acp-server` 第三方依赖是否允许进入 SHE worker 镜像？若不允许，ZCode 只能标记 blocked。
3. ZCode 是否必须支持 host model-proxy，还是允许 Phase 1 使用 sandbox-native ZCode 账号？
4. 官方 Kimi/MCode/Qwen 后续若提供正式 preset/minimal 接口，再按“原样透传 + E2E”评估；当前不做 SHE 自造 minimal。Kimi worker 默认使用官方 `[tools].disabled` 禁 subagent；MCode `features.delegation:false` 仅在探针通过后启用。
5. 版本策略：是否接受 Kimi/MCode/ZCode 每次升级都跑真实 Docker ACP E2E 后再进入 dev 通道？
