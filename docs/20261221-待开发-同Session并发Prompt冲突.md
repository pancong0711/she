# 待开发：同一 AgentSession 并发 Prompt 冲突（session already has an active prompt）

> 日期：2026-12-21
> 状态：**已修复（2026-12-22）**：per-AgentSession 锁、等待队列与控制路径已落地，见 `docs/20261222-任务需求-Team协作审批、队列与通信治理.md` §8
> 关联：
> - `docs/TASKS.md`（M10 / MX3.3）
> - `docs/TOPIC-CENTRIC-MANAGEMENT-MODEL.md`
> - `docs/20261203-审核-ConnectorRegistry与Communication实现.md`（4.5）
> - `docs/CODE-AUDIT-2026-12-11-DSH-ACP-Concurrency.md`

## 1. 现象

在 SHE 人机小团队场景中，复现顺序为：

1. Worker Agent 通过 Team 消息工具（如 `team_send_message`）给当前 Coordinator 发送消息；
2. 用户随后 connect 到该 Coordinator，并发送一条消息；
3. 请求失败并返回：

```text
session already has an active prompt
```

该错误来自 runtime 的 `conflict`（HTTP 409），不是模型服务端错误，也不是网络错误。

## 2. 直接含义

同一个 runtime session 上同一时刻只允许一个 active prompt / turn。

- HTTP sidecar：`packages/agent-runtime/src/sidecar.ts:351-353`，`activePrompts.has(sessionId)` 为真时返回 `conflict`；
- ACP backend：`packages/agent-runtime/src/acp-session-backend.ts:482,488`，`session.activePrompt !== undefined` 时抛出 `sheError('conflict', 'session already has an active prompt')`。

这是 **runtime 侧正确的不变量**：同一 session 不能并发执行两个 prompt，否则事件流、工具 actor、会话上下文和取消语义都会串线。因此修复方向应在 SHE 宿主侧做串行化/排队与冲突恢复，而不是放开 runtime 限制。

## 3. 根因链路

根据当前实现，触发链路如下：

1. Worker 发送给 Coordinator 的 Team 消息落为 durable mailbox communication；
2. `CommunicationDeliveryWorker` 认领消息后，在 Coordinator 的 `AgentSession` 上调用 `runtime.agent.prompt()`：
   - `apps/control-plane/src/communication-delivery-worker.ts:218`；
   - 执行前把 session 标记为 `state: 'busy'`：同文件 `:204`；
3. 用户在 Coordinator 的 mailbox turn 尚未结束时发送消息，用户消息走 Task 链路；
4. `TaskRunner` 复用同一个 `AgentSession` 的 runtime session，再次调用 `agent.prompt()`：
   - `packages/control/src/task-runner.ts:741`；
5. 第二个 prompt 撞上仍在运行的 `activePrompt`，runtime 返回 409 `conflict`。

### 3.1 为什么现有串行化没有拦住

- Task 与 mailbox delivery 都使用 `AgentTurnCoordinator`，但锁 key 是 `agentId`，并发上限取 `AgentWorkScheduler.effectiveConcurrency(agentId)`：
  - `apps/control-plane/src/main.ts:665,746`；
- 该并发上限默认是 `availableParallelism()`（CPU 核数），而非 1：
  - `apps/control-plane/src/agent-work-scheduler.ts:45,51`；
  - `apps/control-plane/src/config.ts:125`（`SHE_AGENT_DEFAULT_CONCURRENCY`）；
- `TopicQueue` 有同 `agentSessionId` 的 task 级屏障（`packages/control/src/topic-queue.ts:119,131,171`），但 mailbox delivery 不是 Task，不经过该屏障；
- `TaskSubmissionService` 复用 session 时，`isSessionReusable` 只检查 Team Coordinator 会话是否 stale，不检查 `state === 'busy'`：
  - `apps/control-plane/src/task-submission-service.ts:85-88`；
  - `apps/control-plane/src/main.ts:539-542`。

因此，当 Agent 并发上限大于 1 时，同一 Coordinator 的 **Task turn** 与 **mailbox turn** 可能真正重叠，第二个请求被 runtime 拒绝。

## 4. 当前规避方式与“等待是否可行”

结论：**在大多数正常场景下，先等待前一个 turn 结束后再重发，可以规避该错误；但这不是可靠修复，也不是所有情况下都能靠等待解决。**

### 4.1 等待后为什么通常可行

- mailbox turn 正常结束时，`CommunicationDeliveryWorker` 会把 session 状态恢复为 `idle`（`communication-delivery-worker.ts:274`）；
- `AcpSessionBackend` 在 `finally` 中清除 `session.activePrompt`（`acp-session-backend.ts:540`）；
- sidecar 在请求 `finally` 中删除 `activePrompts` 条目（`sidecar.ts:403`）。

所以只要前一个 turn 正常收尾，等待完成后再发，session 上不再有 active prompt，请求即可正常进入。

### 4.2 等待的边界与注意事项

