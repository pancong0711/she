# SHE 架构与模块边界

> 日期：2026-12-02
> 状态：全局审核后基线
> 关联：
> - `docs/20261130-全局优化升级计划.md`
> - `docs/CONTROL-PLANE-SERVER.md`
> - `docs/STORE-SQLITE.md`
- `docs/CODE-AUDIT-2026-12-02.md`

## 1. 宏观分层

```text
apps/pwa
  pages / components / api / route / format
        │ HTTP + NDJSON
        ▼
apps/companion
  PWA host / local control / proxy / installer
        │ Unix socket
        ▼
apps/control-plane
  HTTP routes / application services / worker / scheduler
        │ repository ports + event store
        ▼
packages/control        packages/store-sqlite
  domain services          SQLite implementations
        │
        ▼
packages/core           packages/protocol
  domain + ports          transport contracts
```

## 2. 依赖规则

由 `apps/pwa/tests/architecture.spec.ts` 自动检查：

| 模块 | 允许依赖 |
|---|---|
| `packages/protocol` | 不依赖其他 `@she/*` |
| `packages/core` | `@she/protocol` |
| `packages/control` | `@she/protocol`, `@she/core`, `@she/agent-sdk` |
| `packages/store-sqlite` | `@she/protocol`, `@she/core` |
| `packages/client` | `@she/protocol` |
| `packages/cli` | `@she/protocol`, `@she/client` |
| `apps/companion` | 不直接依赖 workspace control/core 实现 |
| `apps/pwa/src/pages` | 不引用 `App.vue` 应用壳 |

约束目标：

- `protocol` 只描述契约；
- `core` 保持平台和存储无关；
- `control` 承载业务状态机与用例；
- `store-sqlite` 只负责持久化实现；
- PWA page 不反向依赖 App shell；
- companion 不把 core 实现耦合进稳定的本地宿主层。

## 3. PWA 模块

当前结构：

```text
apps/pwa/src/
  App.vue                应用壳、导航、路由、跨页面连接状态、尚未拆出的复杂页面
  route.ts               纯函数 hash 路由
  format.ts              relativeTime / formatBytes / jsonPreview
  api.ts                 API facade / 兼容导出
  api/http.ts            共享浏览器 HTTP transport / companion base URL
  api/core.ts            gateway.v1 core API：Topic/Task/Session/Agent/Schedule/Artifact
  pages/
    DashboardPage.vue    只读总览
    TopicsPage.vue       Topic / Binding / Session / Topic tasks
    TasksPage.vue        Task 列表、详情、cancel/retry/artifact/timeline
    AgentsPage.vue       Agent registry、health、diagnostics、workspace
    PackagesPage.vue     Packages / platform / sandbox preference
    EventsPage.vue       Raw persisted event inspector
  components/
    SchedulePanel.vue
    GatewayPanel.vue
    AgentMigrationPanel.vue
    WorkspaceAuthorizationPanel.vue
    SandboxToolsPanel.vue
    HelpPanel.vue
```

页面边界：

- Page 自己加载自己需要的数据；
- Page 不直接读取其他 Page 的本地状态；
- 跨 Page 跳转只通过路由和 URL；
- 共享的纯格式化/纯路由逻辑放 `format.ts` / `route.ts`；
- 共享协议类型来自 `@she/protocol` 或 `api.ts` 的显式 export。

已开始的 API 分域：

- `api/http.ts` 承载 base URL、companion connection 和 JSON request primitives；
- `api/core.ts` 承载 gateway.v1 core 读写 API；
- `api.ts` 保留为兼容 facade。

仍待拆分：

- `SettingsPage.vue`；
- `SandboxesPage.vue`；
- `ChatPage.vue`；
- `SetupPage.vue`；
- `api/companion.ts`（facade 仍包含 companion/admin contracts）；
- `App.vue` 最终只保留 shell + navigation + connectivity。

## 4. Control-plane HTTP 模块

已拆分：

