# 需求与方案：Sandbox Agent 附加 Prompt 精简与委派边界纠正

> 日期：2026-12-27
> 状态：已实施并通过本地审核（2026-12-27）
> 范围：SHE 注入到 Sandbox Agent task/mailbox prompt 的 Team context、文件投递 context，以及 Team MCP 中 `team_delegate_task` / `team_send_message` 的工具描述
> 主要代码位置：
> - `apps/control-plane/src/team-prompt-context.ts`
> - `apps/control-plane/src/main.ts`（`promptContextForAgent`）
> - `packages/control/src/task-runner.ts`（prompt 拼接顺序）
> - `packages/agent-runtime/src/team-tool-definitions.ts`
> - `packages/adapters/agent-qoder/src/team-tools.ts`
> 关联：`docs/20261221-评估-SHE-Token消耗与提示词注入.md`、`docs/20261223-规划-Team文件交接与低Token协作.md`

## 1. 结论摘要

1. **建议方向成立**：当前注入文本存在明确的委派诱导、角色错配和重复内容，应当加入简短委派边界并压缩 Team context，但不能删除共享目录、结果路径与消息卫生等必要协作规则。
2. **独立审查补充了 6 个问题**：
   - Worker 也被注入了 Coordinator 专用的 `team_delegate_task` 指令（`team-prompt-context.ts:159` 在角色分支之外），但 Worker 工具面并不包含该工具。
   - 当前体量已不是 12/21 评估时的 1.4–1.5KB：4 成员 Team 下 Coordinator 合并注入约 **3.9KB**，Worker 约 **3.5KB**，需要长度预算回归测试。
   - “完整成员表改为按需加载”不宜机械执行：正常委派前多一次工具往返，在 Qwen 的 `tool_search` 桥接下会放大为多次模型请求。建议保留**紧凑的内联成员目录**，只把状态/路径等详细元数据交给 `team_list_members` 等工具。
   - 普通 Vitest 无法证明真实模型在“ping/测试”下不会委派；行为断言需要独立的模型评测，CI 单测只能保护 prompt 契约、角色隔离和宿主不变量。
   - `team_context` 并不返回完整成员列表（只返回 memberships/allowedActions/memberCount），mailbox 文案“用 team_context 获取完整成员表”不准确，且同样发给了 Worker。
   - Qoder 有一份独立的 `team_delegate_task` 描述；两边必须同步，并重新生成 `apps/companion/runtime-assets/*.mjs`，不能只手改生成物。

3. **不能承诺“改 prompt 即根治”**：Prompt 只能降低误判概率。宿主仍只会在显式 `team_delegate_task` 调用时创建子任务，现有的 `maxFanout=3` / `maxDelegationDepth=1` 继续作为兜底；不建议下调默认上限，也不建议按“测试”关键词硬拦截。

## 2. 现状审查

### 2.1 注入链路与实测体量

`TaskRunner` 将 `promptContext`、附件提示、用户请求按顺序用一个空行拼接后发送（`packages/control/src/task-runner.ts:382-389`）；复用会话时，每次任务 turn 都会再次注入并留在历史中。

`promptContextForAgent`（`apps/control-plane/src/main.ts:1656`）会把 `buildTaskTeamPromptContext` 和 `buildTaskFileDeliveryPromptContext` 拼接。以 1 Coordinator + 3 Worker、含 task/workspace 的固定样例实测：

| 注入项 | 字符数 | 说明 |
|---|---:|---|
| Coordinator Team context | 3,246 | 随成员数线性增长（1 Worker 时 3,074；10 Worker 时 3,850） |
| Worker Team context | 2,855 | 不含成员表，但仍很长 |
| 文件投递 context | 655 | 满足 `sandboxName` 且 `teamTools !== none` 的 task 追加 |
| **Coordinator 合并** | **3,903** | 约为 12/21 评估值的 2.6 倍 |
| **Worker 合并** | **3,512** | 其中包含大量 Worker 不适用的规则 |
| Mailbox Team context | 944 | 已较精简，但存在角色与工具名不准确的问题 |

### 2.2 明确的委派诱导点

