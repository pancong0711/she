# 实现说明：Connector Registry 与 Communication/Task 底座

> 日期：2026-12-03
> 状态：Phase 1 + Phase 2 第一切片已实现
> 分支：`feat/connector-communication`
> 关联：
> - `docs/20261203-设计-多Connector接入架构评审稿.md`
> - `docs/20261203-设计-Agent通信任务与Mailbox评审稿.md`
> - `docs/20261203-需求-feishu4dsh多Connector开发需求.md`

## 0. 本切片范围

本实现覆盖：

### Phase 1

- `connectorId` 进入 gateway.v1 消息/命令；
- SecretaryRoute 支持 connector-scoped 路由；
- connector registry 文件与 API；
- ConversationBinding 增加 connectorId；
- PWA Gateway 页面支持 connectorId 字段和 connector registry 只读展示。

### Phase 2 第一切片

- 一套 Communication Log；
- Task 引用 origin/report message；
- task.assignment 自动落库；
- Task 完成后自动生成 task.report 给创建者；
- Communication delivery state / claim inbox 基础能力；
- Communication Log 只读 API；
- SQLite migration v8。

本切片**没有**实现：

- AgentTurnScheduler 自动注入 inbox message；
- input-required/clarification 的完整 agent 循环；
- secretary ↔ secretary coordination 的 UI/工具；
- 跨 tenant mailbox；
- connector 进程托管与真实 `/status` 聚合；
- 钉钉 connector。

## 1. Connector Registry

### 1.1 文件

默认：

```text
$SHE_CONFIG_HOME/connectors.json
```

可用环境变量覆盖：

```sh
SHE_CONNECTORS_FILE=/path/to/connectors.json
```

示例：

```json
{
  "schema": 1,
  "connectors": [
    {
      "id": "feishu-owner",
      "channel": "feishu",
      "label": "Owner Feishu Bot",
      "statusEndpoint": "http://127.0.0.1:9090/status",
      "processMode": "external",
      "capabilities": ["text.inbound", "text.outbound", "card.outbound"],
      "enabled": true,
      "version": "0.21.1",
      "updatedAt": 1790000000000
    }
  ]
}
```

约束：

- `id` 唯一；
- `statusEndpoint` 只允许 loopback；
- 不允许 URL 内嵌凭据；
- 不保存平台 secret；
- capability 去重。

### 1.2 API

```text
GET /v1/connectors
PUT /v1/connectors
```

`PUT` 替换整个 registry。

### 1.3 路由

SecretaryRoute 新增：

```json
{
  "id": "feishu-owner-route",
  "connectorId": "feishu-owner",
  "channel": "feishu",
  "externalUserId": "ou_xxx",
  "agentId": "sandbox:secretary:opencode"
}
```

匹配优先级：

```text
connectorId + externalUserId
connectorId + conversationKey
channel + externalUserId
conversationKey
defaultAgentId
```

如果入站消息没有 connectorId，只匹配没有 connectorId 的旧路由，避免多 App 场景误命中。

## 2. Communication Log

### 2.1 核心模型

新增：

```text
CommunicationMessage
CommunicationKind
CommunicationDeliveryClass
CommunicationDeliveryState
CommunicationPriority
CommunicationPayload
TaskReportKind
```

消息类型：

```text
task.assignment
task.clarification
task.report
coordination.request
coordination.response
coordination.notice
system.notice
```

### 2.2 与 Task 的关系

- CommunicationMessage 是消息事实；
- Task 是执行状态机；
- Task 只保存：
  - `originMessageId`
  - `createdByAgentId`
  - `createdByAgentSessionId`
  - `lastReportMessageId`
- 不复制第二条消息时间线；
- 不创建第二套 Task。

### 2.3 SQLite

Migration `v8` 新增：

- `communication_messages` 表；
- `conversation_bindings.connector_id`；
- `tasks.origin_message_id`；
- `tasks.created_by_agent_id`；
- `tasks.created_by_agent_session_id`；
- `tasks.last_report_message_id`。

索引：

