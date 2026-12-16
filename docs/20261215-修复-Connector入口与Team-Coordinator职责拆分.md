# 修复记录：Connector 入口与 Team Coordinator 职责拆分

> 日期：2026-12-15
> 状态：已实施
> 版本：Companion `0.8.24-dev.1` / Core `0.4.21-dev.1`
>
> 2026-12-16 后续收敛：Team Coordinator 的唯一权威字段已收敛为 `AgentGroup.coordinatorAgentId`；Team-scoped `TeamLeadGrant` 只保留权限/深度/fanout 策略，`CoordinationService`、Federation、backup 与 Gateway 视图均改为使用该字段。详见 `docs/20261216-任务-AgentRole收敛与Team协调权限统一.md`。

## 1. 问题

旧实现把三个不同层面的概念混在一起：

```text
Connector defaultAgentId  = 这个 bot 默认把消息交给谁
TeamLeadGrant.leaderAgentId = 这个 Team 谁有权协调成员
ConversationEntryRoute.mode = 当前会话是否以 team-coordinator 模式进入
```

具体表现为：

1. Gateway 把 owner connector 的默认 Agent 叫 “Coordinator Agent”，并强制要求
   `canCoordinate=true`；
2. Teams 又独立设置 `TeamLeadGrant`，但创建授权时只校验成员身份，不校验协调能力；
3. Gateway 与 Teams 之间没有一致性校验，可能出现：

```text
Connector 入口 Agent = A
Teams Coordinator     = B
```

4. `/connect` 写 `ConversationEntryRoute`，`/agent <id>` 写
   `ConversationRoute.activeAgentId`，两套路由语义重叠；
5. 旧版 `legacy-grant` 仍允许同一个 bot 同时作为 owner 和 user 渠道；
6. Gateway 的高级入口路由允许创建任意 coordinator-capable Agent 的
   `team-coordinator` 模式，即使它不是 Teams 当前 Coordinator。

## 2. 收敛后的模型

### 2.1 Connector：只管渠道和入口 Agent

```text
Connector
  accessRole: owner | user
  ownerPlatformUserId（owner 必填，user 禁止）
  allowedPlatformUserIds（user allowlist 必填）
  defaultAgentId / Entry Agent
  groupId?
```

规则：

- 一个 bot/app 对应一个 Connector；
- 一个 Connector 只承担 owner 或 user 一种访问角色；
- Owner Connector 的 Agent 候选只要求 `canBeEntry`，不要求 `canCoordinate`；
- User Connector 仍只允许无协调/委派能力的 Direct Worker Agent；
- Owner Connector 不得使用已被 user 独占绑定的 Agent；
- 旧版 owner/user 混合模式只允许已有 Connector 兼容保存，PWA 不再允许新建。

### 2.2 TeamGroup：Team Coordinator 的唯一权威

```text
TeamLeadGrant
  scope: team
  leaderAgentId
  permissions
```

规则：

- 每个 TeamGroup 同时最多一个 active Team Coordinator；
- Coordinator 必须是 Enabled Team 成员；
- 有 capability profile 时，必须满足：

```text
canCoordinate = true
teamTools = full
```

- 无 capability profile 的旧 Agent 仅允许 legacy `secretary` 角色兼容；
- Teams 页面负责设置/撤销 Coordinator；
- Gateway 只读展示当前 Team Coordinator，不在 Connector 卡片中重复设置。

### 2.3 Conversation Route：入口切换，不是 Coordinator 授权

```text
ConversationEntryRoute
  connectorId + platformUserId + conversationId
  entryAgentId
  mode: direct | team-coordinator
```

规则：

- `team-coordinator` 模式必须指向该 Connector 所属 Team 的当前 active Coordinator；
- 其他 Agent 只能使用 `direct` 模式；
- `/connect <agent-id>` 是 owner 切换当前会话 Entry Agent 的标准命令；
- `/agent <agent-id>` 保留为兼容别名，并走同一条 owner entry route；
- `/agent new <agent-id>` 保留为“切换并新建 AgentSession”的高级路径；
- 所有入口切换只影响当前会话，不修改 TeamLeadGrant。

