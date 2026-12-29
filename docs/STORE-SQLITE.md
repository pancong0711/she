# SQLite 持久化存储

> 日期：2026-11-25
> 状态：T1.5 已实现
> 代码：
> - `packages/store-sqlite/src/schema.ts`
> - `packages/store-sqlite/src/sqlite-store.ts`
> - `packages/store-sqlite/tests/sqlite-store.spec.ts`

## 1. 定位

`@she/store-sqlite` 是 SHE core repository/event-store 端口的首个持久化实现，默认使用 Node 内置 `node:sqlite`，不引入第三方 ORM。

```text
control/core
   │ ports
   ▼
@she/store-sqlite
   ├─ TopicRepository
   ├─ TaskRepository
   ├─ ArtifactRepository
   ├─ LeaseRepository
   └─ EventStore
```

control/core 不 import SQLite driver；组合根（未来 `she-control-plane` app）负责打开 store 并注入。

## 2. 打开与迁移

```ts
import { SqliteStore } from '@she/store-sqlite'

const store = SqliteStore.open('/path/to/she.db')
const service = new TaskService({
  clock,
  ids,
  topics: store.topics,
  tasks: store.tasks,
  artifacts: store.artifacts,
  events: store.events,
})
const queue = new TaskQueue({
  clock,
  ids,
  topics: store.topics,
  tasks: store.tasks,
  artifacts: store.artifacts,
  events: store.events,
  leases: store.leases,
})

// 关闭前等待当前任务/控制面停止
store.close()
```

迁移行为：

- 打开时自动执行 `schema_migrations`；
- 迁移幂等；
- 每个迁移在 `BEGIN IMMEDIATE` 事务中执行；
- 失败 rollback 并抛错；
- `schemaVersion()` 可用于 `she doctor` / 健康检查输出。

当前 schema version：`42`。

v2 新增 `task_requests`，作为短生命周期原文 spool；任务 terminal 后由 `TaskRunner` 删除。
v7 新增 `topic_agent_session_preferences`，为 Topic + Agent 持久化默认继续的 AgentSession。
v36 将 Task/Session/Schedule/Proposal/WorkTask/Grant/Route 的 `topic_id` 放宽为可空，并保留 v35 全部列与数据（Topic 降级 Phase 4.1a）。
v37 将 `leases.topic_id` 放宽为可空，支持 Workspace/Team 硬范围 TaskQueue v2 的无标签租赁（Topic 降级 Phase 4.1b）。
v38 删除 `topics` 表的 `display_no`、`workspace_key`、`active_task_id`、`concurrency_policy` 旧执行/队列字段（Topic 降级 Phase 4.1c）。
v39 删除 `topics.conversation_key` 及 `idx_topics_conversation`；Topic 只保留标签元数据，ConversationRoute/ConversationBinding 独占 conversationKey 语义（Topic 降级 Phase 4.1d）。
v40 为 Task 增加 `title` / `result_path`；v41 为 Task 增加不可变 `origin_*` 列。
v42 修正 `trg_conversation_routes_session_insert/update`：只校验 Agent 与（双方已知时的）Workspace 硬范围，不再要求 Session 与 Route 的软标签 `topic_id` 相等，保证 `/tag` 改标签时可保留已有 AgentSession。

## 3. 表结构

| 表 | 用途 |
|---|---|
| `topics` | Topic 标签元数据与状态（旧执行字段在 v38 删除，`conversation_key` 在 v39 删除） |
| `tasks` | task 状态、请求 hash/摘要、附件、agent session、错误 |
| `artifacts` | report/output/diff 等产物引用 |
| `leases` | 每 task 唯一租约、owner、expiry |
| `events` | 持久化事件、全局 sequence、cursor、幂等 event_id |
| `task_requests` | 任务原文短生命周期 spool（不进入 Task 表） |
| `topic_agent_session_preferences` | Topic + Agent 的 preferred AgentSession 路由元数据 |
| `schema_migrations` | 迁移版本 |

重要约束：

- `tasks(topic_id, seq)` 唯一；
- `tasks(idempotency_key)` 部分唯一索引；
- `leases(task_id)` 唯一，确保一个任务最多一个 lease；
- `events(event_id)` 唯一，重复 append 不重复落库；
- `events(sequence)` 单调递增，cursor 为 `evt:<sequence>`；
- `task_requests(task_id)` 主键唯一。

## 4. 请求原文与隐私

Task 表不保存用户请求全文，只保存：

- `request_hash`：原文 SHA-256；
- `request_excerpt`：最多 20 个码点；
- attachments 元数据 JSON。

