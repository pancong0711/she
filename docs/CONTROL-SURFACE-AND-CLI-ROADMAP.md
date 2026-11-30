# SHE 控制面、PWA 调试能力与 CLI 工具化路线

> 日期：2026-11-27
> 状态：规划，不包含本轮代码实现
> 关联：
> - `docs/MULTI-AGENT-ROUTING.md`
> - `docs/AGENT-WORKER.md`
> - `docs/SANDBOX-BROKER.md`
> - `docs/TASKS.md`
> - `packages/cli/src/index.ts`（当前仅有空入口）

## 1. 目标

SHE 不应只是一个“能提交任务”的页面，而应成为一个完整的本地 agent 控制面：

```text
Human
  ├─ PWA Console：可视化设置、调试、任务、agent、sandbox、schedule
  └─ she CLI：脚本化、可重复、可审计的人机共用接口

AI / another agent
  ├─ she CLI --json / NDJSON
  └─ she mcp serve：结构化工具调用
```

所有入口共享同一套控制面状态、权限、审计和事件流：

```text
PWA / CLI / MCP / Feishu gateway
              │
              ▼
      SHE control plane
       ├─ Agent registry / health
       ├─ Route policy
       ├─ Task scheduler
       ├─ Topic queue / lease
       ├─ Agent sessions
       └─ Sandbox broker
```

> 后续全局模型以 `docs/TOPIC-CENTRIC-MANAGEMENT-MODEL.md` 为准；本文的 Schedule/CLI/PWA 规划继续有效，但资源主键升级为 Topic/AgentSession/Lane。

## 2. 当前能力审计

### 2.1 PWA 已有

- Dashboard：control-plane/broker health、任务概览。
- Tasks：任务列表和基本状态。
- Chat：提交任务、显示 agent 文本、失败诊断、artifact 下载。
- Sandboxes：
  - 创建 sandbox；
  - 选择 Agent recipe/版本；
  - 安装/验证 agent；
  - 执行一次性命令；
  - 查看 stats；
  - 复制 `docker exec` 命令。
- Agents：只读 OpenCode health/worker 状态/workspace 状态。
- Workspaces：授权目录管理。
- Agent Migration：发现本机 agent、迁移计划、创建 sandbox。
- Install & Doctor / Packages：
  - 环境检查；
  - core/companion 更新；
  - Docker 安装指引；
  - package 状态；
  - sandbox fallback 镜像。
- Gateway：feishu4dsh/内置 gateway 状态与兼容配置。
- Settings：
  - companion/core 生命周期；
  - autostart；
  - worker/OpenCode 配置；
  - model 选择；
  - sandbox 默认资源；
  - SHE_HOME 迁移；
  - 统一 App/Core 版本检查。

### 2.2 当前缺口

1. **Agent 管理仍是只读的**
   - 不能注册多个 agent；
   - 不能启停/重连/测试 agent；
   - 不能选择目标 agent；
   - 没有 agent capability/health 统一 registry。

2. **Routing 未实现**
   - 仍只有一个 OpenCode worker；
   - task 没有 `targetAgentId` / `targetSandboxId`；
   - conversation/workspace/route policy 尚未实现。

3. **任务调试不足**
   - 缺少 task 详情页、完整事件时间线、原始事件 JSON；
   - 缺少任务重试/复制请求/取消诊断；
   - 缺少 worker 日志、session 历史和 artifact 完整浏览。

4. **Sandbox 调试不足**
   - 有一次性 exec，但没有准终端、命令历史、文件浏览、下载/上传边界；
   - 没有 sandbox 生命周期操作的完整 UI（start/stop/restart/destroy/preserveData）；
   - 没有容器 logs/audit 视图；
   - Agent 安装状态仍需前端轮询。

5. **没有定时任务**
   - 没有 schedule aggregate、cron/interval、nextRunAt；
   - 不能“定时给 agent 注入提示词”；
   - 不能在 PWA/CLI 管理 schedule 和运行历史。

6. **CLI 基本为空**
   - `packages/cli/src/index.ts` 目前只有 `export {}`；
   - 没有人机共用命令树；
   - 没有 JSON/NDJSON 输出契约；
   - 没有给 AI 的稳定工具接口。

7. **调试面不足**
   - 没有 API explorer、事件 inspector、审计日志视图；
   - 没有 capability/version skew 检查面板；
   - 错误码不集中展示。

## 3. 核心领域模型扩展

### 3.1 Agent registry

