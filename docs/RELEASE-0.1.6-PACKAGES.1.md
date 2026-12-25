# SHE public packages v0.1.6-packages.1

> 日期：2026-12-25
> Git tag：`v0.1.6-packages.1`
> 目的：发布包含 Task Origin 路由、artifact 身份、canonical 终态信封、共享工作区/拓扑与
> Sandbox 事务式 apply-settings 契约的正式依赖包，供 feishu4dsh 等下游以 immutable tarball 安装。

## 1. 包版本

| Package | Version | 说明 |
|---|---|---|
| `@she/protocol` | `0.1.4` | 新增 Task 身份/终态信封、`conversationKey`、共享工作区/拓扑与 Sandbox 事务契约 |
| `@she/client` | `0.1.6` | 同步新增管理/共享工作区/Sandbox 批处理与事务 API，`SHE_CLIENT_VERSION` 更新为 `0.1.6` |
| `@she/gateway-sdk` | `0.1.4` | 依赖同步到本 release 的 `@she/protocol 0.1.4` / `@she/client 0.1.6` |

## 2. 主要公开契约变化

### `@she/protocol 0.1.4`

- **Gateway 任务身份与终态**
  - `GatewayMessageResult.conversationKey`：返回持久化 Task Origin 的 principal-scoped 会话键；
  - `GatewayTaskEventBase` 增加可选 `title`、`seq`、`parentTaskId`、`rootTaskId`、`resultPath`、
    `sourceAgentId`、`sourceAgentRole`、`workspaceId`、`teamGroupId`，并将 `topicId` 降为可选标签；
  - `GatewayToolCallEvent` 增加 `toolCallId`、`startedAt`、`endedAt`、`durationMs`；
  - `GatewayTaskCompletedEvent` / `GatewayTaskFailedEvent` 增加 `terminalEnvelope`；
  - 新增 `task-terminal` 导出：`TaskTerminalEnvelope`、`TaskTerminalEnvelopeInput`、`TaskTerminalStatus`、
    `buildTaskTerminalEnvelope()`、`taskTerminalMessageText()`、`normalizeTaskTerminalTitle()`、
    `taskTerminalStatusLabel()` 与标题长度/回退常量。
- **共享工作区与 Team 协同**
  - 新增 `shared-workspace` 类型导出（`/shared/<id>` 资源、挂载、outbox publish、TTL、删除计划等）；
  - Team 工具/审批授权/任务执行授权/提案 API/Workspace 管理与跨 Team Coordinator 只读共享类型补齐。
- **Sandbox / Broker 事务契约**
  - 新增 batch lifecycle、`apply-settings`、network-family migration、policy-only shared mount detach、
    shared resource CRUD/file write/outbox transfer/export 等请求/响应类型；
  - 新增运行态指标、通信指标与投递状态、拓扑投影/草稿 apply 等管理视图类型。

### `@she/client 0.1.6`

- 新增共享工作区/Team 共享空间 API：`ensureTeamSharedSpace()`、`sharePersonalSharedFolder()`、
  `syncTeamSharedFolders()`、`workspaceMigrationShadow()`；
- 新增 Workspace CRUD、批量 Sandbox lifecycle、通信指标/投递状态、Schedules/Tasks/Agent Sessions 查询；
- `SandboxBrokerClient` 新增 `applySettings()`、`migrateNetworkMode()`、`detachSharedMountsPolicyOnly()`、
  `transferOutboxFile()`、`exportOutboxFile()` 与 shared resources 管理/文件写入/outbox publish 方法；
- `SHE_CLIENT_VERSION` 更新为 `0.1.6`。

### `@she/gateway-sdk 0.1.4`

- 依赖同步到本 release 的 `@she/protocol 0.1.4` / `@she/client 0.1.6`，无额外 wire 字段变更。

## 3. Release assets

```text
she-protocol-0.1.4.tgz
she-client-0.1.6.tgz
she-gateway-sdk-0.1.4.tgz
SHA256SUMS
```

SHA-256：

```text
6456df3b787dca58f83e7aaec8d03913ea7944615cfcee4dcde72fe87bcd6f40  she-protocol-0.1.4.tgz
ece643b6367fb1ed06f02cc218854ff1ef4e5b54eedd5a6aaeb56c4720e51cec  she-client-0.1.6.tgz
4268e11efc7aab893d8844d53ef95a7f6305bd474c1b855309628883254e65ea  she-gateway-sdk-0.1.4.tgz
```

## 4. 下游使用方式

GitHub Release 下载地址：

```text
https://github.com/pancong0711/she/releases/download/v0.1.6-packages.1/<asset>
```

可选依赖示例：

```json
{
  "optionalDependencies": {
    "@she/client": "https://github.com/pancong0711/she/releases/download/v0.1.6-packages.1/she-client-0.1.6.tgz",
    "@she/protocol": "https://github.com/pancong0711/she/releases/download/v0.1.6-packages.1/she-protocol-0.1.4.tgz"
  }
}
```

- 该 release 与 gateway.v1 既有必填字段兼容；下游可在下个 connector 版本中升级
  `package.json`、`pnpm-lock.yaml`、`compatibility.json` 的 pin 与 SHA-256；
- 尚未升级 pin 的 connector 仍可继续使用旧包与结构兼容层，不需要立即重装。

## 5. 构建与校验

```sh
pnpm build
pnpm pack:public
```

打包结果由 `scripts/pack-public-packages.mjs` 生成，`workspace:*` 依赖会改写为本次 release
对应的精确版本。发布前执行 `pnpm typecheck`、`pnpm test`、`pnpm security:check`、`pnpm notices:check`
与 `git diff --check`。

## 6. 兼容性说明

- 本次不修改 SQLite schema 或 gateway.v1 wire protocol 的既有必填字段；
- 新字段均为 additive optional；旧 connector 忽略未知字段即可继续工作；
- `@she/protocol` 从 `0.1.3` 升至 `0.1.4`，不会原地复用旧 semver。
