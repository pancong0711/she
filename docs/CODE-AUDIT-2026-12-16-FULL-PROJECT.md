# SHE 全项目代码审核与优化方向（2026-12-16）

> 审核基线：`feat/connector-access-simplification` @ `81d6773`（tag `dev`）
> 版本：Companion `0.8.29-dev.1` / Core `0.4.26-dev.1`
> 范围：`apps/`、`packages/`、`scripts/`、`.github/workflows/` 与关键 `docs/`
> 状态：审核完成；本文只记录问题、证据与优化建议，未修改业务代码
> 关联：
> - `docs/CODE-AUDIT-2026-12-11-FULL-PROJECT.md`
> - `docs/20261216-审核-人机小团队可行性与修复建议.md`
> - `docs/20261216-任务-AgentRole收敛与Team协调权限统一.md`
> - `docs/20261216-规划-人机小团队后续阶段与发布边界.md`

## 1. 审核结论摘要

**架构地基较好，工程纪律明显高于一般 MVP，但“多用户 + 多 Agent 团队”当前还不适合生产上线。**

| 维度 | 评价 | 说明 |
|---|---|---|
| 分层与模块边界 | ★★★★☆ | `protocol/core/control/store-sqlite/adapters/broker/companion/PWA` 边界清晰，有 import 架构测试 |
| 单 Owner 单 Agent 本地链路 | ★★★★☆ | 任务、会话、沙箱、模型代理、PWA 基本闭环 |
| 多 Agent 团队闭环 | ★★☆☆☆ | 存在已确认 P0：TaskRunner 未注入 Team MCP 必需上下文 |
| 多用户 / 多 Connector 隔离 | ★★☆☆☆ | 命令层存在越权读/取消/备份问题，事件流未按 Connector/principal 隔离 |
| 审批与授权一致性 | ★★☆☆☆ | ApprovalKernel 并发竞争、HTTP 路径失败仍扣 Grant 次数、TaskExecutionGrant 非原子 |
| 性能与可扩展性 | ★★☆☆☆ | 大量 `listAll()`、读路径写库、事务内网络探测、缺少关键索引 |
| 可靠性与恢复 | ★★☆☆☆ | Worker 停止顺序、事件无保留策略、后台任务无重启恢复、备份范围不完整 |
| 测试与发布门禁 | ★★★★☆ | 907 个单测通过；真实 E2E 未持续进 CI，notices 门禁不可复现 |

建议按 **P0 闭环与安全 → P1 可靠性与一致性 → P2 性能/体验/发布** 顺序推进；在 Sprint 1 与 Sprint 2 完成前，多 Agent 团队应限定为受控试点，不对外承诺无人监督或生产级多人协作。

## 2. 验证记录

项目规模：

- 源码：365 文件 / 79,566 行（不含测试与生成产物）
- 测试：183 文件 / 28,845 行

| 检查 | 结果 |
|---|---|
| `pnpm typecheck` | 通过 |
| `pnpm test` | 通过：183 files / 907 tests |
| `pnpm pwa:build` | 通过 |
| `pnpm security:check` | 通过：1112 files |
| `pnpm release:check-versions` | 通过：companion `0.8.29-dev.1` / core `0.4.26-dev.1` |
| `pnpm notices:check` | 失败：仅 `THIRD_PARTY_NOTICES.md` 生成日期 12-15 与当前日期 12-16 不一致，属日期抖动 |
| `git diff --check` | 通过 |

本次未复验：真实 Docker sidecar E2E、飞书/钉钉真机、Windows/macOS、浏览器 layout smoke。

## 3. P0：必须先修复的阻断项

### P0-1 Team MCP 任务上下文仍未注入，真实多 Agent 闭环不可用

**证据：**

- `packages/control/src/task-runner.ts:94`：`RunNextInput` 声明了 `promptMetadata`，但没有生产调用方传入；
- `packages/control/src/task-runner.ts:638-671`：仅当调用方传入 `promptMetadata` 时才传给 `agent.prompt()`；
- `apps/control-plane/src/worker.ts:105-118`：`runNext()` 未传 metadata；
- `packages/agent-runtime/src/client.ts:487-493`：Team MCP 的 actor context 完全依赖 `input.metadata` 中的 `agentSessionId/taskId/topicId`；
- `docs/TASKS.md` MX1.1 仍为 `[ ]`，与代码一致。