```ts
interface AgentRegistration {
  id: string                         // stable id, e.g. "opencode-local"
  displayName: string
  kind: 'opencode' | 'dsh' | 'hermes' | 'pi' | 'custom'
  endpoint?: string
  credentialRef?: string             // path only, never secret value
  capabilities: readonly string[]
  version?: string
  health: 'unknown' | 'healthy' | 'degraded' | 'unhealthy'
  lastCheckedAt?: number
  sandboxId?: string                 // agent lives in a sandbox
  metadata?: Record<string, string>
}
```

Agent 必须可选地绑定 workspace/sandbox：

```text
host agent       → endpoint + credential file
sandbox agent    → sandboxId + in-container command/session adapter
```

### 3.2 Task target

```ts
interface Task {
  // existing fields...
  targetAgentId?: string
  targetSandboxId?: string
  scheduleId?: string
  parentTaskId?: string
  tags?: readonly string[]
  sessionMode?: 'new' | 'resume'
}
```

优先级：

```text
explicit task target
  > conversation route
  > workspace route
  > global default agent
```

### 3.3 Schedule

```ts
interface AgentSchedule {
  id: string
  name: string
  enabled: boolean
  timezone: string
  trigger:
    | { kind: 'cron'; expression: string }
    | { kind: 'interval'; everyMs: number }
    | { kind: 'once'; at: number }
  prompt: string
  target: {
    agentId?: string
    sandboxId?: string
    workspaceKey?: string
    conversationId?: string
  }
  sessionMode: 'new' | 'resume'
  concurrency: 'skip' | 'queue' | 'replace'
  missedRunPolicy: 'skip' | 'run-once' | 'catch-up'
  nextRunAt: number | null
  lastRunAt?: number
  lastTaskId?: string
  createdAt: number
  updatedAt: number
}
```

### 3.4 Schedule run

```ts
interface ScheduleRun {
  id: string
  scheduleId: string
  scheduledFor: number
  startedAt?: number
  finishedAt?: number
  taskId?: string
  status: 'pending' | 'dispatched' | 'succeeded' | 'failed' | 'skipped'
  error?: string
}
```

## 4. 定时唤醒 agent 的语义

“定时唤醒 agent”不直接 kill/spawn 进程，而是：

```text
Scheduler tick
  → durable Schedule due
  → 生成幂等 idempotencyKey: schedule:<id>:<scheduledFor>
  → TaskService.submit({
       request: rendered prompt,
       targetAgentId / targetSandboxId,
       sessionMode
     })
  → 正常 TopicQueue / TaskRunner 派发
  → agent session 执行，事件/artifact 正常回传
```

好处：

- 定时任务与人工任务共享任务状态机、队列、租约和审计；
- PWA、CLI、飞书看到同一份 task；
- 不会出现 scheduler 绕过节流/权限的旁路；
- 失败可重试/取消/下载 artifact。

调度器必须位于 control-plane/core，而不是 companion 或 PWA：

- SQLite 持久化；
- 单 scheduler leader lease；
- 进程重启后恢复；
- 睡眠/断网后的 missedRunPolicy 明确；
- 幂等，不允许同一 `scheduledFor` 重复派发；
- 时区和 DST 处理明确；
- `run-now` 生成手动 run，不改变 cron 下一次时间。

## 5. PWA 信息架构

建议导航调整为：

```text
Overview
Topics
Sessions
Tasks
Agents
Sandboxes
Schedules
Routes
Chat
Workspaces
Migration
Observability / Debug
Packages / Install & Doctor
Gateway
Settings
```

Topic 是项目主聚合；Session 是 agent 在 Topic 下的持久会话。详见
`docs/TOPIC-CENTRIC-MANAGEMENT-MODEL.md`。

### 5.1 Overview

- Control-plane/broker/agent health；
- 当前运行任务；
- 队列长度、失败任务、近 24h 成功/失败；
- 下一批 schedule；
- core/companion/app 版本与更新提示；
- 最近审计/错误。

### 5.2 Tasks

- 提交任务：prompt、agent、sandbox、workspace、session mode、标签、优先级；
- 任务详情：
  - 状态时间线；
  - agent event timeline；
  - 原始 NDJSON/JSON；
  - tool call 明细；
  - artifact；
  - error code/retryable/detail；
- 操作：取消、重试、复制为 CLI 命令、跳转 agent/sandbox；
- filter：status、agent、sandbox、schedule、tag、time range。

### 5.3 Agents

- Agent registry 表格：id、类型、版本、health、当前 session/task；
- 注册 agent：OpenCode endpoint、sandbox agent recipe、自定义 adapter；
- 测试连接、启用/禁用、重启连接；
- capability 与 model 列表；
- 当前 session 与最近任务；
- 日志与健康历史；
- **不显示 secret 内容，只显示 credentialRef/path**。

