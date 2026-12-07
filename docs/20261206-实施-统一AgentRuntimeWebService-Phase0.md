# 实施：统一 Agent Runtime WebService — Phase 0

> 日期：2026-12-06
> 状态：Phase 0 完成
> 关联：`docs/20261206-设计-统一AgentRuntimeWebService.md`

## 1. 本阶段目标

Phase 0 只冻结并验证“协议与框架”，不接入真实 runtime：

- 定义 SHE Agent Runtime WebService Protocol v1；
- 定义 host-side client 与 sandbox-side sidecar 的边界；
- 定义 host-mediated tool request/reply；
- 定义 interaction、session、prompt stream、cancel、event subscription 契约；
- 提供可复用的 conformance runner；
- 用 fake backend 验证 sidecar/client 的完整往返。

## 2. 新增包

```text
@she/agent-runtime
  ./protocol
  ./client
  ./sidecar
  ./conformance
```

包内分层：

| 子路径 | 作用 |
|---|---|
| `protocol` | HTTP/NDJSON 契约、capability、session/prompt/tool/interaction 类型 |
| `client` | 唯一的 host-side `RuntimeHttpClient` + `RuntimeHttpAdapter` |
| `sidecar` | sandbox-side `RuntimeSidecarServer` + `RuntimeBackend` 接口 |
| `conformance` | 可复用的协议 conformance runner |

后续如果 package 体积或发布边界需要，可以拆成三个独立包，但当前先保持一个 workspace package，避免早期跨包依赖和发布管理成本。

## 3. Protocol v1 端点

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
GET  /v1/sessions/:id/events?after=   # optional, capability-gated
POST /v1/sessions/:id/interactions/:id
POST /v1/sessions/:id/tool-requests/:requestId
```

Prompt NDJSON：

```json
{"type":"event","event":{"kind":"text-delta","text":"..."}}
{"type":"event","event":{"kind":"turn-end","reason":"completed"}}
{"type":"tool-request","request":{"requestId":"...","toolName":"team_delegate_task","input":{},"expiresAt":0}}
{"type":"end"}
```

## 4. Capability

已定义的 capability 包括：

- `session.create` / `session.resume` / `session.dispose`
- `prompt.stream` / `prompt.cancel` / `prompt.concurrent`
- `events.live` / `events.replay`
- `interaction.question` / `interaction.permission`
- `tools.host-mediated`
- `models.list` / `models.prompt-override`
- `workspace.attachments`

Control plane 后续应依赖 capability，而不是 runtime kind。

## 5. RuntimeBackend 契约

runtime sidecar 只实现：

```ts
interface RuntimeBackend {
  capabilities()
  health()
  listModels?()

  createSession()
  getSession()
  resumeSession()
  disposeSession()

  prompt(sessionId, input, context)
  cancel()
  replyInteraction?()
  subscribeEvents?()
}
```

其中 `prompt` 的 `context.requestTool(...)` 由 sidecar 转为 `tool-request` NDJSON 行，并等待 host 通过对应 HTTP 路由回传结果。

## 6. Conformance

`runRuntimeConformance(backend, options)` 会启动真实 sidecar + client，检查：

- health；
- capabilities；
- session create/get/resume/dispose；
- 可选真实 prompt probe；
- cancel；
- protocol version。

默认不发送真实 prompt，避免测试或验证阶段消耗模型 token。

## 7. Qwen Code 命名约定

Qwen Code 有多个代际/系列，runtime identity 需要显式区分，避免 recipe、session、health 和 UI 混用：

| 名称 | 版本系列 | 建议 adapterId / recipeId |
|---|---|---|
| Qwen Code 0 | `0.29.x` 系列 | `qwen-code-0` |
| Qwen Code 1 | `1.0` preview 系列 | `qwen-code-1` |

说明：

- 二进制仍然都是 `qwen` 或各自的锁版本安装；
- 对 SHE 暴露的 runtime kind / adapterId 应区分 `qwen-code-0` 与 `qwen-code-1`；
- 两个系列的 daemon/ACP/MCP 能力可能不同，必须分别声明 capability；
- `qwen-code-1` 的调研由另一个 dsh 继续推进，结果后续汇总到本目录。

## 8. 下一步

Phase 1：

- Qoder bridge 收敛到该协议；
- 新增 `QoderSdkBackend`；
- 用统一 `RuntimeHttpAdapter` 替换现有专用 `QoderAgentAdapter`；
- 跑真实 Qoder bridge conformance；
- 保持 Flat Team MCP tools 回归。

Phase 1 完成前不改动现有 Qoder 生产路径，只做并行新增与对照测试。
