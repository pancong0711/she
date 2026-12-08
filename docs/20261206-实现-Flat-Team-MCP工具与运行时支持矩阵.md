# Flat Team MCP 工具与运行时支持矩阵

> 日期：2026-12-06
> 状态：Qoder CN、OpenCode、Qwen Code 0、dsh 的 Team MCP tools 已接入；2026-12-13 完成 readiness、认证与 mailbox 可靠性修复
> 关联：`docs/20261206-设计-Flat-Team与Qoder远程连接边界.md`

## 1. 边界

Flat Team 不是 agent runtime 内置的团队能力。团队关系、capability、任务路由和消息持久化都在 SHE 控制面；agent runtime 只通过 host-mediated tools 调用 SHE。

```text
Qoder sandbox
  -> in-process MCP server (sandbox side)
  -> NDJSON tool-request on active prompt stream
  -> Qoder bridge
  -> QoderAgentAdapter
  -> AgentRuntimeManager host tool handler
  -> TeamToolService
  -> SHE Team/Task/Event stores
```

sandbox 不接收 control-plane/broker token。工具调用的授权上下文由 host 侧的 agentId、topicId、taskId 决定，不能由模型输入伪造。

## 2. 已实现工具

| Tool | 作用 | 授权 |
|---|---|---|
| `team_context` | 当前 agent 的团队、topic、active lead 状态 | 必须是团队成员 |
| `team_list_members` | 列出成员、health、execute/delegate/read/cancel 能力 | 必须是团队成员 |
| `team_send_message` | 向同团队 agent 发送持久化消息 | sender/recipient 都必须是团队成员 |
| `team_list_messages` | 读取当前 agent 的 inbox/outbox，可过滤未读 | 必须是团队成员 |
| `team_ack_messages` | 确认已处理的 inbox 消息 | 必须是消息接收方 |
| `team_delegate_task` | 给允许的 worker 创建 child task | `canDelegate`、当前 active lead、allowed target、depth=1、fanout<=3 |
| `team_get_task` | 查询当前 topic 内 team task | `canReadTeamResults` |
| `team_read_result` | 读取 task 状态、artifacts、事件 | `canReadTeamResults` |
| `team_cancel_child_task` | 取消当前 lead 委派的 child task | active lead + `canCancelOwnChildren` |

## 3. 运行时支持矩阵

| Runtime | 作为 team member | 接收 task | 可调用 team MCP tools | 当前状态 |
|---|---|---|---|---|
| Qoder CN | 是 | 是 | 是 | 完整 |
| OpenCode | 是 | 是 | 是 | client-MCP host-mediated bridge |
| Qwen Code 0 | 是 | 是 | 是 | daemon + local MCP bridge |
| dsh | 是 | 是 | 是 | ACP sidecar + session MCP bridge |
| Qwen Code 1 Preview | PoC | PoC | 否 | 独立 identity，未接 Team MCP |
| host OpenCode | 是 | 是 | 否 | 当前仅 host adapter 路径 |

这意味着当前可用的协作拓扑是：

```text
任意具备 canDelegate 的团队成员（Qoder / OpenCode / Qwen Code 0 / dsh）
  -> 同团队 executable worker
```

worker 完成任务后，task status、artifacts、events 由 SHE 持久化；lead 可用 `team_read_result` 读取。各完整 runtime 均可调用 `team_send_message`，并在 capability 允许时自行 delegate。

## 4. 当前限制

- 消息默认持久化为 mailbox；接收方是 active team topic 的可执行成员时，控制面会创建幂等 wake task，要求接收方先调用 `team_list_messages`。接收方 busy 时 wake task 会排队；同一 recipient 的 message wake 在 queued/dispatching 时合并，running wake turn 后的新消息会再排下一次 wake。child-result wake 不合并。消息写入与 message wake 创建在同一事务内完成。
- `team_delegate_task` 最大深度为 1，单父任务最多 3 个 child task。
- `modelPolicy` 的 default/allowed model 已接入 task resolve；`maxCreditsPerTask` 作为 streamed usage 的 soft token-credit guard 执行。provider USD 真扣费仍由 model-proxy capability 负责。
- child task 进入终态后，TaskWorker 会为 active lead 创建幂等 result wake task；启动时还有 reconciliation 补建丢失的 wake。lead 在该 turn 中仍通过 `team_read_result` 读取详细结果。
- OpenCode/dsh/Qwen Code 0 的 MCP 注入需要各自 runtime 的 tool/MCP 配置路径，不能复用 Qoder 的 in-process SDK 方案。
- Qwen Team MCP 必须在 sidecar 启动注册成功后才会声明 `tools.host-mediated`；注册失败不会伪报 ready。
- Qwen/dsh 本地 MCP HTTP endpoint 使用 sidecar 启动时生成的 bearer token；dsh 通过 ACP `mcpServers[].headers` 注入，Qwen 通过 workspace MCP config headers 注入。
- Team mailbox 支持 `idempotencyKey`、`cursor` 分页和更明确的 unread 语义；child-result reconciliation 同时支持启动补偿和周期补偿。
- dsh 持久化非 secret session 元数据，sidecar 重启后恢复 workspace/sessionKey/model 并显式 ACP `session/resume`。
- 详细修复记录见 `docs/20261213-修复-运行时P0与FlatTeam可靠性.md`。