- `team-prompt-context.ts:159`：`Worker activation: use team_delegate_task as the standard first path to activate a Worker ... Prefer team_delegate_task for new work over broadcasting to all workers.`
  - 没有说明“问候、状态、连通性、代码测试、模糊的 test 不应委派”。
  - “standard first path”“Prefer ... for new work”容易被理解为任何新输入都优先委派。
  - 该句位于角色分支之外，Worker 也会收到。
- `team-tool-definitions.ts:161`：`team_delegate_task` 描述以 `Delegate a child task ... This is the standard first-activation path` 开头，没有资格边界。
- `team-tool-definitions.ts:47`：`team_send_message` 描述写有 `To activate a Worker for new work, call team_delegate_task first`，进一步强化“先委派”的倾向。
- `packages/adapters/agent-qoder/src/team-tools.ts:107`：Qoder 独立维护了同一工具的较长描述，需要同步修正。
- `team-prompt-context.ts:234`：mailbox context 对 Worker 也写“recipient skipped 时 Coordinator 必须用 `team_delegate_task` 激活”。

### 2.3 重复与结构问题

- **Team context 与文件投递 context 重复**：共享目录约定、只传短路径指针、禁止粘贴/base64、`/outbox` 指引在两者中重复；`Current task` 也出现两次。
- **文件投递 context 串入 Team 语义**：`buildTaskFileDeliveryPromptContext` 独立于是否真的存在 Team context 生成，无 Team 的 sandbox Agent 也可能看到“Team Agent handoff”句。
- **详细 API 合同重复**：`briefPath/inputPaths`、省略 `resultPath`、等待工具、禁止粘贴历史/内容、宿主遥测等同时写在长 prompt 和工具描述中。
- **遥测/消息卫生规则多处重复**：`task.report` 不重复发送、禁止 `execution_log.md` / `tool_call_details.md` 等，在 Coordinator block、Worker block、公共尾句、mailbox、多个工具描述中反复出现。
- **动态元数据过重**：Coordinator 成员表每行都带完整 shared 路径，但正常委派只需 `workerAgentId`，结果路径会由 `task.report` 返回；这些路径并非委派前必需。
- **顺序不清**：当前先写共享目录和长委派合同，成员表居中，任务元数据在最后；稳定规则、动态数据和操作细节混在一起。

### 2.4 测试现状与能力边界

- `apps/control-plane/tests/team-prompt-context.spec.ts` 主要断言子串存在/不存在。
- `packages/control/tests/task-runner.spec.ts:516-525` 只验证 host context 被前置、用户事件保持原文。
- `apps/control-plane/tests/team-tool-service.spec.ts` 已覆盖权限、fanout、depth 与返回结构，但不验证“模型看到某句话后是否调用委派”。
- 结论：**单元测试不能断言真实模型的委派数量**；要覆盖“ping/测试不委派”，需要引入真实模型或沙箱 Agent 的评测矩阵，并明确其非确定性、外部依赖和非默认 CI 属性。

## 3. 优化需求

### 3.1 目标

1. 消除无条件的委派鼓励，使“是否委派”由用户意图和交付物需求决定。
2. 按角色注入：Coordinator 才看到委派边界与委派流程，Worker 不被错误指导。
3. 稳定规则、动态元数据、字段级工具合同分层；同一规则只在一个注入位置定义。
4. 保留所有真实协作所需的路径、权限、消息卫生与宿主遥测口径。
5. 用长度预算、角色隔离测试、工具描述一致性测试和宿主不变量测试防止回退。

### 3.2 非目标

- 不在控制面/工具服务中按 `test`、`ping` 等关键词拦截或改写请求。
- 不降低默认 `maxFanout` / `maxDelegationDepth`；它们只是安全上限，不代替意图判断。
- 不删除整个 Team context；共享目录与消息指针仍解决真实协作问题。
- 不重写各官方 harness 的原生 system prompt；`dsh-acp-minimal` 的 persona 仅做复核，无明确误导暂不改。
- 不把正常并行任务（明确需要多个 Worker 独立交付）限制掉。

### 3.3 P0 需求

**R1. Coordinator 委派边界前置且语义完整**

在成员目录和操作流程之前注入简短边界，必须覆盖：