```text
apps/control-plane/src/http/
  errors.ts       ControlPlaneHttpError / asSheError / domainErrorToHttp
  respond.ts      JSON envelope / response helpers
  validation.ts   request body type guards / bounded query parsing
```

已拆分：

```text
apps/control-plane/src/routes/
  types.ts
  topics.ts
  tasks.ts
  agents.ts
  schedules.ts
  artifacts.ts
  admin.ts
  events.ts
  gateway.ts
```

`server.ts` 不再以易失真的精确行数作为契约，只承担：

- lifecycle / auth / health；
- 有界事件流与投递背压；
- admin/route wiring；
- 少量 session/list 兼容接口。

路由模块拆分以职责和架构边界测试为准；事件流资源上限、附件生命周期与安全加固见
`docs/CODE-AUDIT-2026-12-25.md` 与 `SECURITY.md`。

Gateway command/message/interaction/hello/snapshot、artifact、admin 和 schedule/task/topic/
agent 管理路由均已模块化。

原则：

- route 只做 HTTP 解码、鉴权结果、响应编码；
- application service 负责业务状态；
- 所有 route 的 domain error 统一走 `domainErrorToHttp()`；
- 新 validators 必须放 `http/validation.ts`，不再回写进 `server.ts`。

## 5. 领域模块

```text
Topic
ConversationBinding
AgentSession
AgentRegistration
Task
Artifact
Schedule
ScheduleRun
SchedulerLease
```

主要服务：

```text
TaskService
TaskSubmissionService
TaskLifecycleService
TopicManagementService
TopicQueryService
ScheduleService
SchedulerLoop
TaskWorker
AgentRuntimeManager
```

当前 `ScheduleService` 仍包含 command/query/runner/view mapping；后续拆为：

```text
ScheduleService
ScheduleRunner
ScheduleViewMapper
SchedulerLoop
```

## 6. 存储模块

已拆分：

```text
packages/store-sqlite/src/repositories/
  agent-registration-repository.ts
  agent-session-repository.ts
  artifact-repository.ts
  conversation-binding-repository.ts
  event-store.ts
  lease-repository.ts
  schedule-repository.ts
  task-repository.ts
  task-request-store.ts
  topic-repository.ts
  support.ts
  index.ts
```

`sqlite-store.ts` 现在只做 composition root 和 migration/open/close，
从约 1274 行降至约 144 行。

已实现：

- Task/Schedule SQL `LIMIT/OFFSET` 分页；
- Session/Task 的 `summarizeByTopic()` 聚合，Topic 列表不再加载全部历史行。

已实现：

- `SqliteDatabaseExecutor`：async mutex + AsyncLocalStorage context；
- `SqliteStore` 实现 `UnitOfWork`；
- 全部 repository 使用 executor；
- TaskService / TopicManagementService / TaskSubmissionService / ScheduleService 接入 UnitOfWork；
- transaction 内 EventStore.append 不重复 BEGIN；
- commit/rollback、并发串行化、nested transaction 测试；
- `SqliteStore.integrityReport()`；
- `GET /v1/admin/store-integrity`；
- CLI `she store integrity`。

已完成：

- worker/TaskQueue/TaskLifecycle UnitOfWork 接入；
- trigger-based aggregate relationship invariants；
- v5→v6 populated migration test；
- backup/export；
- slow transaction stats 与回调。

下一阶段：

- savepoint 已完成首版；
- schema migration 目录化；
- backup retention/restore workflow；
- 更多慢事务指标导出。

事务设计见 `docs/ADR-0003-sqlite-unit-of-work.md`。

## 7. 页面信息架构

一级导航：

```text
工作台：Dashboard / Chat / Topics / Tasks / Schedules
运行面：Agents / Sandboxes / Workspaces
接入：Gateway
运维：Install & Doctor / Packages / Agent Migration / Settings / Help
```

路由：

```text
#/dashboard
#/chat
#/topics/:topicId?
#/tasks/:taskId?
#/schedules/:scheduleId?
#/agents
#/sandboxes
...
```

后续压力：

