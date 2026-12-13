# 设计：同一 TeamGroup 内 Secretary 与 Worker 的通信

> 兼容说明（2026-12-09）：TeamGroup 仍保留，但 Secretary/Worker 不再是 Agent 全局角色；授权改为 Task 树 coordinator + TeamLeadGrant。见 `docs/FLAT-TEAM-DYNAMIC-COORDINATOR.md`。

> 日期：2026-12-04 ｜ 状态：需求已确认，设计 v0.1，按 Slice 实施
> 范围：同一 Group 内 Secretary/Worker 的直接通信、组内通知和任务协作
> 关联：
> - `docs/20261204-设计-Agent2Agent通信-AgentGroup与公共Worker池.md`
> - `docs/20261203-设计-Agent通信任务与Mailbox评审稿.md`
> - `docs/20261204-设计-共享Worker任务数据生命周期与阅后即焚.md`

## 0. 结论先行

1. 公共 Worker 池可以先暂缓；当前优先解决 **私有 TeamGroup 内 Secretary 与 Worker 的通信**。

2. 引入 **TeamGroup**：
   - 一个 Group 可以同时包含 Secretary 和 Worker；
   - Group 是协作/可见性边界，不是执行者；
   - Task 仍然只能落到一个具体 Worker。

3. 通信分两类：
   - **任务驱动通信**：`task.assignment` / `task.clarification` / `task.report`；
   - **协作通信**：`coordination.request` / `coordination.response` / `coordination.notice`。

4. 同一 TeamGroup 内允许：
   - Secretary → Worker：协调信息或任务补充；
   - Worker → Secretary：问题、状态、补充说明；
   - Secretary ↔ Secretary：协作请求/响应/通知；
   - 不允许 Worker ↔ Worker 自由通信。

5. 任务分派仍必须走 TaskScheduler，不能把 `coordination.*` 当成任务派发。

6. Group 消息采用 **一封发给一个具体 Agent 的持久通信** 进行 fanout：
   - 不新增第二套 Message；
   - 每个 recipient 生成独立 CommunicationMessage；
   - 每条消息有独立 delivery state；
   - 一个成员投递失败不影响其他成员。

## 1. 为什么需要 TeamGroup

当前 AgentGroup 分成：

```text
SecretaryGroup: 只包含 Secretary
WorkerGroup:    只包含 Worker，用于任务调度
```

这对“任务路由”足够，但不能表达：

```text
同一个项目/团队的 Secretary 和 Worker 需要互相沟通
```

例如：

```text
Secretary A 负责理解需求、拆解任务
Worker A/B 负责执行
Worker A 在执行中需要向 Secretary A 询问上下文
Secretary A 需要把新约束通知 Worker A
另一个 Secretary B 需要获取项目状态
```

这些不是单纯的 Task assignment/report，而是同组协作通信。

因此需要一个混合角色的协作 Group。

## 2. AgentGroup 类型扩展

新增 kind：

```ts
type AgentGroupKind = 'secretary' | 'worker' | 'team'
```

### 2.1 成员约束

| Group kind | 允许成员 | 用途 |
|---|---|---|
| `secretary` | Secretary | Secretary 组织/通知 |
| `worker` | Worker | Task 调度池 |
| `team` | Secretary + Worker | 协作通信、组内通知、任务协作 |

约束：

- Worker 仍只能属于一个可调度 `WorkerGroup`；
- TeamGroup 不参与 WorkerGroup 调度计数；
- 一个 Worker 可以属于一个 WorkerGroup，同时属于多个 TeamGroup；
- 一个 Secretary 可以属于多个 SecretaryGroup/TeamGroup；
- Group 成员角色不能是 `custom`；
- Agent 不能自行加入/退出 Group。

### 2.2 TeamGroup 的 scope/visibility

第一版建议：

- TeamGroup scope 只能是 `owner` 或 `tenant`；
- TeamGroup 不允许 `shared`；
- TeamGroup visibility 只能是 `private` 或 `tenant`；
- TeamGroup 不允许配置 Worker data policy；
- TeamGroup 不允许配置 Worker scheduling policy。