**影响：**

1. Coordinator 委派任务时取不到父任务，子任务没有 `parentTaskId/rootTaskId/delegationDepth`；
2. Team MCP 找不到 SHE Session，`createdByAgentSessionId` 为空；
3. 子任务完成后 `task.report` 缺少 recipient session，CommunicationDeliveryWorker 以 `recipient session is missing` 失败；
4. 任务树、深度限制、Coordinator → Worker → report 闭环全部不可靠。

**修复建议：**

- 不依赖调用方：在 `TaskRunner.consumePrompt` 内部强制合并
  `{ ...promptMetadata, taskId: task.id, topicId: task.topicId, agentSessionId: prepared.sheSessionId ?? agentSession.sessionId }`；
- 增加 TaskWorker → Runtime → Team MCP → TeamToolService → task.report 的集成测试，断言 actor 三字段、子任务树字段与报告投递。

### P0-2 外部 User 命令与事件流存在越权面

**证据：**

- `apps/control-plane/src/command-service.ts:1073-1117`：`/backup preview|run|status|list <groupId>` 完全不检查 `access`，任意 User 只要知道 groupId 即可触发备份/查看任务；
- `apps/control-plane/src/command-service.ts:731-760`：`/status <taskId>` 对 User 仅校验 `task.agentId === access.boundAgentId`；
- `apps/control-plane/src/command-service.ts:831-851`：`/cancel <taskId>` 同样只校验 `agentId`；
- User Connector 的 `boundAgentId` 是该 Connector 所有 allowed users 共用的默认 Worker；多个用户共享同一 Agent 时，用户 B 可通过枚举/推断 taskId 读取用户 A 的任务摘要、错误并取消其任务；
- `apps/control-plane/src/server.ts:406-424`：事件映射将 `task.user_message` 的完整文本映射为 `user.message`；
- `apps/control-plane/src/server.ts:703-772`：`/v1/events` 无 Connector/principal 过滤，持有共享 token 的任意 Connector 都能收到所有会话的用户消息与审批事件。

**修复建议：**

- 命令层统一接收 `conversationKey/access`；`/status`、`/cancel` 必须校验 task 所属 Topic 的 `conversationKey` 与当前 principal 一致，而不是只比 `agentId`；
- `/backup` 至少限制为 Owner，或校验 principal 属于目标 Team/Group；
- `/v1/events` 增加订阅作用域（`connectorId`、`principalId`、allowed topic/task 集合），或按 Connector 拆分事件通道；
- 避免向非相关 Connector 广播完整 `task.user_message` 文本；必要时只发 taskId/状态，正文由授权读取接口获取。

### P0-3 审批并发竞争 + Grant 次数泄漏

**证据：**

- `packages/approval/src/kernel.ts:165-205`：`ApprovalKernel.resolve()` 是“读 → 判状态 → 写”，无按 approvalId 的串行化或 CAS；
- 本次用构建后的 `dist` 实测：并发提交 `approve` 与 `reject`，两个调用都成功返回，最终状态由最后写入者决定；
- `apps/control-plane/src/main.ts:2095-2127`：HTTP `resolveApproval` 在调用 Kernel 前执行 `consumeGrantUse()`，但 `resolveWithReply` / `resolveExecution` 失败时没有 `releaseGrantUse()`；`cancelApproval` 同样存在该问题；
- `packages/control/src/task-execution-grant-service.ts:163-177`：`consume()` 基于调用方旧快照累加 `usedCount`，无互斥/条件更新，并发自动审批可能突破 `maxUses`；
- `packages/control/src/task-proposal-approval-service.ts:147-162`：先 list pending 再 create，并发请求可能创建重复审批。

**影响：**

- 同一审批可能产生相反裁定、重复 runtime reply 与冲突审计；
- 失败的审批操作仍消耗用户授予的有限次数；
- TaskExecutionGrant 并发自动审批可超出授权上限。

**修复建议：**

