# Flat Team 设计与 Qoder CN 远程连接边界

> 日期：2026-12-06
> 状态：Flat Team MVP 已落地；Qoder 远程阻断仍需网络层继续加固
> 关联：`docs/20261206-设计-Qoder-bridge边界与小型A2A团队MVP.md`
> 目标：把 secretary/worker 从固定角色改为扁平团队中的动态 lead + capability；同时明确 Qoder CN 的远程控制能力与本地-only worker 的阻断边界。

## 1. Flat Team 结论

不再把 `secretary` / `worker` 当作 agent 的永久身份。改用：

```text
Team
  - members: 3-4 agents
  - activeAgentId: 当前 topic/session 的 lead
  - capabilities: canExecute / canDelegate / canReadResults / ...
```

一个 agent 可以：

- 直接被用户选中作为 active/lead；
- 自己执行任务；
- 或在获得 delegate capability 后，把任务派给同 team 其他 agent；
- 接收 worker 结果并汇总；
- 被用户切换回普通执行者。

“secretary”更准确的定义是：

```text
对外连接用户的 agent，或在当前会话中被选为 lead 的 agent
```

“worker”更准确的定义是：

```text
没有外部用户连接，仅通过 SHE 接收任务并返回结果的 agent
```

角色不是模型属性，而是连接方式 + team 关系 + 能力授权的组合。

## 2. Flat Team 数据模型建议

```ts
interface Team {
  id: string
  name: string
  createdAt: number
}

interface TeamMember {
  teamId: string
  agentId: string
  role: 'lead' | 'member'  // 默认关系，不是永久 secretary/worker
  capabilities: {
    canExecute: boolean
    canDelegate: boolean
    canReadTeamResults: boolean
    canCancelOwnChildren: boolean
  }
  allowedDelegateTargets: readonly string[]
  defaultModelPolicyId?: string
  allowedModelPolicyIds?: readonly string[]
}

interface TopicTeamState {
  topicId: string
  teamId: string
  activeAgentId: string
  activeSessionId?: string
}
```

核心原则：

- 当前 active agent 是 topic/session 级状态，不是全局身份；
- 任何 active agent 都可以执行；
- 只有 `canDelegate` 的 agent 才能派任务；
- 只有 target 在 `allowedDelegateTargets` 中才允许 delegate；
- `maxDelegationDepth` / `maxFanout` / budget 约束仍然必须存在。

## 3. Leader 选择流程

用户切换 leader 时不能只输入一个裸 agentId，应该先列举可选项：

```text
GET /v1/teams/:teamId/leaders
  -> [{ agentId, displayName, health, modelPolicy, capabilities, costProfile }]
```

PWA / gateway 展示：

```text
选择当前团队负责人

[ ] Agent A  healthy  default model: Qwen3.8-Max   can delegate  can execute
[ ] Agent B  healthy  default model: DeepSeek V4   can execute
[ ] Agent C  unhealthy
```

步骤：

1. 列出 team 内可选 agent；
2. 显示 health、默认模型、模型白名单、成本档位、delegate 能力；
3. 用户选择一个；
4. 将该 agent 设为 `activeAgentId`；
5. 若该 agent 没有 delegate capability，则提示“只能执行，不能委派”；
6. 不自动扩大到其他 team。

## 4. 模型与成本控制

用户担心 leader 切换模型导致 Credits 过快消耗，这是必要的。

建议：

### 用户预定义默认模型

每个 agent 拥有：

```text
defaultModelPolicyId
allowedModelPolicyIds
maxCreditsPerTask
maxCreditsPerTopicWindow
```

### leader 只能在允许范围内切换

leader 可以：

- 在 `allowedModelPolicyIds` 内选择；
- 在预算范围内切换；
- 对普通任务使用 default model。

leader 不能：

- 选择未授权模型；
- 把整个 team 的预算改成无上限；
- 通过 delegate 绕过预算。

### 超出范围需要审批

如果要使用更贵模型，必须产生一个 SHE interaction：

```text
leader 请求: 将 Agent B 的模型从 standard 切到 premium
  -> 影响: estimated max credits
  -> 用户批准
  -> 仅对本次 task/此时间窗生效
```

### 预算建议字段

