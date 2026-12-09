# Flat Team 迁移与兼容矩阵

> 日期：2026-12-09
> 状态：Slice 5 兼容收口
> 关联：`docs/20261209-规划-真正FlatTeam与动态Agent管理.md`

## 1. 旧模型 → 新模型

| 旧模型 | 新模型 | 兼容策略 |
|---|---|---|
| `Agent.agentRole = secretary/worker/custom` | Agent 通用身份 + scoped Coordinator 权限 | 字段 deprecated，继续只读；新授权不再依赖 |
| Connector 固定 `agentId` | Connector Group + `defaultAgentId` + `ConversationRoute` | 旧 `agentId` 作为 `defaultAgentId` alias |
| 一个 Bot ↔ 一个永久 Secretary | 任意 enabled Group Agent 可被 `/agent` 切换 | 旧 TeamGroup Secretary 自动迁移为初始 Coordinator grant |
| TeamGroup 全局 Secretary/Worker 层级 | Task 树 coordinator + TeamLeadGrant | 历史 Task 不改写；读取时 fallback |
| `/model` 只操作当前 Connector Agent | `/model` 当前会话 + `/model agent` Group Agent | owner/Group member 校验 |

## 2. TeamLeadGrant 迁移

启动 control-plane 时执行一次兼容扫描：

1. 找出 enabled、未归档的 TeamGroup；
2. 若已有 active TeamLeadGrant，跳过；
3. 找到 enabled 且旧 `agentRole === 'secretary'` 的成员；
4. 若有多个，按 agentId 排序选择第一个并记录 warning；
5. 创建 Team-scoped `TeamLeadGrant`，权限为 delegate/cancel/message/federated；
6. 写 `team_lead_grant.changed` 审计事件；
7. 不修改历史 Task/Communication。

没有旧 Secretary 的 TeamGroup 保持无 active Coordinator；用户可以后续在 PWA Teams 中手动选择。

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

TeamToolService/授权检查使用上述 fallback，因此旧任务仍可继续委派、读取和取消。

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
- [x] 旧 TeamGroup Secretary 自动生成 initial grant；
- [x] 删除全局角色授权依赖；
- [x] ConversationRoute/动态 Coordinator/Work Queue/模型控制文档；
- [~] 真实飞书/钉钉多 Agent 切换真机 E2E；
- [~] 多 control-plane 实例的跨进程 Agent work lease。
