# Topic 降级 Phase 3.3：Transcript / 事件权限 / UI / CLI / Gateway 去 Topic 强依赖

> 日期：2026-12-23
> 状态：已完成；Chat Workspace 主入口与 `/tag` 已收尾（见 `docs/20261223-Topic降级-Phase3.3-ChatWorkspace入口与Tag命令.md`），首个空白 `/submit` 的 legacy 自动建 Topic 保留至 TP4.1
> 范围：AgentSession transcript 查询、事件流授权/过滤、Task 查询与 PWA 主筛选、CLI 交互提交、直接交互提交去 active-Topic 门禁
> 关联：
> - `docs/20261223-设计-共享目录与Topic降级协同迁移.md`
> - `docs/20261223-Phase0-Topic降级语义冻结与兼容契约.md`
> - `docs/20261223-Topic降级-Phase3.1-TaskQueueV2.md`
> - `docs/20261223-Topic降级-Phase3.2-ScheduleProposalGrant范围迁移.md`
> - `docs/20261223-协同-TopicPhase3.1-写意图实现答复.md`
> - `docs/TASKS.md`（M12 TP3.3）

## 0. 结论先行

1. **Transcript 以 `agentSessionId` 为唯一查询入口**：`TaskRepository.listByAgentSession()` 直查任务历史，不再先 `listByTopic(session.topicId)` 再过滤；SQLite schema v35 增加 `(agent_session_id, created_at, id)` 索引。
2. **事件授权改为硬范围归属**：新增 `eventAuthorization(auth, input)`，按 Principal/Connector → AgentSession → Task/TaskTree → TeamGroup → Workspace 判定；Topic 只作可选过滤和“无硬范围 legacy 行”的回退。
3. **事件携带硬范围字段**：Task/Gateway 事件补充可选 `workspaceId`、`teamGroupId`、`agentSessionId`；事件流支持 `workspaceId`、`teamGroupId`、`agentSessionId`/`sessionId` 过滤，同时保留 `topicId`、`taskId` 过滤。
4. **直接交互提交不再受 Topic active 门禁阻断**：paused/archived Topic 只改变标签状态；所有 Task 提交（Gateway/Chat、Schedule、WorkTask）均可继续入队。
5. **Workspace-only 提交流程可用**：`SubmitTaskRequest` 可用 `workspaceId`（+ `agentId` 或 Workspace 默认 Agent）提交，迁移期使用隐藏 `topic-system-unfiled` 占位，不创建用户可见 Topic。
6. **查询与 PWA 主筛选切到 Workspace/Team**：
   - `/v1/tasks`、`/v1/sessions` 支持 `workspaceId`/`teamGroupId`/`agentSessionId`；
   - PWA Schedules、WorkTasks、TaskExecutionGrants 主筛选与创建目标改为 Workspace（+ 可选 Team），Topic 只作可选标签；
   - Proposals PWA API 支持 Workspace/Team 过滤。
7. **CLI 交互路径统一 `--workspace`**：`task submit` 可只给 `--workspace`；`task list` 支持 `--workspace`/`--team`；`session list` 支持 `--workspace`；`--topic` 继续兼容为标签。
8. **验证**：`pnpm typecheck`、`pnpm test`（**232 files / 1332 tests**）、`pnpm pwa:build` 全部通过。

## 1. Transcript 按 AgentSession 查询

### 1.1 数据访问

- `TaskRepository` 新增必需方法：

```ts
listByAgentSession(agentSessionId: string): Promise<readonly Task[]>
```

- InMemory 按 `task.agentSessionId` 精确过滤并按 `createdAt`/`id` 排序；
- SQLite 执行 `SELECT * FROM tasks WHERE agent_session_id = ? ORDER BY created_at ASC, id ASC`；
- SQLite schema **v35** 增加：

```sql
CREATE INDEX IF NOT EXISTS idx_tasks_agent_session_created
  ON tasks(agent_session_id, created_at, id);
```

### 1.2 投影规则

- `SessionTranscriptService.get(sessionId)` 直接调用 `tasks.listByAgentSession(session.id)`；
- 跨 Topic 标签复用的同一 AgentSession 历史会完整进入同一 transcript；
- 同 Topic 下其他 AgentSession 的任务不会混入；
- 每条消息的 `topicId` 使用该 Task 的不可变 Topic 标签快照（不是 session 当前标签），保持审计一致；
- `historyClearedAt`、approval 投影、interaction resolved 判定和非终态/终态状态文本保持原语义。