- Kernel 层按 approvalId 串行化，或在 SQLite 使用条件更新 `UPDATE ... WHERE status='pending'` 实现 CAS；
- 将“Grant 扣减 + 审批提交”放入同一事务/UnitOfWork；扣减失败或提交失败按 approvalId 幂等回滚；
- TaskExecutionGrant `consume` 复用 ApprovalDecisionAuthorizer 的串行化思路，重读持久化 Grant；
- 增加并发 approve/reject、并发 auto-approve、失败释放的回归测试。

## 4. P1：高优先级正确性、安全与可靠性问题

### P1-1 Companion 代理缺少 CSRF/配对保护，共享 Bearer 权限过宽

- `apps/companion/server.mjs:103-109` 默认允许 `https://pancong0711.github.io`；
- `apps/companion/server.mjs:3027-3055`：`/v1/*` 与 `/broker/v1/*` 的 `proxyApi` 只校验 Origin，不要求 `x-she-local-action`，并自动注入本地 control/broker token；
- Companion 自有 `/api/*` 虽检查 `x-she-local-action: 1`，但 CORS 明确允许 Pages origin 携带该 header，因此不能阻挡被攻陷的同源 Pages 脚本；
- `apps/control-plane/src/server.ts:774-777`、`apps/broker/src/server.ts:124-127` 使用普通字符串比较共享静态 Bearer；
- `apps/companion/server.mjs:1001-1011` 将 `SHE_TOKEN_FILE` 写入 Connector env，Connector 因而拥有完整控制面/ broker 管理权限，而不是最小 gateway 权限。

**建议：** 引入安装级配对 nonce/短时 token，所有变更请求（含代理）统一校验；限制 Pages origin 仅能执行只读或经配对后的操作；为 Connector 发放 scope 化独立 token；token 比较改用 `timingSafeEqual`。

### P1-2 TaskWorker / CommunicationDeliveryWorker 被宿主 OpenCode 凭据硬门控

- `apps/control-plane/src/main.ts:780-907`：先读取宿主 OpenCode 凭据，随后才创建并启动 TaskWorker 与 CommunicationDeliveryWorker；
- 凭据缺失或文件不可读时，纯沙箱部署的任务执行、WorkTask 结果回写、Mailbox 投递全部不可用。

**建议：** Worker 与宿主 OpenCode 解耦；仅当任务实际路由到 `host:opencode-default` 时再解析宿主凭据；CommunicationDeliveryWorker 独立于宿主 OpenCode 启动。

### P1-3 能力矩阵未与 sidecar `/v1/capabilities` 握手取交集

- `apps/control-plane/src/agent-runtime/agent-capability-profile.ts:53-100` 主要依据 runtime kind/mode/策略推导；
- `apps/control-plane/src/agent-runtime-manager.ts:476-502` 只检查 health/protocol，不读取 sidecar `tools.host-mediated`、`prompt.concurrent`；
- Qwen/dsh driver 仅在 `diagnostics()` 中读取 capabilities。

**影响：** 旧 sidecar 或 Team MCP 注册失败时仍显示 `canCoordinate=true`，可能被选为 Coordinator，形成“假绿”。

**建议：** `sandboxView/health` 阶段拉取 `/v1/capabilities`，按“recipe 预期 ∩ runtime 实际 ∩ policy”计算 profile；握手失败标记 degraded 并禁止 Coordinator 路由和 Grant 创建。

### P1-4 已持久化的调度/配额字段未进入执行路径

- `apps/control-plane/src/worker-group-router.ts:39-93`：只检查 WorkerGrant `enabled/expiresAt/allowedCapabilities`，未执行 `maxConcurrentTasks`、`maxQueuedTasks`、`priority`；
- `apps/control-plane/src/user-agent-grant-service.ts:182-208`：`UserAgentGrant.maxConcurrentTasks` 仅创建/展示，未参与限流；
- `AgentGroup.schedulingPolicy.maxConcurrentTasks` 仅存储展示；
- `packages/control/src/topic-queue.ts:116-129`：候选任务仅按 `seq` 排序，忽略 `priority`；
- `apps/control-plane/src/task-submission-service.ts:273-295`：调度提交未传递 priority/risk，任务实际落默认值。

