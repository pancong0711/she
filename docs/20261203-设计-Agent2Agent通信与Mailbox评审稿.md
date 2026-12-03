# 设计评审稿：Agent-to-Agent 通信与 Mailbox

> 日期：2026-12-03
> 状态：**评审稿，先审核结构，不进入实现**
> 目标：为 secretary/worker/multi-agent 场景定义一条可审计、可持久化、可控的 agent 间通信通道。
> 关联：`docs/20261202-设计-Tenant权限模型与Mailbox协作.md`、`docs/20261202-实现-Feishu-SHE-Secretary路由.md`、`docs/TOPIC-CENTRIC-MANAGEMENT-MODEL.md`

## 0. 结论先行

1. **第一版不做任意 agent 之间的点对点 mesh。**
   所有 agent 间消息必须经过 SHE control-plane 的 `AgentBus` / Mailbox，不允许 agent 互相直连或自行发现收件人。

2. **Task 与 Message 分开。**
   - Task：秘书把可执行工作交给 worker，走现有 Task/TaskRun 生命周期；
   - Message：协调、说明、提问、结果摘要、review 请求等，走 Mailbox。
   不要把“派任务”塞进自由文本消息，也不要把所有消息强行建模成 Task。

3. **Mailbox 第一版只允许同一 scoped 边界内通信。**
   推荐先支持 `secretary ↔ 自己分配的 worker`；跨 tenant 默认禁止；跨 scope 只允许经过 owner 明确批准的信息桥，不允许直接发任务。

4. **一切都是持久消息，at-least-once + 幂等。**
   消息先落 SQLite/outbox，再投递；接收方 ack 后才算完成。禁止内存 fire-and-forget 作为唯一通道。

5. **消息内容分“可执行指令”和“不可信信息”。**
   只有经过任务分配/审批的 secretary→worker 指令可被当作任务指令；其他 agent 发来的内容默认作为带 provenance 的数据/上下文，不得直接当 system instructions。

6. **第一版不做跨 tenant 消息总线。**
   Tenant/Principal/worker 授权底座完成前，不开放跨 tenant mailbox。

## 1. 要解决的问题

当前 SHE 已经有：

- Topic / AgentSession；
- TaskSubmissionService / TaskRunner；
- Agent Registry；
- secretary routing；
- sandbox Agent runtime；
- Feishu → SHE → secretary 路由。

但还没有一条正式的 agent 间通信层。可能出现的场景：

```text
Secretary
  → Worker：任务说明、范围、验收标准、补充信息
  ← Worker：进度、问题、结果摘要、review 请求
  → 另一个 Secretary：跨项目信息共享（后续）
```

需要明确：

- 谁可以给谁发消息；
- 消息是任务还是信息；
- 消息是否持久化、如何重试；
- 如何唤醒空闲 agent；
- 如何避免 prompt injection / 越权 / secret 泄漏；
- 如何在 PWA 中观察和审计。

## 2. 核心模型

### 2.1 两类通道

| 通道 | 用途 | 生命周期 | 是否执行工具/任务 |
|---|---|---|---|
| Task Channel | 分派可执行工作 | Task/TaskRun 持久状态机 | 是，由 worker 实际执行 |
| Mailbox Channel | 协调、说明、问题、结果摘要、review | AgentMessage 持久消息 | 否，消息本身不直接执行 |

### 2.2 角色

| 角色 | 能力 |
|---|---|
| Principal / User | 通过 connector 发消息给 secretary；不直接发 mailbox |
| Secretary | 理解需求、拆任务、创建 Task、向 worker 发补充信息、接收结果 |
| Worker | 执行 Task；只能向分配它的 secretary/相关 task thread 发结果和问题 |
| Owner/Admin | 管理 worker 授权、查看审计、在紧急情况下发系统消息 |
| System | 事件、超时、重试、撤销等系统通知，不冒充 agent |

### 2.3 通信拓扑

第一版：

```text
User
  ↕
Connector
  ↕
SHE Router
  ↕
Secretary
  ↕ TaskAssignment / Mailbox
Worker
```

边界：

```text
Secretary A  ──×──  Secretary B       （第一版不允许自由聊天）
Worker A     ──×──  Worker B           （禁止）
Worker       ──×──  User/Connector     （禁止）
Worker       ──→  Assigned Secretary   （允许结果/问题）
Secretary    ──→  Own Worker           （允许任务/说明）
```

跨 tenant：

```text
Tenant A Secretary  ──×── Tenant B Worker   （默认禁止）
```

未来若要跨 tenant 共享信息，应使用显式 owner 批准的 `MailboxBridge`，而不是直接放开 agent 路由。

## 3. AgentMessage 数据模型

建议新增内部领域对象：