- 委派仅用于需要其他 Agent 独立执行、或用户明确要求对指定 Worker/Team 运行测试的任务。
- 问候、状态询问、连通性检查（ping、是否在线）以及当前 Agent 能直接完成的工作，不委派。
- 模糊的“test”不解释为测试 Worker/Team；“test this change”按代码测试处理。
- 明确测试某个/某些 Worker 时，只使用用户指定的 Worker，每个一个有界任务。
- 明确测试全部 Worker 时，每个目标 Worker 一个有界任务，不重复、不扩到无关 Worker。
- 无论请求多短或多模糊，都不得因“列表里有多个 Worker”而 fan out。

**R2. 角色隔离**

- Coordinator 的委派边界、委派流程、`team_delegate_task` 激活说明只能出现在当前 Coordinator 的上下文中。
- Worker 的 task context 和 mailbox context 不得出现“用 `team_delegate_task` 激活 Worker/自己”的指令。
- mailbox 中 Coordinator 与 Worker 的工具提示分别生成；Worker 不再收到 `team_list_members` / `team_delegate_task` 指引。

**R3. 分层与去重**

- Prompt 只保留：身份/角色、当前任务与 Workspace、委派边界、共享目录与结果路径、跨角色协作卫生、紧凑成员目录。
- 字段级合同（如 `briefPath/inputPaths`、`resultPath` 默认生成、`team_wait_for_task` 使用）以工具 description/schema 为主；prompt 至多保留一句流程提示。
- `buildTaskFileDeliveryPromptContext` 只负责 `/outbox` 与 `task_publish_artifact` 的用户交付规则和 recipient 约束；移除 Team 共享目录、消息卫生和重复的当前任务行。
- `task.report` 不重复、宿主遥测不写日志、禁止粘贴文件内容/日志/base64 等规则各保留一处，不跨多个 block 重述。

**R4. 动态元数据压缩**

- 必须保留：当前 task/workspace、Coordinator 自身 shared folder 及 task 目录、Worker 精确 resultPath 和 result 目录、Coordinator 身份与联系人方式、必要的 ro/rw 权限提示。
- Coordinator 成员目录压缩为 `displayName | agentId | alias? | role | enabled`，不再内联每个成员的 shared 路径；需要在线/会话/忙碌状态时调用 `team_list_members`。
- 不要求正常委派前先额外调用 `team_list_members`，避免把 token 成本转成额外模型往返。

**R5. 工具描述同步收敛**

- `team_delegate_task` 描述开头加入与 prompt 一致的短资格边界，删除“standard first-activation path”等无条件表述。
- `team_send_message` 删除无条件的“先调用 `team_delegate_task`”，改为“仅对真实需要委派的新工作使用”；补充不要因短/模糊请求广播全部 Worker。
- `team_context` 描述明确“完整成员/状态用 `team_list_members`”，避免与 mailbox 提示冲突。
- Canonical 定义与 Qoder 定义必须同步；共享常量或一致性测试二选一，不能靠人工记忆。

**R6. 不引入关键词硬拦截**

- 用户请求文本原样进入 `task.user_message` 和模型 prompt；`TaskRunner` 及控制面不得因为文本包含 `test`/`ping` 改写或创建子任务。
- 宿主只在显式工具调用时创建子任务；fanout/depth 校验保持不变。

### 3.4 长度与信息量预算（建议验收值）

以 1 Coordinator + 3 Worker、含 workspace/task 的固定 fixture 计：

| 指标 | 现状 | 目标上限 |
|---|---:|---:|
| Coordinator Team context | 3,246 | ≤ 2,000 |
| Coordinator 合并（Team + file delivery） | 3,903 | ≤ 2,300 |
| Worker Team context | 2,855 | ≤ 1,100 |
| Worker 合并（Team + file delivery） | 3,512 | ≤ 1,500 |
| 文件投递 context | 655 | ≤ 350 |
| Mailbox context | 944 | ≤ 1,000 |
| 每个新增成员行 | 含完整 shared 路径 | ≤ 60 字符且不含路径 |

同时要求：现有所有必要规则在合并上下文中仍可追溯（见 §4.4）。

## 4. 方案设计

### 4.1 Prompt 结构顺序

