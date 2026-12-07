# 设计：统一 Agent Runtime WebService（Flat Team / A2A 基础）

> 日期：2026-12-06
> 状态：Phase 0 协议/框架、Phase 1 Qoder、Phase 2 OpenCode、Phase 3 Qwen Code 0 backend/sidecar 已实现
> 目标：让 dsh、OpenCode、Qoder CN、Qwen Code 共用同一套长会话、事件流、工具调用和 Flat Team 通信框架
> 关联：`docs/20261202-调研-dsh-web服务与OpenCode-HTTP兼容性.md`、`docs/20261206-实现-Flat-Team-MCP工具与运行时支持矩阵.md`

## 1. 结论

**倾向 WebService 是合理的，但不应把“OpenCode HTTP 线协议”作为 SHE 的内部标准。**

正确目标是：

```text
借鉴 OpenCode HTTP 的长期 session / prompt / event / cancel / interaction 模型
        ↓
定义 SHE 自己的 Agent Runtime Service Protocol
        ↓
每个 runtime 提供一个薄 sidecar/bridge 实现该协议
        ↓
control plane 只维护一个 HTTP runtime adapter
```

不是：

```text
让 dsh、Qwen、Qoder 全部兼容 OpenCode 的 100+ endpoints
```

OpenCode 是参考实现和设计来源，不是兼容目标。

## 1.1 sidecar 是什么

sidecar 不是另一套 agent，也不是远端服务，而是**与 agent runtime 一起运行在同一个 sandbox 内的薄适配进程**：

```text
同一 sandbox
  ├─ dsh / opencode / qwen / qoder 原生进程
  └─ she-<runtime>-sidecar
       向 host 暴露统一 HTTP/NDJSON
       向 native runtime 转发 prompt、接收事件、处理工具请求
```

它承担四件事：

1. 把 native runtime 的 session/prompt/event/cancel 语义翻译成 SHE 协议；
2. 管理 long-lived 进程和 session；
3. 承接 host-mediated tool request/reply；
4. 封装 runtime 差异、版本差异和认证边界。

因此：

- `dsh-web-service`：dsh 生态提供的 HTTP/SSE 服务，是可复用的 backend；
- `she-dsh-sidecar`：SHE 自己的适配层/协议外壳，可在内部调用 dsh-web-service，也可以切换为 ACP。

两者不是二选一。推荐：

```text
she-dsh-sidecar
  -> DshWebServiceBackend（短期验证）
  -> or DshAcpBackend（长期稳定实现）
```

dsh-web-service 可以继续作为开源基础使用，但不要让它直接成为 SHE 的公共协议；sidecar 是防止上游 API 变化影响 control-plane 的隔离层。

## 2. 为什么 WebService 优于把 ACP 作为统一外部边界

| 维度 | WebService | ACP |
|---|---|---|
| OpenCode 已有形态 | 原生 HTTP，改造成本低 | 需要额外 ACP wrapper |
| Qoder 闭源 SDK | SDK 可包成 HTTP bridge | SDK 不提供 ACP |
| Qwen Code | CLI stream-json 可由通用 sidecar 包装 | 需要额外 ACP adapter |
| dsh | 可用 dsh-web-service / 自建 sidecar | 原生支持较好，但其他 runtime 无统一支持 |
| broker 隧道 | Unix socket / HTTP / NDJSON 已验证 | stdio 需要额外进程复用和生命周期管理 |
| 多语言 runtime | HTTP/JSON 易接入 | ACP 实现门槛更高 |
| 远程/分布式 | 天然可走 tunnel | 需要额外网桥 |
| 调试和审计 | HTTP/NDJSON 可直接重放、录制 | stdio 调试成本更高 |

**推荐：外部统一用 WebService；dsh 内部可以继续使用 ACP 作为 sidecar 的实现细节。**

即：

```text
SHE control plane
  -> SHE Agent Runtime HTTP/NDJSON
  -> she-dsh-sidecar
       -> dsh-web-service (preferred prototype)
       -> or ACP process (long-term robust backend)
```

这样既不牺牲 dsh 的长连接语义，也不需要让其他 runtime 都实现 ACP。

## 3. 统一协议边界

建议新增包：

```text
@she/agent-runtime-protocol
@she/agent-runtime-client
@she/agent-runtime-sidecar
```

### 3.1 最小 HTTP 契约

```text
GET  /v1/health
GET  /v1/capabilities
GET  /v1/models

POST /v1/sessions
GET  /v1/sessions/:id
POST /v1/sessions/:id/resume
DELETE /v1/sessions/:id

POST /v1/sessions/:id/prompt          # NDJSON stream
POST /v1/sessions/:id/cancel
GET  /v1/sessions/:id/events?after=   # optional long-lived async events
POST /v1/sessions/:id/interactions/:id

POST /v1/sessions/:id/tool-requests/:requestId   # host reply to MCP tool request
```

