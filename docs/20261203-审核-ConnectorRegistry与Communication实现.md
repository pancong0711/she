# 代码审核：Connector Registry 与 Communication/Task 实现

> 日期：2026-12-03
> 分支：`feat/connector-communication`
> 范围：Phase 1、Phase 2 第一/第二切片
> 状态：审核完成；已修复可本地修复的问题，剩余项列入后续

## 1. 审核范围

重点审核：

```text
apps/control-plane/src/connector-registry.ts
apps/control-plane/src/routes/connectors.ts
apps/control-plane/src/routes/communications.ts
apps/control-plane/src/communication-service.ts
apps/control-plane/src/communication-delivery-worker.ts
apps/control-plane/src/agent-turn-coordinator.ts
apps/control-plane/src/task-submission-service.ts
apps/control-plane/src/task-lifecycle-service.ts
apps/control-plane/src/secretary-routing.ts
packages/control/src/task-runner.ts
packages/control/src/task-service.ts
packages/core/src/domain.ts
packages/core/src/events.ts
packages/core/src/ports.ts
packages/core/src/state-machine.ts
packages/store-sqlite/src/schema.ts
packages/store-sqlite/src/repositories/communication-repository.ts
packages/store-sqlite/src/repositories/task-repository.ts
packages/protocol/src/gateway.ts
packages/protocol/src/management.ts
packages/protocol/src/agent.ts
```

## 2. 架构一致性审核

### 通过项

- Communication Log 是唯一消息事实；
- Task 不复制消息时间线，只引用：
  - originMessageId
  - createdByAgentId
  - createdByAgentSessionId
  - lastReportMessageId；
- Mailbox 由 CommunicationMessage + delivery state 组成，没有第二套 message store；
- Task 仍由现有 Task/TaskRun 状态机管理，没有第二套 task；
- task.assignment / task.clarification 使用 `deliveryClass='task'`；
- task.report 使用 `deliveryClass='inbox'`，由 CommunicationDeliveryWorker 投递；
- CommunicationDeliveryWorker 只 claim `deliveryClass='inbox'`，避免 task 消息被重复注入。

### 审核中修复的问题

#### 1. task message 可能被 inbox worker 重复消费

风险：

- `task.assignment` / `task.clarification` 也是 queued communication；
- 如果 inbox worker 不区分 deliveryClass，可能把任务再次作为聊天消息注入。

修复：

- Repository claim 增加 `deliveryClass` 过滤；
- CommunicationService.claim 固定 claim `inbox`；
- CommunicationDeliveryWorker 只处理 inbox。

#### 2. retryable failure 原先不会真正重试

风险：

- fail 后 state 直接变成 `failed`，worker 只查 queued，导致消息不再被处理。

修复：

- retryable 且未超过 maxAttempts → 回到 queued；
- attempt/lastError 保留；
- 永久失败或超过上限 → dead-letter。

#### 3. claimed 消息在 worker 崩溃后会卡死

风险：

- claim 后进程崩溃，消息长期停留在 claimed；
- 重启后没有恢复路径。

修复：

- CommunicationMessage 增加 `claimedAt`；
- SQLite migration v10；
- Repository 增加 `requeueStaleClaims`；
- CommunicationDeliveryWorker 定期把超时 claimed 回 queued；
- 新增 `communication.requeued` 审计事件。

#### 4. task report 无法回到正确 secretary session

风险：

- 只知道 secretary agentId，不知道其 AgentSession；
- CommunicationDeliveryWorker 无法 deliver。

修复：

- Task 增加 `createdByAgentSessionId`；
- worker task 从 parent task 继承 agentId + agentSessionId；
- task.report 的 recipient 带 sessionId。

#### 5. Task 与 Communication 并发驱动同一个 agent session

风险：

- TaskWorker 和 inbox delivery 可能同时 prompt 同一个 agent。

修复：

- 新增 AgentTurnCoordinator；
- TaskRunner 的 agent prompt/结算区间和 CommunicationDeliveryWorker 共用同一个 per-agent lock；
- 当前仍保持每 agent 并发 1。

#### 6. needs_attention 无法通过 clarification 恢复

风险：

- input-required 后 Task 终态无法继续；
- 只能新建 Task，违背“同一任务执行汇报”语义。

修复：

