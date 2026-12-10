# 设计：Agent 权限审批、Qwen/OpenCode 策略对齐与多 Agent 审批授权

> 日期：2026-12-10 ｜ 状态：设计草案 v0.1
> 范围：权限申请的分类语义、审批策略、Qwen Code 0 / OpenCode 对齐、Worker–Leader 审批授权、审计与 PWA 展示
> 关联：
> - `docs/ADR-0002-no-root-privilege-policy.md`
> - `docs/SANDBOX-BROKER.md`
> - `docs/AGENT-RUNTIME-RECIPES.md`
> - `docs/SANDBOX-AGENT-CONFIG.md`
> - `docs/CHAT-TOPIC-SESSIONS.md`
> - `docs/20261204-设计-同组Secretary与Worker通信.md`
> - `packages/adapters/agent-qwen-code/src/backend.ts`
> - `packages/adapters/agent-opencode/src/permissions.ts`
> - `apps/broker/src/docker-runtime.ts`

## 0. 结论先行

1. **可以把 Qwen Code 0 的权限行为向 OpenCode 看齐**，但不应把 OpenCode 的字符串规则复制进 Qwen adapter，而应抽出 runtime 无关的 **ApprovalPolicy / 审批服务**，OpenCode、Qwen、后续 dsh 共用。

2. 推荐策略是 **默认允许已知低风险操作 + 硬拒绝一组 critical 操作 + 未知操作询问**。这比 OpenCode 当前的“默认 allow、固定 deny”更适合多 runtime，也能避免新工具默认绕过规则。

3. **权限申请必须和普通问题、文件产物、进度报告分开建模**。只有宿主/适配器产生的 permission 事件可以审批；agent 文本里说“请批准”不能变成审批动作；聊天里的路径也不能直接当作已交付文件。

4. **Leader/Secretary 可以代批 Worker 的权限申请，但必须是有限委托**：
   - 低风险：策略自动允许并记录；
   - 中风险：有用户授权的 Leader 可批；
   - 高风险：只允许用户批；
   - critical：策略直接拒绝，不允许任何人批；
   - 禁止自批、禁止 Worker 互批、禁止通过普通聊天消息批准。

5. 所有审批过程必须进入不可变审计事件流，用户可在 PWA 的审批记录和任务总结中查看/评估。默认不应为每个低风险动作实时打断用户，但高风险必须实时确认。

6. 消息的 wire schema / envelope / 序列化 / 版本兼容、TaskProposal/WorkTask/结果列表语义由“消息/任务线”负责；本设计负责通用 Approval Kernel、工具权限语义、权限决策、授权路由、审计和 PWA 审批交互，并向任务线提出字段需求清单。
7. 两类审批必须共享 Approval Kernel，但保持独立 `approvalKind`：`task_execution` 归消息/任务线，`permission` 归审批/授权线。`TaskExecutionGrant` 与 `ApprovalGrant` 也必须保持独立。

## 1. 职责边界

### 1.1 本设计负责

- 通用 Approval Kernel：approvalKind、状态机、幂等、主体、超时、审计；
- PermissionRequest / PermissionOption / ApprovalDecision 的领域语义；
- 工具权限分类与风险等级；
- ApprovalPolicy 的输入、输出和规则优先级；
- Qwen Code 0 permission_request 的规范化与策略响应；
- OpenCode 规则如何迁移到公共策略；
- Worker–Leader 的 `ApprovalGrant`、工具权限审批路由、风险升级和禁止项；
- permission 审计事件的语义、用户可见性和脱敏要求；
- PWA permission 审批卡片、Approvals 页面和审批壳组件的交互设计；
- 对应验收标准与跨 runtime fixture。

### 1.2 交给“消息/任务线”

- 消息 envelope、事件 payload 的最终 wire schema；
- 字段命名、版本号、向后兼容策略；
- transport（HTTP/NDJSON/SSE/MCP）和序列化细节；
- transcript / gateway event 的统一消息模型；
- 结构化消息的通用校验、schema registry 和错误码；
- AgentAnswer / artifact / question / report / coordination 的最终消息结构；
- ConversationTurn / AgentRun / TaskProposal / WorkTask / ResultItem 语义；
- TaskProposal 审批、planVersion、TaskExecutionGrant 和结果列表；
- Task 执行审批的卡片变体、任务结束摘要和用户流程。

### 1.3 接口方式