公共 Worker 池后续可以单独属于 `worker` Group，不混入 TeamGroup。

## 3. 通信方向与权限

### 3.1 允许

```text
Secretary → Secretary    coordination.request / response / notice
Secretary → Worker       coordination.request / response / notice
Worker    → Secretary    coordination.request / response / notice
```

### 3.2 禁止

```text
Worker → Worker          禁止自由通信
任意 Agent → 非本 Group 成员  禁止
Agent → 非本 TeamGroup 的其他 TeamGroup  第一版禁止
```

### 3.3 任务通信不走 coordination

以下仍由 Task 系统处理：

```text
Secretary → Worker  task.assignment
Secretary → Worker  task.clarification
Worker → Secretary  task.report
```

`coordination.*`：

- 不创建 Task；
- 不改变 Task 状态机；
- 不替代 task.report；
- 只能作为持久消息进入 recipient inbox。

## 4. Communication 模型复用

不新增消息表。继续使用 `CommunicationMessage`，新增 recipient 维度：

```ts
interface CommunicationRecipient {
  agentId?: string
  sessionId?: string
  role: CommunicationActorRole
  groupId?: string
}
```

规则：

- 每条 fanout 消息仍有明确 `recipient.agentId` 和 `recipient.sessionId`；
- `recipient.groupId` 只用于审计/来源追踪；
- `correlation.threadId` 可设为 `group:<groupId>`；
- message idempotency key：

```text
coordination:<requestId>:<recipientAgentId>
```

## 5. 发送 API

建议新增：

```text
POST /v1/coordinations
```

请求：

```json
{
  "requestId": "uuid",
  "senderAgentId": "sandbox:secretary-a:dsh",
  "senderSessionId": "session-a",
  "groupId": "team-alpha",
  "target": {
    "kind": "agent",
    "agentId": "sandbox:worker-a:dsh"
  },
  "kind": "coordination.request",
  "text": "请补充数据库迁移的执行约束",
  "priority": "normal",
  "topicId": "topic-123"
}
```

Group 广播 target：

```json
{
  "target": { "kind": "group", "groupId": "team-alpha" }
}
```

响应：

```json
{
  "messages": [],
  "skipped": [
    { "agentId": "worker-b", "reason": "no active session" }
  ]
}
```

约束：

- sender 必须是 Group enabled 成员；
- direct target 必须是同一 Group enabled 成员；
- Worker sender 只能发给 Secretary；
- Worker recipient 只能由 Secretary 发送；
- 所有 recipient 的 session 必须属于对应 Agent；
- `coordination.request/response/notice` 三种 kind 分开校验；
- 文本长度上限；
- 不允许 secret 或任意二进制内容进入 coordination payload；
- 不允许通过 coordination 传平台用户身份、App Secret、token。

## 6. Session 解析与投递

CommunicationDeliveryWorker 目前要求 message 带 `recipient.sessionId`，因此发送时必须解析：

```text
1. target 指定 sessionId：校验 session.agentId === target.agentId；
2. 未指定：查找 target Agent 在 topic 下最近的非 closed session；
3. 仍没有：查找该 Agent 最近的可用 session；
4. 没有可用 session：跳过该 recipient，记录 skipped 原因。
```

Group fanout：

- 每个 recipient 单独生成 message；
- 每个 message 独立 claim/deliver/ack；
- 一个成员投递失败不影响其他成员；
- 所有成员都 skipped 时 API 返回 409，不静默成功；
- 不能对 Worker 的 task workspace 发消息，只能进入 Agent mailbox。

## 7. 与 Task 的关系

- Task assignment/report/clarification 继续使用现有语义；
- Coordinator 不允许用 coordination.request 创建新 Task；
- TeamGroup 通信可以作为 Task 的补充上下文，但 TaskRunner 不自动把整个 Group mailbox 注入 Task prompt；
- 只在明确发给该 Agent 的 inbox delivery 时注入；
- Worker 的 `task.report` 仍然回到发起该 Task 的 Secretary，不因 TeamGroup fanout 改变；
- TeamGroup 内的 Secretary 可以看到发给自己的协作消息，但不能自动看到其他 Secretary 的私有会话。

