# 修复记录：User Connector 将 dsh-web 误判为 Coordinator

> 日期：2026-12-15
> 状态：已实施
> 关联版本：Companion `0.8.25-dev.1` / Core `0.4.22-dev.1`

## 1. 现象

保存 User Connector 时返回：

```text
User Connector dingtalk-owner 必须绑定不能协调或委派的 Worker Agent；
worker Team 工具策略允许回复 Coordinator。
```

即使绑定的是 `dsh-web-service` 这类明确不能协调的 runtime，也会被拒绝。

## 2. 根因

能力校验错误地把 `teamToolsPolicy === 'coordinator'` 当成了“具备协调能力”。

旧 Sandbox 没有显式 `teamToolsPolicy` 时，`sandboxTeamToolsPolicy()` 会按兼容规则回退：

```text
agentRole=worker      -> worker
其他/未设置角色       -> coordinator
```

`dsh-web-service` 使用 dsh runtime，但没有 host-mediated Team MCP：

```text
canCoordinate = false
teamTools     = none
teamToolsPolicy = coordinator（仅部署意图 / 旧配置回退）
```

因此有效能力是 **Direct Worker**，但旧校验仍因为 policy 字段拒绝保存。
该问题同时存在于：

- PWA User Connector 保存校验；
- Connector Registry 保存校验；
- GatewayPrincipalResolver 的 user-bound Agent 校验；
- UserAgentGrant 的目标 Agent 校验。

## 3. 修复

新增统一能力判断：

```ts
hasEffectiveCoordinatorCapability(profile)
  = profile.canCoordinate || profile.teamTools === 'full'
```

所有 User Connector / external user 绑定校验改为使用有效能力，不再单独检查
`teamToolsPolicy`。

修复后：

- `dsh-web-service` 可以作为 User Connector 的 Direct Worker；
- `canCoordinate=true` 或 `teamTools=full` 的 Agent 仍会被拒绝；
- 显式 `teamToolsPolicy=worker` 的 Worker 继续允许；
- 旧 `teamToolsPolicy=coordinator` 但 `teamTools=none` 的兼容 Sandbox 不再误伤；
- 如果将来 runtime 真正获得完整 Team MCP，能力 profile 会重新计算，届时再按有效能力拒绝。

## 4. 代码变更

- `apps/control-plane/src/agent-runtime/agent-capability-profile.ts`
  - 新增 `hasEffectiveCoordinatorCapability()`。
- `apps/control-plane/src/gateway-principal-resolver.ts`
  - user-bound Agent 校验使用有效能力。
- `apps/control-plane/src/user-agent-grant-service.ts`
  - external user 目标 Agent 校验使用有效能力。
- `apps/control-plane/src/main.ts`
  - Connector registry 保存校验使用有效能力。
- `apps/pwa/src/components/GatewayPanel.vue`
  - User Connector 保存校验只拒绝 `canCoordinate` / `teamTools=full`。

## 5. 回归测试

- `agent-capability-profile.spec.ts`
  - dsh-web 旧 policy 回退为 coordinator，但有效协调能力仍为 false；
  - `hasEffectiveCoordinatorCapability()` 不把 policy 当成能力。
- `gateway-principal-resolver.spec.ts`
  - `teamToolsPolicy=coordinator + teamTools=none` 的 dsh-web Worker 可以作为 user connector 入口。
- `user-agent-grant-service.spec.ts`
  - 同一 profile 可以创建 external user direct grant。

验证：

```text
pnpm typecheck                    ✓
pnpm test                         ✓ 179 files / 865 tests
```

## 6. 结论

**不是 dsh-web-service 不能作为 Worker。** 它可以作为 User Connector 的
Direct Worker；它只是不能成为 Team Coordinator。此次修复纠正的是校验把
“部署策略字段”误当成“有效协调能力”的问题。

## 7. 第二轮审核补充

继续检查所有使用 `canCoordinate` / `teamToolsPolicy` 的路径后，补充修正：

1. 将 `hasEffectiveCoordinatorCapability()` 提升到 `@she/protocol`，
   control-plane 与 PWA 共用同一个判断，避免前后端再次漂移；
2. `ConversationEntryRouteService` 的 `team-coordinator` 校验也改为有效能力判断；
3. owner entry route 的运行时复验同样使用有效能力；
4. Teams / Conversation Route / TeamAuthorization 的 Coordinator 候选统一使用有效判断；
5. Gateway User Connector 下拉现在直接显示：

```text
team tools none / direct only
team tools readonly / direct only
team tools full / coordinator-capable
```

6. Sandbox 卡片把原始 `teamToolsPolicy` 标记为“策略字段”，并提示有效能力以 Agent 矩阵为准，
   避免把旧 dsh-web 的 legacy coordinator policy 误读成实际协调能力；
7. 修正残留文案：

- Owner Connector 不绑定 Coordinator Agent，而是绑定 Entry Agent；
- User Connector 的 Worker 可以使用 none / worker readonly Team 工具；
- `teamToolsPolicy=coordinator` 是部署意图字段，不等于有效协调能力。

8. PWA 保存校验增加 legacy 无 profile Agent 的 `worker` 角色校验，与后端保持一致。
