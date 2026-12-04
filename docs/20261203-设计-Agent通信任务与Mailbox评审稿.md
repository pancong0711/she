# 设计评审稿：Agent 通信、任务与 Mailbox

> 日期：2026-12-03
> 状态：**评审稿，先审核关系模型和边界，不进入实现**
> 目标：统一 Agent 间通信与任务执行的关系，避免做成“第二套 Task”或“第二套 Message”。
> 关联：`docs/20261202-设计-Tenant权限模型与Mailbox协作.md`、`docs/20261202-实现-Feishu-SHE-Secretary路由.md`

## 0. 结论先行

1. **通信是更广义的概念，任务是由特殊通信触发的一段有状态执行流程。**
   - Communication：所有跨 principal/agent/system 的持久消息；
   - Task：由 `task.assignment` 类通信触发，具有执行状态、排队、租约、报告和结果；
   - Mailbox：面向 Agent 的持久收件箱/投递面，不是第三套任务或消息系统。

2. **不要做第二套 Task，也不要做第二套 Message。**
   - 只有一套 **Communication Log** 保存消息事实；
   - 只有一套现有 **Task/TaskRun** 状态机保存执行事实；
   - Task 引用通信消息，而不是另存一套完整对话消息。

3. **通信和任务/通信排队是两个不同层次的关注点。**
   - 通信模型解决“谁对谁说了什么、消息属于哪个 task/thread、是否持久/幂等”；
   - 排队模型解决“消息何时投递、任务何时执行、agent 何时可用、并发如何限制”；
   - 两者通过 `deliveryClass` 和 `taskId` 关联，不混成一个状态机。

4. **Queue 至少分三层：**
   - Communication inbox queue：每个 agent 的入站消息队列；
   - Task execution queue：每个 worker 的任务执行队列；
   - Agent turn scheduler：每个 agent 当前并发 1，未来有界并发，决定下一轮处理哪条消息/哪个 task。

5. **角色通信方向收敛：**
   - Secretary → Worker：主要是 `task.assignment` / `task.clarification`；
   - Worker → Secretary：主要是 `task.report`，包括完成、失败、阻塞、需要帮助；
   - Secretary ↔ Secretary：`coordination` 通信，不直接创建对方任务；
   - User/Connector → Secretary：普通通信/任务请求；
   - Agent ↔ User/Connector：不直接通信，必须经其 secretary。

6. **Worker 的“无法完成任务 / 需要 secretary 帮助”是 `task.report`，不是失败退场。**
   对应 Task 状态是 `waiting-input` / `blocked`，secretary 通过 `task.clarification` 继续该任务。

7. **第一版仍然只允许同 owner/tenant 内 secretary ↔ own worker 的 task/report 循环。**
   跨 tenant、worker↔worker、自由 agent mesh 不开放。

## 1. 为什么不能把 Task 和 Message 做成两套并行系统

如果同时维护：

```text
Task 表：存 prompt、状态、结果
Message 表：再存一遍任务说明、结果摘要
```

会产生：

- 同一内容两个事实源；
- 状态不一致；
- Task 重试/取消与 Message 重投相互打架；
- PWA 需要同时解释两套时间线；
- agent 可能因为 message 和 task 各被唤醒一次。

因此建议：

```text
CommunicationMessage：唯一消息事实
Task：执行状态机，引用 originMessageId / reportMessageIds
Mailbox：基于 CommunicationMessage 的收件箱视图/投递队列
```

Task 可以有 **执行合同快照（TaskSpec）**，但它只保存执行所需的最小信息，不复制完整对话消息，不承担 mailbox 职责。

## 2. 关系模型

### 2.1 三层模型

```text
CommunicationMessage
  ├─ deliveryClass = 'task'   → 进入 TaskScheduler，驱动 Task
  ├─ deliveryClass = 'inbox'  → 进入目标 agent 的 Mailbox
  └─ deliveryClass = 'system' → 系统事件/通知，不执行工具

Task
  ├─ originMessageId
  ├─ taskSpec（执行合同快照）
  ├─ 状态：queued/running/waiting-input/blocked/completed/failed/cancelled
  └─ 关联的 task.report messages
```

