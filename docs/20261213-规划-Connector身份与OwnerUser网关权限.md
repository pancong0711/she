# 规划：Connector 身份、Owner/User 网关权限与小团队接入模型

> 日期：2026-12-13
> 状态：设计规划基线，待按任务切片实施
> 当前主线：少量人类 + 适量 Agent 的扁平小团队
> 关联：
> - `docs/20261213-设计-人机小团队能力矩阵与SHE入口路由.md`
> - `docs/20261213-审核-PWA-Grant整合与Team工作台.md`
> - `docs/20261213-需求-SHE-Connector与Secretary绑定模型.md`
> - `docs/20261213-说明-AgentGroup命令与聊天会话语义.md`

## 0. 结论

1. **Bot 不是 Owner。** Bot/Connector 是渠道身份；Owner 是通过该渠道发消息的平台用户之一。
2. **Connector 凭据只证明 Connector 的控制权，不证明 inbound 发送者的身份。**
3. Owner 和 User 都通过 Gateway 连接 SHE 时，角色由以下信息共同决定：

```text
connectorId
+ connector.ownerPlatformUserId
+ inbound actor.id
+ UserAgentGrant
+ ConversationRoute
```

4. Connector 设置中应显式记录：

```text
ownerPlatformUserId
allowUserAccess
owner default entry Agent（现有 agentId）
```

5. 同一个 Bot 可以同时承载 Owner 和 User：
   - `actor.id === ownerPlatformUserId` -> owner gateway principal；
   - 其他 actor -> 必须存在有效 UserAgentGrant，才成为 user principal；
   - 无 grant / actor 不匹配 -> fail-closed。
6. Owner 和 User 的 Gateway 权限不同：

```text
Owner via Gateway
  - 可以选择/连接任意未被 user 独占的 Agent
  - 可以提交任务、使用 owner 级会话命令
  - 不能获得 PWA/control-plane 的全部管理 API 权限

User via Gateway
  - 只能连接 owner 分配的一个 entry Agent
  - 不能切换 Agent
  - 不能查看整个 TeamGroup
  - 不能向其他 Agent 分发任务
  - 不能管理 Connector/Grant/Route

Owner via PWA
  - 完整管理面
  - 仅本机/SSH -L 访问，不要求 SHE 账号密码
```

7. **不新增独立 Owner/User 设置区。** Owner/User 相关配置放在每个 Connector 卡片内：
   - Owner platform user ID；
   - 是否允许 user access；
   - owner 默认 entry Agent；
   - 用户访问 route / UserAgentGrant 列表。

## 1. 身份层次

```text
Connector / Bot
  - 渠道凭据、进程、平台连接
  - 不代表人类角色

Platform Actor
  - connector 上报的 actor.id，例如飞书 open_id / 钉钉 staff id
  - 是平台侧人类身份的事实来源

SHE Principal
  - owner gateway principal
  - user gateway principal
  - 由 connector 配置 + actor.id + grant 解析

SHE Agent
  - entry agent / coordinator / worker
  - 是执行者，不是人类角色
```

因此：

```text
Bot != Owner
Bot credential owner != message sender
Connector owner != platform actor owner
```

## 2. 同一个 Bot 上 Owner 和 User 的识别

### 2.1 Connector 新增字段

建议 Connector 增加：

```ts
interface ConnectorAccessConfig {
  /** Owner 在该平台上的用户 ID；owner-capable bot 必填，user-only bot 可留空。 */
  readonly ownerPlatformUserId?: string
  /** 是否允许 owner 之外的 user 使用该 Bot。 */
  readonly allowUserAccess: boolean
}
```

保留现有 `agentId` 作为：

```text
Owner 的默认 entry Agent / fallback
```

User 的目标 Agent 不放在 Connector 上，而放在 UserAgentGrant + ConversationRoute：

```text
UserAgentGrant:
  principalId + connectorId + agentId + mode

ConversationRoute:
  connectorId + platformUserId + conversationId -> entryAgentId
```

### 2.2 入站解析算法

```text
1. 根据 connectorId 找到 Connector
2. 校验 Connector enabled
3. 读取 inbound actor.id
4. 如果 connector.ownerPlatformUserId 存在且 actor.id == ownerPlatformUserId:
     principal = owner gateway principal
5. 否则如果 connector.allowUserAccess == true:
     grant = find active UserAgentGrant(actor.id, connectorId)
     如果没有 grant -> reject
     如果有 grant:
       principal = user gateway principal
       boundAgentId = grant.agentId
6. 否则 reject
7. 解析 ConversationRoute:
     owner: 可以使用 owner route / 选择任意未被 exclusive user 占用的 Agent
     user: route 必须存在且 entryAgentId == grant.agentId
8. 进入消息/命令处理
```

