# Topic 中心的可视化管理与执行模型

> ⚠️ 历史设计文档（2026-11-27）。2026-12-23 Phase 4.1d 后，Topic 已降级为可选归类标签，不再承担执行、队列、权限、Team 或文件边界。当前口径见 `docs/TOPIC-SESSION-RELATION.md`、`docs/STORE-SQLITE.md` 与 `docs/20261223-Topic降级-Phase4.1d-Stage4-Contract收口与代码审核.md`。

> 日期：2026-11-27
> 状态：总体规划，先于实现
> 目标读者：SHE 维护者、PWA/CLI/协议开发者
> 整合文档：
> - `docs/MULTI-AGENT-ROUTING.md`
> - `docs/AGENT-WORKER.md`
> - `docs/CONTROL-SURFACE-AND-CLI-ROADMAP.md`
> - `docs/TASK-RUNNER.md`
> - `docs/SANDBOX-BROKER.md`
> - `docs/COMPANION-CORE-CONTRACT.md`

## 1. 核心产品判断

SHE 的核心不是“一个 chat 页面”，而是一个本地 agent 控制面。

最重要的管理对象不是单条 task，而是：

```text
Topic（项目/工作容器）
  ├─ Conversation bindings（飞书、PWA、CLI 等外部会话）
  ├─ Agents（参与的 agent）
  ├─ Agent sessions（某个 agent 在一个 topic 下的持久会话）
  ├─ Sandboxes（执行环境）
  ├─ Tasks（可并发的任务/运行记录）
  ├─ Schedules（定时注入 prompt）
  ├─ Artifacts（任务产物）
  └─ Events / Audit
```

用户希望通过 Topic 管理项目，而不是通过单次聊天窗口管理项目。

因此：

> **Topic 是项目和协作的主聚合；Task 是可执行单元；AgentSession 是 agent 在
> Topic 内的可恢复会话；Sandbox 是执行环境；Conversation 是外部入口映射。**

## 2. 当前实现与目标模型的差距

### 2.1 当前 Topic 模型

```ts
interface Topic {
  id: string
  conversationKey: string       // 一个 topic 绑一个 conversation
  displayNo: string | null
  title: string
  workspaceKey: string
  status: 'active' | 'paused' | 'archived'
  activeTaskId: string | null   // 单活任务
  ...
}
```

当前行为：

- `findActiveByConversation(conversationKey)` 找到一个 active topic；
- Task 属于 Topic；
- TaskRunner 用 `topic.id` 作为 agent session key；
- 每次 task 执行时创建一个 agent session，并只把 `agentSessionId` 写回 task；
- 没有独立的 AgentSession 实体；
- 单 worker、单 OpenCode adapter；
- Topic 内所有任务串行；
- 无法表达“同一个 topic 下多个 agent、多个 session、多个并发 task”。

### 2.2 与目标的关键冲突

| 当前 | 目标 |
|---|---|
| Topic 绑定唯一 conversationKey | Topic 可绑定多个外部 conversation |
| 无 AgentSession 实体 | Topic 下多个显式 AgentSession |
| agent session = topic.id | session 有独立 id、agent、sandbox、状态 |
| 单 worker | Agent registry + 多 worker/多 target |
| Topic 单活任务 | Topic 下可按 lane/session 并发 |
| Task 不记录 target agent | Task 明确 agent/session/sandbox/schedule 来源 |
| 无 schedule | Schedule → Task |
| Agents 页面只读 | Agent 注册、健康、启停、会话管理 |
| CLI 为空 | 人机共用 Topic/Task/Agent/Sandbox CLI |

## 3. 目标领域模型

### 3.1 Topic（项目）

Topic 作为项目/工作容器，可独立创建，也可以由外部 conversation 首次消息创建。

