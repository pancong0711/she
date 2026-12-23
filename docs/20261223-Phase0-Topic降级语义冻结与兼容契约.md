# Phase 0：Topic 降级语义冻结与兼容契约

> 日期：2026-12-23
> 状态：Phase 0 已完成；Phase 1 A2A/Team/审批去 Topic 化已同步落地
> 上游设计：`docs/20261223-设计-共享目录与Topic降级协同迁移.md`
> 代码盘点：`docs/20261223-设计输入-Topic作用盘点与降级方向.md`
> 目标：先冻结语义和兼容契约，解锁 SharedFolder/Team 协作线；存储层 `topic_id` 可空留到 Contract 阶段。

## 1. 冻结结论

### 1.1 命名与边界

- 领域类型统一使用 **`Workspace`**；产品文案可显示“项目/工作区”，但代码、API、存储不再新增 `Project` 实体。
- Topic 降级为**可选归类标签 / 逻辑分组**；不再承担执行、权限、队列、Team 协作或审批边界。
- 硬边界：
  - `Workspace`：项目范围、文件根、默认 Agent；
  - `AgentSession`：单 Agent 执行上下文与串行/并发边界；
  - `Task` / TaskTree：最小执行单元、A2A 父子/协调关系；
  - `TeamGroup`：成员、Coordinator、Team 工具与协作边界；
  - `Approval / Grant`：按 TeamGroup + TaskTree + Workspace 授权。
- 软标签：
  - `Topic`：公开给用户/Agent 的归类、检索、聚合视图。

### 1.2 Workspace 最小字段（冻结）

```ts
interface Workspace {
  id: string
  name: string
  ownerPrincipalId: string
  /** 缺省表示 virtual：项目根不落宿主目录，文件只进 per-agent shared folder。 */
  root?:
    | { kind: 'host-workspace'; grantId: string }
    | { kind: 'shared-folder'; resourceId: string }
  defaultAgentId?: string
  status: 'active' | 'archived'
  createdAt: number
  updatedAt: number
}
```

明确不放入 Workspace：

- Team 成员/Coordinator（TeamGroup 负责）；
- 审批范围（TeamGroup + TaskTree + Grant 负责）；
- Topic 标签关系（Topic 标签表/字段负责）；
- 队列 lane 的全部调度语义（Scheduler 负责）。

### 1.3 Topic 标签语义

- **第一阶段只做单可选主标签**：`topicId?: string`；不引入多标签关系表。
- 后续确有跨项目多标签需求时，再增加 `entity_tags` 关联表，不在本次迁移中提前复杂化。
- `AgentSession.topicId`、`Task.topicId`、`Schedule.topicId` 等逐步改为可空；最终 Contract 阶段执行 DDL。
- Task 在创建时保存 Topic 快照用于溯源；Topic 整理/移动不静默改写历史 Task（除非显式执行历史迁移操作）。
- 迁移期间保留现有 Topic 字段与自动建 Topic 行为，旧 UI 不中断。

### 1.4 旧输入兼容契约

以下旧输入必须继续成功：

| 输入 | 兼容行为 |
|---|---|
| 只给 `topicId` | 继续按 Topic 查找/创建 Session 与 Task；迁移期自动派生默认 Workspace，Topic 作为标签 |
| 只给 `conversationKey` | 继续按 active ConversationBinding 查找 Topic；无 Topic 时保留现有自动建 Topic 行为；后续 Phase 2 改为默认 Workspace + 可选标签 |
| 同时给 `topicId` + `conversationKey` | 保持现有优先级：显式 `topicId` 决定目标，`conversationKey` 仅作来源/兼容上下文 |
| Gateway `/submit`、PWA Chat、CLI task submit | 旧命令与 `--topic` 参数继续工作 |

回归测试：

- `apps/control-plane/tests/task-submission-service.spec.ts` 新增 Phase 0 合同测试，覆盖 `conversationKey`-only 与 `topicId`-only；
- 既有 `/session`、`/submit`、CLI 参数测试保持通过。

### 1.5 未归类方案

- 在 `topic_id NOT NULL` 尚未解除的阶段，使用**保留系统 Topic**：
  - `id = topic-system-unfiled`
  - `conversationKey = __unfiled__`
  - `title = 未归类`
  - `workspaceKey = default`
  - `status = active`