关键规则：

- actor.id 不匹配 owner 且没有 active grant -> 403；
- user 的 route 与 grant agent 不一致 -> 409；
- owner 不能直接连接被 user exclusive 占用的 Agent；
- user 不能切换 Agent；
- 所有拒绝都写审计事件。

## 3. Owner/User 权限矩阵

| 能力 | Owner via PWA | Owner via Gateway | User via Gateway |
|---|---:|---:|---:|
| 管理 Connector | ✓ | ✗ | ✗ |
| 管理 Agent/TeamGroup | ✓ | ✗ | ✗ |
| 创建/撤销 Grant | ✓ | ✗ | ✗ |
| 查看整个 TeamGroup | ✓ | 可选/受限 | ✗ |
| 选择目标 Agent | ✓ | ✓（非 exclusive） | ✗ |
| 固定连接一个 Agent | 可选 | 可选 | ✓ |
| 提交任务 | ✓ | ✓ | ✓（仅 bound agent） |
| 分发团队任务 | ✓ | 通过 coordinator Agent | ✗ |
| 切换模型 | ✓ | ✓（owner route） | 受限/默认关闭 |
| 管理 Session | ✓ | 仅自己的 Topic/Session | 仅自己的 Topic/Session |
| 管理 Route | ✓ | 自己的 route | ✗ |

Owner via Gateway 的权限应该是“owner conversation privileges”，不是完整 admin plane。

## 4. Agent 的 exclusive user association

当 user 被固定到一个 Agent 后，应避免 owner 直接与该 Agent 共用会话/workspace。

建议引入：

```ts
interface AgentUserAssignment {
  agentId: string
  principalId: string
  connectorId?: string
  exclusive: boolean
  createdAt: number
}
```

MVP 可以先由 UserAgentGrant 的 `exclusive: true` 表达：

- 一个 user 在一个 connector 下最多一个 active exclusive grant；
- 该 grant 的 agentId 形成 exclusive assignment；
- owner 不能为同一 agent 建立 direct conversation route；
- owner 仍可以通过 Team/Task 管理该 Agent，但不复用 user session/workspace；
- 如需共享，必须使用不同 Agent/Sandbox，或未来显式 shared-agent policy。

## 5. Connector 卡片 UI 建议

每个 Connector 卡片内：

```text
Connector
  - channel / label / envFile / status
  - App ID / Secret 配置
  - Owner platform user ID   [必填]
  - Allow user access        [checkbox]
  - Owner default entry Agent
  - 启停 / 重启 / 日志

  用户访问（allowUserAccess=true 时展开）
    - Platform user ID
    - Bound entry Agent
    - Mode: direct（MVP 默认）
    - UserAgentGrant 状态
    - ConversationRoute 列表
    - 创建 / 撤销
```

不新增独立顶级 ConversationRoutes / UserAgentGrant 卡。

### 5.1 文案边界

必须明确写：

> Bot 是渠道，不是 Owner。Owner 是此 Connector 中配置的 `ownerPlatformUserId` 对应的平台用户。
> Bot 的 App ID/Secret 只能证明 Connector 配置权，不能证明消息发送者身份。
> 其他平台用户必须存在有效 UserAgentGrant 才能使用该 Bot。

## 6. 代码结构调整

### 6.1 protocol

- `ConnectorInstanceView` 增加：
  - `ownerPlatformUserId?: string`
  - `allowUserAccess?: boolean`
- 可增加 view：

```ts
type GatewayPrincipalKind = 'owner' | 'user'
interface GatewayAccessContextView {
  principalId: string
  connectorId: string
  kind: GatewayPrincipalKind
  boundAgentId?: string
  grantId?: string
}
```

- `UserAgentGrantView` 增加 `exclusive?: boolean`（或后续独立 AgentUserAssignment）。

### 6.2 core

- 可选新增 `AgentUserAssignment` / repository；
- 或先扩展 UserAgentGrant：
  - `exclusive`
  - 每个 principal + connector 只允许一个 active grant。

### 6.3 connector-registry

- parser 支持 `ownerPlatformUserId` / `allowUserAccess`；
- 全局校验：
  - 最多一个 owner platform identity；MVP 如果 owner 只使用一个 bot，可直接限制一个 Connector 声明 owner；
  - ownerPlatformUserId 非空；
  - allowUserAccess 时必须有 ownerPlatformUserId；
