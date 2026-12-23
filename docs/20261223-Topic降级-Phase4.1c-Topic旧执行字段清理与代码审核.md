# Topic 降级 Phase 4.1c：Topic 旧执行字段清理与代码审核

> 日期：2026-12-23
> 状态：TP4.1 Stage 3 执行/队列字段清理完成；Stage 4 待续
> 范围：Core Topic、协议 View/Request、PWA/CLI、Topic 服务、TaskQueue/Lease/TaskRunner、SQLite v38、`f6a48de` 代码审核修复
> 关联：`docs/20261223-Topic降级-Phase4.1a-SQLite可空topic_id合同迁移.md`、`docs/20261223-Topic降级-Phase4.1b-领域API可选topicId与去占位写入.md`

## 0. 结论先行

1. **Topic 的旧执行/队列字段已停止读写并从合同删除**：`Topic.displayNo`、`Topic.workspaceKey`、`Topic.activeTaskId`、`Topic.concurrencyPolicy` 已从领域对象、协议视图/请求、服务与 SQLite schema 移除；`TopicConcurrencyPolicy` 领域类型同步删除。
2. **SQLite schema 升至 v38**：在事务内从 `topics` 表删除上述 4 个旧列，保留 `id/conversation_key/title/status/description/default_agent_id/tags_json/created_at/updated_at/last_active_at`、索引与全部存量行。
3. **legacy TopicQueue 与旧字段解耦**：`TopicQueue` 不再读写 `Topic.activeTaskId`，也不再读取 `concurrencyPolicy`；旧队列兜底固定按 Topic 标签串行，`laneKey` 只作审计元数据。TaskQueue v2 的 Session/Workspace/Agent 硬屏障不变。
4. **`Topic.conversationKey` 暂留到 Stage 4**：它仍是 `conversationKey`-only 兼容入口的 active Topic 查找键（`findActiveByConversation`）。Stage 4 关闭自动建 Topic 时一并删除该字段、列和查找接口，避免在本阶段制造半套兼容断层。
5. **代码审核发现并修复了 `f6a48de` 的 6 类缺陷**：Workspace-only `/session list` 误拒、`/list` `/status` `/stop` 找不到无标签任务、`TopicManagementService.createSession` 对 `topic!` 的非安全调用、`main.ts` 在已有 Route 时回退旧 Topic、用户配额在缺少 `listByWorkspace` 时退化、文件态 WorkTask 校验仍强求 `topicId`。

## 1. Stage 3：旧字段清理

### 1.1 Core / 协议

- `Topic` 只保留标签与生命周期元数据：
  - `id`、`conversationKey`（Stage 4 删除）、`title`、`status`、`description?`、`defaultAgentId?`、`tags?`、`createdAt`、`updatedAt`、`lastActiveAt`。
- `TopicCreatedPayload` 不再包含 `workspaceKey/displayNo`；`conversationKey` 仅在显式提供时携带。
- `transitionTopic` 仅保留 `title` patch；不再维护 `displayNo/activeTaskId`。
- 协议移除：
  - `TopicSummaryView.workspaceKey/concurrencyPolicy`
  - `CreateTopicRequest.workspaceKey/concurrencyPolicy`
  - `UpdateTopicRequest.workspaceKey/concurrencyPolicy`
  - `TaskDetailView.topic.workspaceKey/concurrencyPolicy`
  - `TopicMigrationDryRunTopicView.workspaceKey`
  - `TopicConcurrencyPolicyView` 类型
- PWA Topics 页与 CLI `topic create|update` 同步移除表单/字段；旧客户端若仍发送 `workspaceKey/concurrencyPolicy`，HTTP 校验不因额外字段失败，但服务端不再读取或持久化。

### 1.2 服务与队列

- `TopicManagementService`：
  - `createTopic` 不再要求或保存 `workspaceKey/concurrencyPolicy/displayNo/activeTaskId`；
  - `updateTopic` 只认 `title/description/defaultAgentId/tags/status`；
  - `archiveTopic` 不再维护 `activeTaskId`；
  - `createSession` 无 Topic 时按 `workspaceId` 或 `'default'` 生成 `workspaceKey` 运行时元数据，不再读取 `topic.workspaceKey`。
- `TaskService`：提交 auto-create legacy Topic 时只写标签字段；`transitionTask` 不再回写 Topic 队列指针。
- `TopicQueue`：claim 只写 Lease 与 Task 状态，不再写 `Topic.activeTaskId`；旧队列 lane 固定 `topic:<id>`。
- `TaskRunner` / `TaskSubmissionService` / Gateway Session 创建：`workspaceKey` 回退顺序改为 Agent 配置 → Workspace id → `'default'`，不再依赖 Topic。
- `TopicQueryService` / `TaskLifecycleService` / migration dry-run：视图不再输出已移除字段，dry-run warning 仅保留系统未归类 Topic 提示。

### 1.3 SQLite v38

```sql
-- apply() 按实际列存在性执行
ALTER TABLE topics DROP COLUMN display_no;
ALTER TABLE topics DROP COLUMN workspace_key;
ALTER TABLE topics DROP COLUMN active_task_id;
ALTER TABLE topics DROP COLUMN concurrency_policy;
```