## 2. 事件授权与过滤

### 2.1 新的授权输入

`ControlPlaneServer` / `event-access.ts` 支持：

```ts
interface EventAuthorizationInput {
  readonly topicId?: string
  readonly taskId?: string
  readonly workspaceId?: string
  readonly teamGroupId?: string
  readonly agentSessionId?: string
}
```

新增 server options：

- `eventAuthorization(auth, input)`：动态逐事件授权；
- `eventScopeMetadata(auth, input)`：为 Task/Approval 事件投影 connector/principal/conversation 元数据。

旧的 `eventTopicAuthorization(auth, topicId, taskId)` 仅作为未配置新回调时的兼容 fallback，保留给历史部署和旧测试。

### 2.2 授权顺序

对 `auth.kind === 'owner'`：直接允许。

对 `auth.kind === 'connector'`（Companion scoped token）：

1. 必须先有 `connectorId`；
2. 若事件带 `taskId`：
   - 读取 Task；
   - 按 TaskTree 递归检查父/根任务（最多 16 层并防环），允许 Coordinator 会话查看同树 Worker 子任务事件；
   - Task 的 `agentSessionId` 命中该 Connector+Principal 的 ConversationRoute `activeAgentSessionId` → 允许；
   - Task 的 `workspaceId` + `agentId` 命中路由的 `workspaceId` + `activeAgentId` → 允许；
   - Task 的 `teamGroupId` 命中 Connector 绑定的 AgentGroup → 允许；
   - **Task 已存在且带硬范围时，Topic 标签不能再授权**；共享 Topic 标签但 Workspace/Team/Session 不同的任务会被拒绝；
   - 仅当 Task 没有任何硬范围（legacy 行）时，才回退 Topic 归属校验。
3. 无 `taskId` 的事件（例如仅带 Team 的审批事件）：
   - `agentSessionId` 命中路由 → 允许；
   - `teamGroupId` 命中 Connector 所属 TeamGroup → 允许；
   - `workspaceId` 命中该 Connector 的路由 Workspace → 允许；
   - 最后回退 legacy Topic 归属（`topic.conversationKey` 的 connector+principal 前缀、EntryRoute、ConversationRoute topic 标记）。

### 2.3 事件流过滤

`EventStreamScope` 扩展：

```ts
interface EventStreamScope {
  readonly topicIds?: ReadonlySet<string>
  readonly taskIds?: ReadonlySet<string>
  readonly workspaceIds?: ReadonlySet<string>
  readonly teamGroupIds?: ReadonlySet<string>
  readonly agentSessionIds?: ReadonlySet<string>
  readonly redactUserMessageText?: boolean
}
```

- URL 参数：`topicId`、`taskId`、`workspaceId`、`teamGroupId`、`agentSessionId`/`sessionId`；
- `@she/client` `events()` 支持同样过滤参数；
- `/v1/snapshot` 的 Task 过滤与 artifact download 授权改用 `eventAuthorization`，并传入 Task 的 workspace/team/session 上下文；
- 未解析 principal 的 connector token 继续 `redactUserMessageText: true`；连接时未见过滤条件仍 fail-closed（空 `topicIds`）。

### 2.4 事件字段补齐

- `GatewayTaskEventBase` 新增可选 `teamGroupId`；
- Gateway approval event base 新增可选 `workspaceId`/`agentSessionId`；
- `TaskService`：`task.enqueued`、`task.status_changed` payload 增加 `teamGroupId`；
- `TaskRunner`：`task.user_message`、`task.agent_event`、`artifact.created` payload 增加 `teamGroupId`（artifact 同时补 `workspaceId`）；
- `TaskSubmissionService`：`task.worker_selected` 增加 `teamGroupId`；
- `server.ts` 的 Gateway task/approval 映射同步携带这些可选字段，旧事件缺失字段保持兼容。

## 3. 直接交互提交去 active-Topic 门禁

`TaskSubmissionService.submit`：

- 删除 `initialTopic.status !== 'active'` 的 conflict 分支；
- paused / archived Topic 与 active Topic 一样可提交 Task；
- Topic 仅通过 `topicId` 标签快照和 legacy 筛选继续存在；
- `scheduleId`/`workTaskId` 不再需要专门绕过门禁（因为门禁已统一移除）。

## 4. Workspace-only 提交与 Session/TaskTree 硬范围

### 4.1 输入解析

