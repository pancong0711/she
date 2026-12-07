# Qoder bridge 边界与小型 A2A 团队 MVP

> 日期：2026-12-06
> 状态：Flat Team 管理面 MVP 已实现；A2A MCP tool 与 child task 委派仍待下一阶段
> 关联：`docs/20261202-设计-Tenant权限模型与Mailbox协作.md`、`docs/MULTI-AGENT-ROUTING.md`、`docs/SANDBOX-BROKER.md`、`docs/AGENT-RUNTIME-RECIPES.md`

## 1. 当前 Qoder bridge 的边界

当前 `@she/agent-qoder` bridge **只做 Qoder Agent Runtime 适配**：

```text
SHE control plane
  -> broker agent HTTP tunnel
  -> sandbox: she-qoder-bridge
       -> @qodercn-ai/qodercn-agent-sdk
       -> qoderclicn
       -> /workspace
```

它提供：

- health；
- Qoder session 创建/恢复；
- prompt；
- NDJSON/SSE 式事件流（当前为 NDJSON）；
- cancel；
- status；
- dispose；
- messages 历史；
- models 入口；
- 可选的权限交互；
- Qoder transcript 删除入口。

它**没有**提供：

- Team / Group；
- A2A 消息路由；
- delegate task；
- worker-to-worker 通信；
- mailbox；
- secretary 工具；
- 权限策略引擎。

因此：

> **bridge 是 Qoder 的 runtime adapter，不是 A2A/team adapter。**

A2A 能力必须来自 SHE 的 Team/Mailbox/Router/Policy 层，再由 bridge 以受控 MCP/tool 形式暴露给 Qoder。

## 2. 当前 A2A 相关进展盘点

### 2.1 已经有代码基础的部分

| 能力 | 状态 | 位置/说明 |
|---|---|---|
| sandbox inbox/outbox 文件交换 | 已有 | broker 固定目录与 `sendMessage` |
| actor 权限校验 | 已有 | `allowedCallers` / `allowedTargets` |
| sandbox→sandbox 消息投递 | broker primitive 已有 | `POST /v1/sandboxes/:name/messages` |
| worker/task 队列 | 已有 | TopicQueue、TaskRunner、Lane 并发 |
| agent registry/runtime driver | 已有 | host/sandbox agent 发现与路由 |
| interaction/approval | 已有基础 | gateway interaction、session transcript |
| 不同 agent runtime 的 adapter | 已有 | OpenCode/Qwen/dsh/Qoder(新) |
| 多 worker target 路由 | 部分已有 | Task target/lane |
| Team / Group 实体 | **没有** | 仍是设计稿 |
| mailbox 跨 team / tenant | **没有** | 仍是设计稿 |
| secretary/worker 角色 | **没有实体化** | 文档有角色语义，代码未统一建模 |
| delegation depth/fanout/budget | **没有** | `maxDelegationDepth` 只有协议字段，未见完整执行链 |
| secretary Team Tool | **没有** | 本轮未实现 |
| worker result 自动唤醒 secretary | **没有** | 结果事件存在，但没有 team 路由 |

结论：

> 当前实现到“broker 消息 primitive + task routing + agent registry”为止；完整 A2A/team/mailbox 仍然主要是设计。

### 2.2 设计稿中偏宏大的部分

`docs/20261202-设计-Tenant权限模型与Mailbox协作.md` 同时包含：

- owner/tenant/principal；
- public worker pool；
- worker access policy；
- secretary/worker 分离；
- mailbox；
- TaskSpec/TaskRun；
- integration worker；
- git/credential gateway；
- worker generation 升级；
- tenant 共享；
- 跨 scope mailbox。

这些方向长期合理，但如果第一版全部实现，范围过大，且会掩盖最小闭环的价值。

## 3. 建议收敛：3-4 agent、1-2 team 的星型 MVP

### 3.1 第一版拓扑

```text
Team A
  Secretary A
    ├─ Worker A1
    ├─ Worker A2
    └─ Worker A3
```

或最多两个 team：

```text
Team A: Secretary A + Worker A1/A2
Team B: Secretary B + Worker B1/B2
```

### 3.2 星型是队内默认

队内：

```text
secretary ↔ worker
```

- secretary 可以给 worker 发任务/消息；
- worker 只能把结果/问题/状态回给 secretary；
- worker 默认不能直接指挥其他 worker；
- 如果需要 worker-to-worker，必须显式增加 `allowedTargets` 并做策略校验。