- 不把 App Secret 写入 registry。

### 6.4 gateway principal resolver

新增独立模块：

```text
apps/control-plane/src/gateway-principal-resolver.ts
```

职责：

- 根据 connectorId + inbound actor.id 解析 owner/user；
- 校验 ownerPlatformUserId；
- 校验 UserAgentGrant；
- 返回 `GatewayAccessContext`；
- 不负责业务命令执行。

`GatewayMessageRoute` 扩展：

```ts
interface GatewayMessageRoute {
  agentId?: string
  workspaceKey?: string
  routeId?: string
  access?: GatewayAccessContext
}
```

### 6.5 command-service

当前 `/agent`、`/model agent`、`/session`、`/model`、`/submit` 等命令没有 principal 概念。需要增加命令级授权：

```ts
interface CommandAuthorization {
  canSelectAgent: boolean
  canListTeam: boolean
  canSwitchModel: boolean
  canManageSessions: boolean
  canSubmit: boolean
}
```

规则：

- owner gateway：`canSelectAgent=true`，可提交到选定 agent；
- user gateway：`canSelectAgent=false`，只能提交到 bound agent；
- `/agent`、`/model agent` 默认 owner-only；
- user 的 `/session`、`/model` 只能作用于自己的 bound agent；
- user 不能执行 `/route`、`/connect` 或任何 grant/connector 管理命令；
- 所有命令 handler 从统一 access context 读取权限，避免散落判断。

### 6.6 conversation-route-service

- owner route：
  - 可选择任意非 exclusive user Agent；
  - 不要求 UserAgentGrant；
- user route：
  - 必须匹配 active UserAgentGrant；
  - entryAgentId 必须等于 grant.agentId；
  - 不允许切换；
- 同一 user + connector 最多一个 active exclusive binding。

### 6.7 user-agent-grant-service

- 增加 exclusive 语义；
- 增加“每 user + connector 只能有一个 active exclusive grant”；
- 增加 owner 对 user 的绑定查询；
- 增加 revoke 后 route 失效策略；
- 增加 agent exclusive 冲突检查。

### 6.8 PWA GatewayPanel

- Connector 卡片增加 owner platform user id / allowUserAccess；
- 把 ConversationRoutesPanel 和 UserAgentGrant 移入 Connector 卡片；
- 不再保留独立顶级路由卡；
- 增加 owner-only 管理面提示；
- 增加 bot != owner 说明。

### 6.9 Companion

- Connector env 仍负责平台 allowlist；
- ownerPlatformUserId 可存 registry（非 secret）；
- Connector 状态展示 owner binding 是否有效；
- 不新增 SHE 账号/密码；
- 不改变 connector process 生命周期。

## 7. 迁移与兼容

- 现有 Connector 没有 `ownerPlatformUserId`：
  - 启动时保持旧 fixed-agent 模式；
  - PWA 显示 warning，要求 owner 补填；
  - 在补填前不开放 user access。
- 现有 `connector.agentId` 保留为 owner default entry agent；
- 现有 ConversationRoute 如果没有 UserAgentGrant：
  - 旧数据保留；
  - 新消息按兼容策略处理或要求补 grant；
  - 推荐迁移时自动补 grant 或标记 stale。
- UserAgentGrant 新增 `exclusive` 默认 false；
- 不改变平台 Secret 边界。

## 8. 验收测试

必须覆盖：

1. 同一 Bot，owner actor.id -> owner principal；
2. 同一 Bot，user actor.id 且有 grant -> user principal；
3. 同一 Bot，未知 actor.id -> reject；
4. owner actor.id 错误 -> reject；
5. user 尝试选择/切换 Agent -> reject；
6. user 尝试 `/agent` / 团队分发命令 -> reject；
7. owner 可连接任意非 exclusive Agent；
8. owner 连接 exclusive user Agent -> reject；
9. owner 不能通过 gateway 调用 Connector/Grant 管理 API；
10. PWA loopback 管理面仍 owner-only；
11. 撤销 grant 后 user 消息立即 fail-closed；
12. exclusive assignment 跨重启持久化。

## 9. 任务拆分