```ts
interface AgentModelPolicy {
  id: string
  providerId: string
  modelId: string
  variant?: string
  costClass: 'low' | 'standard' | 'premium'
  maxCreditsPerTask?: number
  maxTokensPerTask?: number
}
```

## 5. Flat Team 的最小 API

```text
GET  /v1/teams/:teamId
GET  /v1/teams/:teamId/leaders
POST /v1/topics/:topicId/active-agent
GET  /v1/topics/:topicId/active-agent

GET  /v1/teams/:teamId/members
POST /v1/teams/:teamId/delegations
GET  /v1/teams/:teamId/delegations/:id
POST /v1/teams/:teamId/messages
```

Qoder/agent 侧只通过 bridge 注册的 MCP tools 调用：

```text
team.list_leaders
team.list_members
team.delegate_task
team.send_message
team.get_task
team.read_result
team.cancel_own_child
```

不暴露：

```text
sandbox.*
broker.*
credential.*
admin.*
agent.registry.write
```

## 6. 星型与 mesh 的关系

第一版：

```text
Team A
  active/lead A
    ├─ member B
    ├─ member C
    └─ member D
```

- 队内星型；
- 成员默认只能回复 lead；
- 成员不能直接指挥其他成员；
- lead 可以 delegate 到同 team 成员。

跨 team：

```text
Team A lead ↔ Team B lead
```

第一版最多做 lead-to-lead 的受限 info/question/digest，不做全 mesh。

## 7. Qoder CN 远程连接能力调研

### 7.1 Remote Control 模式

文档：`/cli/remote-control`

在交互式 qodercn 会话中：

```text
/remote-control
```

会显示二维码和 URL。手机 Qoder 移动端使用同一账号连接后，可以：

- 查看本地 CLI 任务状态；
- 处理审批；
- 从手机发送新任务；
- 本地终端执行任务，产物保存在本地。

停止：

```text
/remote-control stop
```

状态：

```text
/remote-control status
```

### 7.2 Daemon 模式

```sh
qodercn remote-control
```

直接启动 remote-control 守护进程，手机端可以新建任务。

### 7.3 Cloud Mode / `--remote`

文档：`/cli/cloud-mode`

```sh
qodercn --remote "review the auth middleware"
```

行为：

- 在 Qoder 管理的云端 VM 创建 Cloud Session；
- 任务在云端执行；
- 本地只作为入口；
- 输出流式打印；
- 打印 `https://qoder.cn/agents/session/...` URL；
- 本地 Ctrl+C 只断开订阅，云端任务继续。

其他命令：

```text
qodercn --remote-session <id>   # 接入已有远程会话
/remote-env                     # 选择默认 Cloud Environment
```

`/remote-env` 写入：

```json
{
  "remote": {
    "defaultCloudEnvironmentId": "env_..."
  }
}
```

### 7.4 Web 控制台

```text
https://qoder.cn/agents
```

用于管理远程任务/Cloud Session。

## 8. 是否可以通过 settings.json 禁止 remote-control？

目前查到的公开设置只有：

```json
{
  "remote": {
    "defaultCloudEnvironmentId": "env_..."
  }
}
```

没有看到公开的：

```json
{"remote": {"enabled": false}}
```

或：

```json
{"remoteControl": {"enabled": false}}
```

这类客户端开关。

代码中也看到 remote-control 受 feature gate / 账号能力控制，而不是一个明确的本地 disable 配置。  
因此不能把“不执行 `/remote-control`”当作安全边界。

## 9. 在 bridge 里禁止远程连接是否足够？

### 结论

**仅靠 bridge 拦截不够。**

原因：

- agent 有 shell，可以直接执行 `qodercn remote-control`；
- agent 可能执行 `qodercn --remote ...`；
- bridge 只能控制自己的 prompt 输入和 SDK options，不能阻止 Bash 工具调用 CLI；
- 同容器内本地端口和二进制路径仍可被 agent 访问。

bridge 可以做 defense-in-depth：

```text
QODER_BRIDGE_LOCAL_ONLY=true
```

- 拒绝 prompt 中显式的 `/remote-control` / `/remote-env`；
- 只允许白名单工具；
- 不注入远程相关 hook；
- 健康检查报告 `remoteControlPolicy=blocked`。

