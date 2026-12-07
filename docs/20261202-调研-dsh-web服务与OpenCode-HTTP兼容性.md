# 调研：dsh web 是什么服务，以及能否实现 OpenCode HTTP 的全部功能

> 日期：2026-12-02
> 状态：仅调研，未修改实现代码
> 调研对象：DeepSeek Harness（dsh）`0.2.2-rc.5` 文档/源码快照、`@opencode/client@2.4.2` 生成 API、dsh-plugin 生态仓库与 npm 包
> 关联 SHE 文档：[ADR-0007 Agent Runtime Driver](ADR-0007-agent-runtime-driver.md)、[Agent Runtime Recipes](AGENT-RUNTIME-RECIPES.md)、[OpenCode adapter](OPENCODE-ADAPTER.md)、[Agent HTTP tunnel](AGENT-HTTP-TUNNEL.md)

## 0. 结论摘要

1. **dsh web 不是 OpenCode 那种“稳定的 agent HTTP API 服务”。**
   它是 DeepSeek Harness 的浏览器 Host：同进程启动 HTTP/HTTPS listener，提供 Web UI、静态资源、同源 `/api` Remote RPC、`/api/remote.mux` WebSocket 流、少量 feature-owned Fetch 路由，以及 token/Origin 信任边界。它默认只监听 `127.0.0.1:3080`，主要服务自己的浏览器客户端。

2. **dsh 的能力可以覆盖 OpenCode HTTP API 中 SHE 最关心的一批操作，但没有现成的 OpenCode 线协议兼容层。**
   dsh 的 Session Controller、模型目录、权限/提问、history/control stream 等能力，可以在功能层面映射到 OpenCode 的 session/prompt/message/interrupt/form/model/event。但端点、请求/响应 JSON、事件类型、认证方式都不同；dsh web 的 Remote API 还是按 dsh 版本生成、官方明确开发者预览期可能破坏兼容。

3. **要实现“OpenCode HTTP 的全部功能”，native 不行；写 dsh 插件做兼容层理论可行，但并不等于低成本，且不保证全部语义可对齐。**
   dsh 的 WebServer 允许插件注册 exact/prefix 路由，也允许 SSE/升级路由，所以可以做一个 OpenCode-compatible façade。但 OpenCode 2.4.2 客户端生成面约有 **147 个唯一 endpoint 模板**，覆盖会话、消息、表单、权限、模型/Provider、工具、插件、VCS/worktree、PTY、文件、MCP、experimental automation/artifacts/media/push 等；dsh 没有义务逐一实现，也存在语义差异。完整对照是一个独立兼容项目，不是简单薄适配。

4. **未发现“把 dsh web 变成 OpenCode HTTP 线协议服务”的现成 dsh 插件；但换成能力和传输关键词后，确实发现了多个 dsh-native HTTP/SSE/WebSocket 插件。**
   以 `opencode` 为关键词只能找到反向/旁路项目：让 dsh 当 OpenCode 客户端、把 OpenCode 当 dsh 模型 Provider、通过 ACP 把 OpenCode 接进 dsh。此前的方法有偏差。
   改用 `dsh http`、`dsh rest`、`dsh sse`、`dsh websocket`、`dsh remote`、`dsh bridge`、`dsh gateway` 等关键词后，发现至少以下现成方向：
   - `dsh-web-service`：80+ REST + SSE 路由，支持 sessions、prompt-stream、events、cancel、questions、models、files，并提供 OpenAI-compatible `/chat/completions`；
   - `@linxin666/dsh-remote-bridge`：单条 `/ios/v1` WebSocket 长连接，支持 session prompt、snapshot/follow、interrupt、approval；
   - `dsh-remote-harness`：REST + SSE 的移动端远程控制插件；
   - `dsh-control-mcp`、`dsh-mobile-plugin`：通用 dsh 控制 HTTP/SSE API；
   - `dsh-as-mcp-server`：通过 Streamable HTTP MCP 暴露 DSH 的观察/协同能力。
   这说明 **dsh 生态已经存在“标准 HTTP/SSE/WS 服务”的实现，只是都不是 OpenCode 线协议兼容层。**

5. **对 SHE 的长连接问题，建议不要把“dsh web 变成 OpenCode HTTP”作为首选方案。**
   dsh 已经有两个更适合进程间自动化的长连接入口：
   - `dsh --profile acp`：ACP v1 over stdio，支持多 session、create/list/resume/close、prompt、cancel、模型选择、权限与流式 update；
   - `dsh --profile sdk`：JSON-RPC over stdio，支持 prompt/query/resume/wait、事件通知、审批/提问，但当前无 cancel/session-close。
   如果 SHE 只需要“可流式、可取消、可恢复的 dsh session”，应优先评估 ACP；OpenCode HTTP 兼容只在确有外部 OpenCode 客户端复用需求时再做。

---

## 1. 调研版本与方法

### 1.1 版本快照

| 对象 | 版本/快照 |
|---|---|
| DeepSeek Harness | `0.2.2-rc.5`；调研时 `master` 文档快照 `841f76d3c51966375ebed9b25512ebce4ac02079` |
| OpenCode client 类型面 | `@opencode/client@2.4.2`（OpenCode 2.x `/api/*`） |
| SHE 当前 dsh recipe | `@deepseek-ai/dsh@0.2.2-rc.5` |
| dsh 插件市场 catalog | `imsai-sh/awesome-deepseek-harness-plugins` 快照 `fffc210e75d9445ba40f550128d3becda85cdbe4`，1,268 个 plugin JSON |
| 调研日期 | 2026-12-02 |

### 1.2 方法