Prompt NDJSON 事件：

```json
{"type":"event","event":{"kind":"text-delta","text":"..."}}
{"type":"event","event":{"kind":"tool-call","toolName":"...","status":"started"}}
{"type":"interaction-request","interactionId":"..."}
{"type":"tool-request","requestId":"...","toolName":"team_delegate_task","input":{}}
{"type":"turn-end","reason":"completed"}
```

这一点已经由 Qoder bridge 验证可行，应收敛为所有 runtime 的共同协议。

### 3.2 capability 协商

每个 sidecar 在 `/v1/capabilities` 声明真实能力：

```ts
interface RuntimeCapabilities {
  session: { create: true; resume: boolean; dispose: boolean }
  prompt: { stream: true; cancel: boolean; concurrent: false }
  events: { liveSubscription: boolean; replay: boolean }
  interactions: { question: boolean; permission: boolean }
  tools: { hostMediated: boolean; mcp: boolean }
  models: { list: boolean; perPromptOverride: boolean }
  workspace: { files: boolean; attachments: boolean }
}
```

control plane 不根据 runtime kind 猜能力，而是根据 capability 路由。

## 4. 分层架构

```text
apps/control-plane
  AgentRuntimeManager
  TeamToolService
  TaskSubmissionService
        │
        ▼
@she/agent-runtime-client
  HttpRuntimeAdapter（唯一宿主侧 adapter）
        │  HTTP/NDJSON over broker tunnel
        ▼
sandbox sidecar
  @she/agent-runtime-sidecar
    ├─ Session registry
    ├─ Event bus / cursor
    ├─ Tool request correlation
    ├─ Interaction correlation
    ├─ Auth / capability / timeout
    └─ RuntimeBackend
        ├─ QoderSdkBackend
        ├─ OpenCodeHttpBackend
        ├─ DshWebServiceBackend / DshAcpBackend
        └─ CommandStreamJsonBackend (Qwen/dsh headless fallback)
```

这样宿主侧只开发一次 `HttpRuntimeAdapter`，每个 runtime 只实现内部的 `RuntimeBackend`。

## 5. RuntimeBackend 接口

```ts
interface RuntimeBackend {
  health(): Promise<BackendHealth>
  capabilities(): RuntimeCapabilities
  listModels(): Promise<readonly AgentModelOptionView[]>

  createSession(spec: BackendSessionSpec): Promise<BackendSessionRef>
  resumeSession(id: string): Promise<BackendSessionRef>
  disposeSession(id: string): Promise<void>

  prompt(id: string, input: BackendPromptInput): AsyncIterable<BackendEvent>
  cancel(id: string, reason?: string): Promise<void>
  status(id: string): Promise<AgentSessionStatus>

  replyInteraction?(id: string, interactionId: string, answer: AgentInteractionAnswer): Promise<void>
  subscribeEvents?(id: string, after?: string): AsyncIterable<BackendEvent>
}
```

`BackendEvent` 包括：

```text
text / reasoning / tool-call / usage / interaction-request / turn-end / error
```

与现有 `AgentEvent` 对齐，减少适配成本。

## 6. 各 runtime 的开发内容

### 6.1 共性开发（只做一次）

- `@she/agent-runtime-protocol`：
  - HTTP schema、NDJSON event、tool request/reply、capability、错误模型；
- `@she/agent-runtime-client`：
  - 统一 `HttpRuntimeAdapter`；
  - session/prompt/cancel/status/interaction；
  - tool request handler 注入；
- `@she/agent-runtime-sidecar`：
  - HTTP server；
  - session registry；
  - NDJSON stream encoder；
  - tool request correlation/timeout；
  - event cursor and optional async subscription；
  - capability negotiation；
- conformance test suite：
  - fake backend + fake control plane；
  - 每个 runtime sidecar 必须通过同一批用例；
- 安全：
  - sandbox UDS / broker tunnel；
  - sidecar 不持有 control-plane token；
  - tool request 的 agentId/topicId/taskId 由 host 绑定。

### 6.2 OpenCode

已有基础：原生 HTTP session/prompt/event/permission。

仍需：

1. `OpenCodeHttpBackend` 将 OpenCode API 映射到统一协议；
2. 统一事件映射：
   - assistant text/reasoning/tool/forms/permissions -> BackendEvent；
