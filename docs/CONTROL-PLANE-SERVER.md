# Control-plane gateway.v1 server

> 日期：2026-11-25
> 状态：T4.1b 已实现
> 代码：
> - `apps/control-plane/src/server.ts`
> - `apps/control-plane/src/command-service.ts`
> - `apps/control-plane/src/main.ts`
> - `apps/control-plane/tests/server.spec.ts`
> - `apps/control-plane/tests/command-service.spec.ts`

## 1. 定位

本服务是 feishu4dsh / PWA / CLI 等 gateway 客户端访问 SHE 的唯一 HTTP 入口。

```text
@she/client
   │ Unix socket + HTTP/JSON + NDJSON
   ▼
she-control-plane
   ├─ gateway.v1 transport / auth / cursor / snapshot
   ├─ SheCommandService (help/list/status/submit/cancel)
   ├─ TaskService / TaskRunner / SQLite
   └─ EventStore replay window
```

服务本身不持有飞书 SDK、不持有 Docker socket。

## 2. 启动

```sh
pnpm build
pnpm control-plane
# 等价：
pnpm --filter @she/control-plane start
```

默认路径：

```text
socket: $XDG_RUNTIME_DIR/she/control.sock
        回退 ~/.local/run/she/control.sock
db:     $XDG_STATE_HOME/she/she.db
        回退 ~/.local/state/she/she.db
token:  $XDG_CONFIG_HOME/she/token
        回退 ~/.config/she/token（可选，0600）
```

环境变量覆盖：

```text
SHE_CONTROL_SOCKET
SHE_DB_PATH
SHE_TOKEN_FILE
SHE_VERSION
SHE_SCHEDULER_ENABLED
SHE_SCHEDULER_POLL_MS
SHE_SCHEDULER_LEASE_TTL_MS
```

## 3. Endpoints

| Method | Path | 说明 |
|---|---|---|
| GET | `/v1/health` | 健康、版本、capability |
| POST | `/v1/hello` | 协议/capability 握手 |
| POST | `/v1/commands` | 命令请求，返回 `Result<GatewayCommandResult>` |
| POST | `/v1/interactions` | 卡片/表单交互请求，返回 `Result<GatewayInteractionResult>` |
| GET | `/v1/snapshot` | cursor 过期或重连后的只读状态重建 |
| GET | `/v1/agents` | OpenCode health、worker 配置和 workspace 授权只读视图 |
| GET | `/v1/agent-registry` | 可路由 host/sandbox Agent 实例 |
| GET | `/v1/schedules` | 按 topicId/status/limit/offset 查询 Schedule |
| POST | `/v1/schedules` | 创建 once/interval/cron Schedule |
| GET | `/v1/schedules/:id` | Schedule 详情与 run history |
| PATCH | `/v1/schedules/:id` | 更新 Schedule 字段 |
| POST | `/v1/schedules/:id/pause` | 暂停 Schedule |
| POST | `/v1/schedules/:id/resume` | 恢复 Schedule |
| POST | `/v1/schedules/:id/run-now` | 立即派发一次标准 Task |
| GET | `/v1/schedules/:id/runs` | Schedule occurrence 历史 |
| PATCH | `/v1/agents/:id` | 更新 Agent 显示名、启用状态与 per-agent model/variant/effort |
| POST | `/v1/agents/:id/health` | 强制刷新单个 Agent health |
| GET | `/v1/agents/:id/diagnostics` | endpoint/credential/model/health 诊断（不含 secret） |
| POST | `/v1/tasks` | 按 agent/session/sandbox target 提交任务 |
| GET | `/v1/tasks` | 按 topicId/status/limit/offset 查询 Task |
| GET | `/v1/tasks/:id` | Task 详情、session、artifact、事件时间线 |
| GET | `/v1/tasks/:id/wait` | 有界等待 Task 终态并返回最后一轮 assistant 文本（connector token 需任务归属授权） |
| POST | `/v1/tasks/:id/cancel` | 取消 queued/running Task |
| POST | `/v1/tasks/:id/retry` | 重试为新的 Task |
| GET | `/v1/sessions` | 按 workspaceId/topicId/agentId 查询；conversationKey 经 ConversationRoute 解析 |
| GET | `/v1/artifacts?taskId=...` | 任务报告/产物元数据 |
| GET | `/v1/artifacts/:id/download` | 下载任务报告/产物 |
| GET/POST | `/v1/shared-workspaces` | 列出/创建 broker 共享目录 |
| PUT/DELETE | `/v1/shared-workspaces/:id/bindings/:agentId` | 为指定 Agent 绑定/解绑共享目录（ro/rw，可选 rebind） |
| POST | `/v1/shared-workspaces/:id/files` | 上传文件到共享目录 |
| POST | `/v1/shared-workspaces/team-sync` | 按 Team 当前成员重算/重试 per-agent shared folder 挂载 |
| POST | `/v1/shared-workspaces/:id/share` | owner/admin 专用 share2x：将 Agent personal shared folder 只读绑定给目标 Agent（可选 rebind） |
| POST | `/v1/sandboxes/batch-lifecycle` | 批量重启/重建 sandbox（all/team/agents、busyPolicy、shared mount 刷新、锁与审计） |
| GET | `/v1/admin/store-integrity` | SQLite 孤儿关系只读诊断 |
| GET | `/v1/admin/events` | Event Inspector 只读事件查询 |
| GET | `/v1/admin/store-stats` | SQLite 事务统计与慢事务计数 |
| POST | `/v1/admin/store-backup` | VACUUM INTO 一致性备份 |
| GET | `/v1/admin/topic-migration-dry-run` | Topic→Workspace/Tag 迁移只读 dry-run 与诊断计数 |
| POST | `/v1/admin/shutdown` | 受 bearer token 保护的优雅停止；供 companion 接管外部/遗留 core |
| GET | `/v1/events?cursor=evt:N` | NDJSON 事件流 |

