# Topic 降级 Phase 4.1d：Stage 4 Contract 收口与代码审核

> 日期：2026-12-23
> 状态：TP4.1 Stage 4 完成；TP4.1 Contract 收口
> 关联：`docs/TASKS.md`（M12 TP4.1）、`docs/STORE-SQLITE.md`、`docs/TOPIC-SESSION-RELATION.md`、`docs/TOPIC-MANAGEMENT-API.md`
> 前置：`docs/20261223-Topic降级-Phase4.1c-Topic旧执行字段清理与代码审核.md`

## 1. 目标与结论

本阶段把 Topic 从“遗留入口、队列与 conversation 查找键”中彻底摘除。完成后：

- **Topic 只是可选标签**：不承载执行、队列、权限、Team/A2A、审批或文件可见性；
- **Workspace 是项目/文件硬边界**；AgentSession 是执行上下文；Task/TaskTree、TeamGroup、Principal、Approval/Grant 各自承担硬范围；
- **ConversationRoute 是会话路由权威**；ConversationBinding 只保留显式入口映射，不再自动创建/解析 Topic；
- **TaskQueue 是唯一队列**；legacy `TopicQueue` 与 `SHE_QUEUE_MODE` 已删除。

## 2. 实现内容

### 2.1 删除 `Topic.conversationKey`

- Core `Topic` 移除 `conversationKey`；`TopicCreatedPayload` 移除 `conversationKey`；
- `TopicRepository` 移除 `findActiveByConversation()` / `listByConversation()`；
- SQLite schema 升至 **v39**：删除 `idx_topics_conversation` 与 `topics.conversation_key`，保留 Topic 其余列、数据与索引；
- `SqliteTopicRepository` / `InMemoryTopicRepository` 同步收窄；
- 协议移除 `CreateTopicRequest.conversationKey`、`TopicMigrationDryRunTopicView.conversationKey`；
- `SubmitTaskRequest.conversationKey` 保留为 `@deprecated` 来源元数据字段，但服务端不再用它查找/创建 Topic；缺少硬范围时返回 `workspaceId, topicId, teamGroupId or parentTaskId is required`。

### 2.2 关闭自动建 Topic 与 legacy 回退

- `TopicManagementService.createTopic` 只创建标签，不再自动生成 ConversationBinding；
- `TaskService.submit` 删除 `conversationKey`-only 自动建 Topic；只接受显式 `topicId`、`workspaceId`、`teamGroupId` 或 `parentTaskId` 作为范围来源；
- `TaskSubmissionService` 不再按 conversationKey 查 active Topic 或创建 Topic；
- `ConversationRouteService`、`GatewaySessionCommandService`、`main.ts` 不再从 ConversationBinding / `Topic.conversationKey` 回填 Topic 标签；
- 首个空白 Gateway `/submit` 在没有 Workspace 时不再兜底建 Topic，返回明确 scope 错误；
- PWA `chatSubmitTarget` 移除 `conversationKey: 'pwa:local'` 兜底；未选择 Workspace 时不提交；
- CLI `task submit` 要求 `--workspace` 或 `--topic`，不再发送 conversationKey；`topic create` 不再发送 conversationKey；
- `unfiled-topic.ts` 删除；所有服务依赖中的 `ensureUnfiledTopicId` 兼容参数清除；旧库 `topic-system-unfiled` 行仍按旧 ID 隐藏/只读。

### 2.3 移除 legacy TopicQueue 与回滚开关

- 删除 `packages/control/src/topic-queue.ts` 与 `topic-queue.spec.ts`；`@she/control` 不再导出 `TopicQueue`；
- `TaskRunner` 只构造/调用 `TaskQueue`；`RunNextInput.topicId` 删除；
- `TaskWorker` 删除 `queueMode`、`topicCursor` 与 legacy per-Topic claim loop，始终走全局 scope-based claim；
- `config.ts` 删除 `workerQueueMode` 与 `SHE_QUEUE_MODE` 解析；
- dry-run 报告移除 `legacy_queue_claims` 指标，仅保留 `v2_queue_claims` 与 `legacy_topic_reads`（兼容读计数）；
- `SHE_QUEUE_WORKSPACE_LOCK=0` 仍保留，用于关闭 Workspace 写锁（Session/Agent 屏障不变）。

### 2.4 代码审核修复