但这不能替代网络层限制。

## 10. 推荐的 Qoder 本地-only 边界

### 10.1 网络层

必须使用 `egress-proxy`，至少允许：

```text
gateway.qoder.com.cn  -> 模型/认证必要路径
openapi.qoder.com.cn  -> token exchange 必要路径
```

必须显式拒绝/不转发：

```text
/api/v1/remote/*
/api/v1/remote/qoder/remote-control/enable
/api/v1/remote/qoder/remote-control/status
/api/v1/remote/sessions
/api/v1/remote/environments
```

注意：remote-control 和模型/认证可能共用 gateway 域名，因此不能只做域名 allowlist，必须做 **HTTP path allowlist**。

### 10.2 Bridge / SDK 层

- 不启用 `experimentalCloudAgent`；
- 不注册远程/云工具；
- 不把 Qoder remote-control 命令加入 allowed commands；
- 可选 `QODER_BRIDGE_LOCAL_ONLY=true` 做防御；
- 对 prompt 做已知 slash command 拒绝，但不把它当安全边界。

### 10.3 容器层

- 不发布入站端口；
- bridge 只通过 host UDS/sidecar tunnel；
- 不挂载外部 app 凭据；
- 不加载外部 connector/plugin；
- 禁止/不配置 mobile/remote client；
- 监控子进程，发现 `remote-control`/`--remote` 拉起可告警并终止（尽力而为）。

### 10.4 版本层

- 固定 qodercn / SDK / bridge 版本；
- 升级后回归 remote-control 命令和 egress 路径；
- Qoder 若更改 remote endpoint，需要更新 egress proxy path allowlist。

## 11. 最终建议

1. **Flat Team 是更合理的方向**：active agent 动态选择，capability 显式授予，不再固定 secretary/worker。
2. **Leader 选择必须先列举 agent**，展示默认模型/成本/能力，并限制模型切换范围。
3. **Qoder 有完整的 remote-control、daemon、Cloud Mode、mobile/web 控制能力**，不能假设它天然是 local-only。
4. **禁止远程连接必须主要依赖 egress-proxy 的域名 + path allowlist**；bridge 只能做辅助防御。
5. **OpenCode 和 dsh 在没有外部 connector/plugin 时，可以作为本地 runtime；但需要同样禁止/限制它们的远程插件与公网访问。**


## 12. Flat Team MVP 实现进度（2026-12-06）

本轮已把 Flat Team 从设计落到最小闭环：

- `teams` / `team_members` SQLite v8 持久化，`topics.team_id` 记录 topic 绑定的团队；
- `GET/POST /v1/teams`、`GET /v1/teams/:id`、成员增删改查、`GET /v1/teams/:id/leaders`；
- `POST /v1/topics/:id/team`、`GET/POST /v1/topics/:id/active-agent`；
- topic 级 active agent 复用现有 `defaultAgentId` 作为 task 路由目标，不新增全局 secretary/worker 身份；
- team-bound topic 的 task 提交会校验目标 agent 是否为同团队成员且 `canExecute=true`，阻止通过显式 `agentId` 绕过团队边界；
- `allowedDelegateTargets` 做同团队、非自身、可执行目标校验；移除成员或关闭执行能力时自动清理其他成员的悬空 target；
- 模型白名单/default model 已在 Phase 6.1 接入 task resolve；`maxCreditsPerTask` 已作为 streamed usage 的 soft token-credit guard 执行。provider USD 真实扣费与模型切换前人工审批仍待接入；
- PWA Agents 页提供团队创建、成员与 delegate 能力管理，Topics 页提供团队绑定和 active lead 切换。

仍未完成（下一阶段）：

- ~~`team.delegate_task` / `team.send_message` / `team.read_result` 等 MCP tool~~（Qoder 已实现 MVP，OpenCode/dsh 未接入）；
- child task 的自动 result 回传仍待实现；当前为 lead 主动 `team_read_result` 轮询；
- 跨团队只允许 lead-to-lead 的受限联邦；
- Qoder egress path allowlist 与 bridge 防御的端到端验证。

补充：Flat Team MCP tools 的运行时支持矩阵见 `docs/20261206-实现-Flat-Team-MCP工具与运行时支持矩阵.md`。
