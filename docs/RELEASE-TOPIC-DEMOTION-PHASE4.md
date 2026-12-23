# Release Note：Topic 降级为可选标签（TP4.1 Contract）

> 日期：2026-12-23
> 影响范围：Core / Protocol / Control / SQLite / Control-Plane / PWA / CLI
> 迁移文档：`docs/20261223-Topic降级-Phase4.1d-Stage4-Contract收口与代码审核.md`

## 主要变化

1. **Topic 只作可选标签**：不再承担执行、队列、权限、Team 协作、审批或文件可见性。
2. **删除 `Topic.conversationKey`**：SQLite schema 升至 v39，移除 `topics.conversation_key` 与 `idx_topics_conversation`。
3. **关闭自动建 Topic**：`conversationKey`-only 任务提交不再查找或创建 Topic，也不再把首个空白 Gateway `/submit` 落到 Topic；提交必须携带 `workspaceId`、`topicId`、`teamGroupId` 或 `parentTaskId`。
4. **移除 legacy TopicQueue**：删除 `TopicQueue`、`TaskRunner` legacy 分支、`TaskWorker` per-Topic claim loop 与 `SHE_QUEUE_MODE=legacy`；仅保留全局 scope-based `TaskQueue`。
5. **Topic 管理 API 收窄**：`POST /v1/topics` 不再接受/使用 `conversationKey` 自动创建 binding；外部会话映射请显式调用 `/v1/topics/:id/bindings`。
6. **硬范围审核修复**：
   - deferred 消息按 Task Workspace/Team 与 Session metadata 硬范围绑定；
   - Team-only 任务复用 Session 只匹配同 Team；
   - 复用旧 Session 时回填 Workspace；
   - `/list`、`/status`、`/stop`、用户任务授权不再使用 Topic conversationKey 兜底；
   - HTTP 请求校验补齐 `workspaceId`。

## 升级影响

- 旧客户端若只发送 `conversationKey` 提交任务，将收到 `invalid_request`；请改传 `workspaceId`（推荐）或显式 `topicId` 标签。
- 旧脚本如依赖 `topic create --conversation` 自动绑定，请改用 `topic bind`。
- `SHE_QUEUE_MODE` 环境变量已无效并被忽略；部署脚本可删除。
- 旧 `topic-system-unfiled` 数据仍可读但继续从用户列表隐藏；新写入一律使用 `NULL`。
- 旧 `TopicQueue` 遗留租约/状态无需迁移；TaskQueue 在 v37+ 支持可空 `leases.topic_id`。

## 回滚

- v39 为 DDL Contract 删列，旧二进制不能直接运行在已升级库上。
- 回滚请先停止 control-plane，再恢复升级前通过 `POST /v1/admin/store-backup` 生成的数据库备份。
- 原地反向补列（仅应急）：
  ```sql
  ALTER TABLE topics ADD COLUMN conversation_key TEXT;
  ```
  注意新写入数据没有旧 conversationKey 值；不建议作为常规回滚路径。

## 验证

- `pnpm typecheck`
- `pnpm test`（233 files / 1342 tests）
- `pnpm pwa:build`