### 5.4 Sandboxes

- 创建/启动/停止/重启/销毁；
- preserveData 明确确认；
- 资源 stats；
- 挂载与 ACL；
- 准终端（一次性 exec + 命令历史；PTY 可在后续阶段）；
- 文件浏览与受控上传/下载；
- container logs、audit、exec history；
- Agent recipe 安装状态；
- 跳转到该 sandbox 上运行的 agent。

### 5.5 Schedules

- list：名称、enabled、cron/interval、nextRunAt、lastRun、lastTask、状态；
- create/edit：
  - cron builder；
  - timezone；
  - prompt 模板；
  - target agent/sandbox/workspace/conversation；
  - sessionMode；
  - concurrency/missedRunPolicy；
- “run now”按钮；
- 下一次 5 次运行时间预览；
- run history 与 task 跳转；
- 暂停/恢复/删除。

### 5.6 Routes

- global default agent；
- conversation → agent；
- workspace → agent；
- sandbox → agent；
- 冲突与优先级可视化；
- health/capability 不满足时明确警告。

### 5.7 Observability / Debug

- Event inspector：cursor、eventId、aggregate、payload、原始 JSON；
- Task/Agent/Sandbox 日志；
- Audit trail：谁在何时发起了什么操作；
- API explorer：allowlist 的 GET 与受控 POST；
- capability/version matrix；
- health timeline；
- export diagnostic bundle（脱敏）；
- 下载最近日志。

### 5.8 Settings

- worker/agent registry；
- model/provider；
- workspace defaults；
- sandbox defaults；
- gateway；
- SHE_HOME；
- App/Core update；
- autostart；
- security/token scope；
- backup/export/import。

## 6. CLI 设计

### 6.1 原则

- 一个稳定入口：`she`；
- 人类可读是默认，但每条命令都支持 `--json`；
- 长任务支持 `--watch` 输出 NDJSON；
- 所有命令必须给出稳定 exit code；
- 所有写操作支持 `--idempotency-key`；
- 不读取/输出 secret 内容；
- 所有操作与 PWA 使用同一 API，不允许 CLI 直接改 SQLite 或 Docker socket；
- 默认连接 `SHE_HOME` 的 Unix socket/companion API。

### 6.2 命令树（规划）

```text
she status [--json]
she doctor [--json]
she version

she task submit --prompt <text> [--agent <id>] [--sandbox <name>] [--workspace <key>] [--json]
she task list [--status <status>] [--json]
she task get <task-id> [--json]
she task watch <task-id> [--json]
she task cancel <task-id> [--yes] [--json]
she task retry <task-id> [--json]
she task artifacts <task-id> [--json]
she task artifact download <artifact-id> --out <path>

she agent list [--json]
she agent get <agent-id> [--json]
she agent health <agent-id> [--json]
she agent register --file <agent.json>
she agent enable/disable <agent-id>
she agent sessions <agent-id> [--json]

she sandbox list [--json]
she sandbox get <name> [--json]
she sandbox create --file <spec.json> [--yes]
she sandbox start|stop|restart <name>
she sandbox destroy <name> [--purge-data] [--yes]
she sandbox exec <name> -- <command...> [--cwd /workspace] [--timeout 30s] [--json]
she sandbox logs <name> [--follow]
she sandbox cp <src> <dst>
she sandbox agent install <name> --recipe opencode --version 2.4.2

she schedule list [--json]
she schedule get <id> [--json]
she schedule create --file <schedule.json>
she schedule update <id> --file <schedule.json>
she schedule pause|resume <id>
she schedule run-now <id>
she schedule runs <id> [--json]
she schedule delete <id> [--yes]

she route list [--json]
she route set --scope global|conversation|workspace|sandbox --key <key> --agent <id>

she update check [--json]
she update apply [--yes]
she home status [--json]
she home relocate --to <path> [--yes]

she events watch [--cursor <cursor>] [--json]
she audit list [--json]
she api get <path> [--json]
```

### 6.3 输出契约

```json
{
  "schema": "she.cli.v1",
  "ok": true,
  "command": "task.submit",
  "data": {},
  "meta": {
    "requestId": "...",
    "taskId": "...",
    "durationMs": 12
  }
}
```

错误：

```json
{
  "schema": "she.cli.v1",
  "ok": false,
  "command": "task.submit",
  "error": {
    "code": "unavailable",
    "message": "control plane is offline",
    "retryable": true,
    "details": {}
  }
}
```

