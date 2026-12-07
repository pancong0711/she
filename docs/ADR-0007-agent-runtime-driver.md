# ADR-0007: Agent Runtime Driver 与 Recipe 能力分级

> 状态：Accepted for implementation
> 日期：2026-11-30
> 关联：`docs/AGENT-RUNTIME-RECIPES.md`、`docs/ADR-0006-model-credential-boundary.md`

## 1. 背景

SHE 的 sandbox recipe 解决的是“如何在隔离容器里安装一个 agent CLI”，但安装成功不等于：

- agent 有稳定的 HTTP/stdio runtime；
- SHE 能创建、恢复和取消 session；
- SHE 能发现模型；
- SHE 能映射 prompt、tool call、流式文本和审批事件；
- provider 凭据可以安全配置。

因此必须把 **recipe 安装能力** 和 **Agent 路由能力** 分开。

## 2. 能力分级

Recipe 必须声明：

```ts
runtimeStatus: 'chat-routable' | 'install-only' | 'bridge-only'
capabilities: {
  chatRoutable: boolean
  modelDiscovery: boolean
  sessionResume: boolean
}
```

含义：

- `chat-routable`：有完整 AgentRuntimeDriver，可进入 Agent Registry，可被 Chat/Task 选择；
- `install-only`：只完成安装与二进制验证，不进入 Registry；
- `bridge-only`：安装的是协议桥接器，仍依赖外部 agent runtime。

当前 OpenCode（HTTP + sidecar）、Qwen Code 0（daemon sidecar）、dsh（ACP sidecar）和 Qoder（sidecar）是 `chat-routable`。

Qwen Code driver 使用 broker exec + headless `--output-format stream-json`，
以 `--session-id` 创建 session，以 `--resume` 继续 session；模型发现暂未实现。

dsh driver 使用 `she-agent-runtime` sidecar，内部维持一个长生命周期 `dsh --profile acp` 子进程；
支持 session create/resume/close、流式事件、cancel、permission reply、ACP config option model discovery，以及 host-mediated Team MCP tools。legacy `dsh --profile headless` adapter 仅保留兼容。

## 3. AgentRuntimeDriver

未来每个可路由 agent 实现统一接口：

```ts
interface AgentRuntimeDriver {
  readonly kind: string
  readonly capabilities: readonly string[]

  health(): Promise<AgentHealth>
  listModels(): Promise<readonly AgentModelOptionView[]>

  createSession(spec: AgentSessionSpec): Promise<AgentSessionRef>
  resumeSession(externalSessionId: string): Promise<AgentSessionRef>
  prompt(input: AgentPromptRequest): AsyncIterable<AgentEventEnvelope>
  cancel(externalSessionId: string): Promise<void>

  diagnostics(agentId: string): Promise<AgentDiagnosticsView>
}
```

AgentRuntimeManager 负责：

1. 从 Broker 发现带 `agentRuntime` 的 sandbox；
2. 根据 `runtime.kind` 选择 driver；
3. 调用 driver 做 health/diagnostics/model discovery；
4. 只有 driver 存在且声明 `agent.prompt` 时才注册为可路由 Agent；
5. 没有 driver 的 sandbox 不进入 Agent Registry。

## 4. 模型与凭据

`AgentModelRef` 是通用结构，但模型列表发现和实际应用是 adapter-specific：

- OpenCode：`/api/model`，model provider/model/variant/effort；
- Qwen Code：已实现 headless `stream-json` command driver；模型发现仍待实现；
- dsh：已实现 ACP 长连接 sidecar driver、model discovery 与 Team MCP bridge；legacy headless command adapter 保留兼容；
- Hermes：已有 ACP server，但当前 broker exec 不是长连接双向 JSON-RPC 通道，暂保持 install-only；
- Kimi Code：需要确认/实现其 headless 或 ACP/server 入口；
- ZCode：`zcode-acp-server` 是 ACP bridge，必须另有官方 ZCode runtime。

长期 provider key 必须遵循 ADR-0006：

- 宿主 credential broker 持有真实 key；
- sandbox 只拿到 opaque capability 和受控 endpoint；
- 不把 raw key 通过 env/argv/tmp 注入 sandbox。

## 5. 新增 agent 的验收条件

新增 Kimi Code / Qwen Code / ZCode / 其他 agent 时，必须逐项验收：

- [ ] 固定 npm 包、版本、binary、Node 版本；
- [ ] 非交互调用入口；
- [ ] health/readiness；
- [ ] session create/resume；
- [ ] 流式文本、tool call、错误和 cancel；
- [ ] 模型列表和模型切换；
- [ ] workspace/cwd 注入；
- [ ] provider/auth 配置映射；
- [ ] credential broker 兼容性；
- [ ] prompt injection 下不暴露 raw key；
- [ ] PWA 显示真实能力，不把 install-only 伪装成 routable；
- [ ] 失败时不注册 Agent、不创建半成品 Task/Session。