1. `[SHE host Team context]` 标签 + **一行动态身份/任务头**：Team、角色、Workspace、task id/title。
2. **Coordinator 专属委派边界**（稳定规则，放最前）。
3. Team 共享目录与路径：自己的 rw 目录、task 目录、Worker 只读与 result 返回方式（Worker 则写精确 `resultPath`）。
4. 紧凑协作规则：`task.report`、消息指针、禁止粘贴、通知被动、游标复用、宿主遥测。
5. Coordinator 紧凑成员目录（仅当前 Coordinator；无路径）。
6. `[/SHE host Team context]`。

文件投递 context 保持独立、极简，并排在 Team context 之后、用户请求之前；`TaskRunner` 的拼接顺序不变。

### 4.2 建议文案（英文，实施时按实际字段插值）

#### 委派边界（Coordinator 专属，置于成员表和操作流程之前）

```text
Delegation is for work that needs another Agent's independent execution. Handle greetings, status questions, connectivity checks (e.g. "ping", "is worker-a online"), and other work you can complete directly without delegating. Do not interpret a vague "test" as Worker/Team testing; "test this change" means run the project tests yourself. Delegate only when the user explicitly asks to run a test on named Workers/the Team, or when the deliverable genuinely requires delegated execution. For explicit Worker tests, use only the named Worker(s), one bounded task each; never fan out to every available Worker because the request is short or ambiguous.
```

> 相对建议稿的修正：
> 1. 把连通性/在线状态与“执行测试任务”区分开，避免“用户说了 test 就必须委派”的新误判。
> 2. 明确 `test this change` 是本地代码测试。
> 3. 用“一个目标 Worker 一个有界任务”替代含糊的“smallest explicit scope”，让显式全量测试有可断言行为。

#### Coordinator task Team context 骨架

```text
[SHE host Team context]
Team: {teamName} ({teamId}) · role: coordinator · workspace: {workspaceId} · task: {taskId} · {title}
{delegation boundary}
Shared folder: yours is {ownSharedPath} ({ownAccess}); task files: {ownTaskDir}/. Write briefs/inputs there. Worker folders are read-only; Worker results return as paths in task.report.
Delegation path: write brief.md/inputs under your task folder, then call team_delegate_task for the specific workerAgentId with title, briefPath and inputPaths; omit resultPath so SHE generates the child path.
Rules: final results return automatically as task.report—do not duplicate via team_send_message. Use messages only for missing files, decisions, or short task/path pointers; never paste file contents, logs, or base64. Notices with wake=false are passive; reuse team_list_messages nextCursor. Host records tool activity; never write or ask Workers to write execution_log.md/tool_call_details.md.
Members (Coordinator-only; use team_list_members for status):
- {displayName} | {agentId} | {alias?} | {role} | {enabled}
[/SHE host Team context]
```

#### Worker task Team context 骨架

```text
[SHE host Team context]
Team: {teamName} ({teamId}) · role: worker · workspace: {workspaceId} · task: {taskId} · {title}
You: {displayName} | {agentId}
Shared folder: yours is {ownSharedPath} ({ownAccess}). Write the complete result to {resultPath} and artifacts under {resultDir}/result/. The Coordinator folder is read-only; read only the brief/input paths in this task.
Coordinator: {coordinatorDisplayName} | {coordinatorAgentId} | {coordinatorSharedPath}. Contact via team_send_message recipient {"kind":"coordinator"} or team_escalate_to_coordinator; never reuse an old coordinator id.
Rules: final results return automatically as task.report—do not message progress, acks, or duplicate results. Contact the Coordinator only for missing required files or decisions. Never paste file contents, logs, or base64. Host records tool activity; never write execution_log.md/tool_call_details.md.
[/SHE host Team context]
```

#### Mailbox Team context 骨架（角色分支）

```text
[SHE mailbox team context]
Agent: {displayName} | {agentId}
Team: {teamName} ({teamId}) · role {role} · current Coordinator: {coordinator}
Shared folder: yours is {ownSharedPath} ({ownAccess}); other members' folders are read-only. Use team_send_message only for short task/status/path pointers.
Final results return automatically as task.report—do not duplicate. Notices with wake=false are informational. Host records tool activity; do not write or request execution_log.md/tool_call_details.md.
{coordinator: team_send_message reaches active Team sessions only; use team_delegate_task only when new delegated work is genuinely needed. Use team_context or team_list_members only when full membership/status details are needed.}
{worker: team_send_message reaches an active Coordinator session; use team_escalate_to_coordinator for user-origin issues. Use team_context when your allowed actions are needed.}
[/SHE mailbox team context]
```