```ts
interface Topic {
  id: string
  title: string
  description?: string
  status: 'active' | 'paused' | 'archived'
  workspaceKey: string
  defaultAgentId?: string
  concurrencyPolicy: 'serial' | 'per-agent' | 'per-session' | 'parallel'
  tags?: readonly string[]
  createdAt: number
  updatedAt: number
  lastActiveAt: number
}
```

说明：

- `workspaceKey` 是项目默认 workspace 授权；
- `defaultAgentId` 是 topic 内未显式指定 agent 时的默认值；
- `concurrencyPolicy` 默认 `serial`，保证最初兼容；
- 推荐逐步使用 `per-session`：同一 session 串行，不同 agent/session 可并行；
- `parallel` 只适用于用户明确知道并发写入风险的场景。

### 3.2 ConversationBinding（外部入口）

Conversation 是飞书/PWA/CLI 等外部会话，不是 Topic 本身。

```ts
interface ConversationBinding {
  id: string
  topicId: string
  conversationKey: string
  channel: 'feishu' | 'pwa' | 'cli' | 'api' | string
  externalChatId?: string
  externalThreadId?: string
  displayName?: string
  active: boolean
  createdAt: number
  lastSeenAt: number
}
```

规则：

- 一个 active `conversationKey` 只映射到一个 Topic；
- 一个 Topic 可以有多个 conversation bindings；
- 飞书群话题、私聊、PWA 会话、CLI 项目都可以绑定到同一个 Topic；
- 入站消息按 binding 找到 Topic，再创建 Task。

迁移策略：

- 旧 `Topic.conversationKey` 保留兼容字段一段时间；
- 启动迁移时自动生成对应 ConversationBinding；
- 新代码写 binding，旧字段只读。

### 3.3 AgentRegistration

```ts
interface AgentRegistration {
  id: string
  displayName: string
  kind: 'opencode' | 'dsh' | 'hermes' | 'pi' | 'custom'
  adapterId: string
  endpoint?: string
  credentialRef?: string           // only path/reference, never value
  capabilities: readonly string[]
  health: 'unknown' | 'healthy' | 'degraded' | 'unhealthy'
  version?: string
  lastCheckedAt?: number
  enabled: boolean
  metadata?: Record<string, string>
}
```

Agent 可以运行在：

```text
host process       → endpoint/credential + adapter
sandbox container  → sandboxName + in-container agent command/adapter
external service   → endpoint + adapter
```

Agent 本身不拥有 Topic；Agent 通过 AgentSession 参与 Topic。

### 3.4 AgentSession

这是当前缺失的关键实体。

```ts
interface AgentSession {
  id: string                    // SHE stable session id
  topicId: string
  agentId: string
  adapterId: string
  sandboxName?: string
  workspaceKey: string
  /** Adapter-specific session id, e.g. OpenCode session id. */
  externalSessionId?: string
  state: 'starting' | 'ready' | 'busy' | 'idle' | 'failed' | 'closed'
  lastTaskId?: string
  lastActivityAt?: number
  createdAt: number
  updatedAt: number
  metadata?: Record<string, string>
}
```

规则：

- 一个 Topic 可以有多个 AgentSession；
- 同一个 agent 在同一个 topic 下可以有一个或多个 session；
- session 是 `resume` 的对象；
- Task 指定 `agentSessionId`；
- sandbox session 和非 sandbox session 都统一为 AgentSession；
- 关闭/重建 session 不影响 topic 或历史 task。

### 3.5 Task（执行单元）

```ts
interface Task {
  id: string
  topicId: string
  seq: number
  status: TaskStatus
  agentId: string
  agentSessionId: string
  sandboxName?: string
  scheduleId?: string
  parentTaskId?: string
  laneKey: string
  sessionMode: 'new' | 'reuse' | 'resume'
  promptTitle?: string
  priority: TaskPriority
  risk: TaskRisk
  attachments: readonly AttachmentRef[]
  reportArtifactId?: string
  error?: DomainError
  createdAt: number
  startedAt?: number
  finishedAt?: number
  updatedAt: number
}
```