## 8. 安全边界

- Group membership 是通信授权边界；
- Group 不是 Task 授权：Task 仍需 WorkerGroup / Agent 路由和 Grant；
- Worker 不能通过 coordination 把任务“转包”给其他 Worker；
- Worker 不能直接给 Connector/最终用户发消息；
- coordination payload 必须有长度上限；
- API 只接受显式 sender/target，不接受任意 recipient 列表；
- 消息日志和审计只保存 metadata 与摘要，不保存 secret；
- Group 删除前必须处理未完成消息/成员关系；
- Group 停用后不再接受新消息，但历史消息保留。

## 9. PWA 最小范围

后续页面需要：

- TeamGroup 列表和成员管理；
- Secretary/Worker 角色标识；
- Group 内协作消息时间线；
- 发送 coordination.notice / request；
- 显示哪些成员因无 session 被跳过；
- 禁止 Worker↔Worker 的发送入口。

第一版可以先只完成 control-plane API 和测试，PWA 在下一刀补。

## 10. 实施切片

### Slice A：TeamGroup

- AgentGroup kind 增加 `team`；
- 成员角色校验支持 Secretary + Worker；
- TeamGroup 禁止 shared scope / worker data policy / scheduling policy；
- 测试：混合成员、非法角色、WorkerGroup 调度不受影响。

### Slice B：CoordinationService

- 新增 coordination 发送服务；
- Group membership 校验；
- direct/group target；
- role 方向校验；
- session 解析；
- fanout 独立 message；
- idempotency、审计事件、skipped 返回。

### Slice C：API 与投递闭环

- `POST /v1/coordinations`；
- 复用 CommunicationDeliveryWorker；
- direct 与 group 投递测试；
- 无 session dead-letter/skip 测试；
- Worker↔Worker 负例。

### Slice D：PWA

- TeamGroup 管理；
- 消息时间线；
- 发送表单与失败提示。

## 11. 验收不变量

- [ ] TeamGroup 可同时包含 Secretary 和 Worker；
- [ ] Worker 仍只能属于一个可调度 WorkerGroup；
- [ ] TeamGroup 不参与 Worker 调度；
- [ ] Worker→Worker 通信被拒绝；
- [ ] coordination 不创建 Task；
- [ ] Group fanout 每个成员独立投递；
- [ ] 一个成员无 session 不影响其他成员；
- [ ] 所有 recipient 必须属于同一 TeamGroup；
- [ ] Task assignment/report/clarification 行为不回归；
- [ ] 消息不会绕过 Connector 的秘书/用户边界。


## 12. 实施记录

### 2026-12-04：Slice A/B/C 首期

已完成：

- AgentGroup 增加 `team` kind；
- TeamGroup 支持 Secretary + Worker 混合成员；
- TeamGroup 禁止 shared scope/public visibility；
- TeamGroup 不参与 Worker 调度，不配置 Worker data/scheduling policy；
- `CoordinationService`：
  - sender/target 必须属于同一 TeamGroup；
  - 同组 direct agent 与 group fanout；
  - Secretary→Secretary、Secretary→Worker、Worker→Secretary；
  - Worker→Worker 拒绝；
  - session 自动解析，无 session 产生 skipped；
  - 每个 recipient 独立消息、独立幂等键；
  - 复用 CommunicationDeliveryWorker；
- `POST /v1/coordinations`；
- Communication recipient 增加 `groupId` 与 SQLite migration v15；
- PWA API wrapper `sendCoordination()`；
- 测试覆盖 direct、fanout、角色负例、跨组负例、幂等。

验证：

```text
tsc -b              ✓
vue-tsc --noEmit    ✓
Vitest              ✓ 85 files / 427 tests
```

下一步：

- PWA TeamGroup 管理与消息时间线；
- SecretaryGroup/TeamGroup notice UI；
- 跨 TeamGroup 通信仍保持禁止；
- 公共 Worker 池暂缓，先稳定私有 TeamGroup 协作。

