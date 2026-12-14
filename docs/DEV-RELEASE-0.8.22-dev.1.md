# SHE dev release 0.8.22-dev.1 / core 0.4.19-dev.1

> Channel: `dev`
> Companion: `0.8.22-dev.1`
> Core: `0.4.19-dev.1`
> 主题：Team 工具分级与 Worker→Coordinator 协作

## 本版重点

### 1. Team 工具三级策略

Sandbox/Agent 新增：

```text
teamToolsPolicy: none | worker | coordinator
```

- `none`：不向 runtime 注入 Team MCP；
- `worker`：可回复 Coordinator、读取自己的消息和任务，不能协调或委派；
- `coordinator`：完整 Team MCP。

`canCoordinate` 不再简单等同于 `teamTools=full`，只有 coordinator 策略才能获得协调能力。

### 2. Worker→Coordinator 协作

- Worker 可调用 `team_send_message` 给当前 Coordinator；
- Worker 可 `team_reply_message` 回复 Coordinator；
- Worker 仍不能联系其他 Worker、群发、委派、取消、联邦或审批决定；
- Coordinator 仍可向 Worker 发消息、分配任务；
- Worker 不需要 Team 工具也能接收 task/mailbox prompt。

### 3. User Connector Direct Worker

User Connector 现在允许：

```text
teamToolsPolicy=worker
```

不再要求 `teamTools=none`。这样 User Worker 可以向 Coordinator 申请文件、请求 shell/bash 审批、反馈阻塞。

### 4. User escalation

新增：

```text
team_escalate_to_coordinator
```

生成 `user.escalation` 消息，携带 summary、needsOwner、sourceTaskId 和原文。Owner 可在 Team 消息与审计中查看，并由 Coordinator 决定是否进一步转发/处理。

### 5. UI

- Sandbox 创建表单新增 Team 工具策略；
- Sandbox 卡片显示策略；
- Agent Capability Matrix 显示 Worker/Coordinator Team 工具；
- HelpPanel 补充 Worker→Coordinator 协作说明。

## 验证

```text
pnpm typecheck                    ✓
pnpm test                         ✓ 179 files / 859 tests
notices:check                     ✓
release hygiene                   ✓
```

## 升级说明

- 新 Sandbox 默认 `teamToolsPolicy=worker`；
- 旧 Sandbox 未设置策略时按 `coordinator` 兼容；
- User Connector 可直接绑定 worker 策略 Agent；
- 若 Worker 需要 shell/bash 审批，Coordinator 仍需具备有效 ApprovalGrant 和 Team 审批工具；
- Owner 推送目前先落在 Team 消息/审计，跨 Connector OwnerNotice 推送为后续增强。

## 产物校验值

```text
sha256 core:      cb655c4d598a3684f98dc0a2391dcd8426a7f0737da441d66712c6b2cba100c8
bytes core:       355029

sha256 companion: 0094eb9a7a1b5369b99f84d9d9790a7d2d1f8bd784b384ae95d6c771696d73ce
bytes companion:  1738590

sha256 launcher:  ce8f843be06cc54919ef03b1794254a29243203a83e8d89c50307da8e3b286ef
bytes launcher:   36006

buildId:          20261214145641
source commit:    37ff277bb48a453b6794efed06c19e8a8ebc6aa0
```
