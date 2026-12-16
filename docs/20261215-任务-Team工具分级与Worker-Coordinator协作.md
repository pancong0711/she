# 任务单：Team 工具分级与 Worker→Coordinator 协作

> 日期：2026-12-15
> 状态：已实施，待 dev 实机验证
>
> 2026-12-16 后续收敛：静态 `agentRole` 不再用于角色判定；`teamToolsPolicy` 只表达 Agent 的能力上限（none / worker / coordinator-capable）；Team 当前 Coordinator 由唯一的 `AgentGroup.coordinatorAgentId` 决定。详见 `docs/20261216-任务-AgentRole收敛与Team协调权限统一.md`。

## 1. 目标

修复“User Connector 的 Direct Worker 被强制要求 teamTools=none，导致 Worker 无法回复 Coordinator”的问题。

采用三级 Team 工具策略：

```text
none       完全隔离
worker     只能回复 Coordinator、读取自己的消息和任务
coordinator 完整协调工具
```

## 2. 核心原则

- `teamToolsPolicy` 与 `canCoordinate` 分离；
- Worker 可以有 Team 工具，但不能因此变成 Coordinator；
- Worker 可以回复 Coordinator，不能联系其他 Worker；
- Coordinator 可以向 Worker 发消息、分配任务；
- Worker 不需要 Team 工具也能接收 task/mailbox prompt；
- Team 工具开关必须在 runtime 注入层生效，不能只改 UI；
- User Connector 允许 `teamToolsPolicy=worker`，拒绝 `coordinator`。

## 3. 实施项

| ID | 任务 | 状态 | 验收 |
|---|---|---|---|
| W1.1 | Protocol 增加 `teamToolsPolicy` | [x] | none/worker/coordinator |
| W1.2 | Capability profile 区分 teamTools 与 canCoordinate | [x] | worker→readonly + canCoordinate=false |
| W1.3 | Broker 持久化/校验 Sandbox teamToolsPolicy | [x] | create/list 保留策略 |
| W1.4 | PWA Sandbox 创建增加 Team 工具策略 | [x] | 默认 worker；可显式 none/coordinator |
| W1.5 | AgentRuntimeManager 按策略注入 hostTools/teamTools | [x] | none 不注入；worker/coordinator 注入 |
| W1.6 | User Connector 允许 worker Team 工具策略 | [x] | canCoordinate=false 即可绑定 |
| W1.7 | 禁止 Worker 列出全部团队成员 | [x] | list_members coordinator-only |
| W1.8 | 新增 `team_escalate_to_coordinator` | [x] | user.escalation 消息 |
| W1.9 | Worker→Worker 继续 fail-closed | [x] | 既有测试 |
| W1.10 | Worker reply Coordinator 回归 | [x] | 既有测试 + capability 测试 |
| W1.11 | UI 显示 Team 工具策略 | [x] | Capability Matrix / Sandbox card |
| W1.12 | 文档与 dev release | [x] | 本任务单与 release note |

## 4. 消息语义

- `team_send_message`：Worker 只能发给当前 Coordinator；
- `team_reply_message`：Worker 可回复原 Coordinator 消息；
- `team_escalate_to_coordinator`：User-origin 请求的专用升级路径，生成 `user.escalation`；
- `needsOwner=true` 时在消息正文中标记，Owner 可在 Team 消息/审计中查看；
- 后续可扩展 OwnerNotice 推送与摘要/原件附件。

## 5. 非目标

- 不开放 Worker→Worker 横向消息；
- 不把 Worker 的 Team 工具变成 Coordinator 权限；
- 不自动给 Owner 发跨 Connector 推送（本轮先落入 Team 消息与审计）。
