# 需求确认：Connector 与 Secretary Agent 一对一绑定

> 兼容说明（2026-12-09）：本文的“一个 Bot ↔ 一个专用 Secretary”是历史目标模型。当前主线支持动态 ConversationRoute 与 scoped TeamLeadGrant；见 `docs/CONVERSATION-ROUTING.md`、`docs/FLAT-TEAM-COMPATIBILITY.md`。

> 日期：2026-12-03
> 状态：已确认目标模型；SHE 侧第一版实现已落地（Connector.agentId + 唯一绑定 + fail-closed 路由）
> 范围：Connector Registry、网关消息路由、PWA Gateway 配置、feishu4dsh 错误回传
> 本轮不修改代码

## 1. 结论

正式目标模型：

```text
一个飞书 Bot / Connector
  ↔ 必须且只能绑定一个专用的 Secretary Agent
```

也就是：

```text
connectorId: feishu-owner
agentId: sandbox:sbx-secretary-owner:dsh
```

绑定关系应该是：

- 每条飞书入站消息先根据 `connectorId` 找到该 Connector；
- 该 Connector 必须有且只有一个 `agentId`；
- SHE 把消息作为 Task 交给这个 Agent；
- 未绑定 Agent 时不允许正常接收/执行消息；
- 不允许同一个 Agent 同时绑定多个 Bot。

在这种模型下，针对 Connector 入站消息的 `SecretaryRoute.externalUserId/conversationKey -> agentId` 不再是主路径。Bot 到 Agent 的关联应在 Connector 创建/编辑时完成。

`externalUserId` 只保留为：

- 平台侧用户身份；
- 未来的可选租户/用户级策略输入；
- 不再负责 Bot 到 Agent 的基础绑定；
- 不是 allowlist。

## 2. 为什么必须一对一

多个 Bot 共用同一个 Agent 会造成实际风险：

- A 和 B 都让同一 Agent 执行任务；
- Agent 工作区、进程、临时文件、缓存共享；
- A 的任务完成时删除过程文件，误删 B 正在使用的文件；
- 并发任务写同一个目录，产生写冲突；
- 恶意/错误操作可能删除同一 workspace、配置甚至 Git 仓库；
- B 可以通过 Agent 查看、修改或删除 A 的任务产物；
- 出问题后无法从 Connector 边界判断是哪个 Bot/用户造成的。

因此不能把“多 Bot → 单 Agent”作为正常产品路径。

## 3. 当前实现事实

### 3.1 Connector Registry 没有 `agentId`

当前 `ConnectorInstance`/`ConnectorInstanceView` 只有：

- id / channel / label；
- statusEndpoint；
- processMode；
- envFile；
- restartPolicy；
- capabilities；
- enabled；
- version。

没有 Connector 级 `agentId`。所以创建 Connector 时无法直接完成 Bot 到 Secretary Agent 的绑定。

### 3.2 当前路由依赖全局默认或 SecretaryRoute

当前消息路由大致是：

```text
SecretaryRoute: connectorId + externalUserId/conversationKey -> agentId
  或
全局 defaultAgentId
  或
任务提交层的宿主默认 Agent fallback
```

全局 `defaultAgentId` 会让多个 Connector 在无显式路由时共用同一个 Agent，这正是需要避免的情况。

### 3.3 显式 SecretaryRoute 要求用户或会话条件

当前 `SecretaryRoute` 要求：

- `externalUserId` 或 `conversationKey` 至少填一个。

因此当前无法表达纯粹的：

```text
connectorId -> agentId
```

这也是为什么用户容易误以为 `externalUserId` 是 Bot 和 Agent 的连接条件；实际上它只是用户级路由条件。

### 3.4 无路由时可能静默 fallback

当前没有匹配路由/默认 Agent 时，任务提交层可能回退到宿主默认 OpenCode Agent。

这是危险行为：

- 用户以为 Bot 没有有效 Agent；
- 消息却可能执行在宿主机默认 Agent 上；
- 多 Bot 场景下无法确认任务实际归属。

### 3.5 Agent 不会收到外部用户身份

当前从 gateway 到 agent 的实际 task request 只包含请求文本/工作区上下文，不会把飞书 `open_id` 写入 prompt。

这是正确的边界，应继续保持。

