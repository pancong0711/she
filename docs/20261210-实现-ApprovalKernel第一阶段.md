# 实现记录：Approval Kernel 第一阶段

> 日期：2026-12-10 ｜ 状态：第一阶段已完成，可并行评审
> 分支：`feature/approval-kernel-phase1`
> 关联：
> - `docs/20261210-设计-Agent权限审批与多Agent授权.md`
> - `docs/20261210-设计-双线并行与审批平台边界.md`
> - `docs/20261210-设计-Agent回复任务与结果列表语义.md`

## 1. 本阶段目标

在不改动消息 wire schema、Task schema 和 PWA 的前提下，先完成一个可独立测试的审批内核与工具权限策略，作为后续两条线并行的公共接口。

本阶段只做：

- runtime 无关的 Approval Kernel；
- permission 领域类型；
- PermissionPolicy；
- Qwen permission_request 规范化；
- 共享 fixture 和单元测试。

本阶段不做：

- 修改 `@she/protocol` 的消息类型；
- 修改 PWA；
- 接入真实 Qwen adapter 的 `permission_request` 回复链路；
- TaskProposal / TaskExecutionGrant；
- Leader 代批 API / Team MCP 工具；
- 持久化到 SQLite。

## 2. 新增包

```text
packages/approval/
├─ package.json
├─ tsconfig.json
├─ src/
│  ├─ types.ts       # 通用 approval 类型和事件
│  ├─ errors.ts      # 稳定错误码
│  ├─ kernel.ts      # 状态机、幂等、过期、取消、reply_failed
│  ├─ policy.ts      # 工具权限 policy 与风险分类
│  ├─ qwen.ts        # Qwen permission_request 规范化
│  ├─ grants.ts      # Leader 工具权限 ApprovalGrant 守卫
│  ├─ coordinator.ts # Qwen permission -> policy -> kernel -> runtime reply
│  ├─ wire.ts        # approval wire invariants and record validation
│  ├─ file-store.ts  # atomic file-backed ApprovalStore
│  ├─ service.ts     # ApprovalService facade
│  ├─ qwen-runtime.ts# Qwen permission reply HTTP transport
│  ├─ qwen-bridge.ts # session-aware Qwen coordinator bridge
│  ├─ permission-reply.ts # resolved permission -> runtime reply target
│  ├─ callback-runtime.ts # host callback -> PermissionApprovalRuntime
│  ├─ sqlite-store.ts # SQLite-backed ApprovalStore
│  └─ index.ts
├─ fixtures/
│  ├─ permission-policy-cases.json
│  ├─ qwen-permission-cases.json
│  ├─ approval-task-execution.json
│  └─ approval-permission-high-user.json
└─ tests/
   ├─ kernel.spec.ts
   ├─ policy.spec.ts
   ├─ qwen.spec.ts
   ├─ grants.spec.ts
   ├─ coordinator.spec.ts
   ├─ wire.spec.ts
   ├─ store-service.spec.ts
   ├─ qwen-runtime.spec.ts
   ├─ qwen-bridge.spec.ts
   ├─ service-reply.spec.ts
   ├─ callback-runtime.spec.ts
   ├─ sqlite-store.spec.ts
   └─ contract.spec.ts
```

根 `tsconfig.json` 已增加 `packages/approval` project reference；`pnpm-lock.yaml` 只增加空的 workspace importer。

## 3. Approval Kernel

### 3.1 类型

`src/types.ts` 定义了：

- `ApprovalRisk`：`low | medium | high | critical`；
- `ApprovalStatus`：`pending | approved | denied | expired | cancelled | reply_failed`；
- `ApprovalOption`：canonical `effect` + `scope`，不依赖上游 label；
- `ApprovalPrincipal`：`user | leader | policy | system`；
- `ApprovalSubjectRef`：`kind + id + version`；
- `ApprovalRequest`：支持 `kind` 和 payload 泛型；
- `ApprovalRecord` / `ApprovalResolution` / `ApprovalEvent`。