### 2026-12-04：PWA TeamGroup 管理页

已完成：

- PWA 新增 Teams 导航与 `TeamsPage.vue`；
- TeamGroup 创建（owner/tenant scope）；
- TeamGroup 成员管理：
  - 只展示 Secretary/Worker Agent；
  - 防重复加入；
  - 显示角色与 Agent ID；
  - 移出成员；
- 同组 coordination 发送表单：
  - Sender；
  - 整个 TeamGroup 或指定 Agent；
  - request/response/notice；
  - priority；
  - Worker sender 的 direct target 只显示 Secretary；
- TeamGroup 消息时间线：
  - 按 `recipientGroupId` 查询最近 100 条；
  - 显示 kind、state、sender/recipient、priority、摘要和时间；
- `CommunicationRepository.list` 增加 `recipientGroupId` 过滤；
- PWA API 增加 AgentGroup CRUD/成员 API 与 sendCoordination。

验证：

```text
tsc -b              ✓
vue-tsc --noEmit    ✓
```


### 2026-12-04：TeamGroup 生命周期与审计

已完成：

- AgentGroup 增加归档生命周期字段（SQLite migration v16）：
  - `archivedAt`；
  - `archivedBy`；
  - `archiveReason`；
- 归档语义：
  - 归档是软删除，保留成员关系、历史消息与审计；
  - 归档同时将 Group 置为 `enabled=false`，停止接收 coordination，也不再参与路由；
  - 重复归档幂等，不覆盖首次归档人和原因；
- 恢复语义：
  - 显式恢复会清除归档字段并重新启用 Group；
  - 通过 `PATCH /v1/agent-groups/:id` 重新启用时也会清理残留归档元数据，避免 enabled + archived 的不一致状态；
- 新 API：
  - `POST /v1/agent-groups/:id/archive`；
  - `POST /v1/agent-groups/:id/restore`；
  - `GET /v1/agent-groups/:id/audit?limit=100`；
- 审计增强：
  - Group 创建的 `changedFields`、操作人和 enabled 状态进入事件；
  - 成员加入/移出记录操作人；
  - 归档/恢复记录 reason 与 actor；
  - 审计 API 返回最近事件，供 PWA 展示；
- PWA Teams 页面：
  - 显示 active/disabled/archived 状态；
  - 归档原因输入、归档并停用、恢复；
  - Group 审计时间线展示创建、成员变化、配置变更、归档/恢复；
- 新增 coordination → CommunicationDeliveryWorker 集成测试：
  - CoordinationService 生成 recipient 消息；
  - Delivery Worker claim/deliver/ack；
  - 验证 recipientGroupId 被注入发送给 Agent 的 mailbox prompt。

验证：

```text
tsc -b              ✓
vue-tsc --noEmit    ✓
Vitest              ✓ 87 files / 447 tests
```

下一步仍建议：

- coordination 消息详情、状态筛选与失败重试入口；
- TeamGroup 与 Topic 的关联；
- 跨 TeamGroup 通信继续显式禁止。


### 2026-12-04：coordination 消息详情、筛选与失败重试

已完成：

- `GET /v1/communications/:id`：
  - 返回完整 coordination / mailbox 消息详情；
  - 包含 sender/recipient role、session、TeamGroup、thread、idempotencyKey；
  - 包含 attempt、lastError、claimedAt/deliveredAt/ackedAt、expiresAt；
  - 返回完整 payload（text / structured / task-report），列表接口继续只返回 500 字摘要；
- 列表投影补齐 delivery 诊断字段：
  - attempt；
  - lastError；
  - deliveredAt / ackedAt；
  - expiresAt；
- `POST /v1/communications/:id/requeue`：
  - 仅允许 `dead-letter` / `failed` 终态消息人工重试；
  - 重试保持 message id、correlation、idempotencyKey 不变；
  - 重置 attempt=0，清除 lastError/claimedAt/deliveredAt/ackedAt；
  - 记录 `communication.requeued` 审计事件；
  - 不直接调用 Agent，仍由 CommunicationDeliveryWorker 正常 claim/deliver；