### 3.1 批量 Sandbox 生命周期

`POST /v1/sandboxes/batch-lifecycle` 由控制面编排而非直接透传 broker：

```json
{
  "mode": "recreate",
  "scope": { "kind": "all" },
  "busyPolicy": "skip",
  "refreshSharedMounts": true,
  "startAfterRecreate": true
}
```

- `scope` 支持 `all`、`team`、`agents`；
- `busyPolicy=force` 必须同时传 `confirmForce: true`；
- `refreshSharedMounts=true` 仅允许 `mode=recreate`；
- 响应逐项返回 `ok/skipped/failed`、`reason`、`action` 等；
- 审计事件：`sandbox.batch_lifecycle.started`、`sandbox.batch_lifecycle.item`、`sandbox.batch_lifecycle.finished`，可通过 `/v1/admin/events?aggregateType=sandbox&aggregateId=<batchId>` 查询。

### 3.2 任务终态与最后一轮回答等待

`GET /v1/tasks/:id/wait?timeoutMs=30000` 面向无头通道桥接（例如 dws custom `--agent-cmd`）：

- `timeoutMs` 范围 1–120000，默认 30000；只阻塞一个受限窗口，任务未终态时返回 `terminal:false, timedOut:true`；
- 终态含 `succeeded / failed / interrupted / cancelled / needs_attention`；
- `replyText` 从持久化 `task.agent_event` text-delta 重建，仅取最后一个 `task.user_message` 之后的内容，超过 32000 字符时 `replyTruncated:true`；
- connector scoped token 只允许访问通过 `eventAuthorization` 的任务，owner token 绕过该检查；
- 客户端方法：`SheClient.waitTask(taskId, { timeoutMs }, signal?)`；
- 详细设计与 dws 部署见 `docs/DWS-BRIDGE.md`。

认证：配置 token 时，所有请求都需要：

```text
Authorization: Bearer <token>
```

socket 目录 0700，socket 0600；不监听 TCP/LAN。

## 4. 事件与 cursor

