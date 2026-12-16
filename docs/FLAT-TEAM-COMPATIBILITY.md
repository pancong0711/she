# Flat Team 迁移与兼容矩阵

> 日期：2026-12-09
> 状态：Slice 5 兼容收口；2026-12-16 第一阶段权限收敛已更新
> 关联：`docs/20261209-规划-真正FlatTeam与动态Agent管理.md`
> 最新变更：`docs/20261216-任务-AgentRole收敛与Team协调权限统一.md`

## 1. 旧模型 → 新模型

| 旧模型 | 新模型 | 兼容策略 |
|---|---|---|
| `Agent.agentRole = secretary/worker/custom` | Agent 能力 profile + Team 内当前角色 | 字段 deprecated，仅作无 profile 旧数据兼容；新授权与 UI 不再依赖 |
| Connector 固定 `agentId` | Connector Group + `defaultAgentId` + `ConversationRoute` | 旧 `agentId` 作为 `defaultAgentId` alias |
| 一个 Bot ↔ 一个永久 Secretary | 任意 enabled Group Agent 可被 `/agent` 切换 | 旧 TeamGroup Secretary 自动迁移为初始 Coordinator grant |
| TeamGroup 全局 Secretary/Worker 层级 | `TeamGroup.coordinatorAgentId` + 能力 profile + `TeamLeadGrant` 权限上限 | 历史 Task 不改写；Task 级 coordinator 不再作为授权来源 |
| `/model` 只操作当前 Connector Agent | `/model` 当前会话 + `/model agent` Group Agent | owner/Group member 校验 |

## 2. TeamLeadGrant 迁移

启动 control-plane 时执行一次兼容扫描：

1. 找出 enabled、未归档且尚无 `coordinatorAgentId` 的 TeamGroup；
2. 若有历史 active TeamLeadGrant，把其 `leaderAgentId` 回填为 `AgentGroup.coordinatorAgentId`，不重复创建 grant；
3. 若没有 active grant，找到 enabled 且旧 `agentRole === 'secretary'` 的成员；
4. 若有多个，按 agentId 排序选择第一个并记录 warning；
5. 写入 `AgentGroup.coordinatorAgentId`，并创建 Team-scoped `TeamLeadGrant`（权限 delegate/cancel/message/federated）；
6. 写 `team_lead_grant.changed` 审计事件；
7. 不修改历史 Task/Communication。

没有旧 Secretary 且无历史 grant 的 TeamGroup 保持无 Coordinator；用户可以在 PWA Teams 中显式选择。新 Team 的第一个 coordinator-capable 成员加入后会自动成为初始 Coordinator。

## 2.1 新 Task 与兼容读取边界

- `Task.coordinatorAgentId` 仅作审计/归属，不再是 Team 授权来源；Root task 不再默认写入执行者。
- 历史 Task 中的 `coordinatorAgentId`/`agentId` 不再授予 Coordinator 工具权限；是否 Coordinator 只看 `TeamGroup.coordinatorAgentId` 与当前 Agent 能力。
- `TeamGroup.coordinatorAgentId` 是唯一身份权威；Team-scoped TeamLeadGrant 只限制 permissions/depth/fanout/expiry。

## 3. 历史 Task fallback

新 Task 正常写入：

```text
rootTaskId
coordinatorAgentId
```

旧 Task 若缺失：

```text
coordinator = Task.coordinatorAgentId
           ?? Task.agentId
           ?? Task.createdByAgentId
rootTask   = Task.rootTaskId
           ?? parentTask?.rootTaskId
           ?? parentTask?.id
           ?? Task.id
```

上述 fallback 仅用于任务树审计/展示投影。TeamToolService 授权不再使用 Task 级 coordinator 推导；旧任务只有当前 Team Coordinator 才可委派、取消或读取团队任务。

## 4. Connector 兼容

- 旧 registry 只有 `agentId`：parser 接受；解析时作为 `defaultAgentId`；
- 旧 registry 没有 `groupId`：legacy 单用户模式继续可运行，但 `/model agent` 跨 Agent 管理要求 Group；
- 新 PWA 保存时写入 `defaultAgentId`，旧 `agentId` 可保留一个兼容周期；
- Connector 默认 Agent 可编辑，不再创建后锁死。

## 5. ConversationRoute 兼容

- 首次普通消息或 `/submit` 后创建 route；
- 没有 route 时回退 Connector `defaultAgentId`；
- 没有 Connector 时继续使用 legacy SecretaryRoute/默认路由；
- 历史 Topic/AgentSession 不改写。

## 6. 仍然保留的 deprecated 字段

```ts
AgentInstanceView.agentRole?: 'secretary' | 'worker' | 'custom'
SandboxAgentRole = 'secretary' | 'worker' | 'custom'
```

原因：旧 Agent registration、旧 API clients 和旧 UI 兼容。新逻辑禁止用这些字段做授权判断。

## 7. 发布前检查清单

- [x] SQLite v21 migration 幂等；
- [x] 旧 Task 缺少 root/coordinator 时 fallback；
- [x] 旧 Connector `agentId` alias；
- [x] 旧 TeamGroup Secretary 自动生成 initial grant 并回填 `AgentGroup.coordinatorAgentId`；
- [x] 删除全局角色授权依赖；
- [x] ConversationRoute/动态 Coordinator/Work Queue/模型控制文档；
- [~] 真实飞书/钉钉多 Agent 切换真机 E2E；
- [~] 多 control-plane 实例的跨进程 Agent work lease。