### 2.2 Task 不是所有 Message 的父类

- 不是每条 message 都是 task；
- 不是每个 task 都要有自己的聊天线程；
- 但每个 task 一定有一条 `task.assignment` message；
- 每个 task 的报告一定是 message，并与 `taskId` 关联。

### 2.3 Message 不是所有 Task 的报告记录

- Task 的执行状态由 Task 状态机维护；
- Message 记录“通信了什么、谁在何时发给谁”；
- Task 状态变化可以产生 `task.report` message，但不要求每个内部状态变化都发消息。

## 3. 消息类型

```ts
type CommunicationKind =
  | 'task.assignment'      // secretary -> worker：创建任务
  | 'task.clarification'   // secretary -> worker：对当前 task 的补充/回答
  | 'task.report'          // worker -> secretary：当前 task 的执行汇报
  | 'coordination.request' // secretary <-> secretary：信息请求
  | 'coordination.response'
  | 'coordination.notice'
  | 'system.notice'
```

### 3.1 `task.assignment`

- 由 secretary 发给自己的 worker；
- 创建 Task；
- `deliveryClass = 'task'`；
- 消息内容与 TaskSpec 可共享引用；
- 不允许 sender 自己指定任意 worker；必须经授权和 worker 选择策略。

### 3.2 `task.clarification`

- 由 secretary 发给 worker，必须带 `taskId`；
- 不创建新 Task；
- `deliveryClass = 'task'`，进入该 task 的待处理输入；
- 用于回答 worker 的 `input-required`。

### 3.3 `task.report`

由 worker 发给分配它的 secretary，必须带 `taskId`，子类型：

```ts
type TaskReportKind =
  | 'accepted'
  | 'progress'
  | 'input-required'
  | 'blocked'
  | 'completed'
  | 'failed'
  | 'cancelled'
```

重要语义：

- `input-required`：worker 仍持有该任务，等待 secretary 补充；
- `blocked`：需要外部条件或更高层决策，但仍属于该 task 的执行报告；
- `failed`：任务执行失败，不是“worker 离线”；
- `completed`：任务完成并附结果摘要/artifact 引用。

### 3.4 `coordination.*`

- 用于 secretary ↔ secretary 的信息沟通；
- 不直接触发目标 secretary 的 worker 任务；
- 目标 secretary 若需要执行，必须自己创建 Task；
- 第一版只允许同 owner/tenant。

### 3.5 `system.notice`

- 由 control-plane/system 生成；
- 例如超时、worker 离线、task 取消、审批过期；
- 不冒充 agent 发言。

## 4. 通信队列与任务执行队列

### 4.1 四个层次

```text
L1 Communication Log      持久消息事实（SQLite）
L2 Delivery Queue         消息投递状态（queued/delivered/acked）
L3 Task Scheduler         任务执行队列（queued/running/waiting-input/...）
L4 Agent Turn Scheduler   每个 agent 的实际并发/下一轮选择
```

### 4.2 为什么需要分开

- 一条消息可能只需要投递，不需要执行任务；
- 一个任务可能产生多条 report message；
- agent 忙时消息仍要入库，task 仍要排队；
- 任务有租约、并发、取消、重试；
- 消息有幂等、ack、TTL、dead-letter；
- 两者状态不能强行合为一个 enum。

### 4.3 当前并发模型

当前默认：

```text
一个 agent 同时只处理 1 个 turn
```

因此所有消息和任务都需要排队。未来可能扩展为有界并发，但仍不会无限实时响应。

### 4.4 调度建议

对每个 agent：

```text
AgentTurnScheduler
  └─ 每次选择 1 项：
       - 高优先级 inbox message（用户消息、input-required 响应）
       - 或一个可执行 task step
```

优先级建议：