- 迁移保持事务化与幂等；旧 v5/v35 库升级到 v38 后，`topics` 旧列被删除，其余列/索引/行保留。
- `SqliteTopicRepository` 读写列同步收窄；`v35 → v38` 升级测试验证旧列删除与 Topic 数据可读。
- 回滚口径：本切片已执行 DDL Contract，旧代码不能直接回滚到删列后的库；回滚需使用升级前备份，或由迁移反向补列并回填（`workspace_key='default'`，其余 NULL）。后续 Stage 4 前继续执行升级/回滚演练。

## 2. 代码审核：`f6a48de` 发现与修复

| # | 发现 | 影响 | 修复 |
|---|---|---|---|
| R1 | `she /session list` 仍以 `result.topicId === undefined` 拒绝 | Workspace-only Route 无法列出 Session，与 `GatewaySessionCommandService` 新能力矛盾 | 改为同时接受 `topicId` 或 `workspaceId`，卡片按存在字段展示 Workspace/Topic |
| R2 | `/list`、bare `/status`、`/stop` 只调用 `TaskService.listTasks(conversationKey)`（Topic 查找） | 无标签 Workspace/Session 任务不可见、无法 `/stop` | 新增 route-aware `listRouteTasks`：优先 Workspace，其次 Topic 标签，二者都无才回退 legacy conversationKey；命令层继续按 user boundAgent 过滤 |
| R3 | `TopicManagementService.createSession` 用 `topic!` 调用 `workspaceIdForTopic` | 无 Topic、无显式 Workspace（如 Team-only）创建 Session 时把 `undefined` 传给解析器并崩溃 | 改为仅 Topic 存在时解析 Workspace |
| R4 | `main.ts` 的 `modelContextForCommand`、`/connect`、`switchConversationAgent` 在已有 Route 时回退 `findActiveByConversation` | `/tag clear` 后旧 Topic 标签会在 `/model`、`/connect`、`/agent new` 时被重新挂回，Route 不再权威 | 已有 Route 一律以 Route 为准；仅无 Route 时保留 legacy 回退；`/connect` 同时同步 Workspace-only Route |
| R5 | 用户并发配额在 `workspaceId` 存在但 Repository 无 `listByWorkspace` 时退回 Topic 统计 | 无标签任务可绕过 `maxConcurrentTasks` | `workspaceId` 存在时始终按 Workspace 统计，缺索引方法时用 `listAll()` 过滤 |
| R6 | `file-work-task-store.isWorkTask` 仍要求 `topicId` 为非空字符串 | 持久化为文件的无标签 WorkTask 重新打开时被判定非法 | 允许 `topicId` 缺失；存在时必须非空 |
| R7 | `deferred-communication-worker` 在 `correlation.topicId` 缺失时回退 `listByAgent`，忽略 Workspace/Team 硬范围 | 无标签延迟消息可能激活到另一 Workspace 的 Session | 记录为 Stage 4 待办：需把 Workspace/Team 或 taskId→Workspace 解析接入 deferred worker |

新增/更新测试：

- `apps/control-plane/tests/command-service.spec.ts`：Workspace 无标签 `/list`、bare `/status`、`/stop`；`/session list` Workspace-only 卡片。
- `packages/control/tests/topic-management-service.spec.ts`：无 Topic Session 创建不会调用 Topic→Workspace 解析器。
- 全量 `pnpm test` 中原有 Topic 旧字段断言改为验证字段不再存在/不再写入。

## 3. 验证

- `pnpm typecheck` 通过
- `pnpm test` 通过：**233 files / 1348 tests**
- `pnpm pwa:build` 通过
- SQLite 定向：v35→v38 升级、旧列删除、`topic_id` 可空与 NULL 写读、重开恢复

## 4. 后续

1. **TP4.1 Stage 4**：
   - 移除 `TopicQueue` adapter 与 `SHE_QUEUE_MODE=legacy`，`TaskRunner` 仅走 TaskQueue v2；
   - 关闭 `conversationKey`-only / 首个空白 `/submit` 自动建 Topic；
   - 删除 `Topic.conversationKey`、SQLite `topics.conversation_key`、`TopicRepository.findActiveByConversation/listByConversation`、`ConversationBinding` 旧回退与 `unfiled-topic.ts` 残留；
   - 补齐 deferred communication / Team Session reuse 等 label-free 硬范围收口；
   - 完成真实升级/回滚演练与 release note。
2. **Stage 4 前不再新增对旧字段的依赖**；所有新功能只使用 Workspace/TeamGroup/TaskTree/AgentSession/Principal。

## 5. 涉及文件

- Core：`packages/core/src/domain.ts`、`events.ts`、`state-machine.ts`、`ports.ts`
- Control：`packages/control/src/topic-management-service.ts`、`task-service.ts`、`topic-queue.ts`、`lane.ts`、`task-runner.ts`、`file-work-task-store.ts`
- Control-plane：`task-submission-service.ts`、`gateway-session-commands.ts`、`command-service.ts`、`topic-query-service.ts`、`task-lifecycle-service.ts`、`topic-migration-dry-run-service.ts`、`unfiled-topic.ts`、`http/validation.ts`、`main.ts`
- SQLite：`packages/store-sqlite/src/schema.ts`、`sqlite-store.ts`、`repositories/topic-repository.ts`
- Protocol / PWA / CLI：`packages/protocol/src/management.ts`、`apps/pwa/src/pages/TopicsPage.vue`、`apps/pwa/src/api.ts`、`packages/cli/src/index.ts`