| # | 问题 | 修复 |
|---|---|---|
| R1 | `deferred-communication-worker` 无 `correlation.topicId` 时回退 `listByAgent`，可能跨 Workspace/Team 激活 Session | 注入 TaskRepository；通过 `taskId` 解析 Workspace/Team，并叠加 `recipient.groupId`；候选 Session 必须匹配 Workspace 且 `metadata.teamGroupId` 匹配；无硬范围时保持 deferred，不盲选 |
| R2 | `TaskRunner` Team-only 无 Workspace 任务复用时可能选中其他 Team 的 Session | 复用候选严格过滤 `workspaceId` 与 `metadata.teamGroupId`；缺失 Team metadata 的 Session 不跨 Team 复用 |
| R3 | `TaskSubmissionService` 复用旧 Topic-only Session 时未回填 `workspaceId` | 选定 Session 后统一回填并持久化 `workspaceId`，再写 preference/Task |
| R4 | 用户并发配额在范围解析前检查，且旧实现依赖 `Topic.conversationKey` 前缀 | 配额检查移到 Workspace/Topic/Task 范围解析后；按 Workspace（+ Agent）计数；无 Workspace 时保守按 Agent 全量 charged 任务计数，不再按 Topic 前缀 |
| R5 | HTTP 校验遗漏 `workspaceId` | `isSubmitTaskRequest`、`isCreateSessionRequest`、`isPutConversationRouteRequest` 增加非空字符串校验 |
| R6 | `event-access` 仍依赖 `Topic.conversationKey` 推导权限/作用域元数据 | 删除 Topic conversationKey 依赖；权限由 Principal/Connector/Route/EntryRoute/Session/TaskTree/Team/Workspace 决定；旧 Topic 事件仅通过匹配 route/entryRoute 的 `topicId` 授权 |
| R7 | `command-service` 无路由范围时调用已删除的 `commands.listTasks(conversationKey)`；user 路由若叠加 Topic 标签可能看到/停止其他 Workspace 同 Agent 任务 | 删除 legacy 回退；`/list`、bare `/status`、`/stop` 仅按 Workspace/Session 硬范围聚合；Topic 标签只允许作为 owner 便利筛选，不扩张 external user 权限 |
| R8 | 用户任务访问检查用 `Topic.conversationKey` 兜底 | 删除；仅按 route 的 Workspace/AgentSession 硬范围授权 |
| R9 | `TopicMigrationDryRunService` 仍输出已删除列 | 移除 `conversationKey` 视图字段与 `legacy_queue_claims` 指标 |
| R10 | Session 查询 `conversationKey` 依赖 Topic 查找 | 改为通过 ConversationRoute 的 Workspace/Session 解析 |

## 3. 迁移、升级与回滚

### 3.1 SQLite v39

```sql
DROP INDEX IF EXISTS idx_topics_conversation;
ALTER TABLE topics DROP COLUMN conversation_key;
```

`apply()` 先检查 `topics` 表与列存在性，确保幂等；不删除 Topic 行或其他列。
v35→v39 测试覆盖：旧 Topic/Task/Session/Route/Lease 行保留、`topic_id` 可空、
触发器保留、旧执行列与 `conversation_key` 删除、NULL topic 写入、重开恢复。

### 3.2 回滚演练

v38→v39 为 DDL Contract 删列，旧代码不能直接运行在 v39 数据库上（旧
`SqliteTopicRepository` 的 INSERT 会引用已删除的 `conversation_key`）。回滚口径：

1. 升级前使用 `VACUUM INTO` 备份（`POST /v1/admin/store-backup`）；
2. 回滚时停止 control-plane，恢复升级前数据库备份；
3. 如必须原地回退，需人工执行反向迁移：`ALTER TABLE topics ADD COLUMN conversation_key TEXT`，
   按需回填旧值（新数据无旧 conversation 值，只能留空/推导），再运行旧版本；
4. 升级/回滚演练验证：v35 数据库升级到 v39 后数据可读；v39 备份可重新打开。

## 4. 验证

- `pnpm typecheck` 通过
- `pnpm test` 通过：**233 files / 1342 tests**
- `pnpm pwa:build` 通过
- 新增/强化测试：
  - `deferred-communication-worker.spec.ts`：Workspace/Team 硬范围隔离；无硬范围不盲选；
  - `task-runner.spec.ts`：Team-only 无 Workspace 的 Session 复用只选同 Team metadata；
  - `task-submission-service.spec.ts`：legacy Topic-only Session 复用时回填 workspaceId；conversationKey-only 拒绝；topicId-only 保留；
  - `http-validation.spec.ts`：workspaceId 校验；
  - `task-queue/task-service/worker/task-runner.spec.ts`：Topic 仅标签、归档不阻断、legacy 队列移除；
  - `sqlite-store.spec.ts`：v35→v39 升级、conversation_key 删除与数据保留。

## 5. 兼容与后续

- 仍保留：显式 `topicId`-only 标签输入（派生兼容 Workspace）、旧 `TopicAgentSessionPreference` 与 ConversationBinding 历史数据读取、旧 `topic-system-unfiled` 数据隐藏/只读；
- 已关闭：conversationKey-only 隐式自动建 Topic、Topic 标签查找、TopicQueue legacy 模式；
- 后续方向：多标签 `entity_tags`、TeamSessionBinding、Task 新序号规则、SharedFolder 大团队只读视图/跨主机 transfer、真实 Docker 冒烟。