## 4. 目标数据模型

### 4.1 Connector 增加必填 `agentId`

建议 Connector Registry：

```json
{
  "id": "feishu-owner",
  "channel": "feishu",
  "label": "Owner Feishu Bot",
  "agentId": "sandbox:sbx-secretary-owner:dsh",
  "allowedOpenIds": ["ou_owner"],
  "enabled": true
}
```

要求：

- `agentId` 在创建/保存 Connector 时必须选择；
- `agentId` 必须指向已注册且 enabled 的 Agent；
- Connector 未绑定 Agent 时不能启动接收；
- 每个 Agent 最多绑定一个 Connector；
- Connector 的 `agentId` 是 Bot→Agent 的唯一权威绑定。

### 4.2 SecretaryRoute 的定位

对于 Connector 入站消息：

```text
connectorId -> connector.agentId
```

应直接决定 Agent，不再需要 `externalUserId`/`conversationKey` 路由。

建议：

- PWA 不再要求为正常 Bot 配置 SecretaryRoute；
- 现有 SecretaryRoute 可保留为兼容/迁移能力；
- 有 `connector.agentId` 时，它优先于旧 Route；
- 后续可以移除面向 Connector 的用户级 route 配置；
- 非 Connector 来源（PWA Chat、Schedule、CLI）仍通过 Task target 选择 Agent，不使用这套 Connector 绑定。

### 4.3 访问控制仍是 allowlist

“谁能和 Bot 说话”仍由 Connector allowlist 决定：

```text
FEISHU_ALLOWED_OPEN_IDS=ou_a,ou_b,ou_c
FEISHU_ALLOWED_CHAT_IDS=oc_a,oc_b
```

它不是 `agentId`，也不是 SecretaryRoute：

```text
allowlist      = 能不能进入
connector.agentId = 进来后由哪个 Agent 执行
```

### 4.4 Agent 只接收任务

SHE 是中枢：

```text
飞书 Bot
  → Connector：App 鉴权、allowlist、reply target
  → SHE：connectorId -> agentId、Task、Session、审计
  → Agent：只执行任务，不接收飞书身份
```

Agent 不应获得：

- Feishu App ID / Secret；
- `open_id` / `chat_id`；
- Connector reply target；
- 其他 Bot 的上下文。

## 5. 未绑定 Agent 时的行为

### 5.1 PWA 创建/编辑 Connector

- “Secretary Agent”是必填项；
- 未选择时不能保存/启动；
- Agent 下拉只显示当前已注册、enabled 的 Agent；
- 已被其他 Connector 绑定的 Agent 不可选，或选择时明确提示冲突；
- 保存后 Gateway 卡片显示：

```text
Agent: sandbox:sbx-secretary-owner:dsh
Binding: connected
```

### 5.2 消息到达但无绑定

如果配置被删除、Agent 被禁用或迁移导致绑定失效：

- SHE 必须在任务提交前返回明确错误；
- 不允许 fallback 到其他 Agent；
- 飞书侧应收到用户可读提示，例如：

```text
该飞书机器人尚未绑定 Secretary Agent。
请联系管理员在 SHE Gateway 中为它分配一个 sandbox Agent。
```

建议错误码：

```text
connector_agent_unbound
connector_agent_unavailable
agent_already_bound
no_route
```

### 5.3 Agent 被禁用或 sandbox 不存在

- Connector 状态显示 `Agent unavailable`；
- 入站消息直接失败并回复上述提示；
- 不自动切换其他 Agent；
- 不把任务悄悄放进队列等待未知 Agent。

## 6. 绑定修改规则

- 修改 Connector 的 `agentId` 需要显式确认；
- 正在执行的旧任务不被迁移到新 Agent；
- 新消息使用新绑定；
- 旧 AgentSession 应按会话/Topic 策略关闭或保留只读；
- 不应把旧 Agent 的工作区自动交给新 Agent；
- 需要记录审计事件：`connector.agent_bound` / `connector.agent_unbound`。

## 7. Secretary 与 Worker 的职责边界

长期目标不是让用户直接找 Worker，而是：

```text
用户 ↔ Bot ↔ SHE ↔ Secretary Agent
                      ↓ 分配任务
                    Worker Agent(s)
```

设计意图：