```text
1. approval/question interaction 响应
2. 用户新消息
3. worker 的 input-required / blocked report
4. task 执行 step
5. 普通 coordination message
6. low-priority system notice
```

同优先级 FIFO；同一 mailbox thread 保序。

### 4.5 task 消息是否还进普通 mailbox？

建议：

- `task.assignment` / `task.clarification` 记录在 Communication Log，但由 TaskScheduler 消费，不再作为普通 inbox 消息重复注入；
- `task.report` 进入 secretary 的普通 inbox，同时更新 Task 状态；
- 这样避免 worker 收到两次任务、secretary 重复处理结果。

## 5. 数据模型

### 5.1 CommunicationMessage

```ts
interface CommunicationMessage {
  id: string
  schema: 1
  kind: CommunicationKind
  deliveryClass: 'task' | 'inbox' | 'system'

  scope: { tenantId: string; ownerId: string; visibility: 'tenant' | 'owner' }

  sender: { agentId?: string; sessionId?: string; role: 'user'|'secretary'|'worker'|'system'; principalId?: string }
  recipient: { agentId?: string; sessionId?: string; role: 'secretary'|'worker'|'system' }

  correlation: { topicId?: string; taskId?: string; threadId?: string; parentMessageId?: string }
  idempotencyKey: string
  priority: 'normal' | 'high' | 'urgent'

  payload: CommunicationPayload
  attachmentRefs?: AttachmentRef[]

  createdAt: number
  expiresAt?: number
}
```

### 5.2 Delivery state

```ts
type DeliveryState = 'queued' | 'claimed' | 'delivered' | 'acked' | 'failed' | 'expired' | 'dead-letter'
```

Delivery state 只描述消息投递，不表达 task 执行状态。

### 5.3 Task 引用

Task 表建议增加：

```text
originMessageId
lastReportMessageId
lastReportKind
```

Task 现有状态继续使用：

```text
queued | running | waiting-input | blocked | completed | failed | cancelled
```

不要把 DeliveryState 塞进 Task，也不要把 Task 状态塞进 Message。

## 6. 授权与安全

### 6.1 默认授权

```text
Secretary -> Own Worker: task.assignment / task.clarification allow
Worker -> Assigned Secretary: task.report allow
Secretary <-> Secretary: coordination allow within same owner/tenant (v1)
Worker <-> Worker: deny
User/Connector -> Worker: deny
Cross-tenant: deny v1
System -> agent: allow only for system notices/task lifecycle
```

### 6.2 内容安全

- 所有 message 带 provenance；
- 跨 agent 内容按不可信数据注入，不能直接升级权限；
- 禁止 message 携带 raw provider/connector/git secret；
- 大内容只传 artifact 引用；
- 限制 payload 大小、TTL、重试次数；
- 审计 enqueue/deliver/ack/fail/expire。

## 7. API / 服务边界

### 7.1 内部服务

```ts
interface CommunicationBus {
  append(message: CommunicationMessage): Promise<CommunicationMessage>
  claimInbox(agentId: string, limit: number): Promise<CommunicationMessage[]>
  markDelivered(messageId: string): Promise<void>
  ack(messageId: string): Promise<void>
  fail(messageId: string, error: string, retryable: boolean): Promise<void>
}
```

```ts
interface TaskScheduler {
  createFromAssignment(message: CommunicationMessage): Promise<Task>
  enqueueClarification(message: CommunicationMessage): Promise<void>
  report(taskId: string, message: CommunicationMessage): Promise<Task>
  nextRunnable(workerAgentId: string): Promise<Task | undefined>
}
```

### 7.2 Agent-facing 能力

第一版建议：

- TaskRunner 自动把 worker 的最终结果/失败/input-required 转成 `task.report`；
- 不优先开放自由 `send_message` 工具；
- Secretary 创建 task 走现有 Task/Agent 工具/控制面接口。

后续可开放：

```text
communication_send         # secretary<->secretary / coordination
task_report                # worker 显式中间汇报
task_clarification         # secretary 回答 input-required
```