- 阅读 dsh 官方仓库中的 architecture、web-server、web-client、api-gateway、ACP、SDK、CLI help 文档；
- 检查 npm 发布的 `@opencode/client@2.4.2` 生成类型/路由，统计其 HTTP 面；
- 检索 GitHub topic `dsh-plugin`、GitHub repository search、npm registry search；
- 检查插件市场 catalog 快照并按 `opencode` 过滤；
- 抽样阅读最接近的 dsh 插件 README/源码包，确认它们是 OpenCode 客户端、模型 Provider、ACP bridge，还是通用控制 API。

---

## 2. dsh web 是什么服务

### 2.1 定位：浏览器 Host，而不是通用 agent REST 服务

`dsh web` 是 `dsh --profile web` 的等价启动入口，启动一个 **Host 进程**，安装 Web UI 及其插件树：

```text
dsh web
  → Host + Cordis plugin runtime
  → HTTP/TLS listener（默认 127.0.0.1:3080）
  → 静态前端 + boot graph
  → /api Typert Remote gateway
  → /api/remote.mux WebSocket streams
  → feature-owned exact Fetch routes
```

它不是一个对外承诺稳定 OpenAPI 的独立 agent server。官方 README 明确 dsh 处于 developer preview，会有 compatibility-breaking changes。

### 2.2 HTTP listener 与浏览器入口

官方 `dsh web --help` 支持：

- `--host <host>`：必须是本机某个具体 IPv4/IPv6 地址，拒绝 wildcard；
- `--port <port>`：默认 3080，`0` 为系统分配；
- `--public-url <url>`：只改变打印/打开的对外 URL，不授予信任；
- `--trusted-host <authority...>`：允许 `/api` 浏览器信任边界的额外 authority；
- `--tls-cert` / `--tls-key`：HTTPS；
- `--no-open`：不自动打开浏览器。

默认 loopback 行为和安全边界很明确：它不是面向公网的多租户 REST API。

### 2.3 路由模型

dsh 的 `@deepseek-ai/dsh-host-webserver` 提供：

- 精确路由 `exact` 与最长前缀路由 `prefix`；
- `anonymous` / `required` / `deny` 认证策略；
- 普通 handler 可以自己持有响应生命周期，因此可实现 SSE；
- WebSocket upgrade 路由；
- 资源型 GET/HEAD 路由；
- 静态前端 fallback；
- 插件可注册自己的路由，官方文档称 feature plugins register their own routes。

这意味着：**从“服务器能力”角度，dsh web 可以用来承载自定义 HTTP/SSE/WS 接口；插件生态已经多次这样做。**

### 2.4 `/api` Remote 的真实形态

dsh 的浏览器常用通信不是 OpenCode 风格 REST，而是 Typert Remote：

- 一元调用：`POST /api/<namespace>/<method>`，请求体是有名参数 `{ args: ... }`；
- 流式调用：通过 `/api/remote.mux` 的 WebSocket 多路复用；
- Host 事件：经 Gateway 的选择性转发进入 Client；
- 特殊响应/下载：feature-owned exact Fetch 路由，而不是塞进 RPC envelope；
- Host 侧服务通过 `@Remote` / `@RemoteScope` 声明，Client 侧由生成代码暴露为 `ctx.remote.<namespace>.<method>`。

因此，即使功能上有 session/prompt/model，**线上的 URL、JSON schema、事件 envelope、取消语义也不是 OpenCode 的**。

### 2.5 认证与信任边界

dsh web 不是 OpenCode 的 HTTP Basic（`opencode:<password>`）模型。它使用：

- 浏览器 token/launch URL；
- `/connect` 的 token exchange；
- Host/Origin fence；
- Connection authentication provider；
- 可选的 trusted host；
- 远程访问还涉及 Peer / principal / remote-access 策略。

因此，直接把 SHE 的 OpenCode 客户端改成访问 dsh web 的 `/api/*`，至少需要重新解决认证、envelope 和事件流三件事。

### 2.6 插件可扩展性：已被生态验证

以下开源插件都利用 dsh web 注册了自有 HTTP 面：

| 插件 | 路由 | 用途 |
|---|---|---|
| `mrbeandev/dsh-control-mcp` | `/dsh-control-mcp/mcp`、`/dsh-control-mcp/api/v1` | MCP + JSON/SSE 控制 dsh 会话、prompt、模型、权限、workspace 等 |
| `WNLUO/dsh-mobile-plugin` | `/api/mobile/v1` | 移动端完整控制 API，含 `/events/stream`、`/session/stream` 等 |
| `yhuan416/dsh-opencode-client` | `/api/opencode-client/*` | 反向访问远端 OpenCode 2.x server，并提供 dsh 原生 subagent provider |
| `fenzirong/dsh-opencode-serve` | 不暴露自有 OpenCode 路由 | 在 dsh 内 spawn `opencode serve`，作为 dsh LLM Provider |

结论：**dsh web 允许自定义 HTTP 面，但它是插件自定义面；dsh 本身没有内置 OpenCode-compatible API。**

---

## 3. dsh 的自动化协议：比 dsh web 更适合长连接

dsh 把“浏览器 UI”和“进程间自动化”分成了不同 profile。对于 SHE 的长连接，这一点比研究 dsh web 的 `/api` 更重要。

### 3.1 ACP profile：`dsh --profile acp`

官方描述：通过 **stdio 上的 Agent Client Protocol (ACP) v1** 服务自动化客户端。

能力包括：

- 一个连接多 session；
- `session/new`、`session/list`、`session/resume`、`session/close`；
- `session/prompt`，一个 session 同时只允许一个 in-flight prompt；
- `session/cancel` / `$/cancel_request`；
- 模型与 reasoning effort 选择；
- 权限请求与自动答复；
- semantic `session/update`：assistant/thought、tool lifecycle、配置变化、context usage；
- stdout 只承载协议流量；
- 持久化支持跨进程 list/resume/close。