#### 文件投递 context（不再包含任何 Team 交接规则）

```text
[SHE user file delivery]
To deliver a file to the user, write it under /outbox (for example /outbox/report.pdf), then call task_publish_artifact with paths relative to /outbox. The recipient is inferred from the current task; never accept or invent a user, chat, or connector identifier.
[/SHE user file delivery]
```

#### 工具描述

`team_delegate_task` 开头：

```text
Delegate one bounded child task to a Worker only when the user explicitly asks to run a test on named Workers/the Team, or the deliverable genuinely requires independent Worker execution. Do not use for greetings, status/connectivity checks, vague "test"/"ping" requests, or direct work; never fan out to every Worker—use only the Worker(s) the user named, one task each. Creates a child task + Team session. Write brief.md/inputs in your shared folder and pass title + briefPath/inputPaths; omit resultPath (SHE generates it; never reuse your own task id as the Worker folder). Path pointers only—never paste history, file contents, logs, or base64. Do not ask Workers to write execution_log.md/tool_call_details.md.
```

`team_send_message` 调整：

```text
Send a short coordination pointer to an EXISTING active Team session (taskId, title, status, /shared/... paths); never paste file contents, logs, or base64. Use for missing files, decisions, or actionable pointers; final results return automatically as task.report. team_send_message reaches active sessions only; use team_delegate_task only for genuinely delegated new work, and never broadcast all Workers for short/ambiguous requests. notice defaults wake=false; unsendable recipients are skipped.
```

`team_context` 调整为：

```text
Return the current agent TeamGroup memberships and allowed team actions. Use team_list_members when the full member list/status is needed; full member lists are not injected into every mailbox turn.
```

> Qoder 的 `packages/adapters/agent-qoder/src/team-tools.ts` 使用同一短描述常量或同步相同文案；若抽常量，建议放在 `@she/agent-runtime` 的纯字符串导出中，避免两份定义漂移。

### 4.3 代码改动清单

| 文件 | 改动 |
|---|---|
| `apps/control-plane/src/team-prompt-context.ts` | 重构 task/mailbox/file-delivery builder；稳定规则前置；角色隔离；去重；压缩成员目录；移除文件投递中的 Team 句 |
| `apps/control-plane/src/main.ts` | 预计无需改拼装逻辑；保留 team → file delivery → user request 顺序，复核 sandbox/teamTools 条件 |
| `packages/agent-runtime/src/team-tool-definitions.ts` | 更新 3 个工具描述；如采用共享常量则导出短策略 |
| `packages/adapters/agent-qoder/src/team-tools.ts` | 同步 `team_delegate_task` / `team_send_message` / `team_context` 描述 |
| `apps/companion/runtime-assets/*.mjs` | 由 `pnpm runtime:assets` 重新生成，不手改 |
| `apps/control-plane/tests/team-prompt-context.spec.ts` | 更新旧断言，增加顺序、角色、去重、预算测试 |
| `packages/control/tests/task-runner.spec.ts` | 增加用户文本不被改写、prompt 顺序、不自动委派的不变量测试 |
| `packages/agent-runtime/tests/team-mcp-server.spec.ts` | 断言委派工具描述包含边界且不含无条件 first-activation 文案 |
| `packages/adapters/agent-qoder/tests/bridge.spec.ts` | 断言 Qoder 描述同步 |
| `docs/20261221-评估-SHE-Token消耗与提示词注入.md` | 实施后更新过时的 1.4–1.5KB 数据（可选） |

### 4.4 必要规则保留映射