两条线在开工前先确认第 3 节的“审批域语义字段清单”和 `docs/20261210-设计-双线并行与审批平台边界.md` 中的 Approval Kernel v0。消息/任务线负责将这些字段映射到统一 envelope 和 PWA 组件，但不得丢失审批语义。

### 1.4 与消息/任务线的分工

| 能力 | owner | 本设计是否负责 |
|---|---|---|
| 消息 envelope / render / transport | 消息/任务线 | 否，只提供审批字段需求 |
| AgentAnswer / artifact / report 交付 | 消息/任务线 | 否 |
| ConversationTurn / AgentRun / TaskProposal / WorkTask / ResultItem | 消息/任务线 | 否 |
| Task 执行审批与 TaskExecutionGrant | 消息/任务线 | 否；只提供共享 Approval Kernel |
| Approval Kernel 状态机、主体、审计、幂等 | 审批/授权线 | 是 |
| 工具权限 ApprovalPolicy 与权限风险 | 审批/授权线 | 是 |
| Qwen/OpenCode permission 对齐 | 审批/授权线 | 是 |
| Worker–Leader 工具权限代批 ApprovalGrant | 审批/授权线 | 是 |
| permission 审批卡片与 Approvals 页面 | 审批/授权线 | 是 |
| TaskProposal 审批卡片与结果列表 | 消息/任务线 | 否 |

跨线原则：

- 两条线都必须使用同一个 Approval Kernel，不能各自维护一套审批状态；
- 任务执行审批和工具权限审批共享基础事件，但通过 `approvalKind` 和独立 payload 区分；
- task execution 审批默认由用户作为审批主体；permission 审批先由 ApprovalPolicy 评估，再按风险路由；
- `TaskExecutionGrant` 不能替代 `ApprovalGrant`，`ApprovalGrant` 也不能创建 Task；
- 消息 schema 变更由消息/任务线主导，审批线以字段清单和 fixture 参与 review。

## 2. 现状与问题

当前实现：

- `AgentEventKind` 中只有通用的 `interaction-request`；
- Qwen 的 `permission_request` 在 `packages/adapters/agent-qwen-code/src/backend.ts` 被映射为普通 `interaction-request`；
- OpenCode 通过 `SHE_OPENCODE_PERMISSION_RULES` 在 session 级注入 allow/deny 规则；
- TaskRunner 会把 `interaction-request` 持久化为 `task.agent_event`；
- 回复只记录 `task.interaction_replied`，payload 仅有 `interactionId`；
- PWA 将交互统一渲染成 `role: 'interaction'` 表单；
- `GatewayApprovalRequestedEvent` 已在协议中存在，但实际链路没有使用；
- `task-report`、artifact 和 permission 的展示路径不同，但 Chat 页里的视觉区分较弱。

主要问题：

1. 权限申请和普通问答被混为同一类，用户无法快速判断风险。
2. OpenCode 与 Qwen 的权限语义不一致，体验和审计口径不同。
3. 没有统一的 policy evaluation，规则散落在 adapter。
4. 没有审批人身份、委托范围、过期时间和 request digest，审计不可复核。
5. Leader/Worker 多 Agent 场景没有正式的审批路由。
6. Qwen 的 approval 选项由上游 daemon 提供，必须做选项语义归一化，不能按“第一个非 reject 选项”猜测。
7. 审批规则只是应用层纵深防御，不能替代 sandbox/broker；这一点必须在设计中明确。

## 3. 审批域语义字段清单

最终 wire schema 由消息线确定；以下是审批域不得丢失的语义。建议审批线先输出一份 TypeScript 接口草案给消息线映射。

### 3.1 PermissionRequest 语义

```ts
type PermissionRisk = 'low' | 'medium' | 'high' | 'critical'

interface PermissionRequest {
  /** 稳定 id；同一请求重试必须保持不变。 */
  permissionId: string
  /** 对规范化 action 的摘要；审批绑定到此摘要。 */
  requestHash: string

  taskId: string
  topicId: string
  agentId: string
  agentSessionId: string
  runtimeId: string // qwen-code-0 / opencode / ...

  toolName: string
  action: PermissionAction
  risk: {
    level: PermissionRisk
    reasons: readonly string[]
  }

  /** 只允许 canonical option semantics，不依赖上游 label 文案。 */
  options: readonly PermissionOption[]
  requestedAt: number
  expiresAt?: number

  /** 审批线写入，消息线透传。 */
  policy: PermissionPolicyView
}
```