**建议：** 在路由/领取前用 SQL 聚合检查 grant/group 并发与排队上限；队列按 priority + seq 排序；超限明确拒绝或入队；UI 字段与实际执行保持一致，并补负例测试。

### P1-5 事件流默认从序号 0 全量重放；无保留策略；Gateway Bridge 无重连

- `packages/store-sqlite/src/repositories/event-store.ts:88-103`：`cursor=null` 时从 `sequence > 0` 开始；
- `apps/control-plane/src/server.ts:714-772`：`/v1/events` 不传 cursor 时从头回放全部历史事件；
- `apps/pwa/src/api/gateway.ts:40-68` 与 `apps/pwa/src/pages/ChatPage.vue:660-669` 每次挂载/重连都不带 cursor；历史量大时会重放全部任务事件，已加载 transcript 可能被旧 `agent.delta` 再次追加；
- `packages/gateway-sdk/src/bridge.ts:38-45, 89-99`：事件泵断开后直接抛错，不重连，且 `pumpPromise` 无 catch；
- `pruneBefore` 从未在生产路径调用，`cursor_expired` 实际永不触发，`events` 表无限增长。

**建议：**

- `/v1/events` 支持 `tail=latest`（默认或显式）；客户端基于 snapshot/上次 cursor 续传；
- 服务端改为单事件轮询器/事件总线向多个订阅者扇出，避免每个连接每 500ms 查一次 SQLite；
- 实现事件保留/归档策略，让 `cursor_expired` 真正可用；
- `SheGatewayBridge` 增加带指数退避的断线重连、cursor 持久化、可观测的 `eventPumpState`。

### P1-6 `listByAggregate` 只取最早 N 条，且缺少索引

- `packages/store-sqlite/src/repositories/event-store.ts:105-113`：`ORDER BY sequence ASC LIMIT ?`；
- `apps/control-plane/src/agent-group-service.ts:375-383`：取最早 500 条再 `slice(-limit)`，事件超过 500 后最新审计永远不显示；
- `apps/control-plane/src/task-lifecycle-service.ts:70-76`：长任务详情只取最早 500 条 task events，末尾事件/产物事件缺失；
- `apps/control-plane/src/routes/events.ts:22-35`：aggregate 查询忽略 cursor 且固定 `hasMore:false`；
- `packages/store-sqlite/src/schema.ts` 没有 `events(aggregate_type, aggregate_id, sequence)` 索引，也没有 `tasks(agent_id, status)` 索引，相关查询全表扫描。

**建议：** 新增 `listLatestByAggregate`（`ORDER BY sequence DESC LIMIT ?` 后再反转）与 keyset 分页；补复合索引；替换所有 `listAll()` 后内存过滤的热路径。

### P1-7 HTTP/Domain 错误映射不完整，错误状态码失真

- `apps/control-plane/src/server.ts:708-710`：顶层 catch 永远返回 500；
- `apps/control-plane/src/http/errors.ts:24-32`：未处理 `ControlPlaneHttpError`；`ApprovalError` 的 `expired`、`invalid_decision`、`policy_unenforceable` 也全部落 500；
- 大量路由在 `try` 外调用 `readJson()`（如 `apps/control-plane/src/routes/topics.ts:62`、`apps/control-plane/src/routes/approvals.ts:93`），invalid JSON / 超 1MiB 请求本应 400/413，实际返回 500；
- `apps/control-plane/src/routes/tasks.ts` 的 `parseBoundedInt` 也在 try 外。

**建议：** 建立统一 `toHttpError(error)`，覆盖 `ControlPlaneHttpError`、`ApprovalError`、`TaskServiceError`、`BackupDomainError` 等；所有 `readJson` / 参数解析统一走该映射；补 400/409/413 路由测试。

### P1-8 关闭流程可能长时间挂起；并发限流器 `releaseAll` 破坏计数