### 3.3 跨 team 的“mesh”第一版不要做成全连接

你提到的“mesh 连接为跨 team 连接”可以作为长期方向，但第一版不建议让所有 agent 两两互通。

建议第一版：

```text
Team A Secretary ↔ Team B Secretary
```

只开放 secretary-to-secretary 的受限消息/摘要通道：

- info；
- question；
- digest；
- 明确审批后的任务转发（第二阶段）。

不要第一版就开放：

- worker A1 ↔ worker B1；
- 任意 agent 互相发现；
- 跨 team 自动 delegate；
- 跨 team 共享 workspace/artifact。

跨 team mesh 应该理解为“secretary 层的受控联邦”，不是“所有 worker 全连接”。

## 4. 小型团队 MVP 需要的最小数据模型

```ts
interface Team {
  id: string
  name: string
  secretaryAgentId: string
  createdAt: number
}

interface TeamMember {
  teamId: string
  agentId: string
  role: 'secretary' | 'worker'
}

interface Delegation {
  id: string
  teamId: string
  parentTaskId?: string
  fromAgentId: string   // secretary
  toAgentId: string     // worker
  childTaskId: string
  depth: number
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'
}
```

第一版可以不做完整 TaskSpec/TaskRun 重构，只在现有 Task 上加：

```text
teamId
secretaryAgentId
parentTaskId
delegationDepth
```

## 5. Secretary 与 Worker 的通信从哪里来

必须来自 SHE，不是 Qoder 内置团队直接拿 SHE 权限。

```text
Qoder Secretary Sandbox
  -> bridge 注册的 SHE Team MCP Tools
  -> SHE Team API
  -> Actor/Policy 校验
  -> Task/Queue/Message
  -> Worker Sandbox
```

建议第一版只暴露这些工具：

```text
team.list_members
team.delegate_task
team.get_task
team.read_result
team.send_message
team.cancel_child_task
```

不暴露：

```text
sandbox.create/start/stop/destroy
broker.exec
credential.*
model-proxy.admin
agent.registry.write
admin.*
```

第一版 secretary 不需要 `team.wait_task` 阻塞等待；推荐：

1. secretary 提交 child task 后立即返回用户；
2. worker 完成产生 task result 事件；
3. SHE 在安全边界内通知 secretary；
4. secretary 汇总给用户。

这也是为什么 secretary 需要**常驻或可恢复的 runtime session**。

## 6. dsh / OpenCode / Qoder 在团队中的角色

### 6.1 dsh + feishu4dsh 不是“worker 专用”

`feishu4dsh` 是**外部 connector**，不应当是 secretary 或 worker agent 本身：

```text
Feishu/DingTalk
  -> connector（sandbox 外，持有 App Secret）
  -> SHE Gateway
  -> secretary/worker sandbox
```

`dsh` 是 agent。`dsh-web-service` 是给 dsh 提供 HTTP/SSE/session/prompt/event/control 的服务适配层，它既可能服务 worker，也可能服务 secretary。它本身不决定角色。

但当前 SHE 的 dsh driver 是 headless one-shot，不适合作为长期 secretary：

- 不能保持 live session；
- 不能运行中接收 worker 结果；
- cancel/stream 能力弱；
- 每次 prompt 重新启动进程。

因此：

- 做 worker：one-shot 足够。
- 做 secretary：需要 resident session，必须使用 dsh-web-service/ACP/其他长连接桥，或者先用 OpenCode/Qoder bridge。

### 6.2 Connector 与 agent runtime 要分开

```text
用户入口：Feishu/DingTalk/Web/PWA
  -> connector
  -> SHE gateway
  -> secretary agent runtime
```

不要：

```text
Feishu -> 直接连接某个 secretary 容器的 web-service
```

否则 connector secret、路由、审计、workspace 隔离都会落到 agent sandbox。

### 6.3 Worker 是否要唤醒 secretary

建议不要让 worker 直接调用 secretary 的 web-service。

正确方式：

```text
worker
  -> 写 outbox / task result
  -> broker/control-plane 收集
  -> SHE 的 team event router
  -> secretary runtime 的下一次消息/事件
```

这要求 secretary runtime 能接收异步事件：