- PWA Teams 消息时间线：
  - 支持按 queued/claimed/delivered/acked/failed/expired/dead-letter 筛选；
  - 消息列表显示 attempt 与 lastError；
  - 可展开完整消息详情；
  - dead-letter / failed 消息提供“重新入队”按钮；
- 新增 Communication view 投影测试与手动重试服务测试。

验证：

```text
tsc -b              ✓
vue-tsc --noEmit    ✓
Vitest              ✓ 88 files / 449 tests
```

下一步建议：

- TeamGroup 与 Topic 关联，明确协作消息默认 topic/session 解析边界；
- 对 archived TeamGroup 的历史消息保留与 UI 只读策略做浏览器级验证；
- 跨 TeamGroup 通信继续保持显式禁止。


### 2026-12-04：TeamGroup 与 Topic 关联

已完成：

- AgentGroup 增加可选 `topicId`（SQLite migration v17）；
- 仅 TeamGroup 允许关联 Topic；
- 关联校验：
  - Topic 必须存在；
  - archived Topic 不允许新关联；
  - 非 TeamGroup 传入 topicId 直接拒绝；
- API：
  - `POST /v1/agent-groups` 支持 `topicId`；
  - `PATCH /v1/agent-groups/:id` 支持设置或 `null` 清除 `topicId`；
- Coordination 语义：
  - TeamGroup 未关联 Topic 时，仍可使用请求体中的 `topicId`；
  - TeamGroup 已关联 Topic 时，将其作为默认 `correlation.topicId`；
  - 已关联时若请求显式传入不同 Topic，返回 invalid_request；
  - session 解析限定在 effective Topic 内，不再选取该 Agent 在其他 Topic 的最新 session；
- PWA Teams：
  - 创建 TeamGroup 时选择 Topic；
  - 已有 TeamGroup 可关联/切换/清除 Topic；
  - 显示当前 Topic 标题与 ID；
  - 发送 coordination 时自动携带 TeamGroup 的 Topic；
- 测试覆盖持久化、非法关联、Topic 内 session 解析与显式 Topic 冲突。

验证：

```text
tsc -b              ✓
vue-tsc --noEmit    ✓
Vitest              ✓ 88 files / 451 tests
```

下一步建议：

- 对 TeamGroup Topic 下无可用 session 的情况提供更明确的 PWA 引导；
- 评估 TeamGroup 归档时是否同时停止 Topic 关联的默认解析；
- 跨 TeamGroup 通信继续保持显式禁止。


### 2026-12-06：Qoder Team MCP Tools 与线程回复

已完成：

- coordination 增加 `replyToMessageId` / `threadId`：
  - 顶层消息 thread 为 `coordination:<requestId>`；
  - reply 继承 parent thread；
  - `correlation.parentMessageId` 持久化；
  - 只有原 recipient 可以回复，且必须发给原 sender；
  - group target reply、跨 Team reply、thread 不一致均拒绝；
- Communication list/detail 暴露 `threadId` 和 `parentMessageId`；
- 新增 `TeamToolService`，提供 6 个 actor-scoped 工具：
  - `team_context`；
  - `team_list_members`；
  - `team_send_message`；
  - `team_reply_message`；
  - `team_list_messages`；
  - `team_get_message`；
- Qoder bridge 支持 host-mediated MCP tools：
  - `createSdkMcpServer` / `tool` 注册 `she_team`；
  - prompt NDJSON 增加 `tool-request`；
  - 新增 tool reply endpoint；
  - host 执行、sandbox 无 control-plane/broker token；
- Qoder adapter / control-plane 接线：
  - `AgentRuntimeManager.setTeamToolHandler()`；
  - Qoder driver 绑定当前 agentId/session；
  - TeamToolService 执行结果回到 bridge；
- TeamToolService 审计：
  - `team_tool.invoked`；
  - `team_tool.failed`；
  - 审计只记录 toolName/actor/team/messageIds，不记录正文；