```ts
type AgentMessageKind =
  | 'info'
  | 'question'
  | 'answer'
  | 'status'
  | 'result-summary'
  | 'review-request'
  | 'alert'

type AgentMessageState =
  | 'queued'
  | 'claimed'
  | 'delivered'
  | 'acked'
  | 'failed'
  | 'expired'
  | 'dead-letter'

interface AgentMessage {
  id: string
  schema: 1

  scope: {
    tenantId: string
    ownerId: string
    visibility: 'tenant' | 'owner'
  }

  kind: AgentMessageKind
  priority: 'normal' | 'high' | 'urgent'

  sender: {
    agentId: string
    sessionId?: string
    role: 'secretary' | 'worker' | 'system'
  }

  recipient: {
    agentId: string
    sessionId?: string
    role: 'secretary' | 'worker'
  }

  correlation: {
    topicId?: string
    taskId?: string
    mailboxThreadId?: string
  }

  idempotencyKey: string
  payload: AgentMessagePayload
  attachmentRefs?: AttachmentRef[]

  createdAt: number
  expiresAt?: number

  state: AgentMessageState
  attempt: number
  lastError?: string
  deliveredAt?: number
  ackedAt?: number
}
```

### 3.1 Payload

必须是有大小上限的结构化内容：

```ts
type AgentMessagePayload =
  | { type: 'text'; text: string }
  | { type: 'structured'; json: JsonValue }
  | { type: 'result'; summary: string; artifactIds?: string[] }
  | { type: 'question'; question: string; options?: string[] }
  | { type: 'review'; summary: string; artifactIds?: string[]; checklist?: string[] }
```

建议限制：

- text ≤ 32 KiB；
- structured JSON ≤ 64 KiB；
- 附件只放引用，不内联大文件；
- 任何 payload 都不得包含 provider key、connector token、Git token 或 channel secret。

### 3.2 Thread

同一 task 建议使用同一 `mailboxThreadId`：

```text
mailboxThreadId = taskId 或 secretary/worker 对的稳定 thread
```

排序规则：

- 单 thread 内 FIFO；
- 跨 thread 无全局顺序保证；
- priority 只在同一 recipient 的待投递队列内生效。

## 4. 投递与生命周期

### 4.1 状态机

```text
enqueue
  → queued
  → claimed
  → delivered
  → acked
```

失败路径：

```text
queued/claimed/delivered
  → failed（瞬时失败，可重试）
  → dead-letter（超过最大尝试或永久失败）
  → expired（TTL）
```

### 4.2 幂等

- `idempotencyKey` 由 sender + recipient + thread + 业务键生成；
- 同一 key 重复 enqueue 返回原消息 ID；
- 不因网络重试产生重复任务或重复回复。

### 4.3 唤醒与注入

接收方 agent 可能处于：

| 状态 | 行为 |
|---|---|
| idle | 唤醒一个 turn，将消息作为带 provenance 的 mailbox input 注入 |
| busy | 在目标会话 inbox 排队，当前 turn 结束后注入 |
| closed/failed | 不自动复活；进入 dead-letter / 通知 secretary |
| 不能接收 mailbox | 拒绝 enqueue，返回明确错误 |

**审核重点：** mailbox 消息注入到 agent 的哪一种输入面？

候选方案：

- A. 合成一条特殊 user message，带 `mailbox` 元数据；
- B. 作为 system 事件注入，不进入 durable conversation；
- C. 只通过工具 `mailbox_read` 拉取，不主动唤醒。

建议第一版：

- 先用 A 的受控版本：只在 secretary/worker 的明确 task thread 内，由 control-plane 生成结构化 user message；
- 同时保留 `mailbox_read`/ack 能力；
- 不允许 connector 或普通用户直接构造 mailbox 消息。

### 4.4 Ack 语义

建议：

- `delivered`：control-plane 已成功提交给目标 session；
- `acked`：目标 agent 的 turn 已读取并确认该消息（由适配器/工具完成）；
- 超时未 ack：进入重试或 dead-letter，不无限阻塞。

## 5. 授权策略

### 5.1 默认策略

```text
Secretary → Own Worker: allow
Worker → Assigned Secretary: allow
Secretary → Own Secretary session: allow (self)
Worker → Worker: deny
Secretary A → Secretary B: deny v1
Any → cross-tenant: deny v1
User/Connector → Worker: deny
```

### 5.2 权限输入

授权判断必须由 SHE 核心完成，输入包括：

- sender agentId / role / scope；
- recipient agentId / role / scope；
- task assignment 是否真实存在；
- topic / tenant / workspace；
- sender 与 recipient 是否同 owner/tenant；
- 消息 kind 是否允许；
- 目标 agent 是否声明 mailbox capability。

不能由 agent 文本或 prompt 自行决定权限。

### 5.3 内容安全

- 不转发 secret；
- 不把 worker 的原始 tool output 直接当 secretary 的 system instruction；
- 结构化消息带 `sender` 与 `provenance`；
- 对 review/result 使用摘要和 artifact 引用；
- 对跨 agent 文本做长度限制和敏感模式检查；
- mailbox 消息处理器应标记为“外部/代理内容”，防止 prompt injection 提升权限。

## 6. Control-plane API / 内部服务

建议新增 `AgentBus` 服务，而不是直接暴露一个通用 HTTP send endpoint 给 agent。