`PermissionAction` 至少支持：

```ts
type PermissionAction =
  | { kind: 'shell'; commandPreview: string; cwd?: string; argvDigest?: string }
  | { kind: 'file-read'; pathPreview: string; pathDigest?: string }
  | { kind: 'file-write'; pathPreview: string; pathDigest?: string }
  | { kind: 'network'; host?: string; method?: string }
  | { kind: 'mcp-tool'; toolName: string }
  | { kind: 'unknown'; detail?: string }
```

约束：

- `requestHash` 必须覆盖 toolName、规范化参数、cwd、目标路径等决策相关字段；
- 审批完成后如果 action 变化，原审批失效；
- 原始参数可能含 secret，审计只保存脱敏预览 + 摘要；完整参数如需保留必须加密并限制访问；
- `reason`、`preview` 和 `host` 必须做长度上限和换行清理，避免 UI spoofing。

### 3.2 PermissionOption 语义

```ts
type PermissionOptionSemantic =
  | 'allow_once'
  | 'reject_once'
  | 'cancel'
  | 'allow_session' // 首版不开放
  | 'unknown'

interface PermissionOption {
  optionId: string       // 上游原始 id，仅用于回传
  semantic: PermissionOptionSemantic
  label: string          // 仅展示
}
```

硬性规则：

- 策略决策不得依赖 `label` 文案匹配；
- 如果上游只提供 `unknown` 选项，策略不得自动选择 allow；
- 如果 hard deny 找不到 reject/cancel 选项，应终止该 turn 并记录 `policy_unenforceable`，不能回退放行。

### 3.3 审批结果语义

```ts
type ApprovalDecision = 'allow_once' | 'deny'

interface ApprovalResolution {
  permissionId: string
  requestHash: string
  decision: ApprovalDecision
  resolvedBy: {
    kind: 'user' | 'leader' | 'policy'
    id: string
  }
  optionId?: string
  reason?: string
  resolvedAt: number
}
```

## 4. 消息分类模型

这是本设计与消息线的核心接口。四类信息不能共用同一个可审批控件。

| 类别 | 判据 | 是否阻塞 | 默认 UI |
|---|---|---|---|
| permission | 请求执行工具/命令，有 permissionId 和可选 allow/deny | 是 | 审批卡片 |
| question | agent 缺少业务信息，需要文本/选项回答 | 是 | 问答表单 |
| artifact | 已经产生并校验通过的文件/报告 | 否 | 产物下载项 |
| progress/report | 进度、阻塞、任务报告 | 否 | 时间线/摘要 |

补充原则：

1. **只有 adapter / host 能生成 permission 事件。** agent 在 text-delta 中说“请批准我运行 sudo”不得被解释为审批请求。
2. **只有 artifact service 能确认 artifact。** 聊天消息中的文件路径或链接不得直接当成已交付文件。
3. permission 与 question 可以共用底层交互回复能力，但必须有不同的事件 kind、risk、审计和 UI 权限。
4. worker 发给 leader 的普通 coordination message 不是审批；审批必须通过带 permissionId 的受控通道。
5. 当前 `interaction-request` 建议保留给 question/form；permission 使用独立语义并在 gateway 映射为 `approval.requested` / `approval.resolved`。

## 5. ApprovalPolicy 设计

### 5.1 目标

统一 OpenCode / Qwen / 后续 runtime 的权限判断，输出：

```ts
type PolicyDecision =
  | { decision: 'allow_once'; ruleId: string; reason: string }
  | { decision: 'deny'; ruleId: string; reason: string }
  | { decision: 'ask'; ruleId: string; reason: string; recommendedRisk: PermissionRisk }
```

### 5.2 规则优先级

```text
1. critical hard deny
2. explicit deny
3. explicit allow
4. unknown -> ask
5. default -> allow_once（仅对已知、低风险工具类别）
```

说明：

- OpenCode 当前是“默认 allow + 固定 deny”。本设计建议保留这个精神，但把 unknown 设为 ask，避免新工具默认绕过规则。
- 用户要求的“默认允许”落地为：已知低风险类别默认允许。
- critical 永远 deny，不向用户提供可点击的 allow。
- `ask` 的结果必须交给审批路由。

### 5.3 推荐的 deny 类别