## 8. 典型流程

### 8.1 Secretary 派任务

```text
User message
  → secretary inbox
  → secretary turn
  → create Task + task.assignment message
  → TaskScheduler → worker task queue
  → worker turn
```

### 8.2 Worker 需要帮助

```text
worker
  → task.report(input-required)
  → secretary inbox
  → secretary turn
  → task.clarification(message, taskId)
  → worker task pending-input
  → worker continues same Task
```

### 8.3 Worker 完成

```text
worker
  → task.report(completed, result summary)
  → secretary inbox
  → Task state completed
  → secretary turn
  → User/Connector render
```

### 8.4 Secretary 之间通信

```text
Secretary A
  → coordination.request(message)
  → Secretary B inbox
  → Secretary B may inform its own user or create its own Task
  → coordination.response
```

## 9. 实施切片（审核通过后再做）

### Slice 1：Task/Message 基础关系

- CommunicationMessage 表；
- Task 增加 origin/report 引用；
- task-result → secretary inbox；
- 单 agent 并发 1 下的消息与 task 排队；
- 不开放自由 agent 发消息。

### Slice 2：input-required / clarification

- worker `task.report(input-required)`；
- secretary 回复 `task.clarification`；
- worker 继续同一 Task；
- PWA 显示等待输入状态。

### Slice 3：Secretary ↔ Secretary coordination

- 同 owner/tenant；
- 只做 information request/response；
- 不直接创建对方任务。

### Slice 4：跨 scope bridge

- 必须单独评审；
- owner 显式批准；
- 只允许信息，不允许直接 task 派发。

## 10. 需要审核确认的问题

1. **Task 与 CommunicationMessage 的主从关系**
   是否同意：CommunicationMessage 是消息事实源，Task 是执行状态机并引用消息？

2. **Task 是否保留最小 TaskSpec 快照**
   建议保留，用于执行/审计，但明确它不是第二套 message timeline。

3. **Queue 分层**
   是否同意 Communication delivery queue、Task execution queue、Agent turn scheduler 三层分离？

4. **task.assignment 是否也进入普通 mailbox**
   建议否，由 TaskScheduler 消费，避免重复注入。

5. **Worker 的所有汇报是否必须带 taskId**
   建议是；worker 不允许无 task 的自由通信。

6. **Secretary 之间是否只允许 coordination**
   建议第一版是。

7. **input-required / blocked 是否属于执行中**
   建议是，Task 仍归该 worker，等待 clarification 后继续。

8. **是否允许未来有界并发**
   建议保留接口，但第一版实现仍按 agent 单并发。

9. **跨 tenant 通信**
   第一版禁止。

## 11. 非目标

- 不做第二套 Task；
- 不做第二套 Message；
- 不做任意 agent mesh；
- 不做实时 RPC 保证；
- 不做 worker 直接对用户发言；
- 不做跨 tenant 自由通信；
- 不把 queue 状态和 task 状态混成一个 enum。

## 12. 审核结论栏

- [ ] “Task 是特殊通信、但 Task 状态机独立”通过
- [ ] “一套 Communication Log + 一套 Task”通过
- [ ] “delivery queue / task queue / agent turn scheduler 分层”通过
- [ ] “task.assignment 不重复进普通 mailbox”通过
- [ ] “worker report 必须 taskId 且 input-required 仍属任务执行”通过
- [ ] “secretary 之间只做 coordination”通过
- [ ] 可以进入 Slice 1 实现

## 13. 后续设计

Secretary/Worker Group 与公共 Worker 池的补充设计见：

- `docs/20261204-设计-Agent2Agent通信-AgentGroup与公共Worker池.md`

该文档补充了：

- SecretaryGroup / WorkerGroup 的一等模型；
- WorkerGroup 作为 Task 的单一 Worker 选择目标；
- 公共 Worker 池的 Grant、容量、隔离和用户显式 opt-in；
- Group 不创建第二套 Agent/Task/Message 的边界。
