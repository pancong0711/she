# 统一模型控制（Agent / AgentSession / Group）

> 日期：2026-12-09
> 状态：Slice 4 主路径已实现
> 关联：`docs/20261204-实现-模型ProviderRoute与Session模型切换.md`、`docs/20261209-规划-真正FlatTeam与动态Agent管理.md`

## 1. 三层模型

```text
Provider Route       宿主 credential / baseUrl / headers / model catalog
Agent.model          Agent 默认模型，新 AgentSession 生效
AgentSession.model   当前 session 覆盖，runtime 支持时 live switch
```

模型目录来自 Agent runtime diagnostics；SHE 不保存 provider secret。

## 2. 统一 API

```http
GET   /v1/agents/:agentId/models
PATCH /v1/agents/:agentId/model
PATCH /v1/sessions/:sessionId/model
GET   /v1/agent-groups/:groupId/agents/models
PATCH /v1/agent-groups/:groupId/agents/model
```

Agent 默认模型：

```json
{ "model": { "providerId": "openai", "modelId": "gpt-5.1", "effort": "high" } }
```

清除 Agent 覆盖：

```json
{ "model": null }
```

Group 批量设置：

```json
{
  "items": [
    { "agentId": "agent-a", "model": { "providerId": "openai", "modelId": "gpt-5.1" } },
    { "agentId": "agent-b", "model": null }
  ]
}
```

返回逐 Agent 结果，允许部分成功：

```ts
interface GroupAgentModelUpdateResultView {
  groupId: string
  results: { agentId: string; ok: boolean; model?: AgentModelRef | null; error?: SheError }[]
  updatedAt: number
}
```

## 3. 校验

- Agent 必须存在；
- 模型必须出现在该 Agent 当前 runtime 模型目录中；
- `routeId/providerId/modelId` 必须匹配；
- session 必须属于对应 Agent/Topic；
- live switch 仅在 runtime 声明支持时执行，否则保存下一次 session 默认/覆盖；
- Group 批量设置仅允许 enabled member，逐项校验、逐项失败。

## 4. CLI

```bash
she agent models <agent-id>
she agent model <agent-id> --provider <provider> --model <model> [--variant <v>] [--effort <e>]
she agent model <agent-id> --clear
she session model <session-id> --provider <provider> --model <model> [--variant <v>] [--effort <e>]
```

## 5. Gateway

```text
/model                                     当前会话 Agent 模型
/model <provider>/<model>                  当前会话模型
/model effort <level>                      当前会话 effort
/model agent <agent-id>                    列出指定 Group Agent 模型
/model agent <agent-id> <provider>/<model> 设置指定 Group Agent 默认模型
```

跨 Agent 模型管理要求：

- Gateway actor 匹配 Connector `ownerActorId`（如已配置）；
- Connector 必须归属 Agent Group；
- 目标 Agent 必须是该 Group enabled member；
- 不允许普通聊天用户管理其他 Group/Agent。

## 6. PWA

- Agents：查看/修改 Agent 默认模型；
- Chat：查看/修改当前 AgentSession 模型；
- Teams：查看 Group 内全部 Agent 当前模型，可逐 Agent 设置或批量应用；
- Agent 模型变更通过统一 API 校验，不再由各页面独立判断。