- event cursor 格式：`evt:<sequence>`；
- 事件流返回 `application/x-ndjson`；
- 每条事件是 `GatewayServerEvent`；
- 无事件时按 `heartbeatIntervalMs` 发 `{ "type": "heartbeat", "at": ... }`；
- 事件重放窗口由 EventStore bounds 决定；
- cursor 太旧时返回 409：

```json
{
  "ok": false,
  "error": {
    "code": "cursor_expired",
    "message": "event cursor is older than the replay window",
    "retryable": false,
    "details": { "cursor": "evt:1", "oldestSequence": 3 }
  }
}
```

gateway 收到 `cursor_expired` 后必须调用 `/v1/snapshot` 重建状态，而不是静默丢事件。

## 5. 默认命令语义

`SheCommandService` 支持直接斜杠命令（独立 connector 原样透传）：

```text
/help
/list
/status <task-id>
/submit <request>
/cancel <task-id>
/session [list|new|use <session-id>|resume <session-id>]
/compact [N] [问题]
```

旧的 `/she <command>` 输入仍作为兼容别名被解析，但不再要求、也不再出现在帮助中。

- 只读命令同步返回 `commandResult.renderIntents`；
- `submit` 返回 accepted/taskId，后续状态通过事件流；
- `/compact [N] [问题]` 同步执行 摘要→归档（`<workspace>/.she/compact/`）→新会话→交接，归档落盘成功后才切换 route；带问题时返回新会话首个任务的 taskId；同一会话同时只允许一个 compaction，进行中拒绝普通消息与 `/submit`；
- `/session new` 为当前会话（私聊 per-user / 群共享 route）创建并切换新的 `AgentSession`；
- 未知命令返回 `accepted: false` + 文本帮助；
- 所有渲染均为平台无关 `RenderIntent`，飞书卡片由 feishu4dsh 转换。

## 6. Agent / Workspace 只读状态

`GET /v1/agents` 返回 `Result<AgentRuntimeStatus>`：

- `configured`：worker 是否启用；
- adapter id/display name；
- OpenCode URL、username、凭据文件路径（不返回内容）；
- model provider/id/variant；
- `AgentHealth`：OpenCode `/api/info` 探测结果；
- `WorkspaceAccessView`：配置路径、realpath、目录/存在性、r/w/x、只读状态、是否叶子目录和 warning。

workspace 只读视图不会修改权限。root、home 本身会标记 `leafAuthorized=false`。
`SheClient.agents()` 提供对应客户端方法。

## 7. 测试覆盖

- health/hello/command/interaction/snapshot；
- bearer token 负例；
- NDJSON 事件流；
- cursor 过期 409；
- 默认命令 help/list/status/submit/cancel；
- 环境配置解析。

当前全仓测试：`pnpm test` **55 files / 228 tests**（以实际输出为准）。

## 7. systemd user service 草案

```ini
[Unit]
Description=SHE control plane
After=network.target

[Service]
Type=simple
ExecStart=%h/Projects/2611she/node_modules/.bin/pnpm --filter @she/control-plane start
Environment=SHE_VERSION=0.1.0
Restart=on-failure

[Install]
WantedBy=default.target
```

正式安装器会使用绝对 Node/pnpm 路径，并支持 `--dry-run` / `--check` / `--enable` / `--uninstall`。

## 8. 已知限制

- 当前 command parser 与卡片交互仍在持续扩展；`/she <command>` 仅为旧版兼容别名；
- 事件 retention 的自动 prune/job 尚未接入；server 已能基于 store bounds 拒绝过期 cursor；
- token 目前是静态 Bearer；后续补 peer credential；
- 多 control-plane 实例写同一 SQLite 不支持；
- SSE/WebSocket 暂不实现，v1 固定 NDJSON。

## 8. 外部 Core 接管

`POST /v1/admin/shutdown` 只用于本地 companion 停止外部启动或遗留的 control-plane。响应后 control-plane 触发 SIGTERM，run-core 会停止 control-plane/broker。companion 等待 socket 消失后再启动新的受监管 core。