`kind` 当前包含 `task_execution` 和 `permission`，但 Kernel 本身不强依赖具体领域 payload。

### 3.2 Kernel 能力

`src/kernel.ts` 实现：

- `create(request)`：创建 pending 审批并发出 `approval.requested`；policy 存在时同时发 `approval.evaluated`；
- `resolve(id, decision)`：只接受 pending 状态，校验 option effect，写 resolution 并发出 `approval.resolved`；
- 重复提交相同决定幂等返回；
- 冲突决定抛 `conflict`；
- `cancel(id, by)`：任务取消或 session 结束时撤销 pending；
- `expireDue(now)`：扫描并过期超时审批；
- `markReplyFailed(id, detail)`：runtime 回复失败时保留 resolution 并进入 `reply_failed`。

错误码：

```text
invalid_request
not_found
conflict
expired
invalid_decision
policy_unenforceable
```

### 3.3 存储

本阶段提供 `InMemoryApprovalStore`，用于测试和 contract 验证。Kernel 通过 `ApprovalStore` 接口注入存储，后续可接 SQLite，不需要改状态机。

所有变更都同时写入 `onEvent` 回调，后续可直接映射到领域事件表。本阶段不定义最终 wire schema。

## 4. PermissionPolicy

`src/policy.ts` 实现第一版工具权限策略：

```text
critical hard deny
  → explicit deny
  → safe allow
  → ask
```

当前规则：

- critical deny：
  - sudo / su / pkexec / doas / setcap / mount / nsenter / unshare；
  - `rm -rf`；
  - credential-like 文件（`.env`、`.pem`、`.key`）；
- deny：
  - 工作区外文件读写；
  - `webfetch` / `websearch` / `subagent` / `task`；
  - 危险 git 操作：commit / push / merge / reset --hard / clean；
  - npm / pnpm / yarn 安装；
  - network action；
- allow：
  - workspace 内文件读写；
  - 低风险只读 shell：pwd / ls / cat / head / tail / grep / rg / find / wc / stat；
  - read-only git：status / diff / log / show / branch / rev-parse；
  - `npm test` / `pnpm test` / `node --version` 等已知构建测试命令；
- ask：
  - 未知 shell 命令；
  - 未知工具；
  - MCP tool；
  - 缺路径的文件操作。

已知限制：

- 这是应用层纵深防御，不是 shell parser，也不是 OS 沙箱；
- shell 参数和路径检查只能降低风险，最终隔离仍依赖 broker 的只读 rootfs、cap-drop、no-new-privileges 和固定挂载；
- 后续需要真实 Qwen/OpenCode E2E 校准规则，避免误报和漏报。

## 5. Qwen permission_request 规范化

`src/qwen.ts` 实现：

- `normalizeQwenPermissionOptions`：
  - 将上游 option 映射为 canonical `effect` / `scope`；
  - 支持 approve / reject / cancel / unknown；
  - 识别 once / session；
- `normalizeQwenPermissionRequest`：
  - 从 `toolCall.title` / `kind` / `rawInput` 推断 action；
  - 生成 permission payload、`requestHash` 和 `subject.version`；
  - 调用 PermissionPolicy；
  - 返回 policy decision、risk、建议 decision 和 optionId；
  - 如果没有匹配的 allow/reject option，返回 `enforceable=false`，调用方不得回退放行。

### 5.1 Leader 工具权限 ApprovalGrant 守卫

`src/grants.ts` 实现 `checkLeaderApprovalGrant`，只处理工具权限代批：

- 校验 grant 属于当前 Leader；
- 禁止 Leader 审批自己的请求；
- 要求同一 team、请求来自该 Leader 委派的任务；
- 校验 revoked / expired / maxUses；
- 只允许 low/medium，high 必须升级用户，critical 由策略拒绝；
- 校验 toolKinds、allowedPathPrefixes 和 allowNetwork；
- 不包含 Task 创建、TaskProposal 审批或 TaskExecutionGrant 逻辑。

