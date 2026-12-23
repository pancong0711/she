# Topic 降级 Phase 2.2：ConversationRoute 收口与无 Topic 会话

> 日期：2026-12-23  
> 状态：已完成  
> 关联任务：`TP2.2`（`docs/TASKS.md` M12）  
> 上游设计：`docs/20261223-设计-共享目录与Topic降级协同迁移.md`  
> 前置：`docs/20261223-Topic降级-Phase2.1-Workspace存储与双写.md`

## 1. 目标

在 `topic_id` 仍为 NOT NULL 的 Expand 阶段，让会话创建/选择/恢复不再依赖用户可见 Topic：

1. `ConversationRoute` 成为活跃 Agent/Session/Workspace 的唯一路由权威；
2. `/session new` 在没有任何 Topic 时仍可创建 Session；
3. preferred Session 从 `(topicId, agentId)` 迁移到 `(agentId, workspaceId)`，旧 Topic preference 继续 fallback；
4. Topic 仅作软标签，归档/暂停不再阻断已存在路由。

## 2. 实现

### 2.1 ConversationRoute 权威化

`ConversationRouteService`：

- `resolve()` 不再要求 `route.topicId` 对应 Topic 存在或 active；只校验 Agent 存在、enabled、具备 `agent.prompt`；
- `switch()` 在无显式/历史/binding Topic 时，调用可选的 `ensureUnfiledTopicId` 使用隐藏占位 Topic（`topic-system-unfiled`）满足过渡期 NOT NULL，不要求用户创建 Topic；
- `remember()` 继续解析/双写 `workspaceId`（Phase 2.1），并保留 `topicId` 作为标签；
- 路由视图返回可选 `workspaceId`。

### 2.2 owner / user 统一路由键

- owner connector：`ConversationRoute` 使用 raw `conversationId`；
- user connector：`ConversationRoute` 使用 principal-scoped `conversationKey`（如 `connector:<id>:user:<principal>:conversation:<chat>`），避免共享平台会话串线；
- `GatewaySessionCommandService.resolveTarget()` 与 main 的 `resolveBoundConnectorRoute()` 都按上述键读取同一路由；
- `resolveBoundConnectorRoute()` 把路由上的 `topicId`、`workspaceId`、`agentSessionId` 透传给 `submitMessage`，普通消息提交复用路由会话/Workspace，而不是再按 `ConversationBinding` 找 Topic。

### 2.3 `/session new|list|use|resume` 无 Topic

`GatewaySessionCommandService`：

- `requireTarget()` 在无 Topic 时调用 `ensureUnfiledTopicId`，并解析/派生 Workspace；
- `create()` 把 `workspaceId` 写入新 AgentSession；
- `list()` 优先按 `sessions.listByWorkspace(workspaceId)` 聚合，再按 Agent 过滤；无 Workspace 时回退旧 `listByTopic`；
- `use()` / `resume()` 的归属校验改为：
  - 双方都有 `workspaceId` 时按 Workspace 匹配；
  - 旧 Session 没有 `workspaceId` 时回退 Topic 匹配；
- `selectSession()`：
  - owner 写 `ConversationRoute`；
  - user 写 principal-scoped `ConversationRoute`，并继续写旧 Topic preference 兼容回滚；
  - 有 Workspace 时写新 `AgentSessionPreference`。

### 2.4 AgentSessionPreference 新键

SQLite v32 新增：

```sql
CREATE TABLE agent_session_preferences (
  agent_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (agent_id, workspace_id)
);
```

- 新增 core port / InMemory / SQLite repository：`AgentSessionPreferenceRepository`；
- `TaskSubmissionService` 在 `sessionMode=reuse|resume` 时：
  1. 优先读 `(agentId, workspaceId)` 新 preference；
  2. 缺失时 fallback 旧 `(topicId, agentId)` preference；
  3. 候选 Session 支持同 Workspace 跨 Topic 复用（仅在 `workspaceId` 一致时）；
  4. 选择后同时双写新 preference 与旧 Topic preference。

## 3. 兼容与迁移边界

- `ConversationBinding` 仍保留用于 `conversationKey`-only 旧输入和未迁移路径，但不再作为活跃路由的唯一权威；
- `TopicAgentSessionPreference` 保留并继续双写，旧读路径和回滚可用；
- 无 Topic 会话在存储层仍写隐藏 `topic-system-unfiled`，这是 Expand 阶段的占位实现；Phase 4 才会把 `topic_id` 改为可空并移除系统 Topic 依赖；
- 旧输入 `topicId`-only / `conversationKey`-only 继续通过既有回归测试。

## 4. 测试

新增/扩展：

- `apps/control-plane/tests/gateway-session-workspace.spec.ts`
  - owner 无 Topic：`/session new` → route 创建 → list/use/resume 全链路；
  - user connector 无 Topic：principal-scoped route + 新 preference + 旧 preference 双写；
  - Topic 归档后 ConversationRoute 仍可解析；
- `apps/control-plane/tests/workspace-service.spec.ts`
  - 新 `(agentId, workspaceId)` preference 优先；
  - 旧 Topic preference fallback 并在提交后补写新键；
- `packages/store-sqlite/tests/sqlite-store.spec.ts`
  - v32 migration 与 preference 持久化/更新/删除；
- 既有 `gateway-session-commands.spec.ts` 全部保持通过。

验证结果：

```sh
pnpm typecheck
pnpm test
```

- `pnpm typecheck` 通过；
- `pnpm test` 通过：**228 files / 1274 tests**（包含 SharedFolder 线当前未提交工作区变更的联合验证）。

## 5. 与 SharedFolder/share2x 线的协同

本阶段只修改路由/Session/Preference 与 Workspace 消费路径，不修改：

- `AgentSharedFolderService`、broker shared resource/share2x 绑定；
- Team shared folder 路径约定与 `team_send_file` 移除；
- sandbox 批量重建。

在 `main.ts` 中，本线通过独立 hunk patch 提交，未覆盖 SharedFolder 线未提交的 `AgentSharedFolderService` 接线；两条线的组合根逻辑分别在：

- `apps/control-plane/src/workspace-runtime.ts`
- `apps/control-plane/src/agent-shared-folder-service.ts`

## 6. 后续

- `TP3.1` TaskQueue v2（Session/Agent/Workspace claim）与 TopicQueue legacy adapter；
- `TP3.2` Schedule/Proposal/WorkTask/Grant 范围迁移；
- `TP3.3` Transcript/事件权限/UI/CLI/Gateway 去 Topic 强依赖；
- `TP4.1` `topic_id` 可空、旧字段清理、系统未归类 Topic 退出主流程。