- `apps/control-plane/src/worker.ts:76-81`：先 `await` 所有 loop，之后才 `cancelAll()`；正在执行的 30 分钟 prompt 不会被中止，升级/停止可能卡住；
- `apps/control-plane/src/communication-delivery-worker.ts:89-94`：停止时只 abort 循环，不把信号传给 Mailbox prompt；
- `apps/control-plane/src/main.ts:2397-2411`：shutdown 顺序等待且无超时；
- `packages/agent-runtime/src/event-queue.ts:50-64`：`releaseAll()` 把 `active` 置 0 并唤醒所有 waiter，但 waiter 恢复后不带计数；实测 `limit=1` 时 `releaseAll()` 后 waiter 与新 `acquire()` 可同时成功。

**建议：** 先发取消信号并传 `AbortSignal` 到所有 prompt，再限时等待；修复 `releaseAll` 语义并补并发测试；给 shutdown 加总超时与强制退出兜底。

### P1-9 后台任务无崩溃恢复；备份范围不完整

- `packages/backup/src/service.ts:147-152`：`start()` 用 `void execute()`，进程崩溃后 job 永久停在 `capturing/uploading`；
- `apps/control-plane/src/group-restore-service.ts:50-64`：restore 同样 fire-and-forget，重启后停在 `downloading`；
- `apps/control-plane/src/main.ts:2343-2347`：`/v1/admin/store-backup` 只备份主 `she.db`，未覆盖 `approvals.db`、`group-backups.db`、`connectors.json`、workspace registry、credential store。

**建议：** 后台任务改为持久化 claim/heartbeat/requeue 的工作队列，启动时恢复未完成任务；定义完整 SHE_HOME 备份清单或明确 RPO/RTO 与不可恢复数据边界。

### P1-10 性能：读路径写库、事务内网络探测、Worker Topic 饥饿

- `apps/control-plane/src/agent-runtime-manager.ts:148-168`：`mergedView()` 每次 `list()/get()` 都 `registrations.save()`；PWA 轮询与任务提交热路径都会触发无意义 SQLite 写入；
- `apps/control-plane/src/task-submission-service.ts:60-64, 140-141`：整个 submit 包在 UnitOfWork 写事务中，但内部调用 `agentRuntime.get()` → broker inspect + sidecar health 网络请求；`packages/control/src/topic-queue.ts:106-125` 同样在事务中调用 `agentConcurrencyLimit` → `getAgent`；写锁被外部 I/O 长时间占用；
- `apps/control-plane/src/worker.ts:101-127`：每轮都从 `topics.listAll()` 第一个 Topic 开始，领取成功立即重来，持续有活的第一个 Topic 会饿死后续 Topic。

**建议：**

- `mergedView` 仅在内容变化时更新，或把运行时探测结果与持久化元数据分离，禁止读路径写库；
- UnitOfWork 只包 DB 操作，先探测/解析 Agent，再开短事务写任务/租约；
- Worker 使用 round-robin Topic 游标与按优先级队列，避免首 Topic 独占。

## 5. P2：需要排期治理的问题

1. **Broker 宿主 home 挂载缺少敏感目录 denylist**
   `apps/broker/src/service.ts:304-318, 407-414` 允许挂载用户 home 下任意目录，包括 `~/.ssh`、`~/.aws`、`~/.gnupg`、`~/.config/gcloud`、`~/.config/she` 等。建议 deny-by-default + workspace 授权白名单 + 显式确认。

2. **task-class 消息无消费者**
   `apps/control-plane/src/task-submission-service.ts:299-333`、`apps/control-plane/src/task-lifecycle-service.ts:149-188` 写入 `deliveryClass:'task', state:'queued'`，但 `CommunicationDeliveryWorker` 只认 `inbox`（`communication-delivery-worker.ts:109-110`、`communication-service.ts:110-114`）。建议改为审计态或增加 task-class 消费者。

3. **DeferredCommunicationWorker 只扫最新 200 条**
   `apps/control-plane/src/deferred-communication-worker.ts:68-85` 固定 `limit=200` 且无 cursor/分页；较旧 deferred 消息可能永远不被激活或过期。

4. **旧文件存储迁移非事务**
   `apps/control-plane/src/main.ts:336-366`：逐条导入且无事务/完成标记；中途崩溃后下次启动因表非空跳过剩余记录，产生静默数据缺口。