限制：

- 一个主要 workspace，additional directories 不支持；
- 无 transcript replay、fork、计划/终端/elicitation 等交互扩展；
- 传输是 stdio，不是 HTTP。

**对 SHE：这是目前最接近“长连接 + 可取消 + 可恢复 + 流式事件”的 dsh 原生自动化入口。**

### 3.2 SDK profile：`dsh --profile sdk`

官方描述：通过 **stdio 上的换行分隔 JSON-RPC 2.0** 驱动完整 Harness runtime。

方法包括：

- `initialize`
- `session/prompt`
- `session/query`
- `session/resume`
- `session/wait`
- `session/working-directory/get|set`
- `shutdown`

服务端通知包括：

- `session.event`
- `session.status`
- `session.query.completed`
- `subagent.started` / `subagent.finished`
- 可选 `approval/request`、`user-question/ask`

限制：

- **没有 cancel 或 session-close 方法**：放弃一个 turn 只能关闭 runtime 进程；
- 没有协议版本协商；
- question 请求 ID 不是跨进程重启的 durable handle。

**对 SHE：SDK 适合一次性/短生命周期自动化，不适合把进程当成可长期复用且可取消的 worker。**

### 3.3 headless：`dsh --profile headless`

headless 是 one-shot runner，但当前 CLI 已支持：

- `dsh headless "<task>"`；
- `--json`：输出 newline-delimited run events；
- `--session-id <id>`：adopt 已持久化 Session；
- `--permission-mode`、`--approval-policy`、`--add-dir`；
- `-` 从 stdin 读 task。

注意：SHE 现有文档/适配器仍按“无原生 resume、只取最终 stdout”描述 dsh headless；以 `0.2.2-rc.5` CLI help 为准，**`--json` 与 `--session-id` 已经存在**，现有适配器没有使用这些能力。

---

## 4. OpenCode HTTP 面有多大

OpenCode 2.x 的 `@opencode/client@2.4.2` 是直接从服务端 Effect `HttpApi` 生成的标准 HTTP client。其包 README 明确写的是“generated surface includes every standard HTTP group from Server's concrete API”。

从生成 client 统计：

- 约 **183 个 path 引用**；
- 去重后 **147 个 endpoint 模板**；
- 覆盖以下大类。

| 类别 | 代表端点/能力 |
|---|---|
| Server / Pair | `/api/info`、`/api/pair`、`/auth/connect/*`、`/api/location` |
| Session 生命周期 | `/api/session`、`/api/session/active`、`/api/session/{id}`、`fork`、`move` |
| Session 执行 | `prompt`、`command`、`synthetic`、`shell`、`compact`、`generate`、`interrupt`、`background` |
| Session 状态/history | `message`、`message/{id}`、`context`、`diff`、`environment`、`view`、`inbox`、`revert` |
| 表单/权限 | `form`、`form/{id}/reply`、`permission/request`、`permission/{id}/reply` |
| 模型/Provider | `/api/model`、`/api/model/default`、`/api/provider`、`/api/agent` |
| 配置/凭据/插件 | `/api/config`、`/api/credential`、`/api/plugin`、`/api/plugin/gui` |
| 事件 | `/api/event`（SSE） |
| FS/VCS/Worktree | `/api/fs/*`、`/api/vcs/*`、`/api/worktree/*` |
| 终端/PTY | `/api/pty`、`/api/experimental/persistent-pty/*`、`/api/experimental/session/{id}/terminal` |
| MCP | `/api/mcp`、`/api/experimental/mcp/*` |
| 其他 experiments | job、automation、artifacts、media、blob、push、voice、machine、usage、migration |

因此，“OpenCode HTTP 全部功能”不是 6~8 个端点，而是 100+ 个端点、多个流式通道和一套特定事件 vocabulary。

---

## 5. dsh 与 OpenCode 的能力映射

### 5.1 可按能力映射的部分

| OpenCode 能力 | dsh 对应能力 | 兼容判断 |
|---|---|---|
| `/api/info` health/version | dsh host/plugin health + server info | 可造，字段不同 |
| session create/list/get/active | `session` Remote/controller | 可造，ID/状态/字段不同 |
| prompt / queue / steer | `session.prompt`、queue/control | 可造，需映射投递语义 |
| interrupt / cancel | session cancel、ACP cancel | dsh Remote/ACP 可做；SDK 当前无 cancel |
| message/history/page | session history/follow/page | 可造，事件结构不同 |
| model catalog / model switch | modelCatalog/selectModel | 可造，Provider/model 标识不同 |
| permission request/reply | approval / permissionPresets | 可造，语义不完全相同 |
| form / user question | user questions/forms | 可造，form schema 不同 |
| SSE event stream | `/api/remote.mux`、session follow、SSE route | 可造，但事件不是 OpenCode 的 `session.*` |
| workspace/files | workspace controller、file routes | 部分可造 |
| terminal/PTY | terminal controller、plugin routes | 部分可造，PTY 语义不同 |
| MCP/credentials/settings/plugins | 各自 Remote / settings 面 | 有对应概念，但无 OpenCode 形状 |

**结论：对 SHE 所需的“发 prompt、流式文本、工具/状态、等待结束、取消、恢复、模型列表、权限/提问”这批能力，dsh 在功能层面具备实现基础。**

### 5.2 不能保证一一对齐的部分