3. MCP tool 注入：
   - 优先研究 OpenCode 的 MCP/custom tool 配置能力；
   - 若不能 per-session 注入，则由 sidecar 提供本地 MCP server 并纳入 session 配置；
4. tool request 回传：
   - MCP tool -> sidecar -> host tool-request -> control plane；
5. interaction reply 和 cancel 的语义对齐；
6. 长会话 event cursor/重连测试。

**预期：OpenCode 是第二个应该完成的 runtime。**

### 6.3 dsh

当前 SHE 生产 driver 已使用官方 `dsh --profile acp` 长连接；legacy headless adapter 仅保留兼容。

实现路线：

```text
Phase 4 已实现：
  dsh --profile acp (stdio JSON-RPC)
    -> DshAcpBackend
    -> she-agent-runtime sidecar
    -> host-mediated Team MCP
```

仍需：

1. 选择 dsh-web-service 版本并固定；
2. 验证 session/create/resume、prompt-stream、events、cancel、questions、模型；
3. 如果不满足，复用其 API 设计，基于 ACP 实现 `DshAcpBackend`；
4. MCP tool 注入/回传；
5. 统一错误和取消语义；
6. 长驻进程生命周期、sandbox 重启恢复。

**不要在控制面直接依赖 dsh-web-service 的原始 REST 形状**，要经过 sidecar 标准化。

### 6.4 Qoder CN

已有 `QoderBridgeServer` 和宿主 `QoderAgentAdapter`，这是最接近统一协议的实现。

仍需：

1. 把 Qoder bridge 的协议收敛成 `@she/agent-runtime-protocol` v1；
2. 将现有 `QoderAgentAdapter` 替换为统一 `HttpRuntimeAdapter`；
3. 保留 Qoder 特有：
   - SDK auth/proxy；
   - permission interaction；
   - remote-control 网络阻断；
   - 不可信的 sandbox-native 账号边界；
4. 支持统一 `tool-request` / interaction / event stream；
5. 增加 `QoderSdkBackend` 作为 sidecar 内部后端。

**Qoder 是闭源特例，但其 HTTP sidecar 形态应和其他 runtime 共用。**

### 6.5 Qwen Code

Qwen Code 拆分 `qwen-code-0`（0.29.x）和 `qwen-code-1`（1.0 preview）。0.29.x 已实现 daemon backend/sidecar；1.0 preview 调研表明其 headless/stream-json 可评估，但权限参数、model-proxy 配置和安装方式存在断点，暂不替换生产线。0.29.5/daemon 调研结论：

- 已有 `qwen serve` HTTP + SSE daemon（实验性）：
  - `POST /session` 创建 session；
  - `POST /session/:id/prompt` 发送 prompt；
  - `GET /session/:id/events` SSE，支持 `Last-Event-ID` 重连回放；
  - `POST /session/:id/cancel` 取消；
  - permission requests/responses；
  - persisted transcript、session load/resume、workspace、models；
  - 默认 loopback 无 bearer，非 loopback 需要 token，和 sandbox 内网语义可适配。
- 还有 `qwen --acp`、SDK/headless、`--mcp-config`、MCP runtime management、官方 TypeScript/Python/Java SDK。
- Qwen SDK 支持 embedded MCP server（`mcpServers` 的 `type: 'sdk'`），因此 Team MCP tool 注入的可行性比其他 runtime 高。
- Qwen 自身也有 Agent Teams / cross-session mailbox 等内置协同能力，但 SHE 不应让这些能力成为跨 runtime 的控制面；它们最多作为 backend capability。

对 SHE 的建议：

1. 首选实现 `QwenDaemonBackend`，把 `qwen serve` 的 session/prompt/SSE/cancel/permission 映射到统一协议；
2. 用官方 daemon REST 或 SDK 作为 backend，不在 control-plane 直接依赖其 API；
3. Team MCP tool 优先走：
   - host-mediated tool channel；或
   - Qwen SDK embedded MCP + host callback；
4. 保留 `CommandStreamJsonBackend` 作为 daemon 不可用时的 fallback；
5. Qwen 有潜力成为可完整担任 Flat Team leader 的 runtime，优先级应高于 dsh。

**Qwen 不需要和 dsh 共用 command sidecar；它已经有独立的 daemon backend，应直接适配其 HTTP/SSE 能力。**

## 7. 团队通信应放在哪一层

Team MCP tools 不应由每个 runtime 各自实现。

正确结构：

```text
agent runtime native MCP tool
  -> runtime sidecar emits tool-request
  -> @she/agent-runtime-client
  -> AgentRuntimeManager
  -> TeamToolService
  -> Team/Task/Event storage
```