- `SubmitTaskRequest` 至少需要 `workspaceId`、`topicId` 或 `conversationKey` 之一；
- `workspaceId` 显式提供时校验 Workspace 存在；
- 没有 `topicId`：
  - `conversationKey`-only 且无 Workspace 的 legacy 输入仍保留自动创建 Topic 行为（兼容旧脚本/旧客户端）；
  - 显式 `workspaceId` 或无可用 Topic 时使用 `ensureUnfiledTopicId()` 隐藏 `topic-system-unfiled` 占位，**不创建用户可见 Topic**；
- 未提供 `agentId` 时按 `topic.defaultAgentId` → `workspace.defaultAgentId` 兜底。

### 4.2 Session 复用

- 显式 `agentSessionId`：优先按 Workspace 校验，其次才用 Topic 相等作 legacy fallback；
- preferred Session 查询优先 `(agentId, workspaceId)`；候选池先 `listByWorkspace` 再 legacy `listByTopic`；
- 同一 Workspace 下可跨 Topic 标签复用同一个 AgentSession；
- 不同 Workspace 的显式 Session 仍返回 conflict。

### 4.3 TaskTree

- 父任务检查从 `parentTask.topicId !== topic.id` 改为 Workspace 比较；
- 只有父子双方都没有 Workspace 时才保留 legacy Topic 相等 fallback；
- 子任务可继承父任务 Workspace，跨 Topic 标签委派不被拒绝。

### 4.4 Gateway 路由透传

- `submitCommand` 将 route 的 `topicId`/`workspaceId` 传给 `TaskSubmissionService`；
- `submitMessage` / `rememberCommandTask` 在保存 ConversationRoute 时同步 `workspaceId` 与 `agentSessionId`；
- `ConversationRouteService.switch` 的 Session 校验优先 Workspace，而非 Topic；
- `/session new` 在无 Topic 时继续使用隐藏占位 Topic。

## 5. 查询 API、客户端、PWA 与 CLI

### 5.1 API / Client

- `GET /v1/tasks`：新增 `workspaceId`、`teamGroupId`、`agentSessionId`（`sessionId` 别名）；
- `GET /v1/sessions`：新增 `workspaceId`；
- `TaskRepository.listPage`（InMemory + SQLite）支持同样过滤；
- `@she/client`：
  - `tasks({ workspaceId, teamGroupId, agentSessionId })`
  - `agentSessions({ workspaceId })`
  - `events({ topicId, taskId, workspaceId, teamGroupId, agentSessionId })`

### 5.2 PWA

- 新增 `loadManagedWorkspaces()`（PWA 管理面 `/v1/workspaces`；与 companion 的宿主目录授权 `loadWorkspaces()` 区分命名）；
- `SchedulePanel`：
  - 新增 Workspace / Team 加载与列表主筛选；
  - 创建表单改为 Workspace + 可选 Team + 可选 Topic 标签 + Agent/sessionMode；
  - 列表/详情显示 Workspace/Team，Topic 标题仅作标签展示；
- `WorkTasksPage`：
  - 主筛选改为 Workspace / Team（全部 Workspace / 全部 Team），不再要求先选 Topic；
  - 结果卡片显示 Workspace/Team 与可选标签；
- `TaskExecutionGrantsPage`：
  - 主筛选与创建范围改为 Workspace + 可选 Team，Topic 不再作为必填范围；
- `apps/pwa/src/api/proposals.ts`：
  - `loadProposals({ workspaceId, teamGroupId, topicId?, ... })`；
  - `loadWorkTaskResults` 支持 Workspace/Team 可选筛选。

### 5.3 CLI

- `she task submit`：
  - 可只给 `--workspace <workspace-id>`（加 `--agent` 或使用 Workspace 默认 Agent）；
  - `--topic` 继续兼容，但只是可选标签；
  - `--conversation` 兼容；
- `she task list`：支持 `--workspace`、`--team`、`--topic`；
- `she session list`：支持 `--workspace`（仍可 `--topic` 或 `--agent`）；
- `she conversation route set`：支持 `--workspace`；
- `she schedule *`：上一阶段已支持 `--workspace`/`--team`，Topic 可选。

## 6. 验证

新增/扩展测试：

- `packages/store-sqlite/tests/sqlite-store.spec.ts`：
  - schema v35；
  - `listByAgentSession` 重开恢复；
  - `listPage` 按 Workspace/Team/session 过滤；