5. **Grant 创建缺少实体校验**
   `packages/approval/src/approval-grant-service.ts:88-112`、`packages/control/src/task-execution-grant-service.ts:81-119` 不校验 Team/Agent/Topic 是否存在及成员关系，可能创建指向不存在对象的“幽灵授权”。

6. **Sidecar 工具请求先发送后登记 pending**
   `packages/agent-runtime/src/sidecar.ts:403-424`：`send(tool-request)` 早于 `pendingToolRequests.set()`，快速回复路径存在竞态。应先登记再发送。

7. **Model Proxy 安全与阻塞**
   `packages/model-proxy/src/index.ts:500-514` 允许任意 `http(s)` upstream（含 loopback/私网/metadata IP），建议增加域名/IP 策略；`reserve()/recordUsage()` 每次请求同步写整份 capability JSON（`570-625`），高并发会阻塞事件循环，建议异步批量持久化。

8. **CI / 发布可复现性**
   - `scripts/generate-third-party-notices.mjs:21,243` 使用当天日期，`notices:check` 隔天必失败；
   - `.github/workflows/ci.yml` 未执行 `notices:check`；
   - `scripts/e2e-pwa-layout.mjs` 无 Chrome 时以 skipped 成功退出；
   - Docker E2E 未纳入 nightly CI；
   - dev → stable 晋级清单仍未固化。

9. **巨型文件与前端结构债**
   `apps/broker/src/service.ts` 2850 行、`apps/control-plane/src/main.ts` 2422 行、`apps/pwa/src/pages/SandboxesPage.vue` 1732 行、`apps/pwa/src/components/GatewayPanel.vue` 1210 行、`apps/control-plane/src/command-service.ts` 1142 行、`apps/control-plane/src/team-tool-service.ts` 1132 行、`apps/pwa/src/pages/TeamsPage.vue` 977 行、`apps/pwa/src/pages/ChatPage.vue` 887 行。建议优先拆 `main.ts` 的应用服务/路由装配与 `SandboxesPage` / `GatewayPanel` 的子组件。

10. **PWA 请求去重只清 map 不取消旧读**
    `apps/pwa/src/api/request-deduper.ts` 与 `apps/pwa/src/api/http.ts`：mutation 前 `clear()` 只移除 in-flight 身份，旧 GET 仍会返回并可能用旧数据覆盖新状态。建议引入 query cache / refresh coordinator 与请求版本号。

## 6. 架构优化方向

### 6.1 领域与控制面

- 统一应用服务层：`main.ts` 拆分 bootstrap/config、service wiring、gateway handler、approval handler、team handler、admin handler；
- 所有跨聚合写操作统一 UnitOfWork：Team Coordinator 切换、Grant 扣减 + 审批、委派 fanout 检查 + 任务创建、提案自动审批 + 物化；
- 事务只包 DB：任何网络/进程探测移出 SQLite 写事务；
- 统一错误模型：领域错误码 → HTTP 状态 / Gateway SheError 单点映射。

### 6.2 存储与查询

- 用目的化 Repository 方法替换 `listAll()` 内存过滤：`claimNextTask`、`countActiveByAgent`、`listLatestByAggregate`、`summarize...`、`listDueSchedules` 等；
- 增加关键索引：`events(aggregate_type, aggregate_id, sequence)`、`tasks(agent_id, status, created_at)`；
- 事件保留、归档与 cursor 过期策略；
- 统一持久层边界：明确 `she.db`、`approvals.db`、`group-backups.db` 与 JSON 配置的职责，提供完整备份/恢复方案；
- 迁移脚本版本化、事务化、可重入。

### 6.3 执行与调度

- TaskWorker 与宿主 OpenCode 解耦；
- 持久化执行槽/公平队列：round-robin Topic、priority、per-agent/per-grant 配额；
- 统一取消/暂停/停止语义：Task turn、Mailbox turn、Sandbox stop 进入同一取消与结算模型；
- Mailbox 投递 claim 增加 heartbeat/lease，避免长 prompt 被误判超时；
- 后台 backup/restore/materialization 改为可恢复 worker，而非 fire-and-forget。

### 6.4 协议与事件