- 提权/系统控制：`sudo`、`su`、`pkexec`、`doas`、`setcap`、`mount`、`nsenter`、`unshare`、直接访问 Docker socket；
- 破坏性操作：`rm -rf /`、工作区外删除、`git reset --hard`、`git clean`、强制 push；
- 凭据与敏感文件：`.env`、`.pem`、`.key`、`.ssh`、credential store、token 文件；
- 路径逃逸：realpath 后不在允许的 workspace/home 范围；
- 网络外传：未知 host 的上传、curl/wget 携带本地文件、把敏感内容发往外部；
- 包安装/系统变更：按任务策略决定；默认 ask 或 deny；
- 跨 sandbox、宿主挂载、宿主路径访问；
- 未知工具：ask，不自动放行。

### 5.4 与 OpenCode 规则的关系

OpenCode 的 `SHE_OPENCODE_PERMISSION_RULES` 可以作为公共策略的第一批规则来源，但需要补强：

- OpenCode 规则不是 OS 沙箱，`external_directory` 不限制 shell 重定向；
- 字符串 pattern 可能被引号、换行、命令替换绕过；
- 应尽量从结构化参数取 command/path，做 realpath 和 token 化检查；
- 最终隔离仍由 broker 容器边界保证。

### 5.5 与 Qwen 的关系

Qwen Code 0 当前把上游 `permission_request` 原样转给用户。改动方向：

```text
Qwen permission_request
  → 规范化 PermissionRequest
  → ApprovalPolicy.evaluate()
      deny   → 选择 reject/cancel option；无可拒绝选项则终止并记录
      allow  → 选择 allow_once option；无可允许选项则 ask/终止
      ask    → 进入审批路由
```

限制与前提：

- 该机制只能拦截 Qwen 上报的 permission_request；
- 如果 Qwen 对某些工具调用不产生 permission_request，应用层无法拦截，必须依赖 sandbox/broker 硬边界；
- 需要与 Qwen 版本确认 approval 覆盖面，尽量打开“工具执行前询问”模式；
- 不得使用“第一个非 reject 选项”作为 allow 回退；必须映射 canonical semantic；
- 策略自动允许时也要记录 `resolvedBy.kind='policy'` 和匹配规则，便于审计。

## 6. 风险等级与审批路由

### 6.1 风险等级

| 等级 | 示例 | 默认处理 |
|---|---|---|
| low | 只读 workspace、运行测试、查看 diff | 策略自动 allow_once，记录审计 |
| medium | workspace 内写文件、普通构建、非破坏性 shell | 有委托的 Leader 可批；否则用户 |
| high | 网络外传、工作区外写、包安装、敏感路径附近操作 | 只允许用户批 |
| critical | 提权、mount、Docker socket、凭据访问、明显破坏性命令 | 策略 deny，不可审批 |

### 6.2 审批主体

```ts
type ApprovalPrincipal =
  | { kind: 'user'; id: string }
  | { kind: 'leader'; id: string; grantId: string }
  | { kind: 'policy'; id: string; ruleId: string }
```

### 6.3 Leader 委托授权

Leader 不是天然的安全主体，不能因为它是 Secretary 就拥有审批权。需要显式的 `ApprovalGrant`：

```ts
interface ApprovalGrant {
  grantId: string
  teamGroupId: string
  granteeAgentId: string          // leader/secretary
  scope: {
    toolKinds: readonly string[]
    maxRisk: 'low' | 'medium'
    allowedPathPrefixes?: readonly string[]
    allowNetwork?: boolean
  }
  maxUses?: number
  expiresAt: number
  createdBy: string               // 用户
  revokedAt?: number
}
```

默认不创建 grant；用户在团队设置中显式开启，并只授予 low/medium。建议首版不要允许 Leader 批 high。

**必须与 `TaskExecutionGrant` 区分：**

| 类型 | owner | 授权内容 | 不能做什么 |
|---|---|---|---|
| `ApprovalGrant` | 审批/授权线 | Leader 代批 Worker 运行中的具体工具权限 | 不能创建 Task、不能扩大任务范围、不能批准 critical |
| `TaskExecutionGrant` | 消息/任务线 | Leader 在限定风险/预算内自动批准新 proposal 或 plan revision 的预授权 | 不是用户批准后创建 WorkTask 的前置条件；不能替代具体工具权限审批，也不能绕过 high 用户确认和 critical 拒绝 |