| OpenCode 特性 | 风险 |
|---|---|
| 精确 HTTP 路径、JSON schema、错误码 | dsh 没有内置；必须逐端点翻译 |
| OpenCode `session.*` 事件 vocabulary | dsh 有自己 SessionEvent/RemoteEvent，需重构事件模型 |
| OpenCode form 类型与 reply 协议 | dsh user-question/form 不是同一套 wire contract |
| Provider/credential CRUD | 双方抽象、Secret 边界与权限模型不同 |
| VCS/worktree/project/location | dsh 有部分 workspace/git 能力，但不是 OpenCode 端点语义 |
| PTY/persistent terminal | dsh 有 terminal controller，但不承诺 OpenCode PTY API |
| 插件 GUI / plugin check/update | 与 dsh plugin manager 不同 |
| experimental automation/artifacts/media/voice/push/machine | dsh 无对应稳定 API，或需另写映射 |
| 认证 | OpenCode Basic vs dsh token/Peer/Origin，必须额外兼容层 |
| API 稳定性 | dsh 处于 developer preview；OpenCode 自身也在 2.x 快速演进 |

因此：

- **“实现 OpenCode HTTP 的 SHE 所需子集”**：可行，属于中等规模 dsh 插件/网关工作。
- **“实现 OpenCode HTTP 的全部功能”**：不能靠现有 dsh web 直接得到；需新建兼容层，且完整 parity 的维护成本高、语义风险大。
- **“让 SHE 与 dsh 长连接”**：不应以 OpenCode HTTP 兼容为前提，ACP/SDK 是更自然的方案。

---

## 6. 开源 dsh 插件调查结果

### 6.1 检索结论

在 GitHub `dsh-plugin` topic/repository search、npm search 和插件市场 catalog 快照中：

- 未找到名称或描述为 “OpenCode-compatible HTTP/SSE server for dsh” 的插件；
- 未找到把 `/api/session`、`/api/session/{id}/prompt`、`/api/event` 等 OpenCode 路由完整暴露到 dsh web 的插件；
- 找到的最接近项目均不是“OpenCode server compatibility”。

### 6.2 最接近的项目