- 该 Topic 不计入用户 Topic 标签；dry-run 报告标记 `system: true`。
- 最终 Phase 4 将主存储改为 `topic_id` 可空，系统占位 Topic 退出主流程，仅作为旧数据迁移来源保留兼容读取。

### 1.6 迁移 dry-run 与诊断计数

新增只读接口：

```http
GET /v1/admin/topic-migration-dry-run
```

客户端/CLI：

```ts
client.topicMigrationDryRun()
```

```bash
she store topic-migration-dry-run
```

报告内容：

- 每个 Topic 将派生的 `derivedWorkspaceId` / 名称 / root 类型；
- 每个 Topic 关联的 bindings、routes、sessions、tasks、schedules、proposals、workTasks、executionGrants、teamGroups 数量；
- 汇总：用户可见 Topic、系统未归类 Topic、派生 Workspace 数、需要回填 `workspaceId` 的记录数等；
- 诊断指标：
  - `legacy_topic_reads`：进程内 legacy Topic 入口读取计数（TopicQuery/TaskSubmission/`/session`）；
  - `missing_workspace_id`：仍需回填 workspaceId 的 Session/Task/Schedule/Proposal/WorkTask/Grant 总数；
  - `legacy_queue_claims`：进程内经 TopicQueue claim 的任务数；
  - `legacy_topic_references`：仍携带 Topic 引用的存量记录数；
  - `team_groups_without_topic`：未关联 Topic 的 TeamGroup 数。

说明：`legacy_topic_reads` / `legacy_queue_claims` 是当前 control-plane 进程内的内存计数，重启归零，仅用于迁移期诊断；`missing_workspace_id` 与存量引用数为静态扫描值。

## 2. Phase 1 已落地的去 Topic 化

本次同步完成 A2A / Team Session / 审批链路去 Topic 化（不改 SQLite schema）：

1. `team_delegate_task`：
   - 不再要求 `TeamGroup.topicId`；
   - 不再要求 `parentTask.topicId === group.topicId`；
   - 子任务优先继承 parentTask 的 Topic 标签；无父任务且 Team 无 Topic 标签时使用 `topic-system-unfiled`。
2. Team MCP：
   - `membership()` 不再比较 `actor.topicId` 与 `group.topicId`；
   - `team_list_members` 提供 `hasTeamSession`，并按 `metadata.teamGroupId` 或 legacy Team Topic 判定；保留 `hasTeamTopicSession` 兼容别名。
3. Team Session 映射：
   - Team 任务创建的新 Session 写入 `metadata.teamGroupId`；
   - Coordinator 发起委派时给其 Session 补写 `teamGroupId` 与 Coordinator epoch；
   - Coordination、成员状态、Coordinator 切换 stale 处理、活跃工作检查均优先使用该 metadata，legacy `TeamGroup.topicId` 仅作 fallback。
4. 审批唤醒：
   - 优先 `task.createdByAgentSessionId`；
   - fallback 使用 TeamGroup 的 Team Session 解析器或 `metadata.teamGroupId`；
   - 禁止再按 `sessions.listByTopic(task.topicId)` 查找 Coordinator Session。
5. Federation：
   - 支持 TeamGroup 无 Topic 时通过 Team Session resolver 投递；
   - 保留旧 Topic 匹配时的兼容校验。

## 3. 迁移期状态与后续

Phase 0/1 未变更数据库约束，`topic_id` 仍为 NOT NULL；因此本阶段不会破坏旧数据。后续：

- Phase 2：新增 Workspace 存储/API、`workspaceId` additive 字段、双写与回填；
- Phase 3：切换队列、Schedule、Proposal/WorkTask/Grant、事件/Transcript 权限与 UI/CLI；
- Phase 4：重建表使 `topic_id` 可空、清理旧字段、移除 legacy TopicQueue adapter。

## 4. 验证

本次验证命令：

```sh
pnpm typecheck
pnpm test
```

本次结果：`pnpm typecheck` 通过；`pnpm test` 223 files / 1251 tests 通过。定向覆盖：team-tool-service、approval-routing-notifier、coordination-service、federation-service、task-submission-service、topic-migration-dry-run-service、server。