任务路由优先级：

```text
显式 task.agentId / agentSessionId / sandboxName
  > conversation binding 默认 target
  > topic.defaultAgentId
  > global default agent
```

`laneKey`：

- `serial` topic：`topic:<topicId>`
- `per-agent`：`topic:<topicId>:agent:<agentId>`
- `per-session`：`session:<agentSessionId>`
- `parallel`：`task:<taskId>`

### 3.6 Sandbox

Sandbox 是执行环境，不直接等于 Agent 或 Session：

```text
Topic
  → AgentSession(agentId, sandboxName)
      → Sandbox
```

默认产品建议是 **一个 sandbox 只运行一个主要 agent**：独立 workspace、凭据、资源和
session 边界最清晰；多个 agent 通过多个 sandbox 与 Topic 编排协同。一个 sandbox 可以被
多个 session 使用，但高风险任务建议一 session 一 sandbox 或明确共享策略。

### 3.7 Schedule

```ts
interface Schedule {
  id: string
  topicId: string
  name: string
  enabled: boolean
  timezone: string
  trigger: { kind: 'cron'; expression: string }
         | { kind: 'interval'; everyMs: number }
         | { kind: 'once'; at: number }
  prompt: string
  target: {
    agentId?: string
    agentSessionId?: string
    sandboxName?: string
  }
  sessionMode: 'new' | 'resume'
  concurrency: 'skip' | 'queue' | 'replace'
  missedRunPolicy: 'skip' | 'run-once' | 'catch-up'
  nextRunAt: number | null
  lastRunAt?: number
  lastTaskId?: string
}
```

Schedule 必须属于某个 Topic。

## 4. 队列与并发

当前 TopicQueue 按 topic 全局串行。为支持同 topic 多 agent/session，需要引入 lane：

```text
Topic concurrencyPolicy=serial
  lane = topic

Topic concurrencyPolicy=per-agent
  lane = topic + agentId

Topic concurrencyPolicy=per-session
  lane = agentSessionId

Topic concurrencyPolicy=parallel
  lane = taskId
```

推荐默认：

- 新 Topic 默认 `per-session`，保证同一会话不并发、不同 session 可并行；
- 迁移旧 Topic 保持 `serial`；
- PWA 创建 Topic 时显示并发策略及风险；
- 同一个 AgentSession 绝不允许两个 prompt 同时运行；
- 写入同一 workspace 的多个 agent 必须提示风险，必要时只允许一个 writer。

## 5. 可视化模型

### 5.1 总览

```text
Dashboard
  ├─ Active Topics
  ├─ Running Tasks / Queued
  ├─ Agent health matrix
  ├─ Sandboxes
  ├─ Upcoming schedules
  └─ Errors / audit
```

### 5.2 Topic 详情页（核心页面）

建议 URL：

```text
/topics/:topicId
```

页签：

```text
Overview
Conversations
Agents
Sessions
Tasks
Schedules
Artifacts
Events / Debug
Settings
```

Overview：

- 项目标题、状态、workspace、并发策略；
- 参与 agent；
- active sessions；
- running/queued task；
- 最近 artifact；
- 最近事件。

Conversations：

- 绑定飞书 chat/thread、PWA conversation、CLI 项目；
- 查看 conversationKey、外部 ID、最后活动时间；
- 绑定/解绑；
- 显示“此 conversation 当前路由到哪个 Topic”。

Agents：

- topic 中参与 agent 列表；
- 默认 agent；
- health/capability；
- 添加/移除 agent；
- 查看它的 sessions。

Sessions：

- session id、agent、sandbox、state、last task、最后活动；
- 新建 session、resume、close；
- 查看 session 详情和任务历史。

Tasks：

- 按 lane 展示并发任务；
- 表格/时间线切换；
- 选择 agent/session/sandbox 提交任务；
- cancel/retry/reassign（仅 queued）；
- 进入 Task 详情。