- 允许 `needs_attention → queued`；
- TaskRunner 在 input-required/blocked 时保留 request spool；
- clarification API 把补充文本追加到原 request，并把同一 Task 重新 queued。

## 3. 安全审核

### 通过项

- Connector registry 不保存平台 secret；
- statusEndpoint 只允许 loopback；
- CommunicationDeliveryWorker 注入内容带 provenance 标记；
- Communication API 不返回完整 payload/附件；
- Task/Communication 不包含 provider key；
- 注入 prompt 不含 internal broker token；
- CommunicationDeliveryWorker 校验 session.agentId 与 recipientAgentId 一致。

### 剩余风险

1. `POST /v1/tasks/:id/clarify` 目前是控制面 API，依赖 control-plane Unix socket/token 边界；
2. 还没有模型-facing clarify tool，secretary agent 不能直接调用；需要 gateway tool 或宿主插件；
3. Communication payload 有长度上限设计，但尚未在 HTTP/DB 层强制；
4. Communication retention/TTL 存在字段，但还没有清理任务；
5. CommunicationDeliveryWorker 的 prompt 超时依赖 AgentAdapter，自身没有独立 watchdog；
6. AgentTurnCoordinator 是进程内锁；如果未来运行多个 control-plane 进程，需要 DB/lease 级协调。

## 4. 一致性与错误处理审核

### 通过项

- task.assignment 与 Task 创建在同一 UnitOfWork 内；
- task.report 写 Communication + Task lastReportMessageId + Event 使用同一 UnitOfWork；
- claim/deliver/ack/fail 状态转换有冲突校验；
- maxAttempts 防止无限重试；
- needs_attention 保留 request spool，其他终态删除；
- 幂等键：
  - task-assignment:<taskId>
  - task-report:<taskId>:final:<status>
  - task-clarification:<taskId>:<requestId/timestamp>

### 遗留问题

- `recordTaskReport` 的中间报告 idempotency 依赖 reportId 或生成 event id；如果 adapter 重放同一 input-required 但未提供 reportId，可能产生重复 report；
- `CommunicationService.fail` requeue 后没有 backoff；瞬时失败会按 poll interval 重试，可能过快；
- CommunicationDeliveryWorker 一次只处理一个 recipient 的一个 message，吞吐量有限但符合当前单并发模型。

## 5. 测试审核

已运行：

```text
tsc -b                    ✓
Vitest                    78 files / 373 tests ✓
vue-tsc --noEmit          ✓
notices:check             ✓
```

覆盖：

- connectorId 路由隔离；
- connector registry 文件校验；
- communication schema/repository/migration；
- assignment/report 自动生成；
- claim/deliver/ack/requeue/dead-letter；
- inbox delivery worker；
- AgentTurnCoordinator 串行；
- input-required report；
- request 保留；
- clarification 追加并重新入队。

## 6. 审核结论

- Phase 1 实现可以进入集成评审；
- Phase 2 Communication/Task 底座与 inbox delivery 可以进入联调；
- input-required/clarification 后端闭环成立，但还缺 agent-facing tool/UI；
- 不建议在接入 feishu4dsh 前继续扩大 mailbox 功能面；
- 下一步应优先做：
  1. model-facing `task_clarify` / API tool；
  2. PWA communication timeline / inbox view；
  3. Connector `/status` 聚合；
  4. feishu4dsh PlatformAdapter / Connector Core；
  5. 真实 Feishu + dsh-web-service 联调反馈修复。

## 7. 审核清单

- [x] Task / Message 没有形成双事实源
- [x] deliveryClass 防止重复注入
- [x] retry/dead-letter 语义
- [x] stale claim 恢复
- [x] per-agent turn 串行
- [x] requester session 传递
- [x] clarification 保留同 Task
- [x] secret 不进入 mailbox
- [x] 审计事件
- [x] connector `/status` 聚合与 PWA registry 编辑
- [x] companion-managed connector 启停/重启、envFile 权限校验与日志脱敏
- [x] on-failure 自动重启，主动停止不重启
- [x] PWA Task clarification 与 Communication Log 时间线
- [ ] agent-facing clarify tool
- [ ] PWA mailbox timeline
- [ ] multi-process agent turn lease
- [ ] payload size DB/API enforcement
