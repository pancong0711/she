# Flat Team MCP 工具与运行时支持矩阵

> 日期：2026-12-06
> 状态：Qoder CN MCP team tools MVP 已实现；OpenCode/dsh 尚未接入 team tools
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
| `team_list_messages` | 读取当前 agent 的 inbox/outbox | 必须是团队成员 |
| `team_delegate_task` | 给允许的 worker 创建 child task | `canDelegate`、当前 active lead、allowed target、depth=1、fanout<=3 |
| `team_get_task` | 查询当前 topic 内 team task | `canReadTeamResults` |
| `team_read_result` | 读取 task 状态、artifacts、事件 | `canReadTeamResults` |
| `team_cancel_child_task` | 取消当前 lead 委派的 child task | active lead + `canCancelOwnChildren` |

## 3. 运行时支持矩阵

| Runtime | 作为 team member | 接收 task | 可调用 team MCP tools | 当前状态 |
|---|---|---|---|---|
| Qoder CN | 是 | 是 | 是 | team tools MVP 已接入 |
| OpenCode | 是 | 是 | 否 | task worker 可用，MCP tool bridge 未实现 |
| dsh | 是 | 是 | 否 | task worker 可用，MCP tool bridge 未实现 |
| host OpenCode | 是 | 是 | 否 | 同上 |

这意味着当前可用的最小协作拓扑是：

```text
Qoder CN lead（可 delegate/read result/send message）
  -> OpenCode / dsh / Qoder worker
```

worker 完成任务后，task status、artifacts、events 由 SHE 持久化；Qoder lead 可用 `team_read_result` 读取。OpenCode/dsh worker 当前不能主动调用 `team_send_message`，也不能自行 delegate。

## 4. 当前限制

- 消息是 mailbox/pull 模式，不会主动唤醒空闲 agent；接收方在下一轮运行中调用 `team_list_messages` 才读取。
- `team_delegate_task` 最大深度为 1，单父任务最多 3 个 child task。
- 模型白名单和 `maxCreditsPerTask` 已持久化，但尚未接入真实扣费/模型切换审批。
- 没有自动将 child result 注入 lead 的下一次 prompt；需要 lead 主动轮询或由上层 workflow 后续实现。
- OpenCode/dsh 的 MCP 注入需要各自 runtime 的 tool/MCP 配置路径，不能复用 Qoder 的 in-process SDK 方案。