- Secretary Agent 保持在线、可对话、负责理解需求、拆解任务和分配；
- 具体执行由 Worker Agent 在独立 sandbox/workspace 中完成；
- 用户不需要、也不应该直接接触 Worker；
- Connector 只绑定 Secretary，不绑定 Worker；
- Worker 的 Session/Workspace 不应作为用户聊天入口。

当前版本的 Connector 绑定已经落实到 Secretary Agent 层；Secretary 自动派发 Worker、保持在线不被任务阻塞、Task Report 回传给 Secretary 会话等能力仍需后续继续实现。本次不把 Worker 暴露为 Connector 绑定目标。

## 8. 重要边界：一对一 Bot→Agent 不等于一对一 User→Agent

一个 Bot 绑定一个 Agent 后，仍需注意：

- 该 Bot 的 allowlist 可能包含多个用户；
- 这些用户仍会共享同一个 Agent 和 sandbox workspace；
- 如果多个用户同时发任务，仍可能产生文件冲突。

因此：

- 对当前单用户/单团队场景，一个 Bot ↔ 一个 Agent 足够；
- 若未来一个 Bot 要服务多个互不信任的用户/租户，需要继续设计用户级隔离、独立 workspace/Agent 或 per-user sandbox；
- 不应把 `externalUserId` 伪装成隔离机制，除非真正实现独立的 Agent/Session/Workspace 策略。

## 9. 需要做的事项

### SHE / control-plane

- [ ] Connector Registry schema 增加必填 `agentId`；
- [ ] 增加 Agent 唯一绑定约束：一个 Agent 只能绑定一个 Connector；
- [ ] Gateway 入站按 `connectorId` 解析 `agentId`；
- [ ] 有 `connector.agentId` 时不再走全局默认/用户路由 fallback；
- [ ] 未绑定/不可用时返回结构化错误；
- [ ] 记录绑定/解绑审计事件；
- [ ] 兼容旧 SecretaryRoute 的迁移逻辑；
- [ ] 确保 task 只传请求和 workspace，不传平台用户身份。

### PWA Gateway

- [ ] Connector 创建/编辑表单增加必选 Secretary Agent；
- [ ] 只展示已注册且可用的 Agent；
- [ ] 阻止 Agent 重复绑定；
- [ ] 展示绑定状态和不可用原因；
- [ ] 未绑定时禁止保存/启动；
- [ ] 简化或隐藏现有 externalUserId/conversationKey SecretaryRoute UI；
- [ ] 绑定变更确认和审计提示。

### Companion

- [ ] 继续管理 Connector 进程和 env；
- [ ] Connector status 中展示/透传绑定的 Agent 状态；
- [ ] 不在 companion 内做 Agent 选择或 fallback。

### feishu4dsh

- [ ] 能渲染 `connector_agent_unbound` / `connector_agent_unavailable` 等错误；
- [ ] 不自行选择 Agent，不把 Bot 身份传给 Agent；
- [ ] 继续维护 taskId -> reply target；
- [ ] 在 Connector 启动/状态中展示 SHE 返回的绑定状态（若协议提供）。

## 10. 验收标准

- [ ] 新建 Connector 时必须选择一个未绑定的 Secretary Agent；
- [ ] 同一个 Agent 不能绑定第二个 Connector；
- [ ] 单 Bot 单 Agent 不再需要配置 externalUserId 路由；
- [ ] 未绑定 Agent 的 Bot 收到消息时，用户收到明确配置提示；
- [ ] 不会 fallback 到宿主默认 OpenCode Agent；
- [ ] Agent 的 prompt、env、sandbox 中不包含飞书用户身份和 App Secret；
- [ ] 绑定关系变更后新消息进入新 Agent，旧任务不被迁移；
- [ ] Connector 卡片能显示 Agent ID、绑定状态、Agent health。

## 11. 结论

用户的方向是正确的：

```text
一个 Bot 连接到 SHE 后
  → 必须绑定一个专用的 Secretary Agent
  → 绑定关系在 Connector 创建时确定
  → 不再依赖 externalUserId 才能找到 Agent
```

在这个目标下，面向 Connector 的 SecretaryRoute 不再是主路径；它应降级为旧配置兼容或未来的高级覆盖能力。