- Gateway 事件增加作用域字段（connectorId / principalId / conversationKey）并按订阅过滤；
- 明确 cursor 契约：客户端恢复、`tail=latest`、replay window、at-least-once 语义；
- 服务端事件总线替代“每连接轮询 SQLite”；
- 完成 User → Worker → Coordinator 升级事件与频道回写协议（或明确标为非目标）。

### 6.5 安全

- Connector 独立 scoped token，替代共享全权限 control token；
- Companion 安装配对 nonce，所有变更接口与代理统一校验；
- `timingSafeEqual` + UDS peer credential（若未来扩 TCP/TLS）；
- Broker home mount 敏感目录 denylist；
- OS keychain / 加密凭据后端；
- Approval payload 字段级脱敏或加密存储；
- Model proxy upstream allowlist / SSRF 防护。

### 6.6 PWA

- 全局 query cache + 单一 refresh coordinator，替代各页面重复轮询；
- 事件流单例订阅 + cursor 持久化，页面消费共享 store；
- 拆分 `SandboxesPage`、`GatewayPanel`、`TeamsPage`、`ChatPage`；
- 抽 `PageHeader`、`DataTable`、`FieldGrid`、`ConfirmDialog`；
- 大列表虚拟化、路由级错误边界、可访问性基线。

### 6.7 测试与发布

- 单测保持 907 基线，新增 P0/P1 回归：metadata 注入、User 命令越权、审批并发、Grant 释放、事件 cursor；
- CI 增加 `notices:check`（先修日期抖动）；
- 浏览器 layout smoke 无浏览器时 fail 或明确 required job；
- nightly 真实 Docker E2E（OpenCode/dsh/Qwen + model-proxy + Team MCP）；
- Windows/macOS 冒烟矩阵与 dev → stable 晋级/回滚清单。

## 7. 建议的首轮修复清单

### Sprint 1（P0，先打通闭环与安全底线）

1. `TaskRunner` 强制注入 `taskId/topicId/agentSessionId` + 多 Agent 集成测试；
2. `/status`、`/cancel` Topic/principal 归属校验；`/backup` Owner/Group 授权；`/v1/events` 按 Connector/principal 过滤；
3. `ApprovalKernel` 按 approvalId 串行化/CAS；HTTP 审批路径失败释放 Grant；`TaskExecutionGrantService.consume` 原子化；
4. Companion 变更请求配对 nonce；proxy 与本地 action 统一 CSRF 校验。

### Sprint 2（P1，可靠性与一致性）

5. TaskWorker/CommunicationDeliveryWorker 与宿主 OpenCode 解耦；
6. Capability profile 与 sidecar capabilities 取交集，握手失败 fail-closed；
7. 执行 WorkerGrant/UserAgentGrant/Group 并发与队列配额；
8. 事件流 cursor、tail、保留策略、单事件总线；`SheGatewayBridge` 重连；
9. 修复 HTTP 错误映射、`listByAggregate` 最新 N 查询及复合索引；
10. 修复 worker shutdown 顺序、`PromptConcurrencyLimiter.releaseAll`、Mailbox 取消信号。

### Sprint 3（性能/体验/发布）

11. 去除读路径写库与事务内网络 I/O；Worker Topic round-robin；清理 `listAll()`；
12. 后台任务持久化恢复；完整备份清单；迁移事务化；
13. 拆巨型文件与 PWA query cache；补 notices/CI/Docker nightly；
14. Broker home denylist、Connector scoped token、keychain 方案。

## 8. 最终判断

SHE 的模块化、协议边界、沙箱与凭据隔离、单 Agent 控制面已经具备良好基础，测试数量和门禁也较扎实。当前主要风险不在“缺少功能”，而在 **多 Agent/多用户场景下的事实一致性与授权边界尚未收口**：

- 多 Agent 闭环仍被 P0 metadata 缺陷阻断；
- 外部 User 命令与事件流存在越权面；
- 审批/授权并发与失败回滚不完整；
- 本地 Companion 与 Connector 的信任边界过宽；
- 性能层面存在读路径写库、事务内网络探测、全表扫描和重复事件回放。

在 Sprint 1 与 Sprint 2 完成前，应将多 Agent 团队限定为受控试点，不作为无人监督或生产级多人协作平台对外承诺。