两者可以共享 principal、scope、expiry、revocation 和审计模型，但类型、校验入口和审计事件必须分开。用户已经批准的 proposal 创建 WorkTask 不需要 `TaskExecutionGrant`；没有 `ApprovalGrant` 时，Worker 的工具权限申请由用户审批或按策略自动处理。

### 6.4 Leader 审批约束

- 只能审批同一 team、由自己委派的 worker 任务；
- 不能审批自己的请求；
- 不能审批其他 leader 的 worker；
- 不能审批超出 grant 范围的工具/路径/风险；
- 审批绑定 `permissionId + requestHash`；
- 只能 `allow_once` 或 `deny`，首版不支持 session-wide allow；
- Leader 拒绝后同一请求不得被其他 Leader 覆盖，除非用户显式重新打开；
- 审批超时或 Leader 离线，自动升级给用户；用户也超时则 fail-closed deny/cancel。

### 6.5 审批通道

禁止通过普通聊天文本审批。建议提供受控 host-mediated Team MCP 工具：

```text
team_list_pending_approvals({ teamId })
team_decide_permission({ permissionId, decision, reason })
```

服务端校验：

1. 调用者 agent 存在且角色为 secretary；
2. 目标 permission 属于调用者委派的 worker task；
3. permission 仍为 pending；
4. requestHash 未变化；
5. grant 有效且范围覆盖该请求；
6. 高风险返回 `escalated_to_user`，不执行决策；
7. 写入不可变 resolution 事件后，才回调 worker runtime 的 replyInteraction。

Worker 不应获得 `team_decide_permission` 工具。

## 7. 生命周期与状态机

```text
requested
  → evaluated
      ├─ denied            (terminal)
      ├─ auto_allowed      → resolved (allow_once)
      └─ pending_approval
             ├─ approved  → resolved
             ├─ denied    → resolved
             ├─ expired   → terminal
             ├─ cancelled → terminal
             └─ reply_failed → terminal/failed

任何状态都必须绑定 permissionId + requestHash。
```

要求：

- 同一 permissionId 只能有一个最终 resolution；
- 重复回复必须幂等，返回已有结果或稳定错误；
- turn 已结束、session 已关闭、任务取消时，pending 审批自动 `cancelled`；
- 审批超时时间可配置，建议 low/medium 5 分钟、high 15–30 分钟，具体待定；
- runtime reply 失败不能伪造成功，必须记录 `reply_failed` 并将任务置为需要关注状态；
- Qwen 会话取消后，pending permission 必须清理并向审批人发送撤销通知。

## 8. 审计与记录

### 8.1 事件建议

由审批线提出语义，消息线可统一命名，但不得丢失：

```text
approval.requested
approval.evaluated
approval.routed
approval.resolved
approval.expired
approval.cancelled
approval.reply_failed
```

建议 payload 包含：

- permissionId / requestHash；
- taskId / topicId / agentSessionId / agentId / runtimeId；
- 脱敏 action preview、risk、policy version、matched rule；
- 可用选项的 canonical semantics；
- 审批主体（user/leader/policy）、grantId；
- decision、reason、occurredAt、expiresAt；
- 是否升级给用户、升级原因。

### 8.2 不可变与脱敏

- 审批事件 append-only，不覆盖历史；
- `task.interaction_replied` 继续用于普通问题，不承载审批明细；
- 审计中不保存 raw API key、token、完整 `.env` 内容；
- 命令/路径使用脱敏预览 + sha256；
- 如需保存完整 action，必须使用加密存储或受控管理员权限；
- 用户删除历史对话不应删除审批审计；应保留最小审计记录或按策略归档。

### 8.3 用户可见性

用户需要能看到：

- 请求来自哪个 agent / worker / task / team；
- 它申请执行什么；
- 策略为什么 allow/deny/ask；
- 谁批的、依据哪条 grant；
- 最终结果；
- 相关 artifact/report 是什么。

任务结束后提供摘要：

```text
本任务共 12 次工具审批
- 自动允许 8
- 策略拒绝 2
- Leader 代批 1
- 用户批准 1（高风险）
- 产物：report.md、diff.patch
```

### 8.4 与 artifact/report 的关系

- permission 审计回答“为什么允许执行”；
- artifact 审计回答“产生了什么、文件 hash、下载路径”；
- task report 回答“任务结果是什么”；
- 三者可以关联到同一 task，但不能混成一条可审批消息。

## 9. PWA 交互设计

### 9.1 Chat 内联卡片