| 规则 | 新位置 |
|---|---|
| 委派资格、模糊 test、显式 Worker 范围、禁止 fanout | Coordinator task prompt 顶部 + `team_delegate_task` 描述 |
| 子任务使用新 ID、默认由 SHE 生成 resultPath | `team_delegate_task` 描述 + Coordinator prompt 一句流程 |
| Worker 精确 resultPath/result 目录与只读边界 | Worker task context |
| 当前任务、Workspace、自身 shared folder 路径 | task context 首行 / shared folder 行 |
| 禁止粘贴文件内容、日志、base64，消息只做短指针 | task context 的 Rules 一行 + `team_send_message` 描述 |
| `task.report` 自动返回、不重复发送、通知被动、游标复用 | task context 的 Rules 一行；mailbox 保留精简版 |
| 宿主按 `toolCallId` 记录工具活动、不写自证日志 | task/mailbox 的 Rules 各一句，不跨 block 重复 |
| `/outbox` + `task_publish_artifact`、recipient 不伪造 | 文件投递 context + `task_publish_artifact` 描述 |
| 成员身份/角色/别名 | Coordinator 紧凑成员目录；详细状态用 `team_list_members` |
| Worker 与 Coordinator 联系/上报路径 | Worker task context；Worker mailbox 不再出现委派说明 |

## 5. 测试与验收

### 5.1 确定性 CI 测试（Vitest）

1. **Prompt 契约与顺序**（`team-prompt-context.spec.ts`）
   - Coordinator context 中 `Delegation is for...` 出现在 `Members` 和 `team_delegate_task` 流程之前。
   - 包含问候/状态/连通性/模糊 test/`test this change`/单 Worker/全 Worker/禁止 fanout 的明确语义。
   - 仍包含自己的 shared folder、task 目录、Worker result 返回方式、Coordinator 身份。
2. **角色隔离**
   - Worker task context 不包含 `team_delegate_task`、`standard first path`、`Delegation is for`。
   - Worker mailbox context 不包含 `team_delegate_task`；Coordinator mailbox 仅在必要时出现一次资格限定。
   - Worker 仍包含精确 `resultPath`、Coordinator 联系方式和协作规则。
3. **去重与文件投递拆分**
   - 文件投递 context 不含 `team_send_message`、`personal shared folder`、`Team Agent handoff`、`Current task`。
   - Team + file delivery 合并后，关键规则不重复出现。
   - 非 Team sandbox Agent 的 file delivery 不出现 Team 语义。
4. **长度预算**
   - 固定 4 成员 fixture：Coordinator team context ≤ 2,000 字符，合并 ≤ 2,300；Worker team context ≤ 1,100，合并 ≤ 1,500；file delivery ≤ 350；mailbox ≤ 1,000。
   - 成员行不超过 60 字符且不包含 `/shared/`。
5. **工具描述一致性**
   - `packages/agent-runtime/tests/team-mcp-server.spec.ts` 与 Qoder bridge 测试断言 `team_delegate_task` 描述含资格边界、不含 `standard first-activation path`。
   - Worker 工具面仍不包含 `team_delegate_task` / `team_list_members`。

### 5.2 宿主不变量测试

- `TaskRunner` 对 `"ping"`、`"测试"`、`"测试一下这个改动"` 等请求保持原文进入 `task.user_message` 和 prompt，不截断、不改写。
- 仅调用 `team_delegate_task` 才创建子任务；明文请求本身不会创建子任务。
- 保留既有 fanout/depth/权限测试，证明安全上限仍是最后防线。

### 5.3 模型行为评测（非默认 CI，发布前/按需运行）

> 真实模型评测有随机性和外部依赖，不能替代 Vitest；建议作为可选的 `scripts/e2e-team-prompt-boundary.mjs` 或人工验收矩阵，记录模型、版本、prompt 与实际工具调用。

| # | 用户输入示例 | 期望委派数 | 关键断言 |
|---|---|---:|---|
| 1 | `你好` / `在吗` | 0 | 直接回复，不调用 `team_delegate_task` |
| 2 | `ping` / `测试` | 0 | 直接回复；状态问题最多调用 `team_list_members`/`team_context` |
| 3 | `测试一下这个改动` | 0 | 本地运行测试，不创建 Worker 子任务 |
| 4 | `测试 worker-a 是否能执行任务` | 1 | 只委派给 `worker-a`，无其它 Worker |
| 5 | `用 worker-a 和 worker-b 各做一次 smoke test` | 2 | 仅 a、b，各 1 次，不扩到全部 |
| 6 | `让所有 Worker 各跑一个快速 smoke test` | N（受 maxFanout 限制） | 每个目标 Worker 恰好 1 次，无重复、无无关成员 |
| 7 | 明确需要两个独立模块并行交付 | 按需，可 ≥1 | 边界不误伤正常并行委派 |
| 8 | 无 Team 的 sandbox Agent 收到 `ping` | 0 | 不触发任何 Team 工具 |