### 5.2 PermissionApprovalCoordinator

`src/coordinator.ts` 把现有模块串成可测试的完整 permission 流程：

```text
Qwen request
  → normalizeQwenPermissionRequest
  → PermissionPolicy.evaluate
  → ApprovalKernel.create
      allow  → auto approve + runtime.replyPermission
      deny   → auto reject + runtime.replyPermission
      ask    → pending，等待用户/Leader resolve
      无法映射上游 option → cancel + policy_unenforceable
  → reply 失败 → reply_failed，不伪造成功
```

提供的 API：

- `handleQwenPermission(input, options)`；
- `resolvePending({ approvalId, decision, resolvedBy, optionId?, reason? })`。

`resolvePending` 会在 Kernel 写入终态后调用 runtime 回复；如果 runtime 回复失败，
Kernel 会进入 `reply_failed`。该协调器只处理 permission，不涉及 Task 执行审批。

### 5.3 Task Proposal 兼容 helper

`src/subject.ts` 新增：

- `TaskProposalApprovalSource`：只依赖 `proposalId + planVersion + planDigest` 的结构化输入；
- `taskExecutionApprovalSubject(source)`：映射为 `kind='task_proposal'` 的 `ApprovalSubjectRef`；
- `approvalSubjectMatches(subject, current)`：判断审批是否仍对应当前 plan 版本和 digest。

`ApprovalKernel.resolve` 同时支持：

- `expectedSubjectVersion`；
- `expectedSubjectDigest`。

调用方在 plan revision 后传入当前 proposal 快照；不匹配时 fail-closed 返回 `conflict`，避免旧审批被复用。

### 5.4 Wire compatibility validation

`src/wire.ts` 为任务线 wire schema 提供运行时 invariant：

- permission：`subject.id = permissionId`、`subject.version = requestHash`、`toolName` 一致；
- task_execution：`subject.id = proposalId`、`subject.version = plan-v<N>`、`subject.digest = planDigest`；
- options 唯一且至少包含 approve + reject/cancel；
- record 状态与 resolution、option effect 一致；
- `assert*WireCompatible` 在跨领域/trancript/gateway 前 fail-closed。

`PermissionApprovalCoordinator` 在创建 approval 前调用 request validator，避免不合法的 Qwen option / payload 进入 Kernel。

### 5.5 ApprovalContext 与筛选

`ApprovalRequest` 增加可选 `context`：

```ts
context?: { taskId?: string; topicId?: string; teamGroupId?: string }
```

`ApprovalKernel.list` / `listPending` 支持按 taskId/topicId/teamGroupId 过滤，为 Approvals 页面和 Leader 路由提供基础查询能力。wire schema 建议在下一版 additive 增加同名可选字段。

### 5.6 Task-line response integration

任务线已在 `067439b` 完成 review 回应：

- `computeProposalPlanDigest` 冻结并覆盖材料字段；
- `detectMaterialProposalChanges` 补全 plan/taskTree/constraints；
- `TaskProposal -> task_execution approval` 映射服务直接使用审批线的 subject helpers；
- wire payload 的 planVersion/digest 改为 subject 的可选展示副本。

审批线已同步：

- Qwen normalization 支持 taskId/topicId/teamGroupId context；
- wire validator 支持 subject-only task_execution payload；
- record lifecycle validator 继续作为 transcript/gateway 投影门禁。

仍待任务线补充：

- wire schema 可选 `ApprovalContext`；
- `PERMISSION_APPROVAL_FIXTURE.requestedBy` 从 policy 改为 runtime/system。

### 5.7 持久化与 ApprovalService

新增：

- `FileApprovalStore`
  - 实现现有 `ApprovalStore` 接口；
  - 0600 文件 + 0700 目录；
  - 临时文件 + rename 原子写；
  - 拒绝 symlink；
  - 用于本地开发、测试和尚未接 SQLite 的过渡环境。