- idempotency unique；
- recipient/state/priority/created_at；
- task/topic。

### 2.4 Repository

新增 `CommunicationRepository`：

```ts
get(id)
findByIdempotencyKey(key)
list(query)
claimQueued(recipientAgentId, limit, at)
save(message)
```

`claimQueued` 按 urgent → high → normal，再按创建时间领取。

## 3. Task assignment / report 自动落库

### 3.1 task.assignment

`TaskSubmissionService.submit` 现在：

- 生成 origin communication ID；
- Task 写入 `originMessageId`；
- 根据是否有 `parentTaskId` 区分：
  - 普通用户/connector 任务：sender role `user`，recipient role `secretary`；
  - secretary 派 worker：sender role `secretary`，recipient role `worker`；
- 生成 `task.assignment` CommunicationMessage；
- 追加 `communication.enqueued` 事件。

`parentTaskId` 已加入 `SubmitTaskRequest`。当提交 worker task 时：

```text
parentTask.agentId        → childTask.createdByAgentId
parentTask.agentSessionId → childTask.createdByAgentSessionId
```

worker 完成后报告会回到父任务对应 agent + AgentSession；报告消息的
`recipient.sessionId` 可用于后续 inbox 注入。

### 3.2 task.report

`TaskRunner` 在任务终态后：

- 如果 task 有 `createdByAgentId`；
- 且配置了 `CommunicationRepository`；
- 自动写入 `task.report`：
  - completed
  - failed
  - cancelled
  - blocked（needs_attention）
- 报告进入 secretary 的 inbox 队列；
- `task.lastReportMessageId` 回写 Task；
- 追加 `communication.enqueued` 事件。

同一 task 使用 idempotency key：

```text
task-report:<taskId>
```

避免重试重复报告。

## 4. Communication API

读取：

```text
GET /v1/communications?recipientAgentId=&taskId=&topicId=&state=&limit=
```

投递生命周期：

```text
POST /v1/communications/claim
POST /v1/communications/:id/deliver
POST /v1/communications/:id/ack
POST /v1/communications/:id/fail
```

语义：

- claim：queued → claimed，并记录 attempt；
- deliver：queued/claimed → delivered；
- ack：delivered → acked；
- fail：retryable 且未超过 maxAttempts → failed；
- 永久失败或超过重试上限 → dead-letter。

所有动作写 `communication.*` 审计事件。

## 5. PWA

Gateway 页面：

- 显示 connector registry 列表；
- Secretary 路由增加 Connector ID 字段；
- 无 connectorId 的旧路由仍兼容单 App 场景。

尚未提供：

- connector 新增/编辑表单；
- connector 进程启动/停止；
- communication timeline 页面；
- input-required 队列视图。

## 6. 验证

已运行：

```text
tsc -b                    ✓
Vitest                    73 files / 358 tests ✓
vue-tsc --noEmit          ✓
```

新增测试：

- connector-scoped secretary route 优先级与 open_id 隔离；
- connector registry 校验/持久化/loopback 限制；
- task.assignment 自动生成；
- worker task parentTaskId / createdByAgentId；
- task.report 自动生成与 communication event；
- SQLite communication 持久化与 urgent 优先 claim；
- schema migration v8/v9。
- communication claim/deliver/ack/fail 生命周期。

## 7. 下一步

1. AgentTurnScheduler / inbox 注入：
   - 让 queued communication 能唤醒 idle agent；
   - busy 时排队，不重复执行；
   - ack/deliver/fail 生命周期。
2. input-required / blocked：
   - adapter 或 TaskRunner 暴露中间报告；
   - secretary 发送 task.clarification；
   - worker 继续同一 Task。
3. Connector status 聚合：
   - companion 读取 `/v1/connectors` 并探测 `/status`；
   - PWA 显示 ready/not-ready/error。
4. feishu4dsh 侧：
   - 按 `docs/20261203-需求-feishu4dsh多Connector开发需求.md` 做 PlatformAdapter / Connector Core / SHE backend。
5. 钉钉：
   - 先确认实现仓库/分支，再按同一 connector contract 接入。
