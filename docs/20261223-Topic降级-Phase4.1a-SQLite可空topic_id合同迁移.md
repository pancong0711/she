# Topic 降级 Phase 4.1a：SQLite 可空 `topic_id` 合同迁移

> 日期：2026-12-23
> 状态：Stage 1 完成；TP4.1 继续推进中
> 范围：SQLite schema v36；7 类核心表的 `topic_id` 可空重建、触发器条件校验、升级与回滚结构演练
> 关联：`docs/20261223-设计-共享目录与Topic降级协同迁移.md`、`docs/TASKS.md`（M12 TP4.1）

## 0. 结论先行

1. SQLite schema 升至 **v36**：`tasks`、`agent_sessions`、`schedules`、`task_proposals`、`work_tasks`、`task_execution_grants`、`conversation_routes` 的 `topic_id` 由 `NOT NULL` 改为可空。
2. 迁移采用**事务内动态表重建**：从 `sqlite_master` 读取实际建表/索引/触发器定义，保留全部现有列、索引、触发器与数据；不硬编码列集合，兼容历史版本碰撞库。
3. Topic 外键触发器改为条件校验：只有 `NEW.topic_id IS NOT NULL` 时才要求 Topic 存在；`NULL` 标签合法，悬空非空标签仍拒绝。
4. ConversationRoute 的 Session 触发器改为按硬范围校验 Agent + Workspace（双方已知时相等），不再把 Topic 标签作为 Session 绑定条件。
5. 回滚结构演练：v36 不删列、不改列名，只放宽 `topic_id` 可空约束；v35 数据与列集合 100% 保留，`VACUUM INTO` 备份可重开。

## 1. 迁移实现

位置：`packages/store-sqlite/src/schema.ts`，migration `version: 36`。

流程：

1. 捕获全部 trigger 的 DDL 并在重建期间临时删除，避免 SQLite 因被引用表暂时缺失而拒绝 schema 变更；
2. 对 7 张目标表逐一执行：
   - 读取实际 `CREATE TABLE` SQL 与索引 SQL；
   - 把 `topic_id TEXT NOT NULL` 放宽为 `topic_id TEXT`；
   - 建临时表、按实际列清单拷贝数据、删除旧表、重命名、重建索引；
3. 重新创建全部触发器：
   - `trg_*_topic_insert/update` 增加 `NEW.topic_id IS NOT NULL` 条件；
   - `trg_conversation_routes_session_insert/update` 校验 `agent_id` 一致，并在路由与 Session 都带 `workspace_id` 时要求一致；
4. 迁移整体运行在 `BEGIN IMMEDIATE` 事务中，失败自动回滚。

## 2. 兼容与边界

- **还没有改变运行时写入行为**：领域类型/API 仍使用旧字段形态，未归类任务继续写入隐藏 `topic-system-unfiled`；本阶段只解除数据库层 NOT NULL 限制。
- **旧数据可读**：v35 中带 Topic 的全部行在升级后通过现有 repository 可正常读取。
- **旧标签仍受保护**：非空但指向不存在 Topic 的写入仍会触发 `references missing topic`。
- **无 Topic 新行可写入**：直接 SQL 插入 `topic_id = NULL` 的 Task/Session/Route 已通过迁移测试；Route 指向无 Topic 的 Session 时只校验 Agent/Workspace 硬范围。
- **回滚兼容**：v36 不改变表列集合，v35 代码按原列读写仍兼容；后续真正删除旧列前仍需做 release 级升级/回滚演练。

## 3. 后续 TP4.1 工作

1. **Stage 2：领域/API 可空 `topicId`**：把 Task/Session/Schedule/Proposal/WorkTask/Grant/Route 的 `topicId` 改为真正可选，依赖 `workspaceId`/`sessionId`/`teamGroupId`；新写入不再自动使用 `topic-system-unfiled`。
2. **Stage 3：清理 Topic 旧字段**：`Topic.conversationKey/workspaceKey/activeTaskId/concurrencyPolicy/displayNo` 停止读写并迁移/删除。
3. **Stage 4：移除 legacy `TopicQueue` adapter** 与 `SHE_QUEUE_MODE=legacy`，关闭首个空白 `/submit` 自动建 Topic。
4. 完成真实升级/回滚演练与 release note。

## 4. 验证

- `pnpm --filter @she/store-sqlite build`
- `pnpm exec vitest run packages/store-sqlite/tests/sqlite-store.spec.ts`：36 tests 通过
  - 新增 v35 → v36 升级测试：7 表 `topic_id` 可空、列集合与触发器数量保持、7 类旧数据可读、NULL 行可插入、悬空非空 Topic 仍拒绝、无 Topic Route+Session 硬范围校验、重开库恢复
- schema version 断言统一更新为 36。