- `apps/control-plane/tests/session-transcript-service.spec.ts`：
  - 同一 AgentSession 跨 Topic 标签 transcript 聚合；
  - 同 Topic 其他 session 不泄漏；
- `apps/control-plane/tests/event-access.spec.ts`（新增）：
  - owner / connector 授权；
  - route session 授权；
  - TaskTree 子任务授权；
  - 共享 Topic 标签不能越过 Workspace/Team/Session 硬范围；
  - TeamGroup、legacy Topic fallback、元数据投影、URL hard-scope 过滤；
- `apps/control-plane/tests/event-stream-audit.spec.ts`：
  - 事件流按 Workspace/Team/Session 过滤、redaction 与 `eventAuthorization` 完整输入；
- `apps/control-plane/tests/task-submission-service.spec.ts`：
  - paused/archived Topic 不再阻断直接交互提交；
  - Workspace-only 提交使用隐藏占位且不建用户 Topic；
  - 同 Workspace 跨 Topic 标签复用 Session；
  - 同 Workspace 跨 Topic 标签委派子任务；
- `packages/client/tests/client.spec.ts`：
  - `tasks`/`agentSessions`/`proposals`/`workTaskResults`/`schedules` 查询参数序列化；
- `packages/cli/tests/cli.spec.ts`：
  - `task submit --workspace` 无 `topicId`；
  - `task list --workspace --team` 转发过滤参数；
- PWA：`pnpm pwa:build` 与 `vue-tsc --noEmit`。

命令与结果：

```sh
pnpm typecheck
pnpm test         # 232 files / 1332 tests
pnpm pwa:build
```

## 7. 兼容、回滚与未完成项

### 7.1 兼容与回滚

- SQLite v35 仅为 additive index，不修改 `topic_id NOT NULL` 或旧列语义；
- `TaskRepository.listByAgentSession` 为新增必需方法，store 实现齐全；测试用 repository 使用 InMemory 实现；
- 旧 `eventTopicAuthorization` 回调仍被 server 支持；新 `eventAuthorization` 未配置时自动回退；
- 旧 `conversationKey`-only 提交仍自动创建会话 Topic，旧 Topic preference 继续双写/回退；
- 回滚本阶段不丢数据；唯一行为变化是 paused/archived Topic 不再阻断交互提交，回滚到上一提交即可恢复旧门禁。

### 7.2 尚未完成（转入后续切片）

1. **PWA Chat 的 Workspace 主入口（已完成）**：Chat 已切到 `activeWorkspaceId` + 可选 `tagTopicId`，支持 Workspace 选择/新建、按 Workspace 加载 Session、Workspace-only 提交与 legacy 深链兼容；Gateway 已补 `/tag` 软标签命令。详见 `docs/20261223-Topic降级-Phase3.3-ChatWorkspace入口与Tag命令.md`。
2. **首个 `/submit` 的无 Topic 路径**：在真正空白的 Gateway 会话中，若既无 ConversationRoute.workspaceId 也无 `--workspace`，仍走 legacy 自动建 Topic 以保证旧脚本兼容；后续 Chat/Connector 主入口全部传 Workspace 后可关闭自动建 Topic（Phase 4）。
3. **Proposal 独立 PWA 列表页（已完成）**：新增 `apps/pwa/src/pages/ProposalsPage.vue` 与导航页签；按 Workspace/Team 硬范围、状态与关键词筛选 Proposal，详情展示 Plan、验收标准、审批与 WorkTask 物化状态，并支持重试物化。
4. **TP4.1 Contract**：`topic_id` 改可空、旧 Topic 字段清理、legacy `TopicQueue` adapter 移除、隐藏 `topic-system-unfiled` 退出主流程。

### 7.3 SharedFolder 线状态备注

本轮检查工作区与协同文档：

- SF1.1–SF1.8、SF2.1、BL1.1–BL1.3、BL2.1 的实现与测试均已在工作区/文档中体现；
- Topic 线已在 `d5b5063` 落地 `workspaceWriteIntent`，并写入 `docs/20261223-协同-TopicPhase3.1-写意图实现答复.md`；
- 后续 SF 线已在 SF1.9 完成 `team_delegate_task` 的 `workspaceWriteIntent: 'personal-shared-folder'` 默认接线与受控 `workspace-root` 显式覆盖，并补齐 `team-tool-service.spec.ts` 集成测试（见 SF 线提交与 `docs/TASKS.md` SF1.9）。