Schedules：

- 当前 topic 的定时任务、next run、run now、历史。

Artifacts：

- 按 task 分组；
- 下载、预览、跳转 task。

Events / Debug：

- topic/task/session 事件时间线；
- 原始 JSON；
- SSE/NDJSON 导出。

### 5.3 Task 详情

- task id、topic、seq、agent、agentSessionId、sandbox；
- 状态时间线；
- prompt 摘要；
- agent event timeline；
- tool call；
- artifact；
- error；
- 来源：human / gateway / schedule；
- 复制 CLI 命令；
- “在 Topic 中查看”“在 Session 中查看”“在 Sandbox 中查看”。

### 5.4 Agent 详情

- agent 注册信息；
- health/capability/version；
- sessions across topics；
- tasks across topics；
- sandbox bindings；
- 日志/健康历史；
- 注册/启停/测试连接；
- 不显示凭据值。

### 5.5 Sandbox 详情

- state、image、container、resources；
- mounts；
- running agents/sessions/tasks；
- stats；
- logs；
- exec 历史和准终端；
- start/stop/restart/destroy；
- agent recipe 安装状态。

### 5.6 Sessions 全局页

- 全局 session 列表；
- 按 agent/topic/sandbox/state 过滤；
- 跳转 session 详情；
- 关闭/重建；
- 查看该 session 的任务时间线。

### 5.7 Debug/Observability

- Event Inspector：cursor、aggregate、eventId、payload；
- API explorer；
- audit trail；
- capability/version matrix；
- export diagnostic bundle（脱敏）；
- 查看 queue/lane 锁和 lease。

## 6. 管理动作清单

可视化不能只有“看”，每个核心实体都需要管理动作：

### Topic

- create / rename / edit description / tag；
- pause / resume / archive；
- 修改 workspace；
- 修改 defaultAgentId；
- 修改 concurrencyPolicy；
- 绑定/解绑 conversation；
- 导出/删除（仅归档后）。

### Agent

- register / update / enable / disable；
- health check；
- test connection；
- 修改 endpoint/credentialRef（只存路径）；
- 查看 sessions/tasks；
- 解除 sandbox 绑定。

### Session

- create；
- resume；
- close；
- 指定 agent/sandbox/workspace；
- 查看事件与任务；
- 从 session 继续提交 prompt。

### Task

- submit；
- cancel；
- retry（产生新 task 或新 attempt）；
- reassign only queued；
- 复制请求；
- 查看 artifact；
- 下载事件。

### Sandbox

- create；
- start/stop/restart；
- destroy（preserveData / purgeData）；
- exec；
- 安装 agent；
- 查看 logs/audit/stats；
- mount/ACL 管理。

### Schedule

- create/update/delete；
- pause/resume；
- run now；
- 查看 run history；
- 预览 next 5 runs；
- dry-run 生成 prompt 但不入队。

## 7. CLI / AI 的统一资源模型

CLI 应围绕同一套 Topic/Session 资源，而不是另一套语义。

### 7.1 Topic 命令

```sh
she topic create --title "论文项目" --workspace default
she topic list
she topic get <topic-id>
she topic bind <topic-id> --conversation <conversation-key>
she topic unbind <topic-id> --conversation <conversation-key>
she topic archive <topic-id>
she topic agent add <topic-id> --agent opencode
she topic agent remove <topic-id> --agent opencode
she topic session list <topic-id>
she topic task list <topic-id>
```

### 7.2 Task / Session

```sh
she task submit --topic <topic-id> --prompt "..."
she task submit --topic <topic-id> --agent opencode --session <session-id> --prompt "..."
she session list --topic <topic-id>
she session get <session-id>
she session close <session-id>
she task watch <task-id> --json
```

### 7.3 Schedule