1. **已失败的消息不会自动恢复**：409 发生时，用户侧 Task 已被 `TaskRunner` 捕获并结算为失败；等待后需要重新发送该消息，不能期待原请求自动重试。
2. **前一个 turn 卡住时等待无效或很久**：如果 mailbox turn 卡在工具调用、权限/交互请求、sidecar 断连等，session 会持续处于 busy；prompt 默认超时时间可达 30 分钟（`packages/agent-runtime/src/client.ts:366`）。
3. **竞态仍可能发生**：即使等到当前 turn 结束，如果 Worker 又发来新的消息，mailbox delivery 仍可能在用户消息之前/同时抢到 session。
4. **无法从 UI 判断“等到什么时候”**：当前没有面向用户的 Coordinator busy/queue 状态展示，用户只能反复重试。

### 4.3 立即可用的临时规避

- 先确认 Coordinator 已处理完 Worker 消息并处于空闲，再发送用户消息；若已报错则重新发送；
- 在 Chat / Connector 侧选择新 session（`sessionMode: 'new'`），使用新的 runtime session，完全避开同一个 session 的冲突；
- 临时把相关 Agent 的 `concurrencyLimit` 设为 `1`（或设置 `SHE_AGENT_DEFAULT_CONCURRENCY=1`），让 Task 与 mailbox turn 在 Agent 维度串行；
- 若确认没有活跃 turn 但错误持续存在，检查 sidecar 是否泄漏 active prompt（必要时重启 sidecar / 轮换 session）。

## 5. 待开发修复项

> 状态：以下已在 2026-12-22 的 M11.6 中实现（宿主 Session 串行锁、等待登记、control path 与测试），真实多进程压力验证仍待补。

### PC-01 per-AgentSession 串行锁（P0）

- 在宿主侧建立按 `AgentSession.id`（或 runtime `externalSessionId`）维度的互斥/队列，保证同一 session 同时最多一个 prompt；
- `TaskRunner` 与 `CommunicationDeliveryWorker` 必须共用同一把 session 锁，而不是仅按 `agentId` 限流；
- 不同 session 的 turn 仍可并行，不影响同一 Agent 的多 session 并发能力。

### PC-02 Session 复用与 busy 状态对齐（P0）

- `TaskSubmissionService` 复用 session 前检查 session 是否 busy；或在 busy 时进入等待队列，而不是直接并发启动第二个 prompt；
- 明确产品语义：busy 时是“排队等待现有 turn 结束”还是“新建 session”，并在 API/UI 中保持一致；
- 需要同时评估与 `sessionMode=new/reuse/resume`、Topic `concurrencyPolicy` 的交互。

### PC-03 `conflict` 作为可重试状态处理（P0）

- mailbox delivery 遇到 `session already has an active prompt` 时，不直接丢弃/终结消息，而是保持可重试并重新排队；
- 用户 Task 遇到该冲突时，提供明确的可重试错误或自动排队，而不是裸暴露 runtime 冲突文案；
- 记录审计事件，区分“等待后成功”与“重试耗尽”。

### PC-04 可观测性与用户提示（P1）

- 暴露 Coordinator / Agent 的当前 turn 来源（Task turn / mailbox turn）、开始时间与队列深度；
- Chat 与 Connector 在目标 session busy 时返回明确提示（例如“Coordinator 正在处理 Worker 消息，请稍候或使用新会话”），并可选择自动排队；
- 便于后续判断是“正常忙碌”还是“active prompt 泄漏”。

### PC-05 回归测试（P0）

- 并发执行 `TaskRunner` 与 `CommunicationDeliveryWorker` 指向同一 `AgentSession` 时，不会同时调用 runtime `prompt`；
- 第二个请求会等待、排队或明确返回可重试错误，且 mailbox 消息不丢失；
- 不同 `AgentSession` 可并行；
- 前一个 prompt 卡住/取消/超时后，锁与 session 状态正确释放；
- 409 `conflict` 的重试与审计路径覆盖。

## 6. 验收标准

1. 同一 AgentSession 在任意时刻最多只有一个 active prompt，且由宿主侧保证，而非依赖 runtime 409 兜底；
2. Worker→Coordinator 消息投递与用户→Coordinator 消息并发时，不出现裸 `session already has an active prompt` 错误；
3. mailbox 消息与用户任务均不因该冲突丢失，最终可完成或得到明确可操作的 busy 提示；
4. 不同 session / 不同 Agent 的并发能力不回归；
5. 相关单测与并发集成测试通过。

## 7. 非目标

- 不放开 runtime 的“单 session 单 active prompt”限制；
- 不通过自动删除/重建会话掩盖并发问题；
- 不在本轮实现多 Agent 跨进程分布式锁（先解决单 control-plane 进程内一致性与重试语义）。

## 8. 当前记录

- 2026-12-21：记录用户上报场景与代码路径，确认 runtime 冲突保护正常，问题在宿主侧跨 Task/mailbox 的 session 串行化缺失；修复列为待开发（TASKS.md MX3.3）。当前可先通过等待前一个 turn 结束、重新发送、使用新 session 或临时将并发设为 1 规避。