- Topic 详情应增加 Overview / Sessions / Tasks / Schedules / Bindings / Artifacts 二级 Tab；
- Agent → Session/Task；
- Sandbox → AgentRuntime/Chat；
- Event Inspector；
- settings 需要二级锚点/子路由。

## 8. 凭据操作安全

任何 GitHub SSH key / deploy key / OAuth scope / secret / webhook / access-control 操作必须
先取得仓库所有者明确授权。事件记录与规则见：

- `docs/CREDENTIAL-OPERATIONS-LOG.md`
- `SECURITY.md`

## 9. 架构验收

必须持续通过：

```text
tsc -b
vue-tsc --noEmit
vitest run
pnpm pwa:build
pnpm build:core
pnpm build:companion
```

新增约束：

- 架构 import 边界测试；
- PWA page 不得引用 App.vue；
- PWA API domain 不得引用 API facade；
- SQLite repository 不得引用 composition root；
- HTTP route 模块不得引用 server composition root；
- 新增 HTTP validator 必须位于 `http/validation.ts`；
- 新 PWA 页面放在 `src/pages/`；
- 页面跨跳转使用 URL，不使用共享可变状态。


## Unix socket paths

SHE runs control-plane, broker, model-proxy and Agent HTTP tunnel over private Unix
sockets. All socket consumers use a 100-byte safety budget. When a long `SHE_HOME` or
sandbox dataRoot exceeds it:

- runtime directories fall back to `XDG_RUNTIME_DIR`, `/run/user/<uid>/she` or a
  short user runtime directory;
- Agent tunnel sockets use
  `<agentSocketRoot>/<sha256(sandboxRoot)[:20]>/agent.sock`;
- `SHE_AGENT_SOCKET_DIR` can pin the Agent fallback directory;
- paths that still cannot fit fail before container creation.

See `docs/AGENT-HTTP-TUNNEL.md` and `docs/CODE-AUDIT-2026-12-02.md`.

## Model credentials

Long-lived model provider credentials remain on the host side. The control-plane starts `HostModelProxy` on a private 0600 Unix socket, persists capability metadata/token hashes, enforces path/model/request limits, and writes metadata-only audit records. Sandboxes receive only an opaque per-sandbox capability token.

For `networkMode: 'model-proxy'`, the broker creates a per-sandbox `--internal` Docker network and a locked-down `she-<name>-model-proxy` sidecar. The sidecar mounts only the host proxy Unix socket and forwards HTTP; the sandbox has no other egress. This keeps provider keys out of the sandbox while preserving a fail-closed path to model APIs.

When `SandboxSpec.modelProxy` is present, the broker calls the control-plane admin API through the private control socket to issue a capability. It persists only the capability id, writes the opaque token to a 0600 sidecar-only file, and revokes the capability on sandbox destroy. The sandbox never receives the token or the provider key.

See `docs/ADR-0006-model-credential-boundary.md`, `docs/ADR-0008-model-proxy-sidecar-network.md`, `docs/MODEL-CREDENTIAL-PROXY.md`, and the 2026-12-01 structure/security audit in `docs/CODE-AUDIT-2026-12-01.md`.


## Agent runtime drivers

Recipe installation and Chat/Task routing are separate capabilities. Only agents with an AgentRuntimeDriver enter the Agent Registry. See `docs/ADR-0007-agent-runtime-driver.md`.


## Sandbox agent runtime drivers

Sandbox runtime protocols are isolated from registry composition:

```text
apps/control-plane/src/agent-runtime-manager.ts   # registry, persistence, host runtime, routing
apps/control-plane/src/agent-runtime/driver.ts    # internal driver contract
apps/control-plane/src/agent-runtime/opencode-driver.ts
apps/control-plane/src/agent-runtime/qwen-code-driver.ts
apps/control-plane/src/agent-runtime/dsh-driver.ts
```

Drivers own agent-specific health, adapter construction and diagnostics. The manager owns user overrides,
AgentRegistration persistence, Topic/Task routing and common configured-model checks.