内部接口：

```ts
interface AgentBus {
  enqueue(message: AgentMessage): Promise<AgentMessage>
  claim(agentId: string, limit: number): Promise<AgentMessage[]>
  markDelivered(messageId: string): Promise<void>
  ack(messageId: string): Promise<void>
  fail(messageId: string, error: string, retryable: boolean): Promise<void>
  list(threadId?: string, agentId?: string): Promise<AgentMessage[]>
}
```

可能的 public/debug API：

```text
GET /v1/mailbox/messages?agentId=&threadId=
GET /v1/mailbox/threads/:id
POST /v1/mailbox/messages   # owner/admin only，第一版可关闭
```

模型-facing tools（后续）：

```text
mailbox_send
mailbox_reply
mailbox_inbox
mailbox_ack
```

第一版建议先在 control-plane 内部做 task-result mailbox，不暴露自由发送工具。

## 7. 与现有 Task / Topic / Session 的关系

```text
Topic
  └─ AgentSession(s)
       ├─ Task(s)
       └─ MailboxThread(s)

Task
  ├─ TaskSpec / TaskRun
  ├─ worker execution
  └─ result event
```

规则：

- Task 结果自动生成一条 `result-summary` mailbox message 给创建它的 secretary；
- Task 状态变化属于事件，不一定要进 mailbox；
- Secretary 对 worker 的补充说明走 mailbox / task input；
- 不另造第二套“agent task”状态机。

## 8. 存储

建议：

- `agent_messages` 表；
- `agent_message_attempts` 表（可选）；
- `mailbox_threads` 表；
- 与 Task/Topic 同库，使用同一 UnitOfWork；
- 迁移版本化；
- 索引：
  - `(recipient_agent_id, state, priority, created_at)`
  - `(thread_id, created_at)`
  - unique `(sender_agent_id, idempotency_key)`

## 9. 可观测性

事件建议：

```text
mailbox/message.enqueued
mailbox/message.delivered
mailbox/message.acked
mailbox/message.failed
mailbox/message.expired
mailbox/thread.created
```

PWA 后续可展示：

- secretary ↔ worker 消息时间线；
- task 对应的 thread；
- 未读/未 ack；
- dead-letter 和失败原因；
- 不展示 secret、不展示完整 tool output。

## 10. 第一版推荐实施切片（审核后再做）

### Slice 1：结果回传

- 只做 `task-result → secretary` 的 mailbox；
- 持久化、幂等、ack；
- 不开放 agent 自由发送。

### Slice 2：Secretary → Worker 信息

- 允许 secretary 向自己创建的 task/worker 发送 `info/question/answer`；
- 只允许同 tenant/owner；
- 在 PWA 中可见。

### Slice 3：Review / 跨 agent 协同

- `review-request`、`review-result`；
- 仅限同一 owner/tenant；
- 仍禁止 worker↔worker。

### Slice 4：跨 tenant / 跨 scope bridge

- 必须由 owner 显式批准；
- 只允许信息，不允许直接任务；
- 单独评审。

## 11. 关键审核问题

1. **Mailbox v1 是否只做 secretary↔worker？**
   建议是。

2. **Task assignment 是否也算 AgentMessage？**
   建议不。Task 继续是独立领域对象，mailbox 只传协调/结果。

3. **消息怎样进入 agent？**
   建议先作为带 `mailbox` provenance 的 synthetic user message；后续再评估专用 tool/inbox。

4. **Worker 是否能主动给 secretary 发任意消息？**
   只允许 task-scoped result/question/status；不能自由发起聊天。

5. **是否允许多个 secretary 之间通信？**
   第一版不允许；后续通过显式 mailbox bridge。

6. **Ack 由谁完成？**
   由 control-plane 注入完后 + agent/tool 读取确认；没有 ack 不无限重试。

7. **是否需要消息加密？**
   本机 SQLite 默认依赖 OS 文件权限；如果未来跨设备/云同步，再增加 envelope 加密。

8. **跨 tenant 是否允许？**
   第一版禁止。Tenant/Principal/WorkerAccessPolicy 完成前不开放。

9. **消息是否可能变成 prompt injection 通道？**
   是，必须带 provenance、限制类型、做权限检查，并把跨 agent 内容按不可信数据处理。

## 12. 非目标

- 不做任意 agent 的 P2P 网络；
- 不做 agent discovery mesh；
- 不做跨 tenant 自由通信；
- 不让 agent 直接持有或转发 provider/connector/git secret；
- 不把 mailbox 变成第二套 Task 系统；
- 不在连接/租户底座完成前开放自由消息。

## 13. 审核结论栏

- [ ] “Task 与 Message 分离”通过
- [ ] Mailbox v1 仅 secretary↔worker 通过
- [ ] AgentMessage schema 通过
- [ ] 持久化/幂等/ack 语义通过
- [ ] 注入 agent 的方式通过
- [ ] 安全边界/不可信内容处理通过
- [ ] 可以进入 Slice 1 实现