Exit codes：

```text
0   success
1   generic failure
2   usage error
3   not found
4   conflict
5   unauthorized/forbidden
6   unavailable
7   timeout
8   cancelled
```

### 6.4 AI 使用

AI/agent 不应解析人类友好表格。AI 调用统一使用：

```sh
she --json status
she --json task submit --prompt "..."
she --json task watch <task-id>
she --json sandbox exec <name> -- ls -la /workspace
```

规则：

- 所有输出为稳定 JSON/NDJSON；
- 所有写操作要求 `--yes` 或显式 token scope；
- 支持 `--dry-run`；
- 失败返回结构化 `SheError`；
- 输出不包含 secret、token、宿主绝对路径（artifact 只给 id/文件名）。

## 7. MCP / Agent-to-SHE 接口

增加：

```sh
she mcp serve --stdio
she mcp serve --http 127.0.0.1:8790
```

MCP tools（规划）：

```text
she_status
she_task_submit
she_task_get
she_task_cancel
she_task_list
she_agent_list
she_agent_health
she_sandbox_list
she_sandbox_exec
she_sandbox_logs
she_schedule_list
she_schedule_create
she_schedule_run_now
```

只读优先；写操作按 scope 暴露：

```text
read    : status/list/get/watch
write   : task submit/cancel, sandbox exec
admin   : sandbox create/destroy, schedule create, update apply
```

MCP resources：

```text
she://tasks/<id>
she://agents/<id>
she://sandboxes/<name>
she://schedules/<id>
she://events/recent
```

安全要求：

- 默认仅 loopback；
- token scopes：`tasks:read`, `tasks:write`, `sandboxes:exec`, `schedules:write`, `admin`；
- 审计每次 write；
- 不向 agent 暴露其他 agent 的凭据；
- sandbox exec 仍受 broker 路径/超时/输出限制。

## 8. 分阶段实施

### Phase 0：契约与规划（当前）

- 本文档；
- `she.cli.v1` JSON schema；
- Schedule/AgentRegistration/Task target 协议草案；
- 安全 scope 与审计模型。

### Phase 1：CLI 只读与任务入口

- 实现 `she status/version/doctor`；
- `task list/get/watch/artifacts`；
- `sandbox list/get/exec`；
- `agent list/health`；
- `--json`/NDJSON，接入 `@she/client`；
- PWA Tasks 详情页和 event inspector。

### Phase 2：Agent registry 与 routing

- control-plane Agent registry；
- `Task.targetAgentId/targetSandboxId`；
- worker target filter；
- `/agent`、`/new` 命令；
- PWA Agents 管理、task target 选择；
- CLI `agent register/list/health`。

### Phase 3：Schedule 与定时唤醒

- SQLite schedule/schedule_runs；
- scheduler leader/lease、timezone、missedRunPolicy；
- PWA Schedules 页面；
- CLI `schedule create/list/pause/run-now/runs`；
- schedule → task → agent/sandbox 全链路测试。

### Phase 4：Sandbox 运维与调试

- start/stop/restart/destroy；
- 文件浏览/受控上传下载；
- container logs、exec history、audit；
- 准终端/PTY；
- PWA Sandbox detail 页面。

### Phase 5：AI/MCP 与审计

- `she mcp serve`；
- scoped token；
- 审计查询；
- API explorer；
- 脱敏诊断包导出。

## 9. 首要验收场景

1. PWA 提交任务时选择 agent + sandbox + workspace；
2. 同一 conversation 固定路由到同一 agent session；
3. PWA 创建每分钟 schedule，自动向指定 agent 注入 prompt；
4. schedule 的每次执行在 Tasks 中可见、可取消、可下载 artifact；
5. CLI 可以提交/观察/取消同一任务；
6. AI 通过 `she --json` 或 MCP 完成同样的任务闭环；
7. sandbox exec 与 agent 操作全部有审计记录；
8. 不暴露 secret，不绕过 broker/沙箱边界。

## 10. 结论

- PWA 应从“状态页 + 少量表单”升级为 **SHE Console**；
- 定时唤醒应实现为 **control-plane 的 durable schedule → task**，不是进程级 cron；
- CLI 必须成为 **人机共用的稳定控制接口**；
- 优先实现 Agent registry/routing 与 Task target，因为 schedule、CLI 和 PWA 都依赖它们；
- 本文档阶段先固定协议与信息架构，下一阶段从 CLI 只读 + Task 详情 + Agent registry 开始编码。