- 新增 Qoder MCP bridge、adapter、TeamToolService 和端到端集成测试。

验证：

```text
tsc -b              ✓
vue-tsc --noEmit    ✓
Vitest              ✓ 94 files / 478 tests
```

补充完成：

- PWA 按 thread 聚合消息并显示 parent/thread；
- TeamToolService 增加每 Agent 每分钟 20 次、16 KiB 文本、最多 3 Worker fanout 限制；
- Team MCP tool 审计进入 Group 审计时间线；
- 真实 qodercn bridge Docker E2E 仍待有账号环境时补跑；
- Task delegation MCP tools 留到 MVP-1。


### 2026-12-06：Team Task Delegation MVP-1

已完成：

- Task 增加 `teamGroupId` / `delegationDepth`，SQLite migration v18；
- Team MCP tools 增加：
  - `team_delegate_task`；
  - `team_get_task`；
  - `team_read_result`；
  - `team_cancel_child_task`；
- Secretary 可向同 Team Worker 委派 child Task；
- child Task 记录 parentTaskId、teamGroupId、delegationDepth=1；
- createdByAgentId/createdByAgentSessionId 由 host 绑定，公共输入不可伪造；
- Worker result 继续由 TaskRunner 以 task.report 回到 Secretary；
- Worker 只能读取自己的 child Task；Secretary 可读本 Team 任务；
- 只有委派 Secretary 可取消 child Task；
- Team tool 审计增加 taskIds；
- PWA Teams 页面显示 TeamGroup child Task 列表与 depth/parent 关系。

验证：

```text
tsc -b              ✓
vue-tsc --noEmit    ✓
Vitest              ✓ 94 files / 478 tests
```


### 2026-12-06：跨 Team Secretary↔Secretary 受限联邦

已完成：

- `TeamFederationLink` 数据模型和 SQLite migration v19；
- federation link 管理 API；
- `POST /v1/team-federation/messages`；
- 仅 Secretary 可跨 Team 通信；
- 目标 Team 唯一 Secretary；
- allowedKinds 和 enabled link 校验；
- 目标 Secretary active session 解析；
- Communication sender 增加 `groupId` 来源审计；
- Team MCP：
  - `team_context` 返回 federation peers；
  - `team_send_federated_message`；
  - `team_reply_message` 自动反向路由 federated reply；
- PWA 显示/创建/撤销 federation link；
- Worker 跨 Team、自动 Task 转发和 worker mesh 继续禁止。

验证：

```text
tsc -b              ✓
vue-tsc --noEmit    ✓
Vitest              ✓ 94 files / 478 tests
```


### 2026-12-06：MVP 收尾硬化

- TeamGroup 增加 1 Secretary / 3 Worker 上限；
- Federation link 创建要求两侧都有唯一 enabled Secretary；
- PWA thread 聚合抽为可测试纯函数；
- 审核补充 federation topic/priority/byte 校验；
- Qoder tool actor 绑定 SHE agentSessionId；
- 全量门禁：93 files / 473 tests。


### 2026-12-06：Phase 4 异步可靠投递

- CommunicationDeliveryState 增加 deferred；
- TeamToolService / FederationService 在 recipient 无 session 时创建 deferred 消息；
- CommunicationService 支持 activateDeferred()；
- 新增 DeferredCommunicationWorker 自动绑定后续出现的 session；
- communication.deferred / communication.activated 审计；
- PWA 支持 deferred 状态筛选；
- 全量门禁：94 files / 476 tests。


### 2026-12-06：Phase 5 Deferred TTL 与运维状态

- deferred 消息默认 24h TTL，并写入 expiresAt；
- CommunicationService.expire() 和 communication.expired 审计；
- DeferredCommunicationWorker 同时处理激活与过期；
- status 增加 waiting/activated/expired/lastRunAt/lastError；
- 新增 GET /v1/communications/deferred/status；
- PWA Teams 展示 deferred delivery 运维状态；
- 全量门禁：94 files / 478 tests。
