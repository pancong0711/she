# 实施：统一 Agent Runtime WebService — Phase 6.1（异步协作与预算守卫）

> 日期：2026-12-10
> 状态：mailbox wake、child result auto-injection、team model policy / token-credit guard 已实现
> 关联：`docs/20261209-实施-统一AgentRuntimeWebService-Phase5.md`、`docs/20261206-实现-Flat-Team-MCP工具与运行时支持矩阵.md`

## 1. 目标

Phase 6 处理 Flat Team 从“工具可用”到“异步协作可靠”的缺口。本轮完成 6.1：

1. `team_send_message` 不再只写 mailbox，可主动唤醒空闲接收方；
2. 委派 child task 进入终态后，自动给 active lead 排队 result wake；
3. 团队成员 `modelPolicy` 接入执行路径：
   - allow-list / default model；
   - `maxCreditsPerTask` soft token-credit guard。

## 2. Mailbox wake

新增：

```text
apps/control-plane/src/team-coordination-service.ts
TeamCoordinationService.wakeForMessage()
```

调用链：

```text
team_send_message
  -> persist team.message_sent
  -> TeamCoordinationService.wakeForMessage
  -> TaskSubmissionService.submit(sessionMode=reuse, idempotencyKey=team-message-wake:<messageId>)
  -> recipient normal worker lane
```

策略：

- 仅对 active topic + 同 team、可执行成员唤醒；
- recipient 正忙时仍会排一个 wake task，确保当前任务结束后能读取 mailbox；
- 同一 message 使用 idempotency key，不重复创建 wake task；
- 同一 recipient 已有 queued/dispatching mailbox wake 时合并，避免每个 message 都制造一个任务；
- 已在 running 的 wake turn 不合并后续 message，保证下一 turn 能看到新消息；
- tool 返回值增加：
  - `delivery: mailbox | mailbox+wake`
  - `wake.state: queued | already_queued | skipped`
  - `wake.taskId`（创建成功时）。

wake task 的 prompt 明确要求接收方先调用：

```text
team_list_messages(direction="inbox", unreadOnly=true)
```

处理完成后调用 `team_ack_messages`，避免重复处理历史消息。

## 3. Child result auto-injection

TaskWorker 增加 post-settlement hook：

```text
worker.runNext -> terminal result
  -> onTaskSettled
  -> TeamCoordinationService.injectChildResult
  -> active lead wake task
```

策略：

- 仅处理有 `parentTaskId` 的 child task；
- parent topic 必须是 active team-bound topic；
- 唤醒 `topic.defaultAgentId`，而不是固定 secretary/worker；
- idempotency key：`team-child-result:<childTaskId>`；
- 允许 lead 正忙时排队，保证下一个可用 turn 能读取结果；
- 每个 child result 使用独立 idempotency key，不与其他 child 合并；
- startup reconciliation 会扫描已终态 child task，补建丢失的 result wake；
- 2026-12-12 修复补充：消息写入与 wake task 创建在同一 UnitOfWork 内完成；mailbox 增加 unread/ack 语义；
- wake task prompt 引导 lead 调用 `team_read_result`；
- 2026-12-13 修复补充：mailbox 支持发送幂等键和 cursor 分页，child-result reconciliation 增加周期补偿，详见 `docs/20261213-修复-运行时P0与FlatTeam可靠性.md`。

## 4. Model policy / token-credit guard

新增：

```text
apps/control-plane/src/team-model-policy.ts
```

TaskWorker resolveAgent 现在应用 Team member policy：

- `defaultModel` 优先；
- 否则保留 agent 注册模型；
- 没有模型时使用 allow-list 第一项；
- 显式模型不在 allow-list 时 fail closed；
- `maxCreditsPerTask` 传入 `ResolvedTaskAgent.maxCreditsPerTask`；
- `team_context` / `team_list_members` 返回 member modelPolicy，方便协作方判断可用模型与预算。

TaskRunner：

- 累计 streamed `usage` event 的 `totalTokens` / `inputTokens + outputTokens`；
- 超过 `maxCreditsPerTask` 时：
  - 调用 agent cancel；
  - task 以 `budget_exceeded` 失败；
  - 不再生成成功 report。

口径：

- 当前是 **soft token-credit guard**，不是 provider USD 真扣费；
- 若 runtime 只在 turn 结束时报告 usage，守卫只能做结算后拒绝，不能提前中断；
- 真正 USD budget 仍由 model-proxy capability 与价格表负责。

## 5. 测试

新增/更新：

```text
apps/control-plane/tests/team-coordination-service.spec.ts
apps/control-plane/tests/team-model-policy.spec.ts
apps/control-plane/tests/team-tool-service.spec.ts
apps/control-plane/tests/worker.spec.ts
packages/control/tests/task-runner.spec.ts
```

覆盖：

- idle recipient mailbox wake；
- duplicate wake 幂等；
- busy recipient mailbox wake 排队；
- queued wake coalescing；
- child terminal -> lead wake；
- child wake 幂等；
- startup child-result reconciliation；
- team tool modelPolicy 可见；
- default model / allow-list / fail-closed；
- usage 超预算 -> cancel + failed task；
- TaskWorker post-settlement callback。

## 6. 剩余

### Phase 6.2：跨 team federation

尚未实现：

- federation grant / allow-list；
- cross-team message/task routing；
- 双向授权、审计和撤销；
- 跨 team 结果读取边界。

### Phase 7：发布、迁移与 legacy 清理

进行中：

- 发布新的 Companion/Core dev bundle；
- 预构建镜像版本/摘要清单；
- legacy direct OpenCode / Qoder bridge / dsh headless 迁移；
- 多 runtime Docker E2E 与回滚验证。

Phase 7 文档：

```text
docs/AGENT-RUNTIME-IMAGE-MANIFEST.md
docs/20261211-迁移-统一AgentRuntimeSidecar.md
docs/DEV-RELEASE-0.7.93.md
```

已发布：

```text
Companion 0.7.93-dev.1
Core 0.3.68-dev.1
GitHub Release tag: dev
```
