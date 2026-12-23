# Topic 降级 Phase 3.3 收尾：PWA Chat Workspace 主入口与 `/tag` 标签命令

> 日期：2026-12-23
> 状态：完成
> 范围：PWA Chat 以 Workspace 为硬范围、Topic 仅作可选标签；Workspace-only Session 查询与创建；Gateway `/tag` 软标签命令
> 关联：
> - `docs/20261223-Topic降级-Phase3.3-Transcript事件权限UI与CLI去Topic.md`
> - `docs/20261223-Phase0-Topic降级语义冻结与兼容契约.md`
> - `docs/20261223-设计-共享目录与Topic降级协同迁移.md`
> - `docs/TASKS.md`（M12 TP3.3）

## 0. 结论先行

1. **PWA Chat 主状态改为 Workspace**：`ChatPage.vue` 不再以 `activeTopicId` 作为导航/会话状态；新增 `activeWorkspaceId` 硬范围和可选 `tagTopicId`。
2. **Session 按 Workspace 加载**：`loadAgentSessions` 支持查询对象并透传 `workspaceId`；Chat 打开 Workspace 后拉取该 Workspace 下全部 Session，再按当前 Agent 自动选择最近可复用 Session。
3. **发送参数去 Topic 强依赖**：提交使用 `workspaceId`（+ 可选 `topicId` 标签）；未选择标签时不发送 `topicId`，由后端迁移期隐藏占位承接，不自动创建用户 Topic。
4. **Workspace 可在 Chat 内直接创建**：新增 PWA API `createManagedWorkspace()` 调用既有 `POST /v1/workspaces`；空 Workspace 列表不再阻断 Chat 使用。
5. **旧 Chat 深链兼容**：`#/chat/<topicId>` 若命中 Topic 而不命中 Workspace，则把该 id 当作 Topic 标签，并尝试从该 Topic 的历史 Session 恢复 Workspace；否则回退到首个 active Workspace。
6. **Gateway `/tag` 命令落地**：`/tag`、`/tag <topic-id>`、`/tag clear`、`/tag list` 只更新当前 ConversationRoute 的 Topic 标签，保留 Workspace/Agent/Session，不改变执行/队列/权限。
7. **验证**：`pnpm typecheck`、全量 `pnpm test`、`pnpm pwa:build` 通过。

## 1. PWA Chat Workspace 主入口

### 1.1 数据与 API

- `apps/pwa/src/api/core.ts`
  - 新增 `createManagedWorkspace(input: CreateWorkspaceRequest): Promise<WorkspaceView>`；
  - `loadAgentSessions` 新增对象查询重载：
    ```ts
    loadAgentSessions({ workspaceId, topicId?, agentId?, conversationKey? }, signal?)
    ```
    旧位置参数签名继续兼容；
  - 查询对象序列化 `workspaceId` 到 `GET /v1/sessions`。
- `apps/pwa/src/chat-scope.ts`（新增纯函数）
  - `resolveChatScope({ workspaces, topics, requestedWorkspaceId, requestedTopicId })`：
    - 显式 Workspace 优先；
    - 无 Workspace 时选首个 active Workspace；
    - 旧 `#/chat/<topicId>` id 不在 Workspaces 但在 Topics 中时，按 Topic 标签处理且 `legacyTopicAlias=true`；
  - `chatSubmitTarget(workspaceId, tagTopicId)`：
    - `{ workspaceId }`（无标签）；
    - `{ workspaceId, topicId }`（有标签）；
    - 仅在 Workspace 与标签都为空时保留 `conversationKey: 'pwa:local'` 兼容路径（UI 会先提示选择/新建 Workspace）。

### 1.2 ChatPage 行为

- 顶部改为 Workspace 选择器、可选 Topic 标签选择器、刷新与“新建 Workspace”入口；
- Session 条改为 `Workspace sessions`，不再展示 Topic 并发策略、Topic 队列告警或“清空 Topic 聊天历史”；
- 自动选择 Session 时按当前 Agent 过滤，使用 `pickPreferredAgentSession`；
- 切换 Workspace 清空当前 Session 视图并重新加载该 Workspace 的 Sessions；
- 切换 Topic 标签在已有 Workspace 时不重载 Session（标签不切分会话）；
- 提交成功不再把 `result.topicId` 回写为导航状态，也不展示隐藏未归类占位；
- 说明文案统一为“Workspace 决定项目/文件范围；Topic 标签只影响归类与检索”。