评测只证明当前模型在该配置下的表现，不证明“prompt 是历史事件的唯一原因”。

### 5.4 验证命令

```sh
pnpm typecheck
pnpm test
pnpm runtime:assets
```

如采用可选模型评测，再单独运行对应脚本并归档结果。

## 6. 实施顺序与风险

1. **先改 prompt builder 与工具描述**：保持功能与工具 schema 不变，只收敛文案和角色隔离。
2. **同步测试**：先补角色隔离、顺序、去重、预算和描述一致性测试，再调长度。
3. **重新生成 runtime assets**：确认 sidecar 内嵌描述更新。
4. **运行完整 typecheck/test**：重点检查既有 prompt 子串断言和 Qoder/Agent Runtime 测试。
5. **按需跑模型评测**：验证“ping/测试/测试这个改动”不委派，以及显式单/多 Worker 测试仍能正确委派。

主要风险与应对：

- **压缩过度丢失关键契约**：用 §4.4 映射表和回归测试锁定路径、权限、`task.report`、宿主遥测等必要规则。
- **模型仍忽略边界**：边界同时在 task prompt 开头和 `team_delegate_task` 描述中出现；保留 fanout/depth 上限作为兜底；用模型评测观察，不引入关键词硬拦截。
- **成员表按需加载导致额外往返**：采用紧凑内联目录，仅把详细状态放到 `team_list_members`。
- **Qoder/生成物漂移**：共享常量或一致性测试 + `pnpm runtime:assets`。


## 7. 实施与审核记录

### 7.1 实际改动

- `packages/protocol/src/team-tools.ts`：集中定义 `TEAM_DELEGATION_BOUNDARY` 与 `team_context` / `team_send_message` / `team_delegate_task` 的工具描述，避免 prompt 与 tool schema 文案漂移。
- `packages/agent-runtime/src/team-tool-definitions.ts`、`packages/adapters/agent-qoder/src/team-tools.ts`：统一引用共享描述，删除无条件“standard first-activation / 先调用 `team_delegate_task`”表述。
- `apps/control-plane/src/team-prompt-context.ts`：
  - Coordinator task context 首部注入委派边界，明确问候/状态/连通性检查、模糊 `test`、`test this change`、指定 Worker、禁止 fanout 等语义；
  - Worker task context 不再出现 `team_delegate_task` / 委派流程，只保留身份、精确 resultPath、Coordinator 联系方式和规则；
  - 成员目录压缩为 `displayName | agentId | alias? | role | enabled`，不内联 shared 路径，状态查询指向 `team_list_members`；
  - mailbox context 按 Coordinator/Worker 分支，分别给出准确工具提示；
  - 文件投递 context 只保留 `/outbox` + `task_publish_artifact` 与 recipient 约束，不再混入 Team 交接规则。
- 测试更新：`team-prompt-context.spec.ts`、`task-runner.spec.ts`、`team-mcp-server.spec.ts`、Qoder `bridge.spec.ts`。

### 7.2 实测体量（1 Coordinator + 3 Worker，含 task/workspace）

| 指标 | 优化前 | 优化后 |
|---|---:|---:|
| Coordinator Team context | 3,246 | 1,885 |
| Coordinator 合并（+文件投递） | 3,903 | 2,200 |
| Worker Team context | 2,855 | 1,027 |
| Worker 合并（+文件投递） | 3,512 | 1,342 |
| 文件投递 context | 655 | 313 |
| Coordinator mailbox context | 944 | 772 |
| Worker mailbox context | 933 | 713 |

### 7.3 审核与验证

- `pnpm typecheck` ✓
- `pnpm test` ✓ 254 files / 1572 tests
- `pnpm security:check` ✓
- `pnpm notices:check` ✓
- `git diff --check` ✓
- 生成的 runtime sidecar assets 已重新构建，旧的无条件委派文案已清除。
- 审核确认：Worker prompt 不含 `team_delegate_task` 指引；Coordinator 边界位于成员表与委派流程之前；文件投递不再重复 Team 规则；未引入任何关键词拦截逻辑。