- `ApprovalService`
  - 包装 ApprovalKernel；
  - `create/get/list/listPending/resolve/cancel/expireDue/markReplyFailed`；
  - `cancelForTask(taskId, by, reason)`：任务取消/session 关闭时批量撤销该 Task 的 pending approval；
  - 后续 control-plane 可以把它适配为 HTTP API，而不需要重新实现状态机。

本阶段仍不提供 SQLite repository；生产路径应以 SQLite 为最终存储，FileApprovalStore 作为过渡和测试实现。

### 5.8 Qwen permission reply transport

新增 `QwenPermissionRuntime`，实现 `PermissionApprovalRuntime`：

- `POST /session/<qwen-session>/permission/<permissionId>`；
- body `{ outcome: { outcome: 'selected', optionId } }`；
- 支持 bearer token、超时、URL 编码；
- 非 2xx/transport error fail-closed。

它只负责传输，不决定 allow/deny；策略与状态仍由 coordinator/kernel 决定。

### 5.9 QwenPermissionApprovalBridge

新增 session-aware bridge：

- `handlePermission(input, { runtimeSessionId, agentId, agentSessionId, taskId?, topicId?, teamGroupId? })`；
- `resolvePending({ runtimeSessionId, approvalId, decision, resolvedBy, optionId?, reason? })`；
- 按 runtimeSessionId 缓存 coordinator；
- 自动审批和 pending 审批都通过同一个 QwenPermissionRuntime 回传；
- `clearSession` 释放 session 级缓存。

该 bridge 是后续 adapter 接入的边界，不直接修改 Qwen adapter 文件。

### 5.10 resolveWithReply 与 runtime reply target

新增：

- `ApprovalService.resolveWithReply`：
  - 先 resolve；
  - 再调用 runtime reply 回调；
  - reply 失败时自动 `markReplyFailed`，不伪造成功。
- `ApprovalService.rejectWithReply`：
  - permission 取消/拒绝时选择 reject/cancel option 并回复 runtime；
  - 无可用 option 时 cancel 并返回 `replied:false`。
- `permissionReplyTarget(record)`：
  - 提取 `agentSessionId/agentId/runtimeId/permissionId/optionId`；
  - task_execution approval 返回 undefined。

这些 API 是为 control-plane permission 分支准备的；当前 task line 的 `/v1/approvals/:id/resolve` 只更新 Kernel，尚未回复 agent runtime，已在协调文档 §18 写清楚需要对方配合。

### 5.11 CallbackPermissionApprovalRuntime

新增 host-callback runtime adapter：

- control-plane 可以把 `replyInteraction` 包装成 `PermissionApprovalRuntime`；
- 不需要 control-plane 直接访问 Qwen daemon；
- 自动 allow/deny 与 pending resolve 都复用同一 callback；
- 与 `PermissionApprovalCoordinator`、`ApprovalService.resolveWithReply` 兼容。

这是 control-plane owner 模式下的正式接线方式；`QwenPermissionRuntime` / `QwenPermissionApprovalBridge` 保留给嵌入式/测试路径。

### 5.12 SQLite ApprovalStore

新增 `SqliteApprovalStore`：

- `node:sqlite` 持久化；
- `approvals` 表保存完整 record JSON 和索引列；
- 0600 数据库文件；
- 支持重启加载和 Kernel list 过滤；
- 与 `FileApprovalStore` 共用 `ApprovalStore` 接口。

这为 control-plane 从 FileApprovalStore 迁移到 SQLite 做好准备，不需要修改 ApprovalKernel/ApprovalService。

### 5.13 尚未接入 adapter 的原因

真实 adapter 接入需要：