- OpenCode HTTP：有 session/prompt/interrupt，需要 SHE 决定如何注入 result；
- dsh-web-service：若支持 session/message API 可用；
- Qoder bridge：需要增加稳定的“事件注入/续接 prompt”路径，或由 SHE 在 worker 完成后调用 secretary 的 prompt 工具。

## 7. Qoder 作为 secretary 的额外条件

Qoder bridge 当前可以承担：

- Qoder session；
- prompt/stream；
- resume；
- cancel；
- interaction。

后续还需要：

1. **Team Tool MCP server**
   - 把 `team.*` 工具注册进 Qoder session；
   - 工具调用通过 SHE 窄 API；
   - 不让 Qoder 直接调用 control-plane admin。

2. **异步 worker 结果注入**
   - worker 完成后，由 SHE 调 secretary 的 runtime，把结构化 result 作为事件/消息传入；
   - 不让 worker 直接访问 secretary 端口。

3. **secretary 常驻/可恢复**
   - 至少支持 resume 或 live session；
   - 否则用户和 worker 事件到达时 secretary 不在线。

4. **secretary capability**
   - team scope；
   - allowed workers；
   - max depth/fanout/budget；
   - audit。

## 8. 小型团队的权限底线

第一版建议：

```text
Secretary capability:
  team:read
  team:delegate
  team:message
  team:read_result
  team:cancel_own
  allowedTargets: workers in same team
  maxDelegationDepth: 1
  maxFanout: 3
  maxConcurrentChildTasks: 2
  expiresAt: bounded

Worker capability:
  task:read_own
  task:write_result
  message:reply_to_secretary
  allowedTargets: secretary only
```

禁止第一版：

- worker 直接创建 task；
- worker 直接给其他 worker 发任务；
- secretary 写 agent registry；
- secretary 创建/销毁 sandbox；
- secretary 读取 credential；
- 跨 team 隐式 delegate；
- 用户审批后 secretary 获得更宽的 scope。

## 9. 建议的实施顺序

### Phase 0：本轮

- 只做 PWA 配置排序/优先级调整。
- 用文档冻结小型团队 MVP 方向。

### Phase 1：单团队星型闭环

1. Team/TeamMember 存储；
2. secretary → worker child task；
3. worker result 回 secretary；
4. secretary 汇总给用户；
5. PWA 显示 team/task 关系；
6. 审计 actor chain。

验收：

```text
1 secretary + 2 workers
用户 -> secretary -> worker A -> secretary -> 用户
```

### Phase 2：多团队

1. 第二个 team；
2. secretary-secretary 受限 mailbox；
3. 不开放 worker 跨 team；
4. 跨 team delegate 必须显式审批。

### Phase 3：再考虑扩展

- worker pool；
- tenant allowlist；
- mailbox 高级语义；
- integration worker；
- git credential gateway；
- generation upgrade。

## 10. 结论

1. **当前 Qoder bridge 只是 HTTP runtime bridge，不包含 A2A/team 功能。**
2. **当前 A2A 实现只有 broker 消息 primitive、actor 校验和 task routing；Team/Mailbox/Secretary 仍是设计。**
3. **应该先做 3-4 agent、1-2 team 的星型 MVP，而不是立刻做全 mesh、tenant worker pool 和复杂 mailbox。**
4. **队内星型：secretary ↔ workers；跨 team 第一版只允许 secretary ↔ secretary 的受限消息，不要 worker mesh。**
5. **secretary 指挥 worker 的能力必须来自 SHE 的 Team Tool/Team API，不是 Qoder 原生权限。**
6. **dsh-web-service 不是 worker 专属；它是 dsh 的长连接 runtime 适配层，worker 和 secretary 都可能用。connector 必须继续放在 sandbox 外。**
7. **worker 不应直接调用 secretary 的 HTTP 服务；结果应经 SHE 路由。**


## 11. 本轮实现边界（2026-12-06）

已实现：

- 一个扁平团队实体和成员 capability；
- topic 与 team 的绑定、topic 级 active lead 选择；
- task 提交时的团队成员/执行能力校验；
- 成员 `allowedDelegateTargets` 引用完整性；
- PWA 团队管理和 Topics lead 切换。

未实现（不要误认为已有完整 A2A）：

- secretary/worker 的 fixed role 实体；
- team tool MCP server；
- delegate child task 与 result 回传；
- 跨 team mailbox/federation；
- 基于模型白名单和预算的实际扣费执行链。