原始任务文本应进入受控 spool/artifact，执行完成后按策略清理，不能默认落在 SQLite 明文里。

## 5. 重启恢复测试覆盖

当前测试验证：

- 首次打开自动迁移；
- 重复打开迁移幂等；
- topic/task/idempotencyKey 跨进程重启可见；
- events 顺序和 cursor 跨重启一致；
- lease 跨重启持久化；
- 重启后过期 lease 可恢复为 `needs_attention`；
- artifact 引用可持久化。

## 6. 备份、WAL 与运维

打开文件数据库时启用：

```text
PRAGMA foreign_keys = ON
PRAGMA busy_timeout = 5000
PRAGMA journal_mode = WAL
```

建议：

- 备份 SQLite 主库时使用官方 backup API 或 `VACUUM INTO`，不要直接 copy 正在写入的 WAL 数据库；
- 升级前先备份 `she.db`、`she.db-wal`、`she.db-shm` 或使用备份 API 生成单文件；
- 不把数据库放在网络文件系统上作为默认方案；
- 日志/审计与主库分开目录；
- 迁移失败必须 fail-closed，不自动重建空库。

未来 CLI 帮助草案：

```text
she store info          # 路径、schema version、journal mode、WAL 状态
she store check         # integrity_check + foreign_key_check
she store backup <out>  # 使用 SQLite backup/VACUUM INTO，生成一致性备份
she store migrate       # 显式迁移；默认启动时自动执行
```

## 7. 多进程与并发边界

当前 `SqliteStore` 使用 Node `DatabaseSync` 单连接，适合：

- 单 control-plane daemon；
- 单进程中的 worker/queue；
- 测试与本地桌面模式。

多进程写同一数据库需要后续专项设计：

- 每进程独立连接与 busy/retry；
- claim 需在 `BEGIN IMMEDIATE` 中完成 topic active 检查 + task 更新 + lease 插入；
- 跨进程崩溃恢复；
- WAL checkpoint、备份与锁超时；
- 多 control-plane 实例的心跳与 leader election。

在这些完成前，不应把同一 DB 挂给多个 control-plane 实例写。

## 8. 后续任务

- T1.6：fake agent adapter 端到端任务闭环；
- T2.x：OpenCode adapter；
- 将 SQLite store 注入 control-plane app 与 PWA API；
- 增加 `she store info/check/backup` CLI 与 doctor 输出。


## Integrity diagnostics and unit-of-work

The SQLite store now exposes a read-only orphan report through:

```text
GET /v1/admin/store-integrity
she store integrity
```

It checks:

- tasks → topics;
- agent_sessions → topics;
- conversation_bindings → topics;
- schedules → topics;
- schedule_runs → schedules;
- artifacts → tasks;
- leases → tasks.

This is a diagnostic, not a foreign-key constraint.

`packages/store-sqlite/src/executor.ts` now provides serialized SQLite execution and
async-local transaction context. `SqliteStore` implements `UnitOfWork`:

```ts
await store.run(async () => {
  await store.topics.save(topic)
  await store.tasks.save(task)
  await store.events.append(events)
})
```

All repositories use the same executor. Nested repository calls inside a transaction reuse the
same transaction. See `docs/ADR-0003-sqlite-unit-of-work.md`.


## Relationship invariants

Schema v7 adds `topic_agent_session_preferences` with triggers requiring the referenced session to belong to the same Topic and Agent. Schema v6 adds trigger-based aggregate relationship checks for:

- tasks.topic_id；
- agent_sessions.topic_id；
- conversation_bindings.topic_id；
- schedules.topic_id；
- schedule_runs.schedule_id；
- artifacts.task_id；
- leases.task_id。

Existing legacy orphan rows are not deleted by migration; `integrityReport()` detects them.
New writes that violate a relationship are rejected by SQLite.

## Transaction observability and backup

- `SHE_SLOW_TRANSACTION_MS` controls the slow transaction threshold.
- `GET /v1/admin/store-stats` returns transaction counts and slow stats.
- `she store stats` prints the same report.
- `POST /v1/admin/store-backup` creates a consistent `VACUUM INTO` backup under the state backup directory.
- `she store backup` triggers the backup through the control-plane.
- `SHE_BACKUP_RETENTION` keeps only the newest N backups.
- `scripts/restore-store.mjs` provides offline integrity-checked restore with a safety copy.
- v5 → v6 populated migration is covered by tests.
- nested transactions use SQLite savepoints; rollback of an inner transaction does not abort the outer one.

See `docs/BACKUP-RESTORE.md`.