因此，统一协议必须包含工具请求/响应通道。否则每个 runtime 会各写一套 team API 客户端，无法共用。

## 8. 异步消息和结果回传

Phase 6.1 已增加 mailbox wake task；busy recipient 仍保持 pull 模式。统一协议的可选事件订阅仍可作为后续优化：

```text
GET /v1/sessions/:id/events
```

host 可把以下事件注入 resident session：

- team message received
- child task completed
- child task failed
- approval/question
- session resumed

但需要 capability 声明；不支持 live subscription 的 runtime 退化为：

- 下个 prompt 注入 unread mailbox；
- 或 lead 主动轮询 `team_read_result`。

这样 OpenCode/dsh 即使暂不支持 MCP tools，也能逐步支持消息注入。

## 9. 建议的实施顺序

### Phase 0：设计冻结

- 确定 `@she/agent-runtime-protocol` v1；
- 定义 capability；
- 定义 tool-request/reply、event、interaction；
- 定义 conformance suite。

### Phase 1：Qoder 收敛

- Qoder bridge 现有的 HTTP/NDJSON 协议对齐；
- 宿主侧合并到统一 `HttpRuntimeAdapter`；
- 保持 Flat Team MCP tools 回归通过。

### Phase 2：OpenCode

- OpenCode backend + sidecar；
- 先打通长会话、事件、cancel、interaction；
- 再接 MCP tool bridge；
- 让 OpenCode 能作为 lead 或可通信 member。

### Phase 3：dsh

- 验证 dsh-web-service；
- 实现 DshWebServiceBackend 或 DshAcpBackend；
- 接统一事件和工具通道；
- 替代当前 headless one-shot。

### Phase 4：Qwen Code

- 复用 CommandStreamJsonBackend；
- 打通 session/resume/cancel/stream；
- 再评估 MCP tool 能力。

### Phase 5：团队能力增强

- 异步消息唤醒；
- child result 自动注入 lead（Phase 6.1 已完成）；
- budget/model policy 执行（Phase 6.1 已完成 soft guard）；
- 跨 team federation。

## 9.1 Phase 0 已落地

Phase 0 已新增 `@she/agent-runtime`：

- `protocol`：SHE Agent Runtime Protocol v1；
- `client`：统一 `RuntimeHttpClient` / `RuntimeHttpAdapter`；
- `sidecar`：`RuntimeSidecarServer` / `RuntimeBackend`；
- `conformance`：可复用 conformance runner；
- Fake backend 测试覆盖 health、capability、session、prompt NDJSON、tool request/reply、interaction、auth、cancel 和 conformance runner。

详见 `docs/20261206-实施-统一AgentRuntimeWebService-Phase0.md`。

Phase 1 已将 Qoder 生产入口切换到统一协议，详见 `docs/20261206-实施-统一AgentRuntimeWebService-Phase1.md`。

Phase 2 已实现 OpenCode backend/sidecar 和 host-mediated Team MCP；当前生产 adapter 也已启用 client-MCP 工具路径，详见 `docs/20261206-实施-统一AgentRuntimeWebService-Phase2.md`。

Phase 3 已完成 Qwen Code 0（0.29.x）daemon backend/sidecar，并通过本地 HTTP MCP server + `POST /workspace/mcp/servers` 接入 Team MCP tools；同时新增 `qwen-code-0` driver、`qwen0` sandbox recipe 和 `pnpm qwen0:worker-image` 镜像构建入口。1.0 Preview 调研已整合为独立 `qwen-code-1` PoC 线，详见 `docs/20261206-实施-统一AgentRuntimeWebService-Phase3.md` 和 `docs/20261207-调研-Qwen-Code-1.0-Preview.md`。

## 9.2 Qwen Code 版本命名

- `qwen-code-0`：`0.29.x` 系列；
- `qwen-code-1`：`1.0` preview 系列。

两个系列必须分别声明 adapterId/recipeId 和 capability；不能只靠二进制名 `qwen` 区分 runtime 行为。`qwen-code-1` 的调研由另一个 dsh 推进，后续汇总。

## 10. 工程原则

1. **不追求 OpenCode wire compatibility**，只复用其模型；
2. **不把 ACP 作为唯一外部协议**，但可以是 dsh 内部后端；
3. **控制面只依赖统一协议和 capability**，不写 runtime-specific if/else；
4. **team communication 属于 SHE 控制面**，不是 runtime 原生权限；
5. **每个 runtime 的闭源/安全差异放在 sidecar backend 内**；
6. **所有 sidecar 必须通过同一套 conformance tests**；
7. **先让 OpenCode 和 Qoder 可用，再升级 dsh，最后处理 Qwen 和高级团队协作**。