## 3. 代码变更

### Control Plane

- `apps/control-plane/src/team-lead-grant-service.ts`
  - 增加 Coordinator 能力校验；
  - 增加每个 TeamGroup 只能有一个 active Coordinator 的校验。
- `apps/control-plane/src/conversation-entry-route-service.ts`
  - 新增 `assertTeamCoordinator` 依赖；
  - `team-coordinator` route 创建/更新时校验真实 Team Coordinator。
- `apps/control-plane/src/main.ts`
  - Owner Connector 保存不再要求 `canCoordinate`；
  - 增加 Owner Connector 的 exclusive Agent 冲突校验；
  - owner 入口切换只接受 `canBeEntry` Agent；
  - route mode 根据当前 Team Coordinator 派生；
  - 注入 Team Coordinator 校验。
- `apps/control-plane/src/command-service.ts`
  - `/connect` 为权威 entry 切换命令；
  - `/agent <id>` 兼容映射到 owner entry route；
  - `/agent new <id>` 保留高级新建 Session 路径；
  - 帮助与回执明确“不修改 Team Coordinator”。

### PWA

- `apps/pwa/src/pages/TeamsPage.vue`
  - Coordinator 候选按 `canCoordinate + teamTools=full` 过滤；
  - 显示当前 Coordinator 能力失效提示；
  - 明确 Coordinator 与 Connector Entry Agent 的区别。
- `apps/pwa/src/components/GatewayPanel.vue`
  - “Coordinator Agent” 改名为 “Entry Agent”；
  - Owner Agent 候选改为 `canBeEntry` 且排除 user 独占 Agent；
  - 只读展示 Team Coordinator；
  - 禁止新建 legacy 混合 Connector。
- `apps/pwa/src/components/ConversationRoutesPanel.vue`
  - 术语改为 Entry Agent；
  - 说明 `team-coordinator` 必须匹配 Teams 当前 Coordinator。
- `apps/pwa/src/components/HelpPanel.vue`
  - 更新 Owner/User、Entry Agent、Team Coordinator 与 `/connect` 说明。

## 4. 兼容性

- Schema 不变：仍使用 `defaultAgentId` 作为 Connector Entry Agent 字段；
- `agentId` 继续作为 legacy alias；
- 已有 `legacy-grant` Connector 可以继续加载和保存，但不能新建；
- 没有 capability profile 的旧 Agent 仍可通过 legacy `secretary` 角色成为 Coordinator；
- 已有 `team-coordinator` Entry Route 若指向非当前 Coordinator，会在下一次校验或更新时返回冲突；
- 已有 active Team Coordinator 不需要迁移，除非其能力不再满足要求，此时 Teams 页面会提示撤销后重配。

## 5. 非目标

- 本轮不删除 `TeamLeadGrant`、`UserAgentGrant`、`ConversationEntryRoute` 数据表；
- 本轮不重命名内部 `secretary` 兼容类型；
- 本轮不实现 Team Coordinator 的远程聊天命令；Coordinator 变更仍通过 Teams 管理面显式操作；
- 本轮不重构 task-scoped coordinator 语义。

## 6. 验证

```text
pnpm typecheck                    ✓
pnpm test                         ✓ 179 files / 863 tests
pnpm notices:check                ✓
pnpm security:check               ✓
```

重点回归：

- 非 Coordinator 能力成员不能设为 Coordinator；
- 同一 Team 不能存在两个 active Coordinator；
- Owner Connector 可以绑定 `canBeEntry` 但非 Coordinator 的 Agent；
- `team-coordinator` Entry Route 必须匹配当前 Team Coordinator；
- `/connect` 切换入口不会修改 Team Coordinator；
- `/agent <id>` 兼容别名与 `/connect` 使用同一套校验。