```sh
she schedule create --topic <topic-id> --cron "0 9 * * 1-5" --prompt "..."
she schedule pause <schedule-id>
she schedule run-now <schedule-id>
she schedule runs <schedule-id>
```

### 7.4 JSON 契约

所有 CLI 命令支持：

```json
{
  "schema": "she.cli.v1",
  "ok": true,
  "command": "topic.get",
  "data": {
    "topic": {},
    "agents": [],
    "sessions": [],
    "tasks": []
  },
  "meta": {
    "requestId": "...",
    "durationMs": 12
  }
}
```

AI 使用 `she --json` 或 `she mcp serve`，不解析人类表格。

## 8. 数据迁移与兼容

### 8.1 Topic 迁移

- 保留旧 `conversationKey` 字段用于读取；
- 启动迁移为旧 Topic 生成 ConversationBinding；
- 新代码以 binding 为准；
- PWA 显示 legacy warning，允许绑定新 conversation。

### 8.2 AgentSession 迁移

- 现有任务里的 `agentSessionId` 是 adapter 外部 session id；
- 为已有 task 补齐 `AgentSession` 记录，`externalSessionId` 存旧值；
- 新 session id 由 SHE 生成；
- `Task.agentSessionId` 改为指向 SHE AgentSession id；
- 旧 OpenCode session id 保留在 `externalSessionId`。

### 8.3 队列迁移

- 旧 Topic 默认 `serial`；
- 新 Topic 默认 `per-session`；
- TopicQueue claim 查询从 topic 改为 lane；
- Telemetry/events 增加 lane 字段。

## 9. 分阶段路线

### Phase A：模型与 API 定稿

- Topic / ConversationBinding / AgentSession / Task target / Schedule 协议；
- SQLite migration 设计；
- CLI JSON schema；
- PWA URL/信息架构。

### Phase B：Topic/Session 基础

- AgentSession repository；
- ConversationBinding；
- Topic 多 binding；
- Task.agentId/agentSessionId/sandboxName；
- PWA Topic 详情页；
- CLI `topic/session/task` 只读命令。

### Phase C：多 Agent 与 lane

- Agent registry；
- route policy；
- per-session lane；
- PWA Agents/Sessions；
- CLI agent/session；
- Chat 选择 agent/session。

### Phase D：Schedule

- Schedule repository/leader；
- Schedule → Task；
- PWA Schedules；
- CLI schedule。

### Phase E：Sandbox 管理与 Debug

- sandbox lifecycle UI；
- logs/audit/terminal/files；
- event inspector/API explorer；
- diagnostics export。

### Phase F：MCP / AI 工具面

- `she mcp serve`；
- scoped token；
- AI tool tools/resources；
- audit。

## 10. 验收场景

1. 从飞书、PWA、CLI 三个入口绑定到同一个 Topic；
2. Topic 下注册两个 agent；
3. 同一 Topic 下创建两个 AgentSession，绑定不同 sandbox；
4. 分别向两个 session 提交 task，per-session lane 并行执行；
5. 任务详情能看到 topic/session/agent/sandbox 全链路；
6. 创建 cron schedule，每 5 分钟向某 session 注入 prompt；
7. schedule run 生成 task，task 可以在 PWA/CLI 取消、重试、下载 artifact；
8. 归档 Topic 不删除历史 task/artifact；
9. 删除 sandbox 需要显式 preserveData/purgeData；
10. AI 通过 `she --json` 或 MCP 完成一次完整任务提交和观察。

## 11. 结论

后续实现应以 **Topic 为中心**，而不是继续在单 conversation 上叠加功能：

```text
Topic = 项目容器
ConversationBinding = 外部会话入口
AgentSession = 某 agent 在某 topic 下的持久会话
Task = 一次具体执行
Sandbox = 执行环境
Schedule = 定时产生 Task
Agent = 可注册运行时
```

PWA 提供可视化和操作，CLI/MCP 提供可脚本化和 AI 可调用接口；三者共用同一控制面 API 和状态机。