### 1.3 App / Topics 深链

- `App.vue` 新增 `chatWorkspaceId`，Chat 深链主形式为 `#/chat/<workspaceId>`；
- `ChatPage` 发出 `workspaceChanged` 时用 `replaceState` 更新当前 hash；
- `TopicsPage` 的“进入会话”会把 `session.workspaceId` 一并传给 Chat；
- 旧 Topic 入口仍传 `topicId` 作为可选标签；Chat 内部兼容 legacy hash。

## 2. Gateway `/tag` 标签命令

### 2.1 命令

```text
/tag                 查看当前会话 Topic 标签
/tag <topic-id>      设备当前会话 Topic 标签（仅归类）
/tag clear           清除标签，改用隐藏未归类占位
/tag list            列出用户可见 Topic 标签
```

- 帮助分类：`tags`（`/help tags`、`/tag help` 均可用）；
- `tag` / `tags` 加入 Agent alias 保留字，避免冲突；
- 响应明确说明：Topic 标签不影响 Workspace、Session、队列、权限或文件可见性。

### 2.2 路由持久化语义

- 由 `main.ts` 的 `topicTags` 适配器实现：
  - 读取当前 ConversationRoute（owner 使用 conversation.id；user 使用 principal-scoped key）；
  - `set` 先校验 Topic 存在并拒绝隐藏占位 id；
  - `clear` 使用 `ensureUnfiledTopicId()`；
  - 写回 Route 时保留原 `workspaceId`、`activeAgentId`、`activeAgentSessionId`，仅替换 `topicId` 标签；
  - 若会话尚无入口 Agent，返回冲突提示，要求先发消息或 `/session new`；
  - 若 Route 尚无 Workspace，`ConversationRouteService` 继续按旧 Topic -> Workspace 派生规则补齐。
- `ConversationRouteService.remember()` 仍写 `conversation_route.changed` 审计事件，标签变化可追溯。

## 3. 兼容、回滚与边界

- 旧 `GET /v1/sessions?topicId=...`、CLI `--topic`、Chat legacy `#/chat/<topicId>` 全部保留；
- `topic_id NOT NULL`、隐藏 `topic-system-unfiled`、Topic 旧字段与 legacy TopicQueue 未改，留给 TP4.1；
- 首个空白 Gateway `/submit` 若既无 ConversationRoute.workspaceId 也无 `--workspace`，仍保留 legacy 自动建 Topic 行为；待主入口全面携带 Workspace 后在 TP4.1 关闭；
- `/tag` 只改软标签，任何权限/队列/文件可见性逻辑都不读取该标签作硬边界；
- 回滚本切片：恢复 ChatPage 的 Topic 导航或移除 `/tag` 命令即可，不涉及 schema 迁移。

## 4. 验证

新增/更新测试：

- `apps/pwa/tests/chat-scope.spec.ts`（新增）：
  - 显式 Workspace + 可选 Topic 标签；
  - 默认首个 active Workspace；
  - legacy `#/chat/<topicId>` 解析为标签而非 Workspace；
  - 提交 scope：workspace only / workspace + tag / legacy fallback；
- `apps/control-plane/tests/command-service.spec.ts`：
  - `/tag`、`/tag <id>`、`/tag clear`、`/tag list`、`/help tags`；
  - 标签命令不宣称执行/权限语义；
- PWA build 与全量测试通过。

## 5. 剩余事项

1. TP4.1：`topic_id` 改可空、清理 Topic 旧字段、移除 legacy TopicQueue 与 `topic-system-unfiled` 主流程依赖；
2. 首个空白 `/submit` 自动建 Topic 的关闭与升级/回滚演练；
3. Proposal 独立 PWA 列表页（非本切片范围）；
4. SharedFolder 线 `team_delegate_task` 的 `workspaceWriteIntent: 'personal-shared-folder'` 接线已由 SF 线在 SF1.9 完成并提交（见 `d5b5063` 后的 SF 提交与 `team-tool-service.spec.ts` 集成测试）。
