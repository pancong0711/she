# 任务单：Coordinator 切换、消息目标刷新与协作会话轮换

> 日期：2026-12-16
> 状态：已完成，随 dev 版本发布
> 关联：
> - `docs/20261216-任务-AgentRole收敛与Team协调权限统一.md`
> - `docs/FLAT-TEAM-DYNAMIC-COORDINATOR.md`
> - `docs/20261216-规划-人机小团队后续阶段与发布边界.md`

## 1. 目标

Coordinator 切换后不仅要立即更新服务端授权，还要避免旧模型会话继续沿用旧角色、旧 Coordinator ID 与旧消息线程：

1. 旧 Coordinator 立即失权，新 Coordinator 立即生效；
2. Worker 发消息不再依赖模型缓存的旧 Coordinator ID；
3. 旧 Coordinator 线程回复明确失败并引导重新发送；
4. 切换时检查活跃委派任务与进行中的 Agent turn；
5. 旧 Team 协作会话标记 stale，下一次任务或 mailbox 投递自动开启新会话；
6. 新会话/邮箱 prompt 注入当前角色与当前 Coordinator。

## 2. 实施项

| ID | 工作项 | 状态 | 验收 |
|---|---|---|---|
| R1.1 | `AgentGroup.coordinatorEpoch` + SQLite v26；切换/清除/首次指定时递增并审计 | [x] | 重启持久化；事件含 epoch |
| R1.2 | 切换/清除前检查活跃 Team 任务、活跃 turn 与 busy session | [x] | 活跃时拒绝切换；完成后允许 |
| R1.3 | 切换时标记该 Team Topic 下成员旧协作会话 stale | [x] | transcript 保留；新任务/投递不复用 stale session |
| R1.4 | `team_send_message` 支持 `recipient: { kind: 'coordinator' }` | [x] | Worker 无需缓存旧 Coordinator ID；服务端实时解析 |
| R1.5 | 旧 Coordinator 线程回复 fail-closed | [x] | 返回明确 “Coordinator changed since message …” 错误 |
| R1.6 | TaskSubmission 复用会话时跳过 stale session 并懒创建新会话 | [x] | 旧 session 不删除；新任务得到新 session |
| R1.7 | CommunicationDeliveryWorker 投递前轮换 stale session，并支持新 session 创建 runtime session | [x] | 旧 mailbox 消息自动绑定新 session；prompt 注入新上下文 |
| R1.8 | Task 与 mailbox prompt 注入当前角色/Coordinator 与动态联系提示 | [x] | Worker 上下文包含 `recipient kind coordinator` 指引 |
| R1.9 | PWA / 文档说明与测试 | [x] | typecheck / test / pwa build 通过 |

## 3. 模型

```text
Coordinator 切换（无活跃任务/turn）
  ├─ AgentGroup.coordinatorEpoch += 1
  ├─ 服务端权限立即切换（TeamToolService / CoordinationService）
  ├─ 旧 Team 协作 AgentSession 标记 teamRoleStale:<teamId>=true
  ├─ 旧 session 保留用于历史/审计
  └─ 下一次任务或 mailbox 投递：
       stale? → 创建新 AgentSession → 注入新角色/当前 Coordinator
```

Worker 发送消息推荐：

```json
{
  "teamId": "team-alpha",
  "recipient": { "kind": "coordinator" },
  "kind": "coordination.notice",
  "text": "status update"
}
```

## 4. 非目标

- 不自动给所有 Agent 广播消息或唤醒空闲沙箱；
- 不删除旧会话/旧 transcript；
- 不重建 Sandbox；
- 不做 Coordinator 自动迁移旧任务树；
- 不实现跨 Team 会话轮换。

## 5. 验证

```text
pnpm typecheck     ✓
pnpm test          ✓ 183 files / 907 tests
pnpm pwa:build     ✓
```