- T9.11 Connector access config：ownerPlatformUserId / allowUserAccess；
- T9.12 GatewayPrincipalResolver：同 bot owner/user 识别与 fail-closed；
- T9.13 Command authorization：owner/user 命令权限矩阵；
- T9.14 Owner target selection：owner 可切换目标 Agent，但必须新建 Topic/Session；
- T9.15 User exclusive binding：一个 user 固定一个 Agent，owner 不能直接复用；
- T9.16 Connector 卡片 UI 整合：route/grant 归入 Connector，移除独立卡；
- T9.17 迁移兼容：旧 Connector 无 owner ID 的 warning/补全流程；
- T9.18 端到端测试：同 bot owner/user、grant 撤销、exclusive 冲突、PWA owner-only。

## 10. 实施记录

### 2026-12-13：Connector Owner/User 基础切片

已完成：

- `ConnectorInstanceView` 增加 `ownerPlatformUserId` / `allowUserAccess`；
- connector registry parser：
  - owner id 非空校验；
  - allowUserAccess 必须有 owner id；
  - MVP 最多一个 Connector 声明 owner identity；
- `GatewayPrincipalResolver`：
  - 同一 bot 按 `actor.id === ownerPlatformUserId` 识别 owner；
  - 其他 actor 必须有 active exclusive UserAgentGrant；
  - user-bound Agent 必须 enabled、canBeEntry、canCoordinate=false、teamTools=none；
- UserAgentGrant：
  - 增加 `exclusive`；
  - external user 只允许 direct mode；
  - 每 user + connector 最多一个 active exclusive binding；
  - 拒绝 coordinator-capable Agent 作为 external user target；
- ConversationRoute：
  - owner route 不需要 UserAgentGrant；
  - user route 必须匹配 exclusive grant 的 agent；
  - owner 不能直接 route 到 exclusive user Agent；
- Gateway command authorization：
  - user 不能执行 `/agent` / `/model agent`；
  - user 的提交目标由 grant + route 决定；
- PWA GatewayPanel：
  - Connector 卡片增加 Owner platform user ID 和 allowUserAccess；
  - 用户访问 / UserAgentGrant / ConversationRoute 移入对应 Connector 卡片；
  - 移除独立 ConversationRoutesPanel 顶层卡；
  - 增加 “Bot 是渠道，不是 Owner” 文案；
- 测试：
  - same-bot owner/user resolver；
  - unknown actor fail-closed；
  - user access disabled fail-closed；
  - coordinator-capable user target 拒绝；
  - command user denial；
  - connector owner config parser；
  - 全量 Vitest 156 files / 747 tests；
  - control-plane `tsc -b` 与 PWA `vue-tsc` 通过。

未完成：

- Owner gateway 的 `/connect` / `/agent use` 目标选择命令；
- User 的 `/session` / `/model` 细粒度权限仍可继续收紧；
- 旧 Connector 无 owner id 的 UI warning/补全引导；
- 多 Connector 同 owner 的 canonical owner principal 映射；
- 真正端到端 Docker/Gateway E2E。

### 2026-12-13：PWA IA 与 owner gateway routing

- 新增 `AuthorizationsPage`，合并 ApprovalGrant / TaskExecutionGrant / WorkerGrant 三类长期授权入口；
- 旧 `#/grants`、`#/execution-grants` 深链重定向到 `#/authorizations`；
- Team 卡继续保留团队作用域授权摘要，不复制全局授权中心；
- 新增 owner-only `/connect` 与 `/connect <agent-id>`：
  - owner 列出可路由的非 exclusive entry Agent；
  - 选择后写入 ConversationRoute；
  - user principal 被明确拒绝；
- 新增 CLI `she help`，说明 CLI/PWA 都是 control-plane 客户端；
- HelpPanel 增加 PWA/CLI/API 边界、Owner/User/Connector、页面职责表；
- 新增 `docs/20261213-说明-PWA信息架构与CLI-API边界.md`；
- 验证：Vitest 156 files / 745 tests，control-plane tsc，PWA vue-tsc。

### 2026-12-13：User 命令权限与 user-only Connector

- user gateway principal 现在：
  - 不能 `/model`；
  - 不能 `/agent` / `/model agent`；
  - 不能 `/connect`；
  - `/list`、`/stop`、`/status`、`/cancel` 只允许访问自己 boundAgentId 的任务；
- UserAgentGrant 增加同一 Agent 的 exclusive 冲突校验，防止两个 user 共用一个 worker Agent；
- Connector 支持 user-only bot：
  - `ownerPlatformUserId` 可留空；
  - `allowUserAccess=true` 时只走 UserAgentGrant 路径；
  - PWA 显示 `user-only bot` / `access unconfigured` 状态；
- 测试：156 files / 747 tests。