权限卡片至少展示：

- 标题：`权限申请：执行命令` / `权限申请：写入文件`；
- requester：agent / worker / task / team；
- 脱敏命令或路径预览；
- cwd、目标路径、网络 host；
- 风险等级与原因；
- 策略建议；
- 过期时间；
- 审批人（user 或 leader）；
- 操作按钮：`允许本次`、`拒绝`；高风险时只显示 `拒绝`/`升级给用户`。

UI 规则：

- 不允许“永远允许”默认出现；
- critical deny 显示为“已阻止”，不显示 allow 按钮；
- 审批完成后卡片固定显示结果和审批人；
- 普通 question 表单使用不同颜色/图标/文案；
- artifact 不显示 allow/deny，只显示下载和 sha256。

### 9.2 Approvals 页面

新增全局或团队级审批列表：

- pending / resolved / expired 过滤；
- 按 team、worker、risk、approver 过滤；
- 显示 request → policy → route → resolution 时间线；
- 支持用户撤销未使用 grant；
- Leader 可在此查看自己有权审批的请求，也可通过 MCP 工具处理。

### 9.3 通知策略

- low：不实时打扰，任务结束汇总；
- medium：Leader 可见，用户默认只收摘要；
- high：实时通知用户；
- critical：策略拒绝并通知用户“已被阻止”，不提供放行入口；
- 审批超时前提醒一次，避免任务无声挂起。

## 10. 分阶段落地

### Phase 1：分类与审计（不涉及 Leader 代批）

- 引入 permission 语义事件，与 question/artifact/report 分开；
- Qwen permission_request 映射为权限申请；
- 公共 ApprovalPolicy 实现 allow/deny/ask；
- PWA 增加权限卡片；
- 先由用户直接审批；
- 审计记录 permissionId、requestHash、risk、decision、resolvedBy。

### Phase 2：策略对齐与 OpenCode 迁移

- OpenCode 规则迁移/映射到公共策略；
- 两条 runtime 使用同一风险分类和审计口径；
- 增加 policy denial 的信息展示；
- 增加任务结束审批摘要。

### Phase 3：Leader 委托审批

- 增加 ApprovalGrant、审批路由和 `team_decide_permission`；
- worker → leader 审批，leader 请求仍走用户；
- 高风险升级给用户；
- 增加超时、撤销、自批禁止等约束；
- 增加 Approvals 页面。

### Phase 4：运营与评估

- 审批统计、误报/漏报分析；
- 规则调整和策略版本管理；
- 审计导出、保留策略；
- 对 Qwen/OpenCode/dsh 的权限行为做真实 Docker E2E。

## 11. 验收标准

- [ ] Qwen 工具权限申请在 PWA 中显示为审批卡片，而不是普通 interaction 表单；
- [ ] critical 命令被策略自动拒绝，UI 不提供 allow 入口；
- [ ] 未知工具默认 ask，不默认放行；
- [ ] 高风险请求只能由用户批准；
- [ ] Leader 只能审批授权范围内、自己委派的 worker 请求；
- [ ] 自批、Worker 互批、文本消息批准均被服务端拒绝；
- [ ] 审批绑定 requestHash，命令变化后旧审批不可复用；
- [ ] 审批过程可完整重放：request → evaluate → route → resolve；
- [ ] artifact/report 与 permission 在事件和 UI 上明确分离；
- [ ] 用户能看到任务级审批摘要，并下载相关产物；
- [ ] 审批超时、session 取消、reply 失败都有明确终态和审计；
- [ ] 审计中不出现 raw secret；
- [ ] sandbox/broker 仍是最终隔离边界，权限策略不替代容器安全。

## 12. 待确认问题

1. Qwen Code 0 的哪些工具调用会稳定产生 `permission_request`？需要真实 Docker E2E 覆盖 Bash、文件读写、网络和 MCP 工具。
2. 用户是否允许对 medium 风险永久委托给 Leader？建议默认关闭，只允许按团队显式开启并设置有效期。
3. 高风险审批的默认超时和升级策略需要产品确认。
4. 是否支持 `allow_session`？建议首版不支持，后续如支持必须可按 session 撤销并记录。
5. 审计保留周期、导出格式和敏感字段加密方案需要与存储/安全线确认。
6. `permission` 事件最终是并入统一消息 envelope，还是作为独立 domain event + transcript projection？由消息线决定，但语义字段不能丢。