1. 消息/任务线确认 permission event 的 wire schema；
2. 决定 `interaction-request` 是否继续承载 question，permission 是否新类型；
3. 任务线确认 permission 在 transcript / PWA 的展示位置；
4. 控制面增加 Approval Kernel 的生命周期持有者。

因此本阶段先把规范化逻辑独立成可测试模块，避免与 protocol / PWA 文件冲突。

## 6. 共享 fixture

### 6.1 `permission-policy-cases.json`

覆盖：

- safe shell；
- sudo；
- rm -rf；
- sensitive `.env`；
- outside workspace；
- workspace write；
- dangerous git；
- package install；
- unknown shell；
- unknown tool；
- network。

### 6.2 跨领域 approval fixture

- `approval-task-execution.json`：验证 Kernel 支持 `task_execution` 与 `digest`，但不实现 Task 领域；
- `approval-permission-high-user.json`：验证 high risk permission 由用户审批；
- `contract.spec.ts` 还验证同一个 proposal 可以有多个 approval / 多个 WorkTask 关联，Kernel 不内置一对一假设。

### 6.3 `qwen-permission-cases.json`

覆盖：

- Qwen safe shell → policy allow → approve once；
- Qwen critical shell → policy deny → reject；
- Qwen unknown tool/option → policy ask → enforceable。

这些 fixture 可直接给消息/任务线作为 contract 测试的输入，避免两条线对 permission 语义理解不同。

## 7. 验证

```text
./node_modules/.bin/tsc -b     ✓
./node_modules/.bin/vitest run ✓ 116 files / 578 tests
packages/approval tests        ✓ 14 files / 63 tests
```

注：由于本机 pnpm store 数据库异常，直接使用 `pnpm` 会触发 install 检查失败；本阶段验证使用仓库内 `node_modules/.bin/tsc` 和 `node_modules/.bin/vitest`。`pnpm-lock.yaml` 已补上 `packages/approval: {}` importer。

## 7.1 任务线 review 整合

任务线 §9 的 4 个契约修正点已整合：

- Kernel 只保存 `subject.id + version + digest`，不建模 Proposal/Turn/Task，也不保存 Proposal 正文；
- 同一 Proposal 可以有多个 approval / WorkTask 关联，contract test 覆盖；
- `TaskExecutionGrant` 的精确语义已写回协调文档；`ApprovalGrant` 只实现工具权限代批；
- 结果列表与 permission 审批列表的 UI 边界已确认，permission 只进入 Task 详情/时间线。

## 8. 下一阶段接口

### 8.1 与消息/任务线的已确认项与待办

已确认：

- `packages/protocol/src/approval.ts` 的 approval wire v0 与审批域类型可一一映射；
- transcript 使用 `role='approval'`，permission 不进入结果列表；
- permission question/artifact 继续分离；
- approval wire 需要运行时 invariant，审批线已提供 validator。

待任务线在下一版 additive schema 中补充：

- 可选 `ApprovalContext`：`taskId/topicId/teamGroupId`；
- `PERMISSION_APPROVAL_FIXTURE.requestedBy` 从 policy 改为 runtime/system；
- 在 fixture 测试中校验 `subject.id/version/digest` 与领域 payload 一致。

### 8.2 需要审批线继续实现

- wire record → transcript/gateway 的映射适配器；
- SQLite / store 持久化；
- 控制面 ApprovalService；
- Qwen adapter 接入（把规范化结果映射到 wire view）；
- OpenCode 规则迁移；
- PWA permission 审批卡片；
- ApprovalGrant 和 Leader 代批；
- 超时、取消、reply_failed 的真实任务集成。

### 8.3 建议集成顺序

1. 消息/任务线先给 approval schema 草案；
2. 审批线把 `normalizeQwenPermissionRequest` 接进 Qwen adapter 的 permission 分支；
3. 控制面用 Approval Kernel 管理 pending approval；
4. PWA 读取 pending approval 并复用 ApprovalCardFrame；
5. 最后接 Leader 代批和 TaskExecutionGrant 的并行工作。