| 项目 | 方向 | 与本问题的关系 | 结论 |
|---|---|---|---|
| [`yhuan416/dsh-opencode-client`](https://github.com/yhuan416/dsh-opencode-client)（npm `dsh-opencode-client@2.3.2`） | dsh → OpenCode | dsh 插件作为 OpenCode 2.x HTTP/SSE 的客户端；看板、session 读取/续聊、原生 subagent，暴露自己的 `/api/opencode-client/*` 路由 | **反向**，不是 OpenCode HTTP server；可参考其插件路由/SSE 实现 |
| [`mrbeandev/dsh-control-mcp`](https://github.com/mrbeandev/dsh-control-mcp)（npm `0.3.0`） | 外部 → dsh | 通过 MCP + 自有 HTTP API/SSE 控制 dsh：session、prompt、cancel、模型、权限、workspace、通用 `dsh_call`/`dsh_stream` | **最接近的通用 dsh 外部控制面**，但 API 形状不是 OpenCode |
| [`WNLUO/dsh-mobile-plugin`](https://github.com/WNLUO/dsh-mobile-plugin)（npm `0.5.155`） | 移动端 → dsh | `/api/mobile/v1`、SSE、session/messages/stream、模型、文件、Git、终端、插件等 | **最完整的 dsh 自有 HTTP 面示例之一**，不是 OpenCode 兼容 |
| [`fenzirong/dsh-opencode-serve`](https://github.com/fenzirong/dsh-opencode-serve) | dsh → OpenCode | dsh LLM adapter spawn `opencode serve`，其 `/api/session`、`/api/event` 仅用于内部模型调用 | **反向**，不向 dsh 客户端暴露 OpenCode API |
| [`GafaiZheung/dsh-acp-adapter`](https://github.com/GafaiZheung/dsh-acp-adapter) | 外部 ACP agent → dsh | 把 OpenCode/Codex/Claude Code 等 ACP CLI 作为普通 dsh session；使用 OpenCode 的 ACP 入口，不是 OpenCode HTTP server | **旁路/反向**，证明 ACP 可作为长连接桥 |
| dsh 插件市场 catalog 中 16 个 `opencode` 相关条目 | 多为 Provider/导入/Usage/迁移 | 无 OpenCode HTTP-compatible server | **未命中** |

### 6.3 外部可借鉴的“兼容服务器”先例（不是 dsh 插件）

这些项目不是 dsh 插件，但可作为“给别的 runtime 套 OpenCode-compatible HTTP API”的工程先例：

- `antechamber`：OpenCode-compatible HTTP/SSE server，让 OpenChamber 驱动 pi/OmO；
- `chyun-code/claude-code-headless-server`：宣称 OpenCode-compatible HTTP API for Claude Code；
- `acp2api`：把 ACP agent 包装成 OpenAI-compatible HTTP server。

说明“兼容层”在工程上可做，但也说明它是独立产品级工作，而不是 dsh 自带能力。

---

## 7. 对 SHE 的直接含义

### 7.1 当前 SHE dsh adapter 的边界

现有 `@she/agent-dsh` 使用：

```text
dsh --profile headless "<prompt>"
```

并把 stdout 作为最终文本，行为是：

- one-shot broker exec；
- 不消费 `--json` 流事件；
- 不传递 `--session-id` 做原生 resume；
- `cancel()` 是空实现；
- resume 主要靠 SHE 内存 map，不是 dsh 持久 Session；
- broker `exec` 当前是请求/响应式，不能保持子进程 stdin/stdout 长连接；
- 当前 `SandboxExecRequest` 有超时上限 300 秒、stdout 缓冲上限 256 KiB 等限制（以当前仓库实现为准）。

因此，**“dsh 长连接”不是简单换一个 HTTP 地址就能解决**；需要先选协议和进程模型。

### 7.2 建议的技术路线优先级

#### 方案 A（首选评估）：dsh ACP over 持久 stdio

适用条件：SHE 需要 session 复用、流式事件、cancel、权限/提问、跨进程 resume。

需要新增的能力（未来实现，不在本次范围）：

- broker 支持 long-lived process / stdio attach，而不是只支持一次性 `exec`；
- 或由 sandbox 内 sidecar/daemon 持有 dsh ACP 进程，再向宿主暴露受控 UDS/HTTP tunnel；
- ACP client 做 JSON-RPC 消息路由、取消、断线重连和 session 恢复。

优点：dsh 原生、协议更稳定、有 cancel 和语义 update；不需要假装自己是 OpenCode。

#### 方案 B：dsh SDK JSON-RPC over 持久 stdio

适用条件：能接受当前“取消即杀进程”的限制，且更看重 query/wait/approval 的现成语义。

优点：dsh 官方 SDK 协议，事件/审批/提问完整；缺点：无 cancel / session-close，长生命周期进程管理复杂。

#### 方案 C：SHE 自己的 HTTP sidecar / dsh 插件 façade

适用条件：SHE 架构强依赖 HTTP/SSE，或需要给其他客户端复用。

做法：在 dsh 插件中注册自定义 HTTP 面，或在 sandbox 内运行 sidecar，将转译后的请求发给 dsh ACP/SDK/Remote。

注意：除非明确要求 OpenCode 客户端兼容，否则建议定义 SHE 自己的稳定协议，而不是复制 OpenCode 的 147 个端点。

#### 方案 D：OpenCode-compatible 兼容层

适用条件：确实有第三方 OpenCode client 需要零改动接入 dsh。

这不是本次调研发现的现成能力；需要独立立项，并先冻结兼容范围（建议只对齐 SHE 实际使用的子集）。

### 7.3 不建议

- 不建议把 dsh web 的 `/api` Remote 当作 OpenCode HTTP 的替代品直接接入 SHE；其 auth、envelope、事件、版本稳定性都不匹配。
- 不建议在没有兼容范围清单前承诺“OpenCode 全功能”。
- 不建议用轮询 dsh headless stdout 伪装长连接；它无法提供中途事件、可靠 cancel 和 session 热复用。

---

## 8. 后续需要验证的问题

1. `dsh --profile acp` 在 sandbox + model-proxy 环境下的真实可用性；
2. broker 是否能安全地承载持久 stdin/stdout 子进程，或是否需要 sidecar；
3. ACP 的 `session/cancel`、`session/resume`、`session/close` 在跨 broker 重连/容器重启下的行为；
4. 权限/提问能否在无人值守的 SHE Task 流程中 fail-closed；
5. SHE 需要的 OpenCode API 子集是否可收敛为稳定内部接口，而不是复制 OpenCode 全量；
6. 若未来要做 OpenCode-compatible 层，明确只支持 2.x、明确 endpoint allowlist 和 experimental 排除策略。

---


---

## 9. 补充调研（2026-12-03）：修正关键词后的发现

> 本节是对前述“以 OpenCode 为关键词搜索插件”的方法修正。  
> 结论不变的部分：没有发现 OpenCode HTTP 线协议兼容插件。  
> 结论新增的部分：dsh 生态已经存在多个把 dsh 暴露为 REST/SSE/WebSocket/MCP 的插件，可以直接作为“dsh 标准 HTTP 服务”或长连接实现的参考，甚至候选复用对象。

### 9.1 搜索关键词应该怎么选

“OpenCode”只适合回答“是否有 OpenCode 兼容层”，不适合回答“dsh 是否已有 HTTP/长连接服务”。

更有效的检索维度：

| 目标 | 推荐关键词 |
|---|---|
| HTTP/REST 服务 | `dsh http`、`dsh rest`、`dsh api server`、`dsh web service`、`dsh openapi` |
| 流式/长连接 | `dsh sse`、`dsh websocket`、`dsh stream`、`dsh session stream`、`dsh live` |
| 远程控制/桥接 | `dsh remote`、`dsh bridge`、`dsh remote control`、`dsh gateway`、`dsh mobile` |
| 进程/协议级长连接 | `dsh acp`、`dsh stdio`、`dsh persistent`、`dsh daemon`、`dsh host` |
| 标准 agent 接口 | `dsh mcp server`、`dsh a2a`、`OpenAI-compatible dsh`、`agent api dsh` |
| OpenCode 兼容性 | `dsh opencode`、`opencode-compatible dsh`、`opencode http dsh` |
| 开源生态入口 | GitHub topic `dsh-plugin`、npm `dsh-plugin`、`awesome-deepseek-harness-plugins` |

“长连接”本身不是常见的插件描述词。插件作者通常会写 `SSE`、`WebSocket`、`streaming`、`persistent session`、`remote`、`bridge`、`ACP host`，而不是“long connection”。因此检索时要按**传输协议 + 使用场景**拆词。

### 9.2 新发现的关键项目

#### A. `dsh-web-service`：最接近“dsh 自带标准 HTTP API”的现成插件

- npm：`dsh-web-service@0.8.1`
- 仓库：<https://github.com/toddpan/dsh-webapi>
- 形态：dsh Host plugin，`inject: ['webServer', 'tools']`；既挂到 dsh 主 WebServer 的 `/api/v1` 前缀，也可以启动独立的固定端口服务（默认从 31800 起分配），端口可在设置页管理。
- 能力：
  - sessions：list/create/get/update/delete/history/stats/todos；
  - `POST /sessions/:id/prompt` 同步等待；
  - `POST /sessions/:id/prompt-stream` SSE 流式输出（delta、reasoning、tool_call、tool_result、turn_end）；
  - `GET /sessions/:id/events` SSE 订阅原始 session event bus；
  - `POST /sessions/:id/cancel` 取消当前 turn；
  - `GET /sessions/:id/questions`、`POST /sessions/:id/answers` 处理待回答的用户问题；
  - 文件上传/下载、workspaces、models、providers、settings、skills、API keys；
  - `POST /chat/completions` OpenAI Chat Completions 兼容，支持 streaming 和非 streaming；
  - 自带 OpenAPI 3.0、Swagger UI 和 API key 管理。
- 与 OpenCode 的关系：
  - **不是 OpenCode 线协议**：路径、JSON、事件名、认证均不同；
  - 但它已经实现了与 SHE 关心的“session/prompt/stream/cancel/questions/files/models”高度重叠的能力；
  - 对 SHE 来说，它可能是比“自己从零写 dsh HTTP 插件”更快验证长连接工作流的路径。
- 风险：
  - 社区插件，不是 DeepSeek 官方 API；
  - README 声明验证过的 dsh 版本偏旧（0.1.7-rc.2 / 0.2.0-rc.2），当前 recipe 是 `0.2.2-rc.5`，需要实测兼容；
  - 其 REST 形状仍可能随插件版本变化，不能当 OpenCode API 的无缝替代；
  - 独立端口服务与主 DSH WebServer 的职责、认证、生命周期需要单独验收。

#### B. `@linxin666/dsh-remote-bridge`：明确的 WebSocket 长连接实现

- npm：`@linxin666/dsh-remote-bridge@0.4.22`
- 形态：在 dsh Host WebServer 注册一条 exact upgrade 路由 `/ios/v1`，一条 WebSocket 承载完整协议。
- 能力：
  - `session.list`、`session.titles`、`session.snapshot`、`session.prompt`、`session.interrupt`；
  - `session.snapshot` 打开并保持 harness follow stream：baseline + 后续 increment 走同一个 socket，不是轮询；
  - 审批通过 `approval.request` / `approval.resolve`，重连后补发未结算审批；
  - pairing、device token、heartbeat、请求/响应/事件 frame；
  - 还有 fork、commands、workspace、usage、UI card 等能力。
- 价值：这是“dsh 作为长连接 agent 服务”的非常成熟的协议参考，几乎直接回答了“长连接需要哪些帧和方法”。
- 风险：包内 `dsh.engines` 标注 DSH `>=0.2.3-alpha.3`，与当前 `0.2.2-rc.5` recipe 不兼容；它是 iOS 客户端协议，不是通用 API。

#### C. `dsh-remote-harness`：REST + SSE 的移动端远程服务

- npm：`dsh-remote-harness@0.1.17`
- 形态：运行在 dsh 进程内的 Host 插件，独立 HTTP 端口 + SSE；Android/Tailscale 客户端使用。
- 能力：配对、设备 token、项目/会话、消息、模型、审批；`GET /v1/events` SSE。
- 价值：证明 dsh 插件模式可以直接提供 HTTP/SSE 服务，并且已经有设备级认证和远程访问场景。
- 风险：面向特定 App 的协议；不是 OpenCode，也不是通用稳定 API。

#### D. `dsh-as-mcp-server`：Streamable HTTP MCP 方向的旁证

- npm：`dsh-as-mcp-server@0.1.4`
- 形态：把 dsh 暴露为 MCP server（Streamable HTTP），供其他 MCP 客户端观察和协同。
- 能力：thinking/tool/file/status 通知、intent、floor lock、alert 注入、review delegation。
- 价值：如果你的“标准 HTTP 服务”目标是让其他 agent 通过 MCP 调 dsh，这条路线比自造 REST 更标准。
- 限制：它更像协同/观察桥，不是完整的 session/prompt/history 控制面；不能当作 OpenCode API 替代。

#### E. `dsh-company-collab`：持久 ACP host + SSE 的工程样例

- npm：`dsh-company-collab@1.4.2`
- 形态：独立 Hub 服务 + 每个群一个持久 dsh ACP 会话；ACP 的思考/工具/结果通过 SSE 呈现，权限请求转成群审批。
- 价值：这是“独立 sidecar 管理持久 ACP 进程，再暴露 HTTP/SSE”的真实工程先例，和 SHE 的长连接问题非常接近。
- 注意：它业务耦合较重，不是通用 Agent API，但架构可借鉴。

### 9.3 对“dsh headless 是否能直接替代”的进一步判断

`dsh headless --json --session-id` 的正确位置是：

- 作为 **one-shot 执行协议的升级**；
- 作为验证 dsh Session 持久化和事件输出的起点；
- 不适合作为最终的长连接 HTTP 服务。

原因：

1. headless 仍然是 per-prompt 子进程，不是常驻服务；
2. `--json` 只解决单轮事件输出，不解决跨请求事件订阅；
3. `--session-id` 解决历史恢复，不保留 live tool/terminal/background/subagent/approval 状态；
4. 当前 SHE broker 还无法实时消费 stdout，也无法在进程运行中取消或双向交互；
5. 要做 HTTP 服务，仍然需要外层 supervisor/plugin/sidecar。

因此建议把探索拆成两步：

1. **先做 headless JSON 协议的 CLI 级验证**：确认 dsh 事件、Session 恢复、错误模型、权限策略；
2. **再决定服务形态**：
   - 复用 `dsh-web-service` 或类似 REST/SSE 插件；
   - 或基于 ACP 做自己的 sidecar；
   - 不建议直接把 headless 包装成长期假服务。

### 9.4 修正后的建议

| goal | 建议 |
|---|---|
| 短期验证 dsh 是否能产出可消费的运行事件 | 用 `dsh headless --json --session-id`，先改 SHE 的 CLI 调用和输出解析 |
| 想要现成 dsh HTTP/SSE 服务 | 优先评估 `dsh-web-service`，但先做版本/认证/取消/审批/并发验收 |
| 想要长连接控制协议 | 参考 `@linxin666/dsh-remote-bridge` 的 WebSocket 方法和 `dsh-company-collab` 的 ACP host 架构 |
| 想要标准 agent 互操作 | 评估 MCP Streamable HTTP（`dsh-as-mcp-server`）或 A2A，而不是 OpenCode HTTP 兼容 |
| 想要 OpenCode 客户端零改动 | 仍需单独做 OpenCode-compatible 子集，现有插件不能直接满足 |

### 9.5 结论修正

- **“dsh 没有 HTTP 服务生态”这个判断是错误的。** dsh 插件确实可以提供标准 REST/SSE/WebSocket/MCP 服务，且有多个现成实现。
- **“没有 OpenCode-compatible HTTP 插件”这个判断仍然成立。**
- **dsh headless 可以作为一个很好的探索起点，但它不是最终长连接服务。**
- 下一步应该以 `dsh-web-service` 和 `@linxin666/dsh-remote-bridge` 为候选样板，验证 dsh 在当前 `0.2.2-rc.5` sandbox/model-proxy 条件下的实际 HTTP/SSE/WS 行为。


### 9.6 来源核验：不是幻觉，但包名与 GitHub 仓库名不一致

为确认上述 package 不是搜索结果的误导，补充核验如下（2026-12-03）。

#### A. `dsh-web-service`

- npm package：<https://www.npmjs.com/package/dsh-web-service>
- npm registry 元数据确认：
  - latest `0.8.1`；
  - maintainer `panzuji`；
  - repository 指向 `https://github.com/toddpan/dsh-webapi`；
  - 创建于 2026-10-09，当前已有 21 个版本；
  - npm tarball 可下载，`dist.shasum=9865357f006e3b5211639557928cfe82f21766ff`。
- GitHub 源码仓库：<https://github.com/toddpan/dsh-webapi>
  - 公开仓库，BSD-3-Clause；
  - 2026-12-03 可见，默认分支 `main`，Git HEAD `aab475edf525fbebe8803cfb9a940f1e3efdf7eb`；
  - 仓库名是 **`dsh-webapi`**，不是 npm 包名 `dsh-web-service`；这正是直接搜 `dsh-web-service` 找不到源码仓库的原因；
  - GitHub 仓库根 `package.json` 当前版本为 `0.9.0`，npm 最新发布仍为 `0.8.1`，说明仓库领先于 npm 发布；
  - README/GitHub description 中的“47 routes”和 npm description 中的“80+ routes”存在口径差异；对 npm 包 `0.8.1` 的 tarball 做静态统计，实际注册了 **85 条** `GET/POST/PUT/PATCH/DELETE` 路由，包含文档、API key、文件等辅助路由。核心 session/streaming 路由与 README 一致。

因此：**`dsh-web-service` 是真实的 npm 社区包，也有公开 GitHub 源码，不是官方 dsh 内置能力；找不到主要是因为包名和仓库名不同，且 GitHub 仓库描述不是 “web service”。**

#### B. `@linxin666/dsh-remote-bridge`

- npm package：<https://www.npmjs.com/package/@linxin666/dsh-remote-bridge>
- npm registry 元数据确认：
  - latest `0.4.22`；
  - maintainer `linxin666`；
  - repository 指向 `https://github.com/zhu1090093659/dsh-web`；
  - 创建于 2026-10-17，当前已有 17 个版本。
- GitHub 源码位置：
  - 仓库：<https://github.com/zhu1090093659/dsh-web>
  - 包目录：`packages/dsh-remote-bridge`
  - 仓库公开，Apache-2.0，默认分支 `dev`；
  - 包内 `package.json` 的 `name` 确认为 `@linxin666/dsh-remote-bridge`，版本 `0.4.22`；
  - `dsh.engines` 要求 `>=0.2.3-alpha.3`。
- 找不到的原因：
  - npm scope `@linxin666` 不是 GitHub 用户名；
  - GitHub 用户是 `zhu1090093659`；
  - 包位于大型 monorepo `dsh-web` 的 `packages/dsh-remote-bridge`，GitHub 仓库搜索不会按包名命中；
  - 直接搜 `linxin666` 在 GitHub 上找不到该用户，是正常的。

因此：**`@linxin666/dsh-remote-bridge` 也是真实存在的 npm 社区包，有公开 GitHub monorepo 源码；但它要求 DSH `>=0.2.3-alpha.3`，不能直接用于当前 `0.2.2-rc.5` recipe。**

#### C. 其他被引用包的源码核对

| npm 包 | GitHub 仓库 | 状态 |
|---|---|---|
| `dsh-remote-harness@0.1.17` | <https://github.com/shanchuann/dsh-remote>（`plugin/`） | 公开仓库，MIT |
| `dsh-as-mcp-server@0.1.4` | <https://github.com/qian-dsh/dsh-as-mcp-server> | 公开仓库，MIT |
| `dsh-company-collab@1.4.2` | <https://github.com/MZHuangJie/dsh-company-collab> | 公开仓库，MIT |

#### D. 检索方法结论

GitHub repository search 对“npm 包名”和“GitHub 仓库名”不一致的情况很不可靠：

- `dsh-web-service` → 源码仓库叫 `dsh-webapi`；
- `@linxin666/dsh-remote-bridge` → 源码在 `zhu1090093659/dsh-web` monorepo 的 `packages/dsh-remote-bridge`；
- dsh 插件常以 monorepo、子包、scope 形式发布，直接搜索包名或维护者昵称很容易漏掉。

推荐核验顺序：

1. 先查 npm registry 的 `repository` 和 maintainer；
2. 再用 `repository.url` 定位 GitHub；
3. 在 GitHub 仓库内搜索包名或 `package.json` 的 `name`；
4. 对 GitHub search，使用仓库实际名、topic、描述关键词，而不是 npm scope；
5. 以 npm tarball 中的 README、package.json、路由注册和源码为准，不只看搜索结果摘要。


### 9.7 许可证核验与比较

截至 2026-12-03，相关项目在 npm 元数据与源码 LICENSE 文件中的协议如下：

| 项目 | 协议 | 来源核验 |
|---|---|---|
| SHE 当前仓库 | **MIT** | 仓库根 `LICENSE`；Copyright (c) 2026 SHE contributors |
| `dsh-web-service` | **BSD-3-Clause** | npm `license=BSD-3-Clause`；源码仓库 `toddpan/dsh-webapi` LICENSE |
| `@linxin666/dsh-remote-bridge` | **Apache-2.0** | npm `license=Apache-2.0`；源码仓库 `zhu1090093659/dsh-web` LICENSE |
| `dsh-remote-harness` | MIT | npm 元数据与 tarball LICENSE |
| `dsh-as-mcp-server` | MIT | npm 元数据与 tarball LICENSE |
| `dsh-company-collab` | MIT | npm 元数据与 tarball LICENSE |

#### MIT 与 BSD-3-Clause 的主要区别

两者都是宽松许可证，均允许：

- 商业使用；
- 闭源修改和分发；
- 私有部署和 SaaS；
- 再许可/打包进更大的产品。

主要义务：

- MIT：保留版权声明和许可证文本；
- BSD-3-Clause：保留版权声明、许可证文本，并额外禁止用原作者/贡献者名义为衍生产品背书。

因此 BSD-3-Clause 只比 MIT 多一条 **No Endorsement / 不得暗示背书** 限制，实务上也很宽松。两者都没有 Apache-2.0 那样明确的专利授权条款。

#### Apache-2.0 与 MIT/BSD-3-Clause 的主要区别

Apache-2.0 仍然是宽松许可证，也允许商业和闭源使用，但附加义务更多：

1. 分发时必须提供 Apache License 2.0 副本；
2. 修改过的文件要保留显著修改说明；
3. 如果上游有 `NOTICE` 文件，分发时要保留其中要求的声明；
4. 明确授予贡献者专利许可；
5. 若就相关代码发起专利诉讼，专利许可可能终止；
6. 不授予商标使用权。

因此 Apache-2.0 通常更受企业法务欢迎，因为专利授权更明确；但如果 SHE 要直接复制其代码，合规动作比 MIT 更多。

#### 对 SHE 的实际建议

- SHE 自身继续使用 MIT 没有冲突。
- 仅把 `dsh-web-service` 作为外部 npm 依赖安装/调用：保留其 BSD-3-Clause LICENSE 和版权声明即可，不要声称是 SHE 原创。
- 仅把 `@linxin666/dsh-remote-bridge` 作为协议参考、自己独立实现：通常不涉及复制其代码；如果复制代码或大量改写，应保留 Apache-2.0 LICENSE/NOTICE、标记修改，并注意专利条款。
- 如果 SHE 未来 vendor/派生这些插件代码，建议在仓库中增加 `THIRD_PARTY_NOTICES` 或在对应目录保留 LICENSE，并在发布包中包含第三方声明。
- 当前 SHE 根 `LICENSE` 是 MIT，但各子包的 `package.json` 大多没有 `license` 字段；若后续要发布 npm 包，建议统一补 `"license": "MIT"`，避免 npm 元数据缺失。

## 10. 参考

### dsh 官方

- Repository: <https://github.com/deepseek-ai/deepseek-harness>
- `docs/subsystems/web-server.md`
- `docs/subsystems/web-client.md`
- `docs/api-gateway.md`
- `packages/acp/acp/README.md`
- `packages/sdk/protocol/README.md`
- `packages/sdk/server/README.md`
- `docs/cli-help.md`
- `packages/api/session-controller/README.md`

### OpenCode

- `@opencode/client@2.4.2` README 与生成的 Promise client 类型/路由
- OpenCode HTTP API 2.x `/api/*` + `/api/event` SSE + Basic Auth

### 插件/生态

- `yhuan416/dsh-opencode-client`: <https://github.com/yhuan416/dsh-opencode-client>
- `mrbeandev/dsh-control-mcp`: <https://github.com/mrbeandev/dsh-control-mcp>
- `WNLUO/dsh-mobile-plugin`: <https://github.com/WNLUO/dsh-mobile-plugin>
- `fenzirong/dsh-opencode-serve`: <https://github.com/fenzirong/dsh-opencode-serve>
- `GafaiZheung/dsh-acp-adapter`: <https://github.com/GafaiZheung/dsh-acp-adapter>
- `imsai-sh/awesome-deepseek-harness-plugins`: <https://github.com/imsai-sh/awesome-deepseek-harness-plugins>
- `dsh-web-service`: <https://github.com/toddpan/dsh-webapi>
- `@linxin666/dsh-remote-bridge`: <https://github.com/zhu1090093659/dsh-web>
- `dsh-remote-harness`: <https://github.com/shanchuann/dsh-remote>
- `dsh-as-mcp-server`: <https://github.com/qian-dsh/dsh-as-mcp-server>
- `dsh-company-collab`: <https://github.com/MZHuangJie/dsh-company-collab>

### 外部兼容层参考（非 dsh 插件）

- `antechamber`: OpenCode-compatible HTTP/SSE server
- `chyun-code/claude-code-headless-server`: OpenCode-compatible HTTP API for Claude Code
- `acp2api`: OpenAI-compatible HTTP server over ACP agents
