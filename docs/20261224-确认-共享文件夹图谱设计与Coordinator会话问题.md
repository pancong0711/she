# 确认与设计：Coordinator 回复串窗、Team 共享文件夹创建失败、图谱式管理与 Session 可见性

> 日期：2026-12-24  
> 状态：问题确认 + 产品/技术设计稿 + 新回归的代码修复任务需求 + 重建/设置变更能力设计 + `/cancel`/Coordinator 阻塞审计 + 工具调用/任务路径/完成回执优化 + **宏观审计与优化路线重排**；**本文不修改代码**  
> 代码基线：`main` `7c1d751`（SHE 0.8.63-dev.1）；连接器基线：`feishu4dsh@0.29.0`（SHE 直连模式）  
> 关联文档：
> - `docs/20261223-优化-A2A消息与Team共享空间.md`
> - `docs/20261203-确认-SHE-任务进度折叠与回复目标.md`
> - `docs/20261221-待开发-Worker-Agent-Session-New缺失确认.md`
> - `docs/SANDBOX-CONTAINER-RECREATE.md`
> - `feishu4dsh@0.29.0` 源码（`src/integrations/she/runtime.ts`、`src/gateway/she-gateway.ts` 等）

> 阅读顺序：§0 为 14 个问题的证据速览；**§0.1 为跨问题宏观审计、统一事实源与依赖重构**；§1–§11 为逐问题证据与详细需求；**§12 为重构后的开发路线图与优先级（执行排期以此为准）**；§13 为按问题拆分的细节验收清单。  
> 实现进度记录：`docs/20261224-开发-Phase1任务身份与取消链路实现记录.md`（分支 `feat/phase1-p0-runtime-hardening`，按批记录已落地代码、测试与未完成项）。  


## 0. 结论速览

| # | 问题 | 结论 | 性质 |
|---|---|---|---|
| 1 | 给 Coordinator 发消息，`/session new` 后部分回复跑到其他飞书窗口/聊天根 | **代码层确认存在目标错配缺陷**：SHE 直连模式下，feishu4dsh 用全局 `topicTargets[topicId]` 作为任务事件回退目标，而 `topicId` 不是会话/窗口唯一标识，可被多个飞书话题、Team 子任务或 PWA 任务共享/覆盖。**飞书线程锚本身没坏**，坏的是“事件 → 哪个飞书 RenderTarget”的关联。此前 dsh 本地 bridge 的修复不覆盖 SHE 直连链路。 | 缺陷；需按 1.4 采集一条实际错配事件链确认触发路径 |
| 2 | 一键创建 Team 共享文件夹失败，Coordinator 文件夹缺 rw，Worker 文件夹缺 Coordinator ro | **星型拓扑计算本身正确**；实际状态精确对应“Coordinator sandbox 的挂载重绑失败，Worker 全部成功”。直接原因是该 sandbox 的镜像身份 pin 与本地当前镜像不一致，`broker.recreate` 在改了挂载前 fail-closed。 | 环境/镜像漂移触发，叠加当前部分失败 UX 不清晰 |
| 3 | 用图谱替代 PWA 共享工作区表单 | 可行，且值得做。建议采用“Agent 圆节点 + Team 岛状背景 + 独立 Workspace 空心六边形 + 分层连线样式”的拓扑视图；**跨 Team 仅允许两个 Coordinator 之间只读共享**是合理限制，建议后端强校验。 | 设计建议，见 §3 |
| 4.1 | Prompt 中的任务子目录是否要求 Agent 自己创建 | **是，属于有意约定**。`/shared/<agentSharedId>/projects/<workspaceId>/tasks/<taskId>/`（无 Workspace 时 `/tasks/<taskId>/`）由 Agent 在写文件时自行创建；broker 不预创建任务子目录。 | 设计行为，非故障 |
| 4.2 | sandbox-agent 是否能发现自己的 session 文件，是否被读权限限制 | **SHE 没有限制 `/home/agent` 下的读权限**；`egress-proxy` 与模型选择不影响文件权限。Coordinator 看不到旧 session 的主要原因是：SHE 会话记录在控制面存储中、不作为 sandbox 文件暴露；Codex ACP 的旧 session 不会注入新会话，且 `session/list` / `_session/read` 未作为 Agent 工具暴露。 | 边界/工具面原因，通常不是 EACCES |
| 5 | 新回归：Coordinator 委派 Worker 写 `/shared/shr-.../helloworld.txt` 仍 EACCES；Worker 称 DSH 会话只允许 `/workspace`、`/outbox`、`/tmp` 写入 | **确认根因是 DSH 内部 Landlock/bwrap 的 `sandbox-policy.additionalWritableRoots` 缺少 `/shared`**。Docker bind mount 为 rw 只是第一层；DSH 进程内部文件策略仍按 `workspace-write` 白名单拒绝写 `/shared`。当前源码 overlay 已包含 `/shared`，失败现场的 policy 只有 `/outbox`，与旧版 overlay 一致，说明运行中的 worker 镜像/容器没有加载当前 overlay（最可能是升级后未重建 DSH worker 镜像，且固定 tag 被复用）。另有镜像新鲜度、`SHE_DSH_PATCH_FILES` 覆盖、任务完成契约未校验等需要修复的代码问题，详见 §5。 | 确定的运行时策略/镜像分发缺陷；不是模型或 `/outbox` 问题 |
| 6 | 已经“重建过”的 sandbox-dsh 仍运行旧 sidecar；希望重建时可一并修改 harness 版本、系统共享文件夹、proxy 等设置 | **“重建容器”不等于“更新镜像/sidecar/设置”**：broker recreate 默认从同一旧镜像重建容器，batch recreate 目前甚至不能换 image；只有显式提供新 image（且镜像内已包含新 sidecar/overlay）才更新 DSH sidecar。建议把 recreate 升级为“应用设置并原子重建”：持久数据保留，一次性变更 harness/image、Team 共享挂载、proxy、资源等；网络模式族切换另走可回滚迁移。详见 §6。 | 现有能力缺口 + 体验优化需求 |
| 7 | 旧 sandbox 绑定共享区失败，重启也失败；且不删除 sandbox 就无法解除绑定、进而无法删除共享文件夹 | 绑定失败仍是 image pin drift；`start/restart` 不会更新镜像或 canvas，因此重启无效。解除绑定必须 recreate 容器；若 recreate 被 pin/状态卡住，删除共享资源又被 `spec.sharedMounts` 阻塞，就形成死锁。需要：① 批量/单条一键停止；② 允许“停止后仅解除挂载策略并移除旧容器”，保留 sandbox 记录与数据，标记待重建；③ 删除共享资源时给出一键停止+解除，不强迫删除 sandbox。详见 §2.8–2.9。 | 现有解除/删除链路缺口 + 批处理缺口 |
| 8 | 新版 dev 已自动创建 personal 共享文件夹，是否不用手建；图谱如何展示/修改；已连线再次点击是否取消；是否需要保存键 | **`agent-*` personal folder 确实自动创建**，Team 交接不需要用户手建；手动 `shr-*`/自定义 ID 仅用于独立通用共享资源。图谱应显式展示自动 personal folder（系统自动标识）并支持修改；点击两个已连线节点：**手动边再次点击=取消（草稿态）**，Team 星型派生边不能与成员关系矛盾，需说明来源并走“移出 Team/改 Coordinator”等源操作。所有图谱编辑进入草稿，**必须提供“保存并应用”**，一次完成共享挂载变更并对受影响 sandbox 做批量停止/重建。详见 §3 与 §4.3。 | 图谱交互与数据一致性需求 |
| 9 | PWA 页面比较卡，操作/切换不流畅 | **代码层确认存在多处高频轮询与重渲染放大**：全局每 5s 拉 `/v1/snapshot`（最多 500 条任务，且非 Dashboard 也拉）；TasksPage 5s 又重复拉 200 条任务；Gateway 4s、Schedule 5s、Sandboxes 30s 对每个 proxy sandbox 并发做健康检查（服务端还会 `docker exec`）；Query 缓存仅 1s 且 `cache:no-store`；大列表无虚拟化/分页；ChatPage 每个流式 delta 都全量遍历 messages 并强制触发布局滚动；侧栏全高 `backdrop-filter: blur(12px)` 增加合成开销。详见 §7.1。 | 前端轮询/渲染与服务端高成本接口叠加 |
| 10 | 又出现模型限流，创建时明明设了无限 | **确认默认值存在 1000 请求硬上限**：PWA 多处默认 `maxRequests: 1000`，其中 TeamAgentCreatePanel 直接硬编码 1000 且无输入框；model-proxy 在 `requestCount >= maxRequests` 时返回 429 `model proxy capability request quota exceeded`。0 在 helper 中会被省略为无限，但 Team 创建路径不走用户输入，且旧 capability 仍保留 1000。建议所有创建/转换路径默认改为无限（0/省略），后端接受 0/null 为无限，并提供清空旧 capability 上限的操作。详见 §7.2。 | 默认值缺陷 + 旧 capability 不能便捷清零 |
| 11 | she-connector-app 中 `/cancel` 不能用；检查是否还有其他命令失效 | **确认三层缺陷**：① 裸 `/cancel` 分发不匹配，直接返回 Unknown；② `/cancel <id>`、`/stop` 绕过 `TaskLifecycleService`，只改 Task 状态，不 abort runtime prompt、不 settle waits、不释放会话锁；③ 外部 user connector 的任务命令依赖尚未持久化的 principal-scoped ConversationRoute，导致 `/list`/`/status`/`/cancel`/`/stop` 看不到或 forbidden。另有裸 `/submit`、`/approve`、`/reject`、`/agent new` 等参数分发瑕疵。详见 §8。 | 确定的命令/生命周期/权限范围缺陷 |
| 12 | Coordinator 出现阻塞，需要连续重启 sandbox 才行 | **确认核心缺口**：Gateway 取消未接到 runtime；per-AgentSession 锁可能被卡住 prompt 长期占用；无 turn 硬超时/无事件 watchdog；`waiting_reply` 与 Worker 自动 `task.report` 存在互相阻塞风险；`recoverExpiredLeases()` 生产未调用，进程重启后孤儿任务不回收；mailbox turn 不在取消注册表内。重启 sandbox 只是外部杀 sidecar，不能修复控制面锁/等待/租约。详见 §9。 | 确定的取消/恢复缺口 + 需补齐超时与自愈 |
| 13 | 审核 Coordinator 关于工具调用次数、双 Task ID、共享目录命名规则的回复；是否有优化空间 | Coordinator 对当前行为的描述大体准确（子任务确实新建 task ID，显式 `resultPath` 会覆盖 Worker 默认子任务目录），但这暴露了设计债：父/子双 ID 被写进物理路径、路径未校验归属/可写性、Coordinator 只能 sleep+轮询、SHE 已持久化 tool-call 事件却缺 callId/去重/查询工具、Worker 被迫自证式写 `execution_log.md`。应从 host 侧生成路径、提供 tool 遥测与阻塞等待。详见 §10。 | 设计/可观测性优化，含 P0 路径校验与取消阻塞等待 |
| 14 | Worker 完成回执直接发到用户和 Coordinator 会话；用户要求“任务已完成”后跟任务编号与标题 | **当前代码路径允许但不符合期望**：Team 子任务事件经 TaskTree 授权进入 connector 流，`GatewayTaskEventBase` 缺 `title/seq/parent/root`，connector 用 `topicTargets` 回退选窗口，task-fold 把 Worker 原始文本作为无头 finalText 发出；状态卡也只显示 seq/后 8 位。需要统一任务终态头部（`任务已完成 · 任务编号 #seq · task <id> · <title>`）、补协议字段、修正子任务可见性与路由、避免重复投递。详见 §11。 | 确定的产品/协议/路由缺陷 |


---

## 0.1 宏观审计与优化逻辑重构（本轮新增）

> 审计对象：本文 §1–§13。结论：14 个问题不是 14 个彼此独立的功能项，而是 **6 条系统能力主线 + 2 条横向底座** 的不同症状。继续按问题编号逐条打补丁，会产生重复开发、接口互斥和优先级倒挂；应先把“事实源、控制入口、协议契约、期望态收敛”统一，再按依赖关系排期。

### 0.1.1 审计结论：14 个问题归并为 6 条主线

| 主线 | 要解决的根本问题 | 覆盖问题 / 章节 | 统一后的核心能力 | 主要依赖 |
|---|---|---|---|---|
| **A. 任务身份、事件路由与权限边界** | 一条任务从创建到事件投递、用户命令操作，缺少不可变的“起源身份”；Topic 被错误当成会话/权限键 | 问题 1（§1）、问题 11-C（§8.1）、问题 14 的路由部分（§11）、§10 的父子 ID 认知问题 | 任务创建时固化 `TaskOrigin`；事件按 `conversationKey + 任务树` 路由；用户命令按同一 Origin 判权；Topic 只做标签 | 协议加法先行（A1） |
| **B. Agent Turn 控制、取消、等待与自愈** | 取消只改数据库状态；没有统一 turn 登记；等待没有可靠唤醒源；卡住后只能重启 sandbox | 问题 11-A/B/D/E（§8）、问题 12（§9） | 单一 `AgentTurn` 注册表 + 统一取消/中断服务 + Durable Wait/Wakeup + watchdog + 孤儿恢复 + sidecar fencing | A 的任务身份；B 内部需先统一 Turn/Wait 模型 |
| **C. Team 委派契约、任务路径与宿主遥测** | 模型手工拼路径、父/子 Task ID 混入物理目录、路径不校验归属权限、工具调用只能靠模型自述 | 问题 13（§10）、问题 4.1（§4.1）、问题 5 的交付校验（§5 R3） | 宿主生成并持久化规范路径、按挂载权限校验；host 侧 `toolCallId` 去重与工具遥测；阻塞等待工具；模型不自证式写统计 | A、B、D |
| **D. 沙箱与共享存储的期望态收敛** | 共享拓扑、镜像 pin/版本、DSH 内部策略、容器挂载、proxy 配额分散在多个入口各自修改，失败后留下半套状态 | 问题 2（§2）、问题 3（§3）、问题 5（§5）、问题 6（§6）、问题 7（§2.9）、问题 8（§3/§4.3）、问题 10 的清除入口（§7.2） | 单一“期望态 → 预检 → 应用 → 验证 → 回滚”引擎；镜像 revision/pin 与运行能力自检纳入期望态；图谱/Team sync/apply-settings/批量停止统一出 Plan | 可与 A/B 并行；依赖镜像资产 revision 与 broker 实际态接口 |
| **E. 展示一致性与子任务可见性** | 终态消息无任务头；Worker 原文无归属进入用户会话；状态卡/连接器/PWA 各自拼文案 | 问题 14（§11）、问题 8/11 的取消回执与状态入口、§10 的返回结构 | 宿主产出单一 `TaskTerminalEnvelope`；展示层只做统一、幂等、可回退的装饰；根任务/子任务可见性由宿主策略决定 | A 的协议字段、B 的生命周期、D 的最终状态 |
| **F. PWA 数据面与配额/默认值治理** | 全局 5s 拉 500 任务、重复轮询、大列表全量渲染、流式逐 token 触发布局；模型代理默认 1000 上限且旧 capability 清不掉 | 问题 9（§7.1）、问题 10（§7.2）、以及本表 D/E 新增的图谱/遥测/状态 UI | 页面级数据范围 + SSE/增量 + 缓存/分页/虚拟化；配额默认无限并可在 apply-settings 清空；新 UI 不再建在旧轮询之上 | 可与 A/B/D 并行；先做 F1/F2，再承载图谱与遥测面板 |
| **X. 横向底座：安全、权限、审计与验证** | 取消/挂载/路径/跨 Team 等高风险操作缺少统一不变量与端到端门禁 | 贯穿全部章节 | 所有权与最小权限校验、跨 Team 后端强约束、secret 不入事件/遥测、force 审计、故障注入与黄金路径 E2E | 贯穿各主线，不单独后置 |

### 0.1.2 当前文档的结构性问题与重构决定

1. **同一能力被多个 R 编号重复描述**：取消在 R11-1/R11-2 与 R12-1/R12-2 重复；等待在 R12-5 与 R13-3 分裂；路径校验在 R3 与 R13-1 分裂；镜像 pin 在 §2、R2、§6 分裂；终态文案在 R14-2/R14-3/R14-5 分裂。继续逐条实现会出现多个服务各自维护同一状态。**决定：每组需求归口一个统一服务/契约，详细章节只保留验收证据，不再各自定义实现。**
2. **优先级口径不一致**：R13-1 在 §10 标为 P0，但旧 §12 把“路径生成与工具遥测”整体放在 P1；跨 Team 后端约束被列为 P0，但图谱/跨 Team 能力本身尚未落地；PWA 性能列 P1，却准备在其上叠加图谱、遥测、状态等更重 UI。**决定：按“是否阻塞核心正确性/可恢复性”重排；新 UI 必须先满足数据面门禁。**
3. **事实源不唯一**：任务路由同时看 `topicId`、`topicTargets`、`ConversationRoute`、`taskTargets`；用户操作权限看当前可变 route；事件协议已有 `conversationKey/principalId/connectorId` 字段但控制面映射未填充、连接器未消费；子任务可见性既走 TaskTree 授权又走 `topicTargets` 回退。**决定：Task Origin 是唯一身份源；Topic 永久降级为标签；展示与权限都不得从 Topic 推导。**
4. **“Agent 自行建目录”与“宿主生成路径”口径看似冲突**：§4.1 明确任务子目录由拥有 rw 权限的 Agent 创建，R13-1 又要求宿主生成默认 `resultPath`，旧 §12 甚至写了“实体化 Worker 默认子任务目录”。**统一口径见 0.1.3-I5：宿主只负责计算、持久化、校验路径元数据；Worker 在自己的可写挂载内负责 `mkdir` 与落盘；宿主在完成时校验结果文件存在。宿主不跨权限向 Worker 目录写文件；是否预创建目录放 P2 另行评估。**
5. **验证按问题碎片化**：§13 有大量单点 checkbox，但缺少跨 SHE / connector / PWA / broker 的黄金路径和故障注入。**决定：P0 以端到端场景作为退出条件（§12.3），单元测试只作为其中一层。**

### 0.1.3 重构后的 7 条架构不变量

**I1. 任务起源（TaskOrigin）唯一且不可变**
- 任务创建时固化：`connectorId / principalId / conversationKey / workspaceId / agentSessionId / originMessageId`（以及可选的请求目标）。之后 `/session new`、切换 Agent、Topic 改名都不改变已创建任务的所有权和回投目标。
- Gateway 事件从任务 Origin 派生 `conversationKey/connectorId/principalId`；连接器选择渲染目标时优先级为：`taskTargets[taskId]` → `conversationTargets[conversationKey]` → 沿 `parentTaskId/rootTaskId` 继承 → 唯一且无冲突的兼容回退；**禁止 `topicTargets` 静默选最后一个窗口**。
- 用户命令（`/list`、`/status`、`/cancel`、`/stop` 等）与任务提交使用同一 Origin/principal-scoped 路由判权；不能因为 route 被轮换或重建就让旧任务“消失”。
- 子任务继承 Origin 作为投递与关联依据，但“是否对用户可见”是独立策略（见 I4），不能把继承等同为用户可见。

**I2. 所有执行中的工作都登记为 AgentTurn，取消只有一个入口**
- 引入统一 `AgentTurn`：`turnId / source(task|mailbox) / taskId? / agentSessionId / runtimeGeneration / startedAt / lastEventAt / abort / cancelState`。
- Gateway `/cancel`、`/stop`、HTTP cancel、UI 按钮、超时、恢复任务全部调用同一 `TaskInterruptService`；禁止任何入口直接 `TaskService.cancelTask` 改状态。
- 取消是幂等的状态机：持久化取消意图 → stop runtime prompt / `session/cancel` → 宽限期内等待 turn 结束 → settle waits 与审批 → 释放 per-session 锁、更新 AgentSession、清理 mailbox claim → 发出带任务头的终态事件。runtime 不响应时由 host 强制清锁并标记待恢复；迟到输出必须被 turn 代际/终态 fence 丢弃。
- 取消父任务默认级联非终态后代；对终态任务返回幂等说明，不暴露 `invalid_transition`。

**I3. 每个等待都必须有明确唤醒源、超时与取消出口**
- 用统一 `DurableWait` 替代零散的 reply wait / approval wait / job wait：等待记录必须声明 `correlationKeys`（消息回复、子任务终态、`task.report`、审批、job、timer）与终态 `resolved / failed / cancelled / expired`。
- Worker 自动 `task.report` 是控制面一等唤醒事件；`CommunicationDeliveryWorker` 不得因为 session 处于 `waiting_reply` 就释放 claim 让它饿死；应把 report 投递给 wait resolver 或作为控制消息安全投递。
- `team_wait_for_task` / `team_delegate_task(wait: true)` 复用同一 DurableWait，不再用 `exec_command sleep` + `team_read_result` 轮询。
- 所有等待都有超时，并可被任务取消/会话中断统一结算。

**I4. 任务身份与展示由宿主拥有，展示层只做无副作用装饰**
- 宿主在任务创建时确定并持久化：`title`（缺省从请求首行派生，单行 ≤80 字符，仍空则 `未命名任务`）、`seq`、`parentTaskId`、`rootTaskId`、`resultPath`、`sourceAgent`。
- 协议加法字段一次设计完整：`TaskRef`（taskId/title/seq/parent/root/source）进入 Gateway 事件与工具返回；`task.completed` 必须带非空有界 `summary`。
- 用户可见终态消息统一由宿主/连接器按同一格式渲染：`任务已完成 · 任务编号 #<seq> · task <taskId> · <title>`（失败/取消/中断/等待补充信息替换状态词）；头部只在展示层添加、幂等、不修改 `result.md` 与 transcript 原文。
- 可见性策略：用户会话默认只展示用户发起的根任务最终答复或 Coordinator 汇总；Worker 子任务原文不得无归属直出。若产品选择展示，必须有 Worker 标识、任务头、默认折叠，并与 Coordinator 汇总去重；`task.report` 仍只作为 Coordinator 的紧凑指针。
- 状态卡、Chat 系统提示、PWA 任务详情共用同一 `TaskTerminalEnvelope`，避免三处各自拼文案。

**I5. 沙箱与共享拓扑是“期望态收敛”问题，不是若干按钮的拼接**
- 建立统一期望态模型：Team 星型挂载、独立 Workspace 挂载、跨 Team Coordinator 只读边、runtime image/revision、资源限额、runtime 策略、model-proxy 配置。
- 所有写入口——Team 一键同步、图谱“保存并应用”、apply-settings、批量停止、policy-only detach、镜像 pin 更新、model-proxy 配额清除——都生成同一结构 `ApplyPlan`，执行 `preflight → diff → stop/wait → recreate/apply → verify → rollback → audit`。图谱只是期望态的投影与编辑入口，不是第二套事实源。
- 共享路径契约：宿主计算并持久化默认 `resultPath` 并校验“目标 Worker 有 rw 挂载、路径在允许的安全段内”；`briefPath/inputPaths` 校验 Coordinator 可读且 Worker 可读；Worker 在自己的挂载内 `mkdir -p` 并写入；完成时宿主校验结果文件存在。禁止把 parent taskId 当 Worker 物理目录名。
- 镜像身份是期望态的一部分：`imageRef + expectedImageId/digest + assetRevision`；固定 tag 不可变或带 revision；旧 worker 镜像不得静默复用；pin 漂移只能通过显式“确认使用当前镜像并重建”更新。DSH `/shared` 可写策略与写探针作为运行能力自检，不能只在 prompt 里提醒。
- 共享资源删除不再被“必须删 sandbox”卡死：批量停止 + 已停止 sandbox 的 policy-only detach + `pendingRecreate` 状态是一等能力。

**I6. Host 是遥测事实源，模型不再自证式写统计**
- ACP `tool_call` / `tool_call_update` 按 `toolCallId` 合并为一次逻辑调用；`AgentToolCallEvent` 增补 `toolCallId / startedAt / endedAt / durationMs / status`，由 host 聚合 `total/completed/failed/byTool/assistantTurns`。
- `team_read_result` 默认只返回有界摘要，显式参数才返回分页明细；敏感入参/结果正文不进入遥测。
- `execution_log.md` / `tool_call_details.md` 仅作为业务产物，不再作为系统观测的替代品；模型不需要为统计口径消耗额外工具调用。

**I7. 前端先有页面级数据面，再叠加重型视图**
- 全局只保留低频 health/连接状态；`/v1/snapshot` 仅 Dashboard 按需获取并限制载荷；页面数据以页面/会话为范围，支持 SSE/增量、`visibilityState` 暂停、请求取消、分页/虚拟化。
- ChatPage 流式 delta O(1) 定位、批量节流更新、滚动条件触发；`seenEvents`/消息有界。
- 图谱、工具遥测、任务详情、取消入口必须建立在 F1/F2 数据面上，禁止继续依赖 5s 全量快照。

**X/Y 横向要求**
- **X 安全与审计**：跨 Team 仅 Coordinator↔Coordinator 只读必须由后端强校验；路径/挂载校验按 owner + 权限；user 只能操作自己的任务；force stop/rebuild、pin 更新、policy-only detach、跨 Team 边必须审计；任何协议/遥测/日志不含 provider secret。
- **Y 验证门禁**：每条 P0 主线必须有“真实容器/真实事件流/真实连接器路由”的端到端场景，以及 control-plane 重启、sidecar 断连、超时、取消竞态等故障注入；不能只靠现有单测 68 passed。

### 0.1.4 重叠与冲突条目的统一归口

| 现有条目 | 重复/冲突点 | 统一归口与口径 |
|---|---|---|
| R11-1/R11-2、R12-1/R12-2 | 两处分别定义取消入口与取消动作 | **B1 `AgentTurnRegistry + TaskInterruptService`**；Gateway/API/UI/超时/恢复只调用它；R11/R12 仅保留验收条件 |
| R11-3/R11-4、R12-6 | 裸命令、级联、mailbox 中断分散 | 并入 B1 的取消状态机与 turn 登记；`/cancel`、`/stop` 是同一服务的不同选择器 |
| R12-5、R13-3 | reply wait 与 team wait 各定义一套等待 | **B2 `DurableWait/Wakeup`**；`task.report`、子任务终态、`team_wait_for_task` 都注册为唤醒源；C3 只暴露工具接口 |
| §1 的 target 路由、R11-5 user 范围、R14-4 子任务路由 | 三处都在修“任务→窗口/权限”，但根因都是身份缺失 | **A1/A2/A3**：TaskOrigin 一次性固化，事件路由与命令判权共用；Topic 不再作为路由/权限键 |
| R13-1、§4.1、R3、旧 §12“实体化 Worker 目录” | 宿主生成路径 vs Agent 自建目录 vs 交付校验边界不清 | **C1 + D1**：宿主计算/持久化/校验路径元数据与挂载权限；Worker 在自身 rw 挂载内建目录并落盘；宿主完成校验文件存在；不把“实体化目录”理解为宿主越权写 Worker 目录 |
| §2 镜像 pin、§5 R2 旧 tag、§6 harness 升级 | 同一镜像生命周期被三处分别描述 | **D1 + D3**：统一 image revision/identity/pin 模型；构建、创建、recreate、诊断、更新 pin 共用；D3 纳入 ApplyPlan |
| §2.9 policy-only detach、§3“保存并应用”、§6 apply-settings、§7.2 清配额 | 多个按钮各自调用 broker/共享服务 | **D3 `DesiredStateReconciler`**：所有写操作生成 ApplyPlan；D2 是“停止后策略卸载”的受限 Plan；D4 图谱只调用 D3 |
| R14-2/R14-3/R14-5、§11.2 终态格式 | 连接器、PWA、task.report 三处各拼任务头 | **A1 + E1**：宿主产出 `TaskTerminalEnvelope`；连接器/PWA 共用同一 fallback 规则；task.report summary 同源 |
| R13-2、R12-8、R14-1 | 工具遥测、运行状态、协议身份字段各自扩展事件 | **A1 先冻结加法协议**，B6 暴露活跃 turn/等待，C2 在此之上做 toolCallId 聚合；不新增平行事件体系 |
| §7.1 PWA 优化、§3 图谱、R13-2 遥测 UI、R12-8 状态 UI | 旧轮询上叠加更重面板 | **F1/F2 先行**，D4/E3 后置；否则性能问题会被新面板放大 |
| 旧 §12 的跨 Team 后端 P0 | 能力尚未实现，单列 P0 无法验收 | 与 **D4** 原子交付：后端约束与图谱/API 同批上线，未上线前不存在可绕过的跨 Team 写路径 |

### 0.1.5 主线依赖关系

```mermaid
flowchart TD
  F0["F0 契约冻结<br/>TaskOrigin · TaskRef/TerminalEnvelope · TurnId · WaitCorrelation · ApplyPlan"]
  A["A 任务身份 / 路由 / 权限"]
  B["B Turn 控制 / 取消 / 等待 / 恢复"]
  C["C 委派路径 / 宿主遥测 / 阻塞等待"]
  D["D 沙箱期望态收敛 / 共享拓扑"]
  E["E 展示一致性与子任务可见性"]
  F["F PWA 数据层与配额默认值"]
  X["X 安全 / 审计 / E2E 门禁"]

  F0 --> A
  F0 --> B
  F0 --> D
  A --> B
  A --> E
  B --> C
  B --> E
  D --> C
  D --> E
  F --> E
  A --> X
  B --> X
  D --> X
```

关键路径：**F0 → A + B + D 并行止血 → E1/E2 展示与路由收口 → C/D3/D4 能力补齐 → F2/E3 体验完善**。C 同时依赖 A（任务身份）、B（等待/取消）和 D（挂载权限），不能先于三者做成孤岛。


### 0.1.6 仍待现场确认的证据（不阻塞架构结论）

| 待确认事实 | 影响 | 处理方式 |
|---|---|---|
| 本次 `/cancel` 的实际入站是裸 `/cancel`、`/cancel <id>`、`/stop` 还是 user connector forbidden | 决定现场首先命中 A3、B1 还是 A4，但不改变“三处都需修”的结论 | 抓一条 `GatewayCommandInvocation.rawCommand` 与 SHE 响应；验收同时覆盖三类入口 |
| 示例 `agent-37a9...-shared` 属于 Coordinator 还是 Worker，及其挂载 rw/ro | 区分“在 Worker 目录下误用 parent taskId”与“Worker 向 Coordinator ro 目录写入” | 对照 Team 成员、`agentSharedId` 与挂载表；C1/D1 同时用归属+权限校验覆盖两种错误 |
| Worker 完成回执在用户侧命中的是 `agent.delta` 原文直出，还是 `task.report` 紧凑文本无头 | 决定先改连接器哪条渲染分支 | 查该子任务 `task.agent_event`、`task.completed`、communication `kind=task.report` 与 connector 原始事件；E1/E2 必须对两条路径都做去重与格式验收 |
| 飞书串窗样本的具体 `taskId/topicId/conversationKey` 与 `taskTargets/topicTargets` 命中关系 | 验证 A2 的触发路径与回退规则 | 按 §1.4 抓一条事件链；A2 回归测试复现“两窗口共享同 Team/topic” |
| 故障 DSH Worker 镜像内 overlay 与 `SHE_DSH_PATCH_FILES` 实际值 | 区分旧镜像复用与外部 overlay 覆盖 | 按 §5.4 只读检查；D1 同时修复镜像 revision 与 required overlay 不可覆盖 |


---

## 1. 问题 1：Coordinator 回复跑到其他飞书窗口

### 1.1 结论

确认有两个层面：

1. **飞书话题锚机制本身没有退化**：入站时 `conversationFromFeishu()` 会把飞书 thread 映射为 `chatId:threadId`，并保留 `replyTo.messageId`（`feishu4dsh@0.29.0 src/integrations/she/gateway.ts:151-175`）；出站渲染时 `optionsOf()` 使用 `{ replyTo, replyInThread: true }`（`src/integrations/she/feishu-port.ts:43-47`）。只要传给渲染层的 `RenderTarget` 是当前话题的，回复就会落回该话题。
2. **SHE 直连模式下，“任务事件 → RenderTarget”的关联规则存在真实缺陷**：feishu4dsh 0.29.0 的 `SheIntegrationRuntime` 用两个全局 Map：
   - `taskTargets: Map<taskId, RenderTarget>`；
   - `topicTargets: Map<topicId, RenderTarget>`。

   任务事件到达时按：

   ```ts
   const target = this.taskTargets.get(event.taskId)
     ?? this.topicTargets.get(event.topicId)
   ```

   选择窗口（`src/integrations/she/runtime.ts:929-935`）。任何没有直接 `taskId → target` 映射的任务事件，都会退回到 `topicId` 最后一个写入的目标。而 `topicId` 在 SHE 里**不是**飞书会话/话题的唯一标识，由此可导致消息落到其他飞书窗口。

因此：**问题与话题/会话管理有关，但问题点在 SHE 直连的 target 关联层，不是飞书 `replyTo/thread` 锚失效，也不是 `/session new` 本身把话题改了。**

### 1.2 当前消息/任务事件链路

1. 飞书话题入站消息被映射为 `GatewayMessageEvent`：
   - `conversation.id = <chatId>:<threadId>`；
   - `replyTo = { messageId, threadId }`；
   - `connectorId` 等元数据（`feishu4dsh@0.29.0 src/integrations/she/gateway.ts:118-175`）。
2. `SheIntegrationRuntime.dispatchInbound()` 调用 SHE `/v1/messages`，拿到 `GatewayMessageResult`：
   - `{ accepted, requestId, taskId?, topicId? }`（`packages/protocol/src/gateway.ts:107-112`）。
3. `renderResult()` 将 `taskId` 写入 `taskTargets`，将 `topicId` 写入 `topicTargets`，后写覆盖先写（`src/integrations/she/runtime.ts:1010-1041`）。
4. SHE 的执行事件通过 `/v1/events` 以 `GatewayTaskEvent` 返回（`apps/control-plane/src/server.ts:431-714`）。任务事件带有 `taskId`、可选 `topicId`、`workspaceId`、`teamGroupId`、`agentSessionId`、`conversationKey` 等（`packages/protocol/src/gateway.ts:308-327`）。
5. feishu4dsh 的 `handleTaskEvent()` 只按 `taskTargets[taskId] ?? topicTargets[topicId]` 找目标，不使用 `conversationKey`、`agentSessionId`、`teamGroupId`，也不沿任务树找父任务目标。

### 1.3 确认到的缺陷点

#### D1. `topicId` 不是会话/窗口唯一键

SHE 的 Topic 已经降级为“可选标签”，ConversationRoute 才是会话路由权威。以下情况下同一个 `topicId` 会出现在多个窗口/来源：

- 一个 `TeamGroup` 可绑定一个 `topicId`（`packages/core/src/domain.ts:292-296`）；Team 任务委派时子任务继承 `parentTask?.topicId ?? membership.group.topicId`（`apps/control-plane/src/team-tool-service.ts:1105`）。
- 同一个 Team Coordinator 可以从多个飞书话题/窗口接收消息；每个飞书话题各有自己的 `ConversationRoute`，但 Team 子任务仍可能带同一个 Team `topicId`。
- Topic 作为软标签可被手动设置到不同会话（`/tag <topicId>`）。
- PWA Chat 提交任务时也可携带同一个可选 `topicId` 标签（`apps/pwa/src/pages/ChatPage.vue:719-727`）。

#### D2. `topicTargets` 是全局单值 Map，后写覆盖

`renderResult()` 每次收到带 `topicId` 的结果都会执行 `topicTargets.set(topicId, target)`（`runtime.ts:1017-1019`）。同一 Topic 在窗口 A 和窗口 B 都出现过时，最终只保留最后一个窗口的 target。之后任何回退到 `topicTargets` 的事件都会无差别发到那个窗口。

#### D3. 子任务、后台任务和跨来源任务天然缺少 `taskTargets`

`taskTargets` 只在“该 taskId 对应的 HTTP message 返回给 feishu4dsh”时建立（`runtime.ts:1014-1016`）。以下事件没有该映射：

- Coordinator 通过 `team_delegate_task` 创建的 Worker 子任务：`taskId` 是子任务 id，消息回执里只有父任务 `taskId`；
- 由 Worker/后台触发的任务事件、审批事件、artifact 事件；
- 从 PWA/API 发起、但被 connector 事件流授权收到的同一 Team/Agent 任务（其 `taskId` 从未经过飞书消息回执）。

这些事件会直接走 `topicTargets.get(event.topicId)`。Team 场景下若 `topicId` 为 TeamGroup topic，就会落到“最近一次返回过该 topicId 的那个飞书窗口”。

#### D4. `topicId` 还可能缺失或为空

Phase 3/4 后 `topicId` 可选；`artifact.created` 映射中还有 `topicId: payload.topicId ?? ''`（`apps/control-plane/src/server.ts:674-711`）。当空字符串或缺失时，`topicTargets.get(...)` 找不到目标，事件被缓冲或丢弃，表现为“某些消息没回”或缺文件；当多个窗口共享同一 Team Topic 时则表现为“回错窗口”。两者是同一关联设计的两个表现。

#### D5. `/session new` 不会建立或修复“飞书窗口 ↔ 新 Session”的绑定

`/session new` 在 SHE 侧只做：

- 解析当前 ConversationRoute/Target（`apps/control-plane/src/gateway-session-commands.ts:178-215`）；
- 创建新 AgentSession、写回路由的 `activeAgentSessionId`（`:124-148, 265-306`）；
- 返回一条命令文本结果。

它不会、也不应该去修改飞书侧 `taskTargets/topicTargets`。因此：

- 直接由本窗口发起、且返回了 taskId 的任务事件仍能命中 `taskTargets`；
- 但一旦事件回退到 `topicTargets`（子任务、后台任务、其他来源任务），或同一 Topic 被其他窗口后来覆盖，就会出现“一部分消息正常、一部分消息跑到其他窗口”的现象。

结论：**`/session new` 是诱因/放大条件之一（切换到了新 Session，产生新任务/子任务），不是直接根因。**

#### D6. 为什么此前在 feishu4dsh 适配 dsh 时解决过，这里又出现

此前的修复（R13/R20/R25/R48 等）位于 feishu4dsh 的**本地 dsh bridge**：

- `src/bridge.ts` 的 `ChatBinding.replyTo`、`lastInboundReplyTo`；
- `BridgeState.replyTargets: Map<userMessageId, ReplyTarget>`（`src/bridge.ts:476-477`）；
- 每个 scope/session 有独立 binding，出站统一经 `replyAnchorFor()`。

而 SHE 直连模式走的是另一套代码：

- `src/gateway/she-gateway.ts` → `src/integrations/she/runtime.ts`；
- 不经过 dsh bridge 的 `ChatBinding` 与 `replyTargets`；
- 关联依据是 `taskTargets/topicTargets`。

所以旧修复覆盖不到 SHE 直连路径，这是本次问题重现的架构原因。

### 1.4 现场确认方法（建议采集一条错配事件）

要确认本次具体是哪条路径触发，建议从误发的那条消息向前抓取同一条任务链：

1. 在 SHE event/task 记录中找到该任务：
   - `taskId`、`parentTaskId`、`rootTaskId`；
   - `topicId`、`workspaceId`、`teamGroupId`、`agentSessionId`；
   - `connectorId`、`principalId`、`conversationKey`。
2. 对照该任务的来源：
   - `taskId` 是否等于飞书消息回执里返回的 taskId？
   - 若不是（子任务/后台/PWA 任务），则它必然没有 direct `taskTargets`，走 topic 回退；
   - `topicId` 是否等于 TeamGroup topic 或其他窗口也出现过的 Topic？
3. 在 feishu4dsh 侧查看 `targetForTask(taskId)` / `targetForTopic(topicId)`：
   - 若 `targetForTask` 为空而 `targetForTopic` 指向另一个窗口，即可确认命中 D3 + D2。
4. 检查是否在测试前另一飞书窗口或 PWA 发过同 Agent/Team 的任务，且其 `topicId` 相同。

### 1.5 修复方向（本次不动代码，供排期）

**原则：`topicId` 绝不能单独作为飞书窗口路由键；目标选择必须以会话键或任务树为准。**

1. **feishu4dsh 侧**
   - 保留 `taskTargets[taskId]`，增加沿任务树回溯：事件带 `parentTaskId/rootTaskId` 时，子任务目标可继承父/根任务目标，并把结果缓存到子 `taskId`。
   - 增加 `conversationTargets`，以 `(connectorId, conversationKey)` 为键保存最近入站 RenderTarget；事件 `conversationKey` 命中时优先于 topic 回退。
   - `topicTargets` 降级为纯诊断或“唯一目标时才允许”的兼容回退；同一 topicId 映射到多个 target 时必须**停止回退并报诊断**，不能静默选最后一个。
   - 收到 `taskId` 的 message 回执时，同时记录 `conversationKey`（需要 SHE 在 `GatewayMessageResult` 增加可选字段）。
2. **SHE 侧**
   - 任务事件补齐 `parentTaskId/rootTaskId`（协议加法，向后兼容）。
   - 任务事件中的 `connectorId/conversationKey` 应来自**任务起源会话**，而不是“按 topic 找到的第一个 route”。
   - `artifact.created` 等事件不要写空字符串 `topicId`；缺失就是缺失。
   - Team 子任务继承的 `TeamGroup.topicId` 只用作标签，不再当作可路由窗口。
3. **回归测试**
   - 两个飞书话题共享同一 Team/topic：A 窗口父任务派发子任务，子任务全部回复 A，不得串 B。
   - 同一 Connector 下 PWA 与飞书同 Agent 同 Workspace 同时有任务：PWA 任务只回 PWA，不回飞书。
   - `/session new` 后新 Session 派生子任务、审批、artifact，目标全部保持当前话题。
   - 事件早于 HTTP 回执、重连 replay、审批卡、文件发送均不丢不串。

---

## 2. 问题 2：一键创建 Team 共享文件夹失败与权限不完整

### 2.1 先确认星型拓扑是正确设计

`AgentSharedFolderService` 的星型策略见 `apps/control-plane/src/agent-shared-folder-service.ts:695-734`。对 N 个成员（1 个 Coordinator C + N-1 个 Worker W）：

| 共享资源 | 期望挂载 |
|---|---|
| C 的 personal folder | C：rw；所有 W：ro |
| 每个 W_i 的 personal folder | W_i：rw；C：ro；其他 Worker 不挂载 |
| 挂载数 | C 侧最多 N（16 上限）；每个 Worker 固定 2（自己的 rw + Coordinator 的 ro） |

实际落盘由 `SharedWorkspaceService.setAgentMounts()` 完成（`apps/control-plane/src/shared-workspace-service.ts:243-262`），权限变更需要重建目标容器：运行中空闲 sandbox 会 stop→recreate→start；停止中直接 recreate（`:265-303`）。

### 2.2 你观察到的状态精确对应“Coordinator sandbox 重绑失败”

设 N 个已创建 personal folder，但 Coordinator 的 `setAgentMounts` 失败、所有 Worker 成功：

- 每个 Worker 成功执行：自己的文件夹 rw + Coordinator 文件夹 ro；
- Coordinator 失败，旧容器未更新：Coordinator 文件夹没有自己的 rw，Worker 文件夹也没有挂到 Coordinator 的 ro mount；
- `SharedWorkspaceView.bindings` 来自 broker 实况资源挂载（`shared-workspace-service.ts:314-334`），不是“期望策略”，所以 PWA 上看到的是：
  - Coordinator 文件夹：N-1 个 Worker ro，却没有 Coordinator rw；
  - 每个 Worker 文件夹：只有自己 rw，没有 Coordinator ro。

这与你描述的现象逐项吻合。因此：

- **不是星型策略算错**；
- **不是 Coordinator 被 UI 排除导致文件夹没建**；
- **是 Coordinator 这一个 sandbox 的挂载重建被 broker 拒绝，其余成员已经部分生效**。

### 2.3 直接根因：sandbox 镜像身份 pin 漂移

报错：

```text
agent image identity check failed:
image ID mismatch: expected sha256:7a9e... got sha256:f992...;
image digest mismatch: expected she-agent-codex-acp@sha256:7a9e... got she-agent-codex-acp@sha256:f992...
```

对应代码链路：

1. 创建/重建 sandbox 时，PWA 会在校验镜像后写入 `agentImage` pin（`apps/pwa/src/pages/SandboxesPage.vue:992-1031`、`apps/pwa/src/components/TeamAgentCreatePanel.vue:166-192`），包含 `expectedImageId`、`expectedImageDigest`、`expectedAgentId`、`expectedVersion`、`requireMetadata`。
2. broker 创建时把 pin 保存进 sandbox record，并校验当前镜像身份（`apps/broker/src/service.ts:1381-1410`）。
3. 共享文件夹改动调用 `setAgentMounts` → `applySharedMounts` → `broker.recreate(sandboxName, { sharedMounts })`（`apps/control-plane/src/shared-workspace-service.ts:243-302`）。
4. broker `recreate` 在镜像名不变时复用 `record.spec.agentImage` pin（`apps/broker/src/service.ts:1884-1911`），重新 `docker image inspect` 当前同 tag 镜像并比较 ID/digest（`:215-248`）。
5. 如果该 tag（例如 `she-agent-codex-acp:2.16.1`）从 sandbox 创建后被重新构建/覆盖，当前镜像 ID 和 repo digest 变化，pin 校验失败，recreate 在变更挂载前中止。这是**有意 fail-closed**，防止静默换掉 agent 运行时镜像。

本次报错里 `expectedAgentId` / `expectedVersion` 没有报不匹配，说明标签元数据仍是 Codex 2.16.1，主要变化是同一 tag 对应的镜像内容/ID/repo digest 被重建或替换。

### 2.4 为什么“部分失败”和“提示文案”看起来不一致

`AgentSharedFolderService.syncTeam()` 对成员逐个执行，并在循环内 `try/catch`（`agent-shared-folder-service.ts:470-558`）：

- 单个 Agent 失败只记录为该 Agent 的 `status: 'failed'`；
- 其他 Agent 继续执行，不会回滚；
- 已创建的 N 个 personal folder 保留。

因此得到的就是“N 个文件夹存在，但只有 Coordinator 那一个挂载失败”的部分拓扑。

另外需要说明一个前端文案事实：

- 你贴出的精确字符串 `部分 Agent 共享失败：...` 当前源码中位于 `SharedWorkspacePanel.vue:282` 的 `sharePersonal()`（对单个 personal folder 手动执行 share2x 的入口）；
- 顶部“一键创建 / 同步 Team 共享空间”走 `runTeamSync()`（`SharedWorkspacePanel.vue:110-133`），当前显示的是 `Team ... 同步完成：x ok · y skipped · z failed` + 结果列表（`:382-420`），不会拼出这句 `部分 Agent 共享失败`。

两者最终都会调用 broker recreate，因此报错根因相同；如果你是在“一键创建”按钮操作后看到该文案，则可能实际点到了个人文件夹卡片下方的“共享（只读）”按钮，或使用了较旧 PWA 构建。**无论入口是哪一个，挂载未生效均由镜像 pin 校验失败造成。**

### 2.5 关于“勾选列表里找不到 Coordinator”

这也是当前 UI 的明确设计，不是丢数据：

- `availableAgents()` 对 personal folder 显式排除了 owner 自己：

  ```ts
  !(isPersonalFolder(workspace) && agent.id === workspace.ownerAgentId)
  ```

  见 `apps/pwa/src/components/SharedWorkspacePanel.vue:140-146`。
- 手动 `share2x`（`sharePersonalFolderWithAgent`，`agent-shared-folder-service.ts:267-286`）只负责把**你的文件夹**以 `ro` 绑定给**其他 Agent**；它从不负责把 owner 自己的 `rw` 挂到自己 sandbox。
- owner 自己的 `rw` 只能由“一键 Team 星型同步”或对该 Agent 单独 `setAgentMounts`/recreate 产生。

因此：

- 在 Coordinator 自己的 personal folder 卡片里，永远选不到 Coordinator（预期）；
- 在 Worker 文件夹卡片里，如果 Coordinator 没出现/没绑定，是因为 Coordinator 的 sandbox 重绑失败，而不是被选择器过滤。

### 2.6 现场恢复步骤（不改代码即可恢复共享拓扑）

1. **确认当前本地镜像 ID/digest**：

   ```sh
   docker image inspect she-agent-codex-acp:2.16.1 \
     --format '{{.Id}} {{json .RepoDigests}}'
   ```

   与 sandbox 卡片显示的 `sandbox.agentImage.imageId`（`expected`）对比，确认是否已漂移为报错中的 `got`。

2. **确认新镜像是否就是要使用的版本**：
   - 若新镜像是有意重建/升级的：更新 sandbox 的 image pin。
   - 若新镜像不是预期：恢复旧镜像/旧 tag 后再重试。

3. **在 PWA `Sandboxes` 页重建 Coordinator sandbox 并同步 pin**：
   - 先停止目标 sandbox；
   - 点击“用当前镜像重建容器”；
   - 在“固定 image ID”中填入**当前本地镜像的新 ID**（即报错里的 `got`，不是旧 bound ID）；
   - 确认重建，再启动 sandbox。

   注意：**留空 `expectedImageId` 不会清除旧 pin**。broker 在镜像名相同且没有显式 `agentImage` 时仍会回退使用 `record.spec.agentImage`（`apps/broker/src/service.ts:1895-1897`），所以留空会继续报同一个错。当前 PWA 提示“可从 sandbox 卡片复制当前 ID”在漂移场景下容易误导，应该改为提示填写本地当前镜像 ID。

4. **重新执行一键 Team 共享同步**：
   - 同步是幂等的；
   - 已存在的 personal folder 不会重建；
   - 成功后应看到：
     - Coordinator 文件夹 1 个 rw + N-1 个 ro；
     - 每个 Worker 文件夹 1 个 rw（自己）+ 1 个 ro（Coordinator）。

### 2.7 后续产品/工程建议

1. **预检后再变更**：同步前先检查所有目标 sandbox 的镜像 pin、busy 状态、16 mount 上限，Collect all errors 后一次性提示，避免一半成功一半失败。
2. **失败可恢复**：结果列表按 Agent 展示“镜像漂移 / 忙碌 / 超限”，并提供“重试失败项”“确认使用新镜像并重建”。
3. **图谱中显示期望 vs 实际**：期望边为 ghost，失败边带警告图标与原因（见 §3）。
4. **镜像 tag 不可变**：同一版本 tag 重新构建时加 build id / digest tag，或鼓励使用 `@sha256:` 引用，避免静默覆盖同一个 tag。
5. **不要取消 pin 校验**：fail-closed 是安全边界；应改进“更新 pin”的显式授权路径与可观测性。


### 2.8 旧 sandbox 绑定失败、重启也失败（新报错确认）

新报错：

```text
部分 Agent 绑定失败：sbx-codex-small-fb6827a1 · OpenAI Codex (ACP) ·
sandbox:sbx-codex-small-fb6827a1:codex：
agent image identity check failed:
image ID mismatch: expected sha256:5d34f384... got sha256:2dc34f77...;
image digest mismatch: expected she-agent-codex-acp@sha256:5d34f384...
got she-agent-codex-acp@sha256:2dc34f77...
```

与 §2.3 是**同一个根因**：旧 sandbox 保存了旧镜像 pin；本地 `she-agent-codex-acp` 镜像后来被重建/替换，当前镜像 ID/digest 变化。旧 sandbox 的 `record.spec.agentImage` 仍指向旧值，因此在需要 recreate 的操作（绑定/解除绑定、刷新共享挂载）上必然 fail-closed。

**为什么“重启也失败”**：

- broker 的 `start()` 只做 capability/token/sidecar reconcile 后 `docker start`；
- `restart()` 只做同类检查后 `docker restart`；
- 两者都不会重新 `inspectImage` 校验/更新 `agentImage` pin，也不会重建容器（`apps/broker/src/service.ts:2314-2354`）。
- 绑定操作走 `setAgentMounts` → `applySharedMounts` → `broker.recreate`（`apps/control-plane/src/shared-workspace-service.ts:243-303`），recreate 才会重新校验 pin 并抛出上述错误。

因此：**“重启 sandbox”不能修复镜像 pin 漂移；绑定失败也不是重启能绕过的。**

需要的处理：

1. 在绑定/同步前预检所有目标 sandbox 的 image pin，收集全部 drift 列表，避免“部分 Agent 绑定失败”这种撕裂状态；
2. 在错误结果中提供结构化恢复入口：
   - **使用当前本地镜像并重建（明确展示 expected vs current ID/digest，用户确认后更新 pin）**；
   - 或“暂不重建，仅解除策略挂载/停止”；
3. 不得静默覆盖 pin，也不得把“重启”作为修复按钮提示；重启与“更新镜像/应用设置”应在 UI 上明确区分。

### 2.9 为什么不删除 sandbox 就无法解除绑定/删除共享文件夹

当前链路有三个硬约束叠加：

1. **解除绑定要求改容器挂载**
   - `SharedWorkspaceService.unbind()` 删除 sandbox 的 desired mount 后，必须走 `applySharedMounts()`：
     - 运行中：需要 `rebind=true`，且 Agent 必须空闲，否则拒绝；之后 stop→recreate→start；
     - 停止中：直接 `recreate()`；
     - 其它状态（failed/unknown 等）：拒绝（`apps/control-plane/src/shared-workspace-service.ts:211-303`）。
   - 因此当 sandbox 的 image pin 漂移、容器状态异常或 Agent 忙碌时，解除绑定会失败。
2. **删除共享资源要求 registry 中无任何 sandbox 挂载**
   - broker `deleteSharedResource()` 检查所有 `registry.sandboxes[*].spec.sharedMounts`，只要还有一条记录就拒绝删除（`apps/broker/src/service.ts:967-977`）；
   - 此时 sandbox 记录还在、desired mount 还在 → 共享资源删不掉。
3. **只剩“删除 sandbox”能移除记录**
   - 删除 sandbox 会移除 registry 并保留或清空数据（`apps/broker/src/service.ts:2849-2883`），但用户可能希望保留该 sandbox/Agent/历史/数据；
   - 如果只是把共享文件夹删掉，不应被迫删除整个 sandbox。

所以需要拆开两个动作：**“停止/卸载物理容器”** 与 **“从策略中移除挂载”**，并增加一键停止。

#### 需求 A：批量一键停止 sandbox

- `SandboxBatchLifecycleMode` 增加 `'stop'`（当前只有 `restart | recreate`，`packages/protocol/src/sandbox.ts:568`）；
- PWA 批量操作区在“批量重启 / 批量重建”旁增加“批量停止 sandbox”；
- 停止策略复用 `busyPolicy`（默认 `skip` 忙碌 Agent；`wait` 等空闲；`force` 需二次确认并审计），不能默认强杀运行中任务；
- 单 sandbox 卡片保留/强化“停止”按钮，并支持“停止所有占用此共享区的 sandbox”。

#### 需求 B：停止后的“仅解除策略挂载”路径

当 sandbox 因 pin 漂移/镜像问题无法 recreate 时，允许在**已停止**的 sandbox 上执行 policy-only detach：

1. 确认 sandbox 已停止（若是 running，先通过一键停止/等待空闲/强制确认停止）；
2. 从 `spec.sharedMounts` 中移除目标 resourceId（或整体更新 desired mounts）；
3. 为使旧容器不再保留物理挂载引用，建议同时移除旧的主容器（保留 sandbox record、`/home/agent`、`/cache`、`/workspace`、`/inbox`、`/outbox` 数据），记录 `pendingRecreate: true` / `containerMissing: true`；
4. 将更新后的 spec/registry 落盘，写审计事件（如 `sandbox.shared_mounts_detached`）；
5. 此时该共享资源不再被 registry 引用，`deleteSharedResource` 可以成功删除（若使用 purge，宿主机目录也可清空）；
6. 该 sandbox 在后续 `start()`/`apply-settings` 前必须重建：
   - `start()` 遇到 `pendingRecreate` 应拒绝并提示“先重建/应用镜像设置”，或自动触发 apply-settings（若用户已确认新镜像/pin）；
   - 不允许用旧容器直接启动，避免引用已删除/已变更的宿主机目录。

> 安全性：policy-only detach 只能针对已停止的 sandbox，且必须清除旧容器或阻止其直接启动；否则会出现“registry 已解除但运行中容器仍在写共享目录”的假解除。

#### 需求 C：删除共享资源的依赖引导

- `deleteSharedResource` 失败时返回结构化 blocker（哪些 sandbox/agent 正在挂载、sandbox 状态、是否可停止/是否可 policy detach），而不是只返回一句冲突；
- PWA 共享区卡片提供：
  - “解除绑定”（尝试正常 recreate）；
  - “停止占用 sandbox 并解除策略挂载”；
  - “仅删除 sandbox（保留/清空数据）”作为最后手段；
- 对 DSH/Codex 等旧镜像 sandbox，提供“更新镜像 pin 并重建后再解除”的并列选择。

---

## 3. 问题 3：图谱式 Team 共享文件夹管理设计

### 3.1 设计目标

- 用拓扑图直接表达“谁共享了谁的目录、什么权限、是否跨 Team、当前是否生效”；
- 把“先加 Agent、再连线”变成主流程，替代当前“先建资源再逐张卡片勾选”的表格堆叠；
- 一键 Team 共享作为快捷操作：自动放节点、画星型连线，不要求用户逐项勾选；
- 所有连线都必须是后端支持的真实关系；图谱只是投影与操作入口，不成为第二套事实源；
- 失败可见：镜像 pin、忙碌、超限、部分挂载失败直接在对应节点/边上展示。

### 3.2 图元与视觉语法

| 图元 | 形状/样式 | 含义 |
|---|---|---|
| Coordinator Agent | **空心圆**（透明填充，3px 团队色描边，内可放 `C` 或头像） | 当前 Team 的 Coordinator |
| Worker Agent | **实心圆**（按 Worker 分配颜色填充，2px 团队色外环） | Team Worker；不同 Worker 有可区分的填充色 |
| Team 集群 | 圆角岛状背景（团队色 8–12% 透明度）+ 空白处放 Team 名称 | 一个 Team 的成员集合；无跨 Team 共享时各岛互相分离 |
| Agent 个人共享文件夹（系统自动 `agent-*`） | 挂在 owner Agent 圆旁的**小号文件夹节点**（空心圆角方框 + 文件夹图标，标 `系统自动`），用短连线与 owner 相连并标 `owner rw` | 每个已同步 Team 成员自动拥有的 `/shared/agent-<16hex>-shared`；用于 brief/result 交接，无需用户手动创建 |
| 独立共享 Workspace | **空心正六边形**（透明填充，3px Workspace 专属色描边，内部文件夹图标） | 手动创建的非 personal shared workspace；边沿颜色标识不同工作区 |
| 同 Team 星型边 | 团队色**实线**，中点可显示 `↔ ro` | 代表 C/W 之间两条实际挂载：W 挂 C 的目录 ro，C 挂 W 的目录 ro |
| 跨 Team Coordinator 共享边 | **长虚线**（`8 6`），颜色由两端团队色渐变或统一跨 Team 色，带箭头/锁图标与 `跨Team·ro` 标签 | A Coordinator 的 personal folder 只读挂给 B Coordinator；方向明确 |
| Workspace 挂载边 | Workspace 颜色；`rw` 用粗实线 + 箭头/`rw` 标签；`ro` 用细点线 + 锁/`ro` 标签 | 六边形工作区到 Agent 的挂载；同一 Workspace 最多 1 条 rw |
| 失败/待重试 | 红色/橙色警告叠加、边变 ghost 虚线并显示原因 | 期望存在但实际未生效；点击可重试/查看错误 |
| 已选节点 | 外圈高亮 + 轻微放大 + 状态提示 | 连线第一步选中态 |

> 颜色不是唯一编码：角色用「空心/实心」、权限用「线型 + 标签 + 锁」、Workspace 用「六边形形状」、跨 Team 用「长虚线 + 跨Team 标签」。这样色觉障碍用户和截图/打印场景仍能读懂。

Mermaid 示意（Mermaid 无法精确表达空心/实心，仅表达拓扑关系）：

```mermaid
flowchart LR
  subgraph TA["Team Alpha 岛（浅青背景 + 名称）"]
    PFA[["📁 agent-xxxx（系统自动）"]]
    CA(("Coordinator A"))
    WA1(("Worker A1"))
    WA2(("Worker A2"))
    CA --- WA1
    CA --- WA2
    CA -.-|owner rw| PFA
  end
  subgraph TB["Team Beta 岛（浅紫背景 + 名称）"]
    PFA2[["📁 agent-yyyy（系统自动）"]]
    CB(("Coordinator B"))
    WB1(("Worker B1"))
    CB --- WB1
    CB -.-|owner rw| PFA2
  end
  CA -. "跨 Team 只读共享（长虚线）" .-> CB
  WX{{"Workspace X（手动，空心六边形）"}} --- WA1
```

自动 personal folder 以“系统自动文件夹小节点”挂在 owner 旁；Team 星型边仍表示两个 Agent 之间的实际只读挂载关系。

当两个 Team 之间不存在跨 Team 边时，布局器把两个岛拉开摆放，不绘制任何伪连接。

### 3.3 颜色与布局规范

1. **Team 颜色**：按 Team id 稳定映射到调色板（如 8 色高对比色），刷新/重启不变；用于 Coordination 节点描边、星型边、集群背景浅色。
2. **Worker 颜色**：每个 Worker 一个稳定填充色，便于在多个 Team 中识别同一 Agent；外环仍用 Team 色表达归属。
3. **Workspace 颜色**：每个独立 Workspace 一个稳定描边色；六边形边沿与挂载边同色。
4. **跨 Team 边**：优先用两端 Team 色的渐变（不新增“第 9 种 Team 色”），并用长虚线 + `跨Team` 标签；若渐变实现成本高，用统一洋红/琥珀色加两端小圆点标团队色。
5. **布局**：
   - 每个 Team 一个岛：Coordinator 居中，Worker 围绕成环形/扇形；
   - 岛与岛之间留出足够空白；无跨 Team 边时自动分岛；
   - 独立 Workspace 放在其连接 Agent 附近；没有连接的 Workspace 进入底部“未挂载工作区”区域；
   - 初始布局确定性生成（同一数据每次位置稳定），拖拽位置只存浏览器本地，不写回后端；
   - 支持缩放、平移、适配画布、搜索定位、缩略图（大图时）。

### 3.4 交互流程

#### 3.4.1 第一步：多选添加 Agent

- 顶部工具栏提供 `＋ 添加 Agent`；
- 打开抽屉/侧栏，按 Team 分组，支持搜索、按角色/健康状态筛选；
- 多选 checkbox 后点“添加到图谱”；
- 每项展示：名称、Agent ID、Team/角色、sandbox 状态、是否已有 personal folder、是否已在画布；
- 添加只改变画布显示，不修改 Team 成员关系；若需要新增 Team 成员，沿用现有 Team 管理入口。

#### 3.4.2 第二步：点击节点创建/取消连线（草稿态）

- 点击第一个节点 → 高亮并提示“请选择另一个节点连线（Esc 取消）”；
- 鼠标悬停目标时即时校验并显示允许/禁止原因；
- 点击第二个节点：
  1. **两点之间尚无连线**：显示关系确认弹层；确认后仅在画布生成“待保存边”，不立即写后端；
  2. **两点之间已有可手工编辑的连线**（跨 Team Coordinator 只读边、Workspace 挂载边、额外 share2x）：再次点击即切换为“待删除”状态，边显示删除态；再点一次或 Esc 可撤销；
  3. **两点之间是 Team 星型派生边**：不能静默删除造成与 Team 成员关系矛盾；弹层说明“该连线由 Team 成员关系自动生成”，给出源操作：
     - 将该 Agent 移出 Team（推荐）；
     - 更换 Team Coordinator；
     - 如产品后续实现“仅解除该挂载”的显式例外，则必须记录 override 并让 `syncTeam` 尊重它，否则下次同步会重新连线。
- 点击空白或 Esc 取消当前选择；
- 连线创建/取消都只是草稿，直到点击“保存并应用”才写入并驱动 sandbox 挂载生效；
- 连线后的权限与方向可在边上或详情抽屉中查看。

连线合法性矩阵：

| 源 → 目标 | 允许动作 |
|---|---|
| 同 Team：Coordinator ↔ Worker | 作为“一键同步该 Team 星型共享”的快捷入口；确认后按星型策略应用/刷新整个 Team，而不是只创建一条孤立边 |
| 同 Team：Worker ↔ Worker | **禁止**：星型拓扑不允许 Worker 互挂；提示由 Coordinator 中转 |
| 跨 Team：Coordinator ↔ Coordinator | 允许创建**跨 Team 只读共享**（选择方向：A→B、B→A 或双向）；创建长虚线边 |
| 跨 Team：任意一端是 Worker | **禁止**：跨 Team 只允许两个当前 Coordinator 之间共享 |
| 同一 Agent 自己 | 禁止 |
| Agent ↔ 独立 Workspace 六边形 | 允许选择 `ro` / `rw`；若 `rw` 已被其他 Agent 占用则禁用并说明；绑定后画 Workspace 颜色边 |
| Workspace ↔ Workspace | 禁止 |
| 没有 sandbox 的 Agent | 可显示节点，但连线按钮禁用并提示“无 sandbox，无法挂载” |

#### 3.4.3 一键创建 Team 共享（快捷路径）

> 新版 dev 中，每个 Team 成员的 `agent-*` personal shared folder 由系统自动创建/复用（`ensurePersonalFolder` / `syncTeam`），图谱直接显示这些“系统自动”文件夹节点；用户不需要先手动创建。只有额外的通用共享资源才需要手动创建 `shr-*`/自定义 ID workspace。

1. 选择 Team 或点击 Team 岛上的“一键同步星型共享”；
2. 自动把该 Team 全部启用成员放到岛上：Coordinator 居中空心圆，Worker 环形实心圆；同时显示每个成员自动创建的 personal folder 节点；
3. 立即画出期望星型边，并标出对应 personal folder 的实际绑定状态；
4. 调用现有 `POST /v1/shared-workspaces/team-sync`（`apps/control-plane/src/routes/shared-workspaces.ts:128-148`）；
5. 根据返回的 `results[]` 将每条边/节点标注为：
   - 已生效：正常实线；
   - skipped（忙碌/无 sandbox）：橙色状态；
   - failed（如镜像 pin 漂移）：红色状态 + 原因 + “重试 / 处理镜像”操作；
   - desired-but-not-applied：ghost 虚线。
6. 图下方显示汇总，但不再把关键状态只埋在长文本列表里。

#### 3.4.4 详情抽屉与修改

- 点击 Agent 节点：显示所属 Team/角色、当前 mount 数/上限、镜像 pin 状态、连接列表；
- 点击**自动 personal folder 节点**：显示 `agent-*` id、`mountPath`、owner、`系统自动` 标识、当前实际绑定/挂载、上传文件入口、额外只读分享（share2x）入口；
  - owner 自己的 `rw` 是 Team 交接所必需，界面显示为锁定/必需，不允许在个人目录详情里随意取消；
  - 允许对额外 Agent 增加/移除只读分享、上传文件、查看/修改展示名称（如新增 PATCH 元数据 API）；
  - 删除系统自动 personal folder 默认禁用（Team/Agent 仍在时下一次同步还会重建）；仅当 Agent/Team 关系已解除且无绑定时允许清理；
  - 系统目录的 Team 星型挂载仍由 Team 成员关系派生，详情中显示“由 Team 自动管理”，不能通过删除单条展示边来制造不一致。
- 点击手动 Workspace 六边形：显示 owner、TTL、当前 rw/ro 绑定、上传入口，可修改名称/绑定/删除；
- 点击边：显示真实挂载方向（一条星型边对应两条挂载）、权限、来源（自动/手动）、sandbox 状态、错误原因；
- 删除边：手动边进入待删除草稿；派生星型边进入源操作确认（见 3.4.2）；
- 删除节点默认只从画布移除（不改后端）；要删除手动 Workspace 或解除全部挂载，需要在抽屉中显式确认并在“保存并应用”时执行。

#### 3.4.5 显式“保存并应用”（Save & Apply）

用户提出的“操作完成后有保存键，再一起重启/重建 sandbox 实现挂载”是正确方向，建议作为图谱的强制交互模型：

1. **编辑只改草稿**
   - 连线/取消、Workspace 挂载增删、额外 share2x、系统 personal folder 的展示名等都先进入客户端草稿；
   - 顶部固定显示：`未保存变更 (N)`、`保存并应用`、`放弃更改`；
   - 未保存离开页面时二次确认。
2. **保存时先校验完整 desired topology**
   - 自动 personal folder 是否已确保存在；
   - Team 星型规则、跨 Team 只允许 Coordinator↔Coordinator、Workspace 单 rw；
   - 单 sandbox 挂载数 ≤ 16；
   - 目标镜像/DSH overlay 是否允许 `/shared` 写入（见 §5）；
   - 哪些 sandbox 需要停止/重建/启动。
3. **统一应用（一次按钮完成）**
   - 调用后端拓扑应用接口（内部复用 `ensureTeamSharedSpace`、workspace bind/unbind、§6 apply-settings）；
   - 对受影响的 sandbox 批量执行：等待空闲/停止 → 重建容器（应用新 sharedMounts，必要时同时应用镜像/代理设置）→ 启动 → 健康检查；
   - 未受影响的 sandbox 不动。
4. **展示逐项结果**
   - 每条边/每个 Agent 显示 `applied / skipped / failed` 及原因；
   - 部分失败时保留失败项为待处理草稿并刷新实际状态，不允许 UI 误显示为已保存；
   - 对 `image pin mismatch` 提供“使用当前镜像并重建并应用”的显式操作，而不是只报错。
5. **停止策略**
   - 提供 `skip busy / wait / force`；与 §2.9 的批量停止联动；
   - 若用户选择“停止占用 sandbox 并仅解除策略挂载”，也可在不重建旧容器的情况下完成资源释放，但 sandbox 标记待重建。

> 保存语义不是单纯写共享资源记录，而是“保存拓扑并让容器挂载生效”；否则会出现图谱已变、实际 `/shared` 未变的假状态。

### 3.5 跨 Team 共享限制：是否合理？

**结论：合理，建议采纳并做成后端强约束。** 规则建议：

1. 只有两个不同 Team 的**当前 Coordinator** 之间可以建立跨 Team 共享；
2. 共享是**有方向的只读挂载**：A Coordinator 的 personal folder 以 `ro` 挂到 B Coordinator 的 sandbox；A 自己保持 `rw`；需要双向就显式建两条有向边；
3. 只有 owner/admin 可以创建或撤销跨 Team 边，并写审计事件；
4. **不传递**：Team B 的 Worker 不自动挂载 Team A 的目录；B Coordinator 需要把内容复制到 B 自己的团队目录/Workspace 后再按 Team 规则共享给 Worker；
5. 每个 Coordinator 仍受 16 个 shared mount 上限约束；跨 Team 边也计入；
6. Coordinator 变更或 Team 归档时：相关跨 Team 边自动失效/撤销并通知 owner，不能静默保留在新 Coordinator 名下；
7. 同一 Agent 同时是两个 Team 的 Coordinator 时，禁止自连；可提示“同一 Agent 已同时担任两端 Coordinator”。

这样做的好处：

- **最小权限**：Worker 永远不直接触碰其他 Team 的目录，跨 Team 数据面收敛到两个负责人；
- **可问责**：跨 Team 共享责任落在明确的 Coordinator 身份上；
- **拓扑有界**：Worker 保持 2 个挂载，不随跨 Team 连接膨胀；Coordinator 是天然 Hub；
- **与现有权限模型一致**：SHE 的 Team federation 本来就是 Secretary/Coordinator 级别边界；
- **图谱清晰**：跨 Team 只有 Coordinator 之间的长虚线，不会出现跨 Team 的 Worker 蜘蛛网。

需要接受的代价：

- 跨 Team 文件要先到 Coordinator 再转发，增加一次复制/发布；
- Coordinator 离职/切换时需要处理边失效；
- 若未来确实需要 Worker 级跨 Team 协作，应作为显式 owner/admin 审批的例外，而不是默认放开。

### 3.6 独立 Workspace 与系统 personal folder 的视觉区分

- 系统自动创建的 `agent-*` personal folder：显示为挂在 owner Agent 旁的小号文件夹节点，标 `系统自动`，不可与手动 workspace 混淆；
- 每个手动创建的独立共享工作区（`shr-*` 或自定义 ID，非 Agent personal folder）画成一个**空心正六边形**；
- 六边形边沿颜色按 Workspace 唯一分配，内部显示文件夹图标，下方显示名称 + 短 ID；
- 连接到多个 Agent 时：
  - `rw`：粗实线 + 箭头 + `rw` 标签；
  - `ro`：细点线 + 锁图标 + `ro` 标签；
  - 始终保证一个 Workspace 最多一个 `rw`；已有 rw 时其他连接只能选 ro；
- Workspace 跨 Team 连接：
  - 独立 Workspace 是平台级资源，不等同于 Team personal folder；若连接到多个 Team 的 Agent，边上显示 `跨Team` 小标签并标黄提醒，由 owner/admin 确认；
  - 如果产品希望更严格，也可以对“绑定到跨 Team Worker”增加审批；但不应与“Team 间 personal folder 只允许 Coordinator 共享”混淆，两者是不同资源类型。

### 3.7 图谱数据模型与 API 建议

图谱不保存业务事实，只做投影。建议读取模型：

```text
SharedTopologyView
├─ teams[]
│   ├─ groupId, name, color, coordinatorAgentId
│   └─ memberAgentIds[]
├─ agents[]
│   ├─ agentId, displayName, sandboxName, enabled, health
│   ├─ rolesByTeam[] { groupId, role: coordinator|worker }
│   ├─ personalFolder { resourceId, name, mountPath, source: 'system-auto', mounted, readOnly, mountCount }
│   └─ imagePin { expectedImageId, actualImageId, status }
├─ workspaces[]                     // 手动创建的独立共享工作区
│   ├─ resourceId, name, ownerAgentId?, mountPath, expiresAt?
│   ├─ source: 'manual'
│   └─ bindings[] { agentId, mode, sandboxStatus }
├─ nodes[] / edges[]
│   ├─ agent nodes: agentId, roleByTeam, personalFolderId
│   ├─ personal-folder nodes: resourceId, ownerAgentId, source='system-auto'
│   ├─ workspace nodes: resourceId, source='manual'
│   ├─ edge kinds: 'team-star'(derived) | 'cross-team-coordinator'(manual)
│   │              | 'workspace-mount'(manual) | 'personal-folder-owner'(derived)
│   ├─ editable: boolean             // 派生边 false；手动边 true
│   ├─ source, target, direction, mode, status: 'applied'|'draft-add'|'draft-remove'|'failed'
│   ├─ statusReason?, desired?, actual?
│   └─ resourceIds?[]
└─ warnings[]  // mount limit, image pin drift, busy sandbox, stale coordinator edge, missing auto folder
```

实现建议：

- 读取侧：由 `AgentSharedFolderService` 的期望策略 + `SharedWorkspaceService.list()` 的实际 bindings + `AgentGroupRepository` 组成；
- 写入侧优先复用/封装现有 API，但增加“图谱保存并应用”的统一入口：
  - 读取：投影 `AgentSharedFolderService` 的自动 personal folders（`agent-*`）+ `SharedWorkspaceService.list()` 的手动 workspaces（`shr-*`/自定义）+ Team/Agent metadata；
  - 草稿解析后一次提交拓扑变更（created/removed edges、mode changes、extra shares），服务端校验全部规则后调用现有 `team-sync`、workspace bind/unbind、AgentSharedFolderService；
  - 对受影响 sandbox 批量 stop/recreate/start（复用 §6 apply-settings 事务引擎与 busyPolicy），结果回写每一条边；
  - 跨 Team Coordinator 共享：后端强校验双方为当前 Coordinator、只读、owner/admin、mount 上限与审计；
  - 自动 personal folder 的展示名修改如需支持，增加 `PATCH /v1/shared-workspaces/:id` 元数据更新（不改变 owner/挂载权限）；
- 节点坐标、缩放、隐藏状态只存本地偏好；刷新时以服务端数据重建拓扑，并保留未保存草稿提示。

### 3.8 验收标准

- [ ] 图谱能准确展示 Team 岛、Coordinator 空心圆、Worker 实心圆、系统自动 personal folder 节点、手动 Workspace 空心六边形；
- [ ] 新版 dev 自动创建的 `agent-*` personal folder 无需用户手建即可在图谱中出现，并有“系统自动”标识；同一 Team 的星型挂载能在节点/边上看到；
- [ ] 无跨 Team 共享时，Team 岛在视觉上明确分离；
- [ ] 跨 Team 边只允许 Coordinator↔Coordinator，且显示长虚线、方向与 `跨Team·ro`；Worker 跨 Team 连线被拒绝并给出原因；
- [ ] 先“多选添加 Agent”，再点击两个节点即可连线；点击空白/Esc 可取消；
- [ ] 点击两个已连接节点：手动边进入待删除/再次点击可取消；Team 星型派生边弹出来源说明并引导到移出成员/换 Coordinator，不产生与后端不一致的假边；
- [ ] 编辑只进入草稿，未点击“保存并应用”前不改变后端和容器挂载；
- [ ] 点击“保存并应用”后，一次性校验并批量停止/重建受影响 sandbox，使共享挂载真实生效；未受影响 sandbox 不动；
- [ ] 一键 Team 共享会自动放齐成员、显示自动 personal folders 并画出星型边，不再需要逐张卡片勾选；
- [ ] 部分失败时能看到哪些边实际生效、哪些失败及原因，并可重试；
- [ ] 同一 Workspace 第二个 rw 连接被禁用；
- [ ] 大图可缩放/平移/搜索；颜色不是唯一语义编码；
- [ ] Coordinator 变化后跨 Team 旧边不会静默继续生效。

---

## 4. 问题 4：Coordinator 回复的两个疑问

### 4.1 “任务子目录”是不是 SHE 有意让 Agent 自己创建？

**是，属于有意约定；broker 不会预创建任务子目录。**

代码中的路径约定：

- 有 Workspace 时：
  `/shared/<agentSharedId>/projects/<workspaceId>/tasks/<taskId>/`
  （`apps/control-plane/src/agent-shared-folder-service.ts:132-156`）
- 无 Workspace 的旧任务：
  `/shared/<agentSharedId>/tasks/<taskId>/`

Prompt 明确要求：

- Coordinator（`apps/control-plane/src/team-prompt-context.ts:118-121`）：
  - 在 `ownTaskDir/` 下放 `brief.md`、`inputs/`、`notes/`；
  - 通过 `team_delegate_task` 只传共享目录路径，不粘贴文件内容。
- Worker（`:141-148`）：
  - 把自己的完整结果写到 `<worker folder>/.../tasks/<taskId>/result.md`；
  - artifacts 写到 `<resultDir>/result/`。
- 汇总规则（`:160`）：
  - Coordinator：`.../{brief.md,inputs/,notes/}`；
  - Worker：`.../{result.md,result/}`。

为什么不是 broker 预创建：

1. **权限方向决定**：Coordinator 对 Worker 文件夹是只读挂载，无法替 Worker 创建 Worker 任务目录；Worker 必须自己创建并写入。
2. **按需创建**：不是每个任务都会使用共享文件夹，也不一定创建 `notes/`、`result/`；预创建会产生大量空目录。
3. **路径是约定/指针**：`team_delegate_task` 的 `briefPath/inputPaths/resultPath` 只做路径合法性校验（必须在 `/shared/` 下且路径段安全，`team-tool-service.ts:352-367,516-546`），不要求文件已存在；缺文件时 Worker 应直接报缺文件，而不是等 broker 创建。
4. **容器与挂载分离**：broker 只负责把 `/shared/<resourceId>` 挂进 sandbox；任务目录是应用层约定，lifecycle 由 Agent 的写文件工具/`mkdir -p` 完成。

所以 Coordinator 回复“broker 不会预创建任务子目录”是准确的；只需在 prompt/使用习惯上明确“Agent 写文件前自行 `mkdir -p`（或使用会自动建父目录的写文件工具）”。如果后续要优化，可在任务真正派发前由宿主在目标 personal folder 中预创建当前 task 目录，但要注意：Worker 的目录应由宿主在 Worker sandbox 挂载就绪后创建，不能由 Coordinator 越权创建。

> 注意：Agent 能“自行创建”任务子目录的前提是目标共享目录对该 Agent 可写。DSH Worker 的新回归表明，Docker 挂载 rw 之外还必须让 DSH 内部 Landlock/bwrap 策略把 `/shared` 纳入 `additionalWritableRoots`，详见 §5。

### 4.2 sandbox-agent 的 session 文件是否被限制读取？

先区分四类“session/历史”对象，它们不在同一位置：

| 层 | 存放位置 | 谁可见/可读 | 是否可在 sandbox 内当文件读 |
|---|---|---|---|
| SHE AgentSession 记录 | control-plane SQLite / 内存仓储 | 宿主、PWA、受权 API | 否。它不是 sandbox 文件 |
| SHE 会话 transcript | 控制面由 Task/Event/Approval 事件重建（`session-transcript-service.ts`） | 宿主与 PWA Chat | 否；未作为文件挂载给 Agent |
| Codex ACP sidecar 会话簿记 | sandbox 内 `/home/agent/.local/state/she/codex-sessions.json`（`packages/adapters/agent-codex/src/bin.ts:18-23`） | sidecar 进程；同一容器内 shell 也可读 | 是；但内容只是 session 映射/元数据，不是完整聊天记录 |
| Codex 自身会话/恢复数据 | sandbox 内 `$CODEX_HOME`，默认 `/home/agent/.codex`（`backend.ts:63-68`；broker 也在此写 `config.toml`） | Codex 进程；同一容器内 shell 在权限允许时可读 | 是；实际布局随 Codex 版本变化 |

权限事实：

- 主 sandbox 挂载是：
  - rootfs `--read-only`、`--cap-drop ALL`、`no-new-privileges`；
  - `/home/agent`、`/cache`、`/outbox`、`/tmp` 可写；
  - `/workspace` 可读写或只读取决于 Workspace 授权；
  - `/inbox` 只读；
  - `/shared/<id>` 按绑定挂载 rw/ro。
  见 `apps/broker/src/docker-runtime.ts:159-198`。
- Codex 的 sidecar 与 Agent 工具都运行在这个同一容器内；`/home/agent`（含 `.codex`、`.local/state/she`）是 rw，且容器以同一用户运行。**SHE 没有对 Agent 读取自己的 home/session 文件做额外拒绝**。
- `egress-proxy` 只影响网络出口方式（通过 internal network + model-proxy sidecar），不改变文件系统权限。
- `qwen4-35b-a3b` 只是模型选择，不改变文件权限；但模型是否主动使用 shell 去探索文件、是否理解 ACP 会话布局，会受模型能力影响。
- 补充：`host-mounts.ts:85-102` 中的 `FORBIDDEN_HOME_RELATIVE_PATHS` 包含 `.local/state/she`，那是**禁止用户把宿主该目录作为额外 host mount 源**的安全规则，不是禁止 sandbox 读取自己的 `/home/agent/.local/state/she`。

因此：**通常不是 session 文件读权限被限制。** Coordinator 说“不能看到之前 session”，更主要是以下设计原因：

1. **SHE 不提供跨 Session 对话历史工具**：`team_list_messages` 只返回 Team 间的协作消息（A2A communication），不返回用户与 Agent 的历史 Chat transcript；历史 transcript 在控制面 `SessionTranscriptService` 中按 AgentSession 重建，不注入 prompt。
2. **新建 Session 不会自动承接旧 Session 的上下文**：`/session new` 或 PWA 的 `sessionMode=new` 会创建新的 SHE AgentSession；除非显式选择/恢复旧 Session，否则模型启动时只有当前 Session 的上下文。
3. **Codex ACP 的“列出/读取历史 Session”没有暴露为 Agent 工具**：SHE 侧 runtime 契约只提供 `session/new`、`session/resume`、`session/close`、prompt/cancel 等能力（`RUNTIME_SIDECAR_CAPABILITIES`，`apps/control-plane/src/agent-runtime/sidecar-driver-base.ts:19-29`）；`codex-acp` 上游虽有 session 枚举/读取能力，但 SHE 不把它作为模型可调用的 Team/Agent 工具暴露。因此 Agent 不能通过正常工具调用“查询我之前有哪些 session”。
4. **后台 task.report 使用独立 runtime session**：`CommunicationDeliveryWorker` 对 `task.report` 会创建 fresh runtime session（`apps/control-plane/src/communication-delivery-worker.ts:490-522`；`main.ts:987`），刻意不重放 Coordinator 的无关交互历史，避免上下文污染。这也会让 Coordinator 在上报接手时看不到旧对话。
5. **如果 sandbox 被删除重建且使用了不同 sandbox name/数据目录**，旧的 `$HOME` 不在新容器里；如果使用同一 sandbox 的 recreate，`/home/agent` 持久化保留，文件仍在。

现场只读核查建议（在对应 sandbox 内）：

```sh
id
ls -ld /home/agent /home/agent/.codex /home/agent/.local/state/she 2>&1
ls -la /home/agent/.local/state/she 2>&1
ls -la /home/agent/.codex 2>&1
```

- 若出现 `No such file or directory`：说明该 sandbox 是新 home、从未写入或路径随 Codex 版本变化，不是权限拒绝；
- 若出现 `Permission denied`：再检查对应路径 owner/mode、Codex 命令自身 sandbox 策略/`cwd` 以及是否被 broker 的只读 rootfs 影响；这属于 Codex/命令沙箱策略，而不是 `egress-proxy` 或模型导致的。

产品层面若确实需要“跨 Session 查阅自己的历史”，应显式设计受控能力（例如只在当前 Agent/Workspace 范围内列出并读取自己的 session 摘要），而不是默认把其他窗口/用户的 transcript 暴露给模型。

### 4.3 对 Coordinator 关于 `agent-*` 与 `shr-*` 回复的核对

Coordinator 的回复**主体正确，但有两处需要修正/补充**：

| 说法 | 核对结论 |
|---|---|
| `agent-*` 是系统自动创建 | **正确**。ID 由 `personalSharedResourceId(agentId)` 稳定生成：`agent-<sha256(agentId) 前 16 位 hex>-shared`（`apps/control-plane/src/agent-shared-folder-service.ts:30-36`）；`ensurePersonalFolder()` 会以 `ownerAgentId=agentId` 创建/复用（`:222-265`）；Team 成员加入、Agent 创建、`syncTeam` 都会触发确保创建（`:378-460`；`apps/control-plane/src/main.ts:2493-2531`）。 |
| 用户不需要单独创建 | **对 Team 交接而言正确**。新版 dev 会自动创建 `agent-*` personal folder，图谱也应直接显示它们；但升级前已存在且从未同步过的 Team，可执行一次“一键同步 Team 共享空间”补齐。手动 `shr-*` 仍用于独立的通用共享资源，不是 Team 交接必需。 |
| `agent-*` 和 `shr-*` 是独立目录、inode 不同、不互通 | **正确**。每个 broker shared resource 对应 `<sharedRoot>/<resourceId>` 独立目录，容器内挂载为 `/shared/<resourceId>`，不会 symlink/绑定到一起。 |
| `shr-*` 是手动创建 | **基本正确但 ID 不一定是 `shr-*`**。手动创建不传 id 时 broker 自动生成 `shr-<12hex>`（`apps/broker/src/service.ts:799-803`），但用户也可指定自定义 id（例如 `test-center`、`test`），此时不叫 `shr-*`。图谱应按“是否为 owner-bound 的 `agent-<16hex>-shared` 自动目录”区分，而不是只看 `shr-` 前缀。 |
| 权限模型都是“所有者可写、对方只读” | **方向正确但 Team 场景需精确**：`agent-*` 在星型拓扑下不是“所有其他成员都可读”，而是：owner 自己 rw；Coordinator 挂载所有 Worker 目录 ro；每个 Worker 仅挂载 Coordinator 目录 ro；Worker 之间不互挂（`apps/control-plane/src/agent-shared-folder-service.ts:715-733`）。手动 Workspace 则最多一个 rw、其余 ro，owner 可省略。 |

因此，新版 dev 的 Team 使用方式是：

- **Team 交接**：依赖自动创建的 `agent-*` personal folders + 星型挂载，用户不需要手动创建；
- **通用共享**：需要跨用途、长期存放、非个人交接的目录时，再手动创建 `shr-*`/自定义 workspace；
- 图谱中要同时显示这两类资源，但使用不同图元与来源标识（系统自动 personal folder vs 手动 Workspace），并允许按各自规则修改。

---

## 5. 新测试回归与代码修复任务需求：DSH Worker 无法写入共享区

### 5.1 新现象

Coordinator 通过 `team_delegate_task` 委派 Worker 把 `helloworld.txt` 写到共享区后，Worker 回报（原文要点）：

```text
/shared/shr-b965d2c5-fea is mounted read-write by the host, but this DSH session
runs with file policy workspace-write (Landlock). Only the session workspace
/workspace, the additional writable root /outbox, and /tmp are writable.
Attempts to create /shared/shr-b965d2c5-fea/helloworld.txt (and its
projects/... result folders) fail with Permission denied (EACCES).
/shared itself is read-only.
```

Worker 随后把文件写到 `/outbox` 并通过 `task_publish_artifact` 发布；Coordinator 回复“这是 sandbox limitation，`/outbox + task_publish_artifact` 足够”。

**这个降级结果不能作为 Team 共享目录协作验收通过。** Team 共享文件夹的既定契约是：

- Coordinator 在**自己的** shared folder 写 `brief.md` / `inputs/` / `notes/`（`apps/control-plane/src/team-prompt-context.ts:118-121`）；
- Worker 在**自己的** shared folder 写 `result.md` / `result/`（`apps/control-plane/src/team-prompt-context.ts:141-148,160`）；
- Coordinator 以只读方式直接读取 Worker 结果；
- `/outbox + task_publish_artifact` 只是**面向用户的 artifact 发布通道**，不是 Team 内部文件交接通道，也不能替代 Coordinator 对 Worker 目录的 ro 读取。

因此本项必须按代码修复任务处理，而不是文档性接受。

### 5.2 原因确认

#### 5.2.1 两层文件权限，rw 挂载不等于进程可写

SHE sandbox 有两层独立的写权限：

1. **Docker 层**：`/shared/<resourceId>` 的 bind mount 模式决定宿主机目录是 rw 还是 ro（`apps/broker/src/host-mounts.ts:40-77`；`apps/broker/src/docker-runtime.ts:159-198`）。
2. **Agent runtime 内部文件策略层**：
   - DSH 在 `workspace-write` 模式下，用 Landlock 或 bwrap 把可写范围限制为：
     - session workspace（`/workspace`）；
     - `sandbox-policy.additionalWritableRoots` 里的显式根目录；
     - 平台临时目录（`/tmp` 等）。
   - 即使 Docker 把 `/shared/shr-...` 挂成 rw，只要 DSH 的 `sandbox-policy` 没有把 `/shared` 放进 `additionalWritableRoots`，DSH 内部 runner 仍会把 `/` 以只读视角绑定/授权，写 `/shared/...` 就会 EACCES / EROFS。

Worker 回报“只有 `/workspace`、`/outbox`、`/tmp` 可写”精确说明：**运行这个 Worker 的 DSH 进程，其 `additionalWritableRoots` 当时只有 `["/outbox"]`，没有 `/shared`。**

#### 5.2.2 当前源码本来已经包含修复，但失败现场用的是旧策略

当前仓库 `f0928f0` 已把 `/shared` 加入 DSH ACP overlay：

- `packages/adapters/agent-dsh/dsh-profile/acp-outbox.cordis.patch.yml:16-23`：
  ```yaml
  - id: sandbox-policy
    config:
      mode: !!js process.env.DSH_PERMISSION_MODE ?? 'workspace-write'
      workspaceRoot: !!js process.cwd()
      additionalWritableRoots:
        - /outbox
        - /shared
  ```
- Companion 运行时资产副本 `apps/companion/runtime-assets/acp-outbox.cordis.patch.yml:16-23` 同样包含 `/outbox`、`/shared`；
- DSH runtime-worker 镜像 Dockerfile 为 `runtime.kind=dsh` 创建 `/shared` 目录（`apps/companion/sandbox-agent-image-build.mjs:114-140`），并复制 overlay、支持文件与 launcher；
- launcher 默认把 `SHE_DSH_PATCH_FILES` 指向 `/opt/she/dsh-acp/acp-outbox.cordis.patch.yml`（`apps/companion/runtime-worker-registry.mjs:10-21`），`DshRuntimeSidecar` 会把它同时传给 standard 与 minimal 两个 `DshAcpBackend`（`packages/adapters/agent-dsh/src/runtime-sidecar.ts:34-55`）；
- 用 `dsh --profile acp --patch .../acp-outbox.cordis.patch.yml --dump-config` 组合后，`sandbox-policy.config.additionalWritableRoots` 为 `[/outbox, /shared]`（已实测验证）。

同时，DSH 的 bwrap/Landlock 实现会从该 policy 派生可写根：

- Landlock：`workspaceWritableRoots(policy)` 会把 `/shared` 加入 read-write grant（`@deepseek-ai/dsh-sandbox-local/src/profiles.ts`）；
- bwrap：对 `workspaceWritableRoots(policy)` 逐项 `--bind`（`@deepseek-ai/dsh-util-bwrap/src/index.ts`）。

因此，**当前源码 + 当前镜像组合不会出现只有 `/outbox` 的现象**。失败现场的策略状态与 `f0928f0` 之前的旧 overlay（仅 `/outbox`）完全吻合。

#### 5.2.3 最可能的触发链（按概率排序）

1. **Worker 镜像/容器仍是升级前的旧版本（首要原因）**
   - DSH runtime-worker 镜像使用固定 tag：`she-dsh-acp-worker:0.1.0` / `she-dsh-acp-minimal-worker:0.1.0`，或 `she-agent-dsh-acp:0.3.0-rc.2`；
   - 本地已有该 tag 时，PWA/Team 创建路径会直接复用，不会因为 SHE/Companion 更新而重新构建：
     - `apps/pwa/src/team-agent.ts:55-80` 在 `localImages` 包含 `tag` 或 `recipe.image` 时直接 `preinstalled`，不重建；
     - `apps/pwa/src/pages/SandboxesPage.vue:960-970` 只要 `recipe.image` 已存在就跳过自动构建；
   - 已存在的 sandbox 也不会随 Companion 升级自动更新根文件系统；只有显式 recreate 才换镜像。
   - 旧镜像里的 `/opt/she/dsh-acp/acp-outbox.cordis.patch.yml` 只有 `/outbox`，于是精确得到 Worker 回报的现象。
2. **`SHE_DSH_PATCH_FILES` 被外部环境覆盖**
   - launcher 写法是 `${SHE_DSH_PATCH_FILES:-/opt/she/dsh-acp/acp-outbox.cordis.patch.yml}`：如果部署环境显式设置了 `SHE_DSH_PATCH_FILES`，默认 overlay 会被**替换**而不是追加；
   - 若该自定义 overlay 内没有 `sandbox-policy`，则连 `/outbox` 也不会可写；若它只写了 `/outbox`，则与现场完全一致。
3. **用户 profile / 后续 overlay 覆盖了 `sandbox-policy`**
   - DSH 的 patch 是“同 id 后写替换整段 config”；若 `$DSH_HOME/profiles/acp/cordis.patch.yml` 或额外 `--patch` 中写了 `sandbox-policy` 且只含 `/outbox`，会覆盖 required overlay。正常模型代理 writer 只改 `llm-pi-ai` 和 `agent-default-model`，不改 `sandbox-policy`（`apps/broker/src/model-proxy-writers/dsh.ts:57-149`），但仍应在现场核对。
4. **不是** `egress-proxy`、`qwen4-35b-a3b` 或 Docker rw 挂载本身的问题；Worker 的 `/outbox` 能写正说明 DSH policy 已包含 `/outbox`。

### 5.3 一个关键实现差异：DSH ACP 不支持 ACP `additionalDirectories`

`f0928f0` 为 Codex / Qwen / Kimi / MCode / Claude Code 的 ACP profile 打开了 `workspaceAdditionalDirectories: true`，由 `AcpSessionBackend` 把 `/shared`、`/outbox`、`/inbox` 作为 ACP `session/new` 的 `additionalDirectories` 传给 harness（`packages/agent-runtime/src/acp-session-backend.ts:54-56,227-231,437-441`）。

但 **DSH 0.3.0-rc.2 的 ACP server 明确不支持非空 `additionalDirectories`**（调用会直接报 `additionalDirectories is not supported`）。因此：

- 不要给 `DSH_ACP_PROFILE`（`packages/adapters/agent-dsh/src/backend.ts:19-38`）盲目加 `workspaceAdditionalDirectories: true`；
- DSH 必须继续走自己的 `sandbox-policy.additionalWritableRoots` overlay；
- DSH **legacy command runtime** 则走另一条路径：`DshCommandSandboxDriver` 把 rw shared mounts 传给 `DshAgentAdapter.additionalWritableRoots`，最终变成 `dsh --profile headless --add-dir <path>`（`apps/control-plane/src/agent-runtime/dsh-command-driver.ts:43-56`；`packages/adapters/agent-dsh/src/index.ts:80-95,180-188`）。这条路径不在本次 ACP 故障内，但也需要回归测试。

### 5.4 现场确认步骤

在故障 Worker 的 sandbox 内执行（只读检查，不要输出 token）：

```sh
# 1) 镜像里的 overlay 是否包含 /shared
grep -n -A4 'additionalWritableRoots' /opt/she/dsh-acp/acp-outbox.cordis.patch.yml 2>&1

# 2) launcher 实际使用的 profile / patch 环境（只列关键变量，不打印 *TOKEN*）
tr '\0' '\n' < /proc/1/environ | grep -E '^SHE_DSH_(PROFILE|PATCH_FILES|MINIMAL_PATCH_PATH|DEFAULT_MODE)='

# 3) 运行中的 dsh 进程参数是否带 --patch
ps -ef | grep '[d]sh' 2>&1 || true

# 4) 挂载与权限
mount | grep -E ' /shared(/| )' 2>&1 || true
ls -ld /shared /shared/shr-b965d2c5-fea 2>&1
```

在宿主机执行：

```sh
docker image inspect she-dsh-acp-worker:0.1.0 \
  --format '{{.Id}} {{.Created}} {{json .Config.Labels}}'
```

判断：

- overlay 只有 `/outbox` → 旧镜像，重建镜像并创建新 sandbox；
- overlay 有 `/shared` 但 `SHE_DSH_PATCH_FILES` 指向了别处 / 运行进程带别的 `--patch` → 环境覆盖问题；
- overlay 有 `/shared`、patch 也加载了，但 DSH 策略仍无 `/shared` → 检查 `$DSH_HOME/profiles/acp/cordis.patch.yml` 是否覆盖了 `sandbox-policy`，以及 DSH 版本是否不识别该字段。

### 5.5 新代码修复任务需求

以下作为后续代码修复的任务需求与验收合同。

#### R1. 确保 DSH ACP 运行时始终加载包含 `/outbox`、`/shared` 的 overlay

- 保留并验证 `acp-outbox.cordis.patch.yml` 同时包含 `/outbox` 与 `/shared`；DSH 镜像必须存在 `/shared` 目录。
- standard 与 minimal 两个 `DshAcpBackend` 都必须加载该 overlay；不要在 minimal overlay 中覆盖 `sandbox-policy`。
- 修复 `SHE_DSH_PATCH_FILES` 的覆盖语义：
  - 镜像 launcher 的 required overlay 不能被用户环境变量替换掉；
  - 若需要支持自定义 patch，应改为“required overlay 固定加载 + `SHE_DSH_EXTRA_PATCH_FILES` 追加”，或 launcher 将 required overlay 与用户值合并去重；
  - 保证 required overlay 最后生效，防止用户 profile patch 将 `sandbox-policy` 改回只含 `/outbox`。
- DSH 镜像构建/运行诊断增加自检：确认组合后的 `sandbox-policy.additionalWritableRoots` 包含 `/shared` 与 `/outbox`，并把结果写入 Sandbox diagnostics / 构建 smoke。

#### R2. 修复 runtime-worker 镜像复用旧 tag / 旧内容的问题

- 不能仅凭“同名镜像存在”判断 runtime-worker 镜像可用。为 SHE 运行的 runtime worker 镜像增加可核验的构建标识（例如 `she.runtime.asset-revision` / overlay 内容 hash / sidecar asset hash / companion build id），并在创建 Agent 时与当前期望比对。
- 当基础资产（overlay、sidecar、launcher、Dockerfile 模板）变化导致所需 revision 变化时：
  - 自动重建或明确提示“当前本地 worker 镜像过旧，需要重建”；
  - 不得在 `planTeamAgentImage` / Sandboxes 创建流程中静默复用旧的 `she-dsh-acp-worker:0.1.0`；
  - 需要固定 tag 时至少 bump tag（如 `0.1.1`）或使用带 revision 的 tag，避免可变 tag 永久遮蔽更新。
- 对已经存在的 sandbox：
  - 给出 `image outdated / recreate required` 告警；
  - 重建 sandbox 时使用新镜像并更新 image pin（与 §2 的 pin 恢复流程衔接）。

#### R3. 明确并校验 Team 共享目录交付契约，禁止静默降级

- Worker 的 Team 交接结果必须物理写入自己的 `/shared/<id>/.../<taskId>/result.md`（以及 `briefPath/inputPaths/resultPath` 指定文件）；`/outbox + task_publish_artifact` 只用于向用户交付 artifact，不能替代 Team 内部结果目录。
- 更新 Team prompt：
  - 明确告知：若因 Landlock/权限拒绝写 `/shared`，不得静默改用 `/outbox` 作为 Team 结果；应报告 `shared_folder_not_writable` 错误，由宿主修复。
- 宿主侧完成校验：
  - `team_delegate_task` 请求带 `resultPath`（默认 Worker 自己的 shared folder 路径）时，任务完成前校验该路径真实存在（或至少有可读结果）；
  - 对“仅发布到 /outbox、共享目录无 `result.md`”的情况，不应标记为正常 Team 完成，应标记 `needs_attention`/失败并给出明确修复指引；
  - PWA Teams/任务视图显示“共享目录交接未完成”，不允许 Coordinator 以“已发 artifact”掩盖。
- Coordinator 不应被允许回答“sandbox limitation 已足够”而不修复；这是系统失败，不是正常业务降级。

#### R4. Sandbox / Agent 诊断增加“共享目录写权限”检查

- PWA Sandbox 诊断 / Agent 健康信息中新增：
  - DSH 当前文件策略（`mode`、`workspaceRoot`、`additionalWritableRoots`）；
  - 每个 rw shared mount 是否位于允许的 writable root 下；
  - 当前 worker 镜像的 overlay 是否包含 `/shared`；
  - 失败时给出可执行的修复入口（重建镜像 / 重建 sandbox / 检查 `SHE_DSH_PATCH_FILES`）。
- 可增加非破坏性探测：由 sidecar 在自身 sandbox 内对允许的临时文件执行一次 write-probe（不要触碰用户文件），或至少做策略配置校验，避免再次出现“宿主 rw、进程只读”的静默错配。

#### R5. 覆盖其它运行时的同类风险

- 对 Codex / Qwen / Kimi / MCode / Claude Code ACP：
  - 确认对应 worker 镜像已包含 `workspaceAdditionalDirectories: true` 的 sidecar 版本；
  - 确认其 ACP 实现支持 `additionalDirectories`，并在真实容器内完成写 `/shared/<own>` 的 E2E 验证；
  - 同时验证 Docker ro 挂载仍不可写（ACP additionalDirectories 不能绕过 Docker ro）。
- 对 DSH legacy command runtime：
  - 确认 headless profile 的 `sandbox-policy.additionalWritableRoots` 正确引用 `headlessStartup.additionalWritableRoots`；
  - 确认 `DshCommandSandboxDriver` 传入的 rw shared mount 会出现在 DSH policy 中，且 `--add-dir` 生效。
- 特别记录：**DSH ACP 不能通过 ACP `additionalDirectories` 授权**，只能通过 DSH sandbox-policy overlay 授权。

### 5.6 验收标准与回归测试

- [ ] 用当前源码重建 DSH worker 镜像后，容器内 `dsh --profile acp --patch /opt/she/dsh-acp/acp-outbox.cordis.patch.yml --dump-config` 显示 `additionalWritableRoots` 含 `/outbox` 与 `/shared`；
- [ ] 真实 Docker E2E：DSH ACP Worker（standard 与 minimal 两种模式）能把 `helloworld.txt` 和 `result.md` 写入自己 rw 的 `/shared/<ownId>/projects/<workspaceId>/tasks/<taskId>/`；
- [ ] Coordinator 能在自己的 sandbox 中只读读到上述文件；
- [ ] DSH Worker 写其它成员/只读 `/shared/<roId>` 仍被拒绝（Docker ro 与 DSH 策略交集，保持安全）；
- [ ] `team_delegate_task` 的共享目录结果真实落盘；若写失败，任务不被静默标记为成功，不把 `/outbox` 当作 Team 交接替身；
- [ ] 自定义 `SHE_DSH_PATCH_FILES` 或 profile patch 不会把 required `/shared` 授权覆盖掉；
- [ ] 更新 overlay/镜像后，旧 tag 不会再被静默复用；PWA/Team 创建流程会重建或明确提示镜像过旧；
- [ ] 旧 sandbox 显示“镜像过旧/需重建”，重建后共享目录 E2E 通过；
- [ ] PWA Sandbox 诊断能显示 DSH writable roots 与共享目录兼容性；
- [ ] Codex / Qwen / Kimi / MCode / Claude / DSH command 全部回归通过。

### 5.7 现场临时处置

1. 使用当前 Companion 源码重新构建 DSH runtime worker 镜像（不要复用旧 tag 的缓存内容；建议新 tag 或 `--no-cache`）；
2. 重建 Worker sandbox（保留 `/home/agent` 数据），确认新 overlay 已包含 `/shared`；
3. 重新执行 Team 共享目录同步，确保 Worker 自己的文件夹 rw、Coordinator 的文件夹 ro；
4. 重新委派写 `helloworld.txt` 的测试任务，验收 `result.md` 实际落盘到 Worker 共享目录，而不是仅发布 `/outbox` artifact。

---


---

## 6. 重建与设置变更：避免“全部删除再创建”

### 6.1 为什么“已经重建过”仍可能是旧 DSH sidecar

这里的“重建”实际有多个不同动作，必须区分：

1. **broker `recreate`（同一镜像重建容器）**
   - `SandboxRecreateRequest` 仅支持 `image`、`expectedBinary`、`agentImage`、`sharedMounts`（`packages/protocol/src/sandbox.ts:550-565`）；
   - 未传 `image` 时使用 `record.image`；其余 spec（`command`、`agentRuntime`、`networkMode`、`modelProxy`、`resources`、`hostMounts`、`labels`）全部从旧 record 原样复制（`apps/broker/src/service.ts:1884-1921`）；
   - 因此若仍传入同一个旧 image，结果只是“用同一份旧 rootfs 新建容器并重启进程”。DSH ACP sidecar（`she-dsh-acp-start`）实际是主容器镜像里的启动命令/资产，sidecar 代码和 `acp-outbox.cordis.patch.yml` 一起被固化在旧镜像中；同一镜像重建不会更新它们。
2. **只有显式换成新 image（且该 image 已重新构建）才更新主容器内 sidecar**
   - PWA 当前单 sandbox 的“用当前镜像重建容器”默认填入 `sandbox.image`，只是重建容器（`apps/pwa/src/pages/SandboxesPage.vue:380-425,1806-1830`）；
   - 即使镜像 tag 同名，若本地 tag 未重新 build，依然得到旧层；若 tag 已重新 build 但 sandbox 记录仍 pin 旧 image ID，还会触发 §2 的 image identity mismatch；
   - 因此“改 harness 版本/overlay”必须走“新镜像 + 新 pin + 重建容器”。
3. **model-proxy sidecar 是另一个独立容器**
   - 主容器重建不等于 proxy sidecar 一定重建。`recreate()` 的 sidecar 处理只在 `agentTunnel.agentSocketFile !== undefined` 或 sidecar missing 时 remove/create（`apps/broker/src/service.ts:1929-1964`）；`egress-proxy` 且 sidecar 已存在时不会在该分支重建；
   - broker 另有启动/repair 时的 sidecar image drift reconcile（`apps/broker/src/service.ts:1136-1216,1224-1252`），但不是一个“重建 sandbox 必然刷新 proxy sidecar”的保证。
4. **批量“重建”目前不能升级 harness/镜像**
   - `SandboxBatchLifecycleRequest` 只有 `refreshSharedMounts`/`startAfterRecreate` 等，没有 image/agent version（`packages/protocol/src/sandbox.ts:579-594`）；
   - `SandboxBatchLifecycleService` 调用 `broker.recreate(name, { sharedMounts })`（`apps/control-plane/src/sandbox-batch-lifecycle-service.ts:440-468`），不传 image；
   - 所以批量重建只会重启同镜像容器，不会更新 DSH/Codex 等 harness。

结论：**“重建过”若仍是同旧镜像，sidecar、DSH overlay 和 harness 版本都不会更新。** 这正是 §5 中旧 policy 仍然只有 `/outbox` 的直接原因。

### 6.2 现状能力矩阵

| 设置/变更 | 当前 `recreate` | 现有独立入口 | 目标建议 |
|---|---|---|---|
| Agent harness 版本 / worker 镜像 | 底层支持传 `image`+`agentImage`+`expectedBinary`；PWA 单条需手填镜像/ID；batch 不支持 | Packages/Sandboxes 构建镜像 + 单条 recreate | 重建向导提供 recipe/version/image 选择、自动构建/校验、自动 pin、批量升级 |
| 系统共享文件夹（Team 星型 + Workspace 挂载） | 底层支持 `sharedMounts`；batch 支持 `refreshSharedMounts`；单条 PWA 无入口 | 共享工作区同步、batch refresh | 重建时一键“按 Team/Workspace 重新计算”，显示 diff、ro/rw、上限 16 |
| Model Proxy provider / credential / upstream / allowedModels | 不支持（spec 原样复制） | `assignModelProxyCredential` / `rotateModelProxy` / `detachModelProxyCredential`（只覆盖部分场景） | 纳入统一“应用设置”，支持多 route、capability 重签、agent 配置同步 |
| 网络模式切换（egress ↔ model-proxy ↔ egress-proxy ↔ none） | 不支持 | 仅 `convertToModelProxy` 单向 egress→model-proxy | 提供保留数据的网络迁移事务（sidecar/network/capability/config 全链路回滚） |
| 资源（CPU/memory/pids） | 不支持 | 无（只能删除重建） | 加入重建设置，直接更新容器限额 |
| `agentRuntime`（如 `teamToolsPolicy` 等） | 不支持 | 无 | 可安全变更字段纳入；跨 runtime kind 变更需换镜像并失效旧 session |
| command / labels | 不支持 | 无 | 高级选项，通常由 recipe 派生；显式修改需确认 |
| Workspace host mount | 不支持 | 先删除再创建/切换 | 单独“切换 Workspace”事务，校验路径并重置 session/cwd，不做隐式变更 |
| Sandbox 名称 / agent 身份 | 不支持 | 删除重建 | 保持“必须删除重建” |
| 清理持久数据 | **绝不在 recreate 中发生** | `scrubData` / `delete(purge)` | 仍保持显式、二次确认 |

### 6.3 目标体验：一次“重建并应用变更”

建议将 PWA 的“用当前镜像重建容器”升级为统一的 **“重建 / 应用设置”** 向导，用户不必删除 sandbox：

1. **打开变更面板**
   - 显示当前值与目标值（Side-by-side diff）。
   - 分区：Agent Harness / 镜像、系统共享文件夹、Model Proxy/网络、资源、Runtime 策略。
2. **Agent Harness / 镜像**
   - 选择 recipe + version（如 `dsh-acp` + `0.3.0-rc.2`）或已有本地 image；
   - 若目标 image 不存在或 revision 过旧，触发受控镜像构建 job（显示日志进度）；
   - 自动执行 `checkSandboxAgentImage`，展示 image ID、digest、`she.agent.id`、`she.agent.version`，并自动生成 `agentImage` pin 与 `expectedBinary`。
3. **系统共享文件夹**
   - 选项：`保持当前挂载` / `按当前 Team + Workspace 权限重新计算`；
   - 使用 `AgentSharedFolderService.planAgentMounts()` / 星型同步策略计算目标 list，保留非 personal 的独立 workspace 挂载与显式跨 Team 边；
   - 面板展示每个资源的 `rw/ro`、来源（Team 星型 / 独立 Workspace / 跨 Team Coordinator）、总数、16 mount 上限告警。
   - 对 DSH 等有内部 sandbox policy 的 runtime，同时校验目标镜像/overlay 是否授予 `/shared`。
4. **Proxy / 网络**
   - 当前 networkMode、routes、credential id、upstream、allowedModels、capability 状态；
   - 允许改 route 配置/credential/proxy 参数；不展示、不接收 provider secret；
   - 若涉及网络模式族切换，明确标注“需要重建网络与 proxy sidecar（保留 /home/agent、/cache、/workspace 与共享目录数据）”。
5. **资源与 Runtime 策略**
   - CPU / memoryMb / pids；`teamToolsPolicy` 等安全字段；
   - 修改后立即提示预计影响（容器需停止、活跃任务需等待/强制）。
6. **预检（Preflight）**
   - 镜像存在、pin 校验、binary 探测；
   - 共享挂载所有权、单 rw、16 上限；
   - proxy credential 存在、capability 可重签、sidecar image/socket 可用；
   - 活跃 AgentSession/任务 busy 状态；
   - 数据保留清单（见 6.4）。
7. **执行与回滚**
   - 若 sandbox running，按 `busyPolicy`（skip/wait/force，force 需二次确认）处理；
   - broker 在临时容器名创建新容器，验证 binary/health/sidecar 后再原子切换；
   - 保留旧容器/旧 spec/旧 descriptor 作为 rollback 备份，直到新容器启动且健康检查通过；
   - 失败时恢复旧配置、旧容器、旧网络/sidecar/capability，不损坏 `/home/agent`、`/cache`、`/workspace`、共享目录数据。
8. **结果与诊断**
   - 展示 applied / preserved / recreated 列表、警告、审计事件；
   - 若更换了 harness 版本/镜像，将旧 AgentSession 标记为不可复用/需新 session，并提示下一次消息将创建新 session；
   - 刷新 Sandbox diagnostics，确认 DSH writable roots、proxy health、共享目录可写。

### 6.4 哪些数据可以保留，哪些必须保持显式删除

`recreate` 保留的持久数据（`apps/broker/src/paths.ts`、`apps/broker/src/service.ts:1974-2040`）：

- `/home/agent`：agent 配置、Codex/DSH 会话文件、用户级安装与缓存；
- `/cache`、`/inbox`、`/outbox`、`/workspace`（沙箱 scratch 或授权 host workspace）；
- broker-managed `/shared/<resourceId>` 源目录；
- sandbox 名称、Agent ID、Team 归属、model-proxy capability 记录（无变更时）；
- sandbox registry、审计历史、image pin 历史。

不能靠“重建”隐式完成：

- 修改 sandbox 名称 / Agent ID；
- 清空/删除持久数据（必须走显式 `scrubData` 或 `delete(purge)`）；
- 移到另一台 broker/宿主机；
- 在不保留兼容性的前提下迁移完全不同的 agent home 结构（可作为高级迁移，但需显式确认并备份）。

### 6.5 分项设计细节

#### 6.5.1 Harness 版本升级（DSH/Codex/Qwen 等）

- 目标值必须同时跟踪两类版本：
  1. recipe 的 harness/package version（如 dsh `0.3.0-rc.2`）；
  2. worker 镜像 revision（sidecar 脚本 + overlay + launcher 的内容 hash / build id）。
- 仅当镜像内容变化时才需要更新 image；但 UI 应显示“harness 版本 + 镜像 revision”。
- 升级时：
  - 保留 `/home/agent`，但不得自动 resume 旧 harness 版本的活跃 external session；旧 AgentSession 标记 stale，下一次消息新建 session；
  - 验证 `she.agent.id`/`she.agent.version`、binary、sidecar health，并执行目标 runtime 的权限自检（DSH 必须确认 `/shared` 在 `additionalWritableRoots`）；
  - 通过 broker `recreate` 的 image pin 校验，避免静默替换错误镜像。
- 批量 Team 升级：按 recipe 分组，只升级兼容的 Agent；对使用不同 recipe 的成员跳过并报告原因，不强行套同一镜像。

#### 6.5.2 系统共享文件夹变更

- 将当前“手动填 mount 列表”升级为策略计算：
  - Team personal folder star：复用 `AgentSharedFolderService.planAgentMounts()` 与 `desiredTeamMounts()` 的规则；
  - 显式 Workspace 挂载：保留/按用户选择增删；
  - 跨 Team Coordinator 只读边：保留/按 §3 规则处理；
- 预检必须检查：
  - 每个资源至多一个 rw；
  - 资源 owner 限制（非 owner 只能 ro）；
  - 单 sandbox ≤ 16；
  - Docker ro 与 DSH policy 的交集：DSH policy 可包含 `/shared`，但 Docker ro 挂载必须仍被内核拒绝。
- 变更后自动刷新 Sandbox diagnostics，并对 DSH Worker 执行读写自检。

#### 6.5.3 Proxy / 网络模式变更

分为两类，不要混在普通 recreate 里静默处理：

1. **同一网络模式族内改 proxy 配置**（例如 model-proxy 的 provider/credential/upstream/allowedModels 单/多 route 变更）：
   - 更新 `spec.modelProxy`；
   - 通过 provisioner 重签/rebind capability（旧 capability 在新配置成功前不提前失效）；
   - 更新 agent 的非 secret provider 配置（如 DSH acp/headless cordis.patch.yml、Codex config.toml、Qwen settings.json）；
   - 按需重建/ reconcile model-proxy sidecar；主容器重建以刷新环境变量和 agent 配置。
2. **网络模式族切换**（`model-proxy` ↔ `egress-proxy` ↔ `egress` ↔ `none`）：
   - 需要事务化的“网络迁移”：
     - 停主容器与 sidecar；
     - 备份旧 spec/descriptor/agent 管理配置；
     - 按目标 mode 清理/创建网络（`internal` 与普通网络不同）、创建/移除 proxy sidecar、签发或撤销 capability、更新 token/routes 文件权限 0600；
     - 对 agent 配置中的 `she-proxy` managed block 做可回滚的写入或恢复（例如 model-proxy→egress 时恢复原 provider 配置）；
     - 重建主容器、启动、健康检查；
     - 仅在新配置成功后撤销旧 capability；任一步失败按备份回滚。
   - 当前 `convertToModelProxy` 已实现 egress→model-proxy 的保留数据转换与回滚，可作为模板，但需要补：
     - 反向迁移与 egress-proxy/none；
     - 与统一 apply 流程合并；
     - 多 route 配置更新；
     - agent managed config 清理/恢复。
3. **Sidecar 镜像更新**：
   - 预检时对比 `modelProxy.sidecarImage` 与 sidecar container image；有 drift 就明确纳入变更并在主容器重建时同步重建 sidecar；
   - 不允许出现“主容器已升级但旧 sidecar 继续服务”的半套状态。

#### 6.5.4 资源与 Runtime 策略

- `resources`（cpus/memoryMb/pids）：纯容器级变更，可在 recreate 中直接应用，不需要动持久数据。
- `agentRuntime.teamToolsPolicy`：可随 spec 更新；会改变 Team MCP 工具面，变更后旧 session 建议轮换或提示。
- `agentRuntime.kind/mode/containerPort/healthPath`：属于“换 harness”级别，必须与目标 image 的 recipe 匹配，并失效旧 session；不接受任意组合。
- `command`：默认由 recipe 派生；高级覆盖必须校验并二次确认，防止容器启动命令错误导致不可恢复。

### 6.6 API 与服务边界建议

建议新增统一的 **`apply-settings`** 能力（保留现有 `recreate` 作兼容底层）：

```text
POST /v1/sandboxes/:name/apply-settings
{
  "settings": {
    "image": "she-agent-dsh-acp:0.3.0-rc.2",
    "agentImage": { "expectedImageId": "sha256:...", "expectedAgentId": "dsh-acp", "expectedVersion": "0.3.0-rc.2" },
    "expectedBinary": "dsh",
    "refreshSharedMounts": true,
    "sharedMounts": [...],            // 可选，和 refreshSharedMounts 二选一
    "networkMode": "model-proxy",
    "modelProxy": { "routes": [...] }, // credentialId 引用，不接受 secret
    "resources": { "cpus": 2, "memoryMb": 4096, "pids": 1024 },
    "agentRuntime": { "teamToolsPolicy": "worker" }
  },
  "busyPolicy": "wait",                // skip | wait | force
  "confirmForce": false,
  "startAfterApply": true
}
```

响应建议包含：

```text
{
  appliedChanges: [...],
  preservedData: ['/home/agent', '/cache', '/inbox', '/outbox', '/workspace', '/shared/...'],
  recreated: ['main-container', 'model-proxy-sidecar'],
  image: { id, digest, agentId, agentVersion, revision },
  sharedMounts: { before, after, refreshed },
  proxy: { modeBefore, modeAfter, capabilityReissued, sidecarRecreated },
  sessionsInvalidated: true,
  warnings: [...],
  rollbackPerformed: false
}
```

边界：

- 控制面负责 busy 检查、Team/星型共享挂载计算、HTTP 校验、审计与 PWA 视图；
- broker 负责镜像 pin、容器/网络/proxy sidecar/capability 的事务变更与失败回滚；
- companion 负责目标镜像构建与 revision/label 校验；
- 字段只允许白名单；provider secret、原始 env、任意 host path 不得通过该 API 注入。

批处理建议扩展 `SandboxBatchLifecycleRequest` 或新增 `SandboxBatchApplyRequest`，支持：

- **新增 `mode: 'stop'`**，与现有 `restart`/`recreate` 并列，提供一键停止；
- 目标 harness/version/image（按 recipe 分组）；
- `refreshSharedMounts`；
- proxy 配置变更（如适用）；
- 「仅解除策略挂载」：针对已停止 sandbox，移除 `spec.sharedMounts` 中的资源并移除旧主容器（保留 record 与持久数据），标记 `pendingRecreate`，供共享资源删除使用（§2.9）；
- `busyPolicy=skip|wait|force`，逐 sandbox 结果与回滚状态。

### 6.7 验收标准与测试

- [ ] 同镜像重建：容器重建、持久数据不变、sidecar 重启但版本不变（可明确展示“未升级”）；
- [ ] 换新 DSH harness/镜像重建：`/home/agent` 保留，sidecar 与 overlay 更新，旧 AgentSession 失效，新任务在新 session 成功；
- [ ] 重建时选择“按 Team + Workspace 重新计算共享挂载”：预览与实际一致，Worker rw/Coordinator ro 正确，DSH Worker 可写自己的 `/shared`，写 ro 目录仍失败；
- [ ] 重建时修改 CPU/memory/pids 生效且数据保留；
- [ ] model-proxy 内修改 provider/credential/upstream/allowedModels：capability 正确重签/rebind，agent 配置更新，模型调用成功，sandbox 内无 provider secret；
- [ ] egress ↔ model-proxy ↔ egress-proxy ↔ none 迁移：网络、sidecar、capability、agent managed config 可回滚，无孤儿容器/网络，数据保留；
- [ ] 镜像 pin 不匹配、binary 缺失、mount 冲突（>16 或第二个 rw）、proxy credential 无效、容器启动/健康检查失败时，旧容器与旧配置保持可用，执行完整回滚；
- [ ] 忙碌 Agent 按 skip/wait/force 行为正确，force 必须二次确认并审计；
- [ ] Team 批量升级按 recipe 分组，不兼容成员跳过并报告原因，不产生半升级 sidecar；
- [ ] 审计事件完整且不含 secret：`sandbox.settings_applied`、`sandbox.settings_apply_failed`、`sandbox.network_migrated`、`sandbox.image_upgraded`、`sandbox.rollback`。

### 6.8 实施分期建议

1. **M1（先解决高频痛点）**：统一 `apply-settings` 的容器级变更——image/harness 版本、image pin、expectedBinary、资源、`refreshSharedMounts`、`teamToolsPolicy`；新增 batch `stop` 模式与“停止后仅解除策略挂载/移除旧容器”的共享资源释放路径；保留现有临时容器 + 备份回滚模型；PWA 单条向导与 batch 升级入口。
2. **M2（proxy 设置与迁移）**：同一 model-proxy 配置更新、多 route 支持、sidecar 强制 reconcile；网络模式族迁移与 managed agent config 备份/恢复。
3. **M3（体验与治理）**：Team 批量升级、镜像 revision 状态显示、诊断自检（DSH `/shared` writable roots）、审计与回滚可视化。

---


---

## 7. PWA 性能与模型代理限流：确认与修复需求

### 7.1 PWA 页面卡顿

#### 7.1.1 结论

PWA 卡顿不是单一页面 bug，代码层确认存在**轮询放大 + 重复请求 + 大载荷/全量重渲染 + 流式消息逐 token 触发布局**四类问题，足以让浏览器、companion、control-plane 和 broker 同时变慢。

#### 7.1.2 确认的高负载源

| # | 位置 | 行为 | 影响 |
|---|---|---|---|
| P1 | `apps/pwa/src/App.vue:105-141,400` | 全局每 **5s** 执行 `refreshLive()`，无论当前哪个 tab，都请求 `/v1/health` + `/v1/snapshot`；dashboard 再加 `loadSandboxes`，topics/tasks/schedules 再加 `loadTopics` | `/v1/snapshot` 由 control-plane 返回最多 **500 条任务**（`apps/control-plane/src/command-service.ts:691-700`），但 `snapshot` 任务列表实际只被 `DashboardPage` 使用（`App.vue:494`、`DashboardPage.vue:20,34`）。其他页面 5s 拉 500 任务完全浪费 |
| P2 | `apps/pwa/src/api/http.ts:9,54`、`apps/pwa/src/api/query-coordinator.ts:28-30` | 全局 QueryCoordinator 默认 TTL **1000ms**，fetch 强制 `cache: 'no-store'`；轮询间隔 4–30s，永远命中不了缓存 | 每一轮轮询都真实打网络；RequestDeduper 只在“同一请求正在飞行”时合并，不能跨轮询复用 |
| P3 | `apps/pwa/src/pages/TasksPage.vue:68-86,166-168` | 每 **5s** 请求 `loadGatewayHealth()` + `loadTasks({limit: 200})` | 与 App.vue 的 5s snapshot 重复；Tasks 页每秒还在浏览器里解析/重渲染 200 条任务 |
| P4 | `apps/pwa/src/components/GatewayPanel.vue:189-199,235-244,623` | 每 **4s** 调用 `loadConnectorStatuses()` + 对每个 connector 调 `loadConnectorEnv()`（N+1） | 连接器越多请求越多，且 4s 高频 |
| P5 | `apps/pwa/src/pages/SandboxesPage.vue:1167-1190,1276-1278` | 每 **30s** 对每个 model-proxy sandbox 并发请求 `/model-proxy/health`；无 in-flight 防重叠；服务端每次还要 `ensureModelProxyCapability`（列出全部 capability）+ `reconcileModelProxySidecar` + `docker exec` 探活（`apps/broker/src/service.ts:2356-2418`） | N 个 sandbox = N 次 HTTP + N 次 capability 列表 + N 次 docker exec；健康检查应缓存或按可见卡片懒加载 |
| P6 | `apps/pwa/src/pages/AgentsPage.vue:69-100,243-245` | 每 30s `loadAgentRegistry()`，然后 `loadAgentGroups()`，再对每个 Team 请求一次 members（N+1） | 团队多时额外请求矩阵放大 |
| P7 | `apps/pwa/src/pages/DashboardPage.vue:64-93` | 每 30s 额外 4 个请求（operational health / model proxy status / credentials / capabilities），且此时 App.vue 还在 5s 拉 snapshot/sandboxes | Dashboard 是请求最密集页面；应合并成一个聚合端点 |
| P8 | `apps/pwa/src/components/SharedWorkspacePanel.vue:140-150,448-490` | 每个 workspace 渲染“全部可用 Agent”的 checkbox 列表；每次渲染调用 `availableAgents()`、`agentName()` 并在 agents 数组里 `.find()` | 复杂度近似 O(workspaces × agents × bindings)，workspace/agent 多时 DOM 巨大、交互卡顿 |
| P9 | `apps/pwa/src/pages/ChatPage.vue:129-146,819-822` | 每个流式 delta 都 `messages.value.find(...)`；watch 每次把全部消息拼成字符串（`messages.map(...).join('|')`）再 `nextTick` 滚动，读取 `scrollHeight` 强制布局 | 长对话/长回复时每个 token 都 O(消息数) + 强制重排，明显卡顿；`seenEvents` 与消息列表无上限，长时间运行还有内存增长 |
| P10 | `apps/pwa/src/style.css:21` | 全高 sidebar 使用 `backdrop-filter: blur(12px)`；大量半透明卡片 + 阴影 | 每次 DOM 更新/滚动都可能触发额外合成与重绘，低端设备尤其明显 |
| P11 | 多个列表页 | Tasks 200 条、Teams 200 任务 + 100 audit + 100 通讯、Sandboxes 全部卡片与嵌套路由、Workspaces 全部卡片，均无分页/虚拟滚动 | 每次轮询替换整个数组，Vue 需要全量 diff/重渲染，交互延迟增大 |

> 说明：以上是代码层可确认的放大器。具体某一页卡顿仍需 DevTools Performance/Network 采样确认占比，但应优先治理 P1–P9。

#### 7.1.3 PWA 性能修复任务需求

**P0：消除高频和重复请求**

1. **拆分全局轮询**
   - `App.vue` 全局只保留 `/v1/health`（建议 15–30s，仅可见 tab；或直接用 SSE 连接状态）；
   - `/v1/snapshot` 只在 Dashboard 打开时获取，且降频到 15–30s，或改为 SSE 增量 + 首次 snapshot；
   - 页面切换时 abort 旧页面请求，不能把旧数据覆盖新页面。
2. **取消重复轮询**
   - TasksPage 不再 5s 同时拉 200 任务 + health；复用统一 store/SSE 事件驱动更新；
   - GatewayPanel 4s 轮询降频并缓存 connector env 状态，仅在打开/手动刷新/状态变化时请求；
   - SandboxesPage 不默认对所有 proxy sandbox 定时做 health；改为可见卡片懒加载 + 30–60s 服务端缓存，或提供“刷新全部健康”手动按钮；
   - AgentsPage 用一次聚合接口获取 agent + team membership，避免 Group × member N+1。
3. **轮询基础设施**
   - 统一用 `setTimeout` 递归调度（请求完成后再等待下一个周期），禁止 setInterval 重叠；
   - 所有轮询检查 `document.visibilityState`，hidden 时暂停，恢复时按需刷新一次；
   - QueryCoordinator TTL 提升到 5–15s 或支持 stale-while-revalidate；对可协商 GET 使用 ETag/Last-Modified 而不是一律 `no-store`；
   - 合并同页多个请求为聚合 endpoint（dashboard summary、agents summary、sandbox health batch）。

**P0：降低载荷与渲染成本**

4. **控制响应体积**
   - `/v1/snapshot` 默认不要返回 500 条完整任务；改为 `limit=50` 的最近任务 + 状态计数，或支持 `updatedSince`、字段投影、cursor 增量；
   - 任务/审计/通讯列表接口默认页大小降低，并支持加载更多；
   - 不要每秒重复传输不变的大量字段。
5. **列表虚拟化与分页**
   - Tasks、Teams、Shared Workspaces、Audit、日志、模型能力列表使用分页/虚拟滚动，默认一页 ≤50 条；
   - SharedWorkspacePanel 不再为每个 workspace 渲染所有 Agent checkbox：改为“选择 Agent”抽屉/搜索式多选（与 §3 图谱方向一致）；用 computed Map 缓存 `agentName`，避免模板内 `.find()`。
6. **ChatPage 优化**
   - `streamMessageByTask` 直接保存消息对象/索引，delta 更新 O(1)，不再线性 `find`；
   - 合并流式 delta，按 rAF 或 ~50ms 节流更新 DOM，避免每个 token 触发整页响应式更新；
   - 自动滚动改为节流且仅在 `stickToBottom` 时执行，不再每次拼全部消息字符串；
   - 对 `seenEvents` 做有界清理（例如保留最近 10k id），消息列表按历史窗口/虚拟滚动；
   - 事件流按当前会话/任务尽量过滤，减少无关事件处理。
7. **CSS 与渲染**
   - sidebar 去掉全高 `backdrop-filter: blur(12px)`，改为实色/低透明背景；减少大面积 blur/阴影；
   - 对长列表使用 `v-memo`/组件拆分/`shallowRef`（谨慎处理响应式），避免每次轮询全量重建。

**P1：可观测性与验收**

- 给关键页面加轻量计时/统计（`performance.mark` 或可开关 debug 面板）：首屏、轮询耗时、渲染耗时、事件流 delta 合并率；
- 用浏览器 Performance/Network 录制典型页面，确认 idle 时请求数、CPU、内存趋势；
- 验收标准：
  - 非 Dashboard 页面不再拉 `/v1/snapshot`；
  - 5 分钟内空闲页面的请求数显著下降，且无重叠轮询；隐藏 tab 几乎零请求；
  - Tasks 页 200 条数据渲染/滚动不卡顿；Workspaces 50+ 资源时不出现全量 checkbox DOM；
  - Chat 流式回复逐 token 时不卡、无持续强制重排；
  - 长时间运行后 `seenEvents`/消息/请求缓存不无限增长。

### 7.2 模型代理限流：默认 1000 请求上限缺陷

#### 7.2.1 结论与代码证据

模型限流大概率是 **SHE model-proxy capability 的本地请求配额**，而不是上游 provider 限流。证据：

1. PWA 多处默认 `maxRequests: 1000`：
   - `apps/pwa/src/pages/SandboxesPage.vue:120`（convert 表单默认）、`:171`（创建表单默认 `modelProxyMaxRequests: 1000`）、`:321`（打开转换面板时重置 1000）；
   - `apps/pwa/src/components/TeamAgentCreatePanel.vue:214-216`：Team 快速创建 Agent 时**硬编码** `maxRequests: 1000, maxTotalTokens: 0, maxEstimatedCostUsd: 0`，页面上没有配额输入框；
2. 前端 helper 只在值为 0 时省略字段：
   - `apps/pwa/src/sandbox-model-proxy.ts:89-91,117-119,168-170,184-186`：`maxRequests === 0 ? {} : { maxRequests }`。
   - 所以理论上在 Sandboxes 页面手填 0 会得到无限，但 Team 快速创建路径固定传 1000，用户根本没机会设置无限；旧 sandbox 的已签发 capability 也仍保留 1000。
3. 服务端 enforcement：
   - `packages/model-proxy/src/index.ts:802-810`：`requestCount >= maxRequests` 时抛 `quota_exceeded`；
   - `packages/model-proxy/src/index.ts:1518-1526`：返回 HTTP 429，`error.type = 'rate_limit_error'`，消息 `model proxy capability request quota exceeded`，并带 `retry-after: 60`。
   - capability 的 `maxRequests` 会持久化；**重启 sandbox/重启 SHE 不会清零**；只有重新签发/rebind/清除字段才会变化。
4. `maxTotalTokens` / `maxEstimatedCostUsd` 默认已是 0→省略（无限），当前问题主要是 `maxRequests`。

**如何区分本地 quota 与上游 provider 限流**：

- 本地 model-proxy 配额：HTTP 429，错误文本固定为 `model proxy capability request quota exceeded`；可在 Settings/Model Access 的 capability 表看到 `requestCount / 1000`。
- 上游 provider 限流（如 OpenAI/DeepSeek/Qwen 的 RPM/TPM 429）：错误由上游返回并透传，`maxRequests` 设为无限不会消除；需要 provider quota、并发限制、退避重试。
- 如果看到的是本地 quota 文案，则按下面需求修复；如果拿不到明确错误文本，需先查看任务错误详情/Model Proxy audit。

#### 7.2.2 修复任务需求

**默认无限**

1. 所有创建/转换/Team 快速创建路径的 `maxRequests` 默认值改为 **0（无限）**：
   - `SandboxesPage` create 表单 `modelProxyMaxRequests: 0`；
   - `SandboxesPage` convert 表单默认 `maxRequests: 0`；
   - `TeamAgentCreatePanel` 移除硬编码 1000，传 `maxRequests: 0`；如保留高级设置，默认显示“无限（0）”。
2. `maxTotalTokens` 与 `maxEstimatedCostUsd` 继续默认 0（无限）；界面统一显示“0 = 不限制 / 无限”。
3. 前端 helper 继续在 0 时不发送字段；不要把 0 发成 `0` 让后端按 `>=0` 处理成“零请求”。
4. 后端接口统一语义：`maxRequests` / `maxTotalTokens` / `maxEstimatedCostUsd` 为 `undefined`、`null` 或 `0` 时均视为**不限制**并在持久化 capability 中省略；显式正数才创建配额。
   - 覆盖 `IssueModelProxyCapabilityRequest`、`RebindModelProxyCapabilityRequest`、`SandboxModelProxySpec/Routes` 校验与到 `ModelProxyManager` 的映射；
   - 避免 `assertPositiveInteger(0)` 抛错，前端/API 行为一致。

**清理已有 1000 上限（不删 sandbox 即可恢复）**

5. 新增/完善“设为无限”操作：
   - 在 Settings 的 model-proxy capability 表 / Sandbox 卡片提供“清除请求上限（设为无限）”，调用 capability rebind 清除 `maxRequests` 并同步更新 sandbox spec；
   - 支持在 §6 “重建/应用设置”里修改/清除配额；
   - 可选批量操作：清除 Team/全部旧 sandbox 的 proxy 请求上限；
   - 操作需要审计（不记录 secret）。
6. 当前 `assignModelProxyCredential` 对未传字段是保留旧值，无法清空；需要明确的 `maxRequests: null | 0` 清除语义或专用 endpoint，避免“想改成无限但改不掉”。
7. 能力展示：capability 列表显示 `requestCount` + `∞`（未设上限时），并在触发 quota 时显示清晰提示与“设为无限”按钮。

**运行与错误呈现**

8. 本地 quota 429 在 PWA/任务错误中标记为可操作错误（例如 `model_proxy_quota_exceeded`，附带 current/max/capabilityId），不要只显示笼统“模型限流”。
9. 保留 `maxRequestBytes` 的合理默认/上限（单请求体限制，不是请求次数），不要和 `maxRequests` 混用。
10. 上游 provider 429：保留错误原文并引导检查 provider 配额；可通过 model-proxy audit 的 status=429 与本地 quota 文案区分。若产品需要，另做限流退避/重试，不要把 provider 限流归因于 SHE quota。

#### 7.2.3 验收测试

- [ ] 经 Sandboxes 创建、model-proxy 转换、Team 快速创建三种路径生成的 model-proxy spec 与 capability 均**不包含 `maxRequests`**；
- [ ] 模拟 >1000 次请求，不再出现本地 `model proxy capability request quota exceeded`（在 provider/被测模型正常的前提下）；
- [ ] 显式设置 `maxRequests=10` 时，第 11 次请求仍按预期 429，并返回清晰 quota 错误；
- [ ] 对已存在的 `maxRequests=1000` capability，可通过 PWA/API 清除为无限且无需删除 sandbox，下一次请求恢复成功；
- [ ] API 直接传 `maxRequests: 0` 或 `null` 被规范化为无限，不报校验错误；
- [ ] 上游 provider 429 与 SHE 本地 quota 429 在错误信息和审计中可区分；
- [ ] 设置/审计/日志中不出现任何 provider secret。

---

## 8. 问题 11：`/cancel` 命令不可用与 Gateway 命令全量审计

### 8.1 结论

`/cancel` 不可用不是 connector 没有透传，而是 **SHE 命令分发 + 取消语义 + 外部用户范围** 三层问题；其中前两项是确定的代码缺陷。

1. **Connector 透传层正常（先排除）**
   - `feishu4dsh@0.29.0` 的 `SheGateway.handleMessage()` 对 `text.startsWith('/')` 直接构造 `kind: 'command'`，并把 `rawCommand: text` 原样转发（`src/gateway/she-gateway.ts:442-448`）；钉钉 adapter 同样透传（`src/platforms/dingtalk/adapter.ts:137-143`）。
   - `@she/gateway-sdk` 的 bridge 也只把收到的 `command` 转发给 `SheClient.command()`（`packages/gateway-sdk/src/bridge.ts:94-97`），不维护命令白名单。
   - 因此如果 connector 日志里 `rawCommand` 确实是 `/cancel ...`，问题一定在 SHE 侧，不应再改 connector 的 slash 拆分。
   - 现场确认：抓一条入站 `GatewayCommandInvocation`，确认 `rawCommand` 是 `/cancel`（无参）、`/cancel <task-id>` 还是 `/she cancel ...`；再核对 SHE 返回的是 `Unknown SHE command`、`forbidden` 还是 `Task cancelled` 但实际未停止。

2. **已确认缺陷 A：裸 `/cancel` 不进入取消分支（P0）**
   - `SheCommandService.command()` 只判断 `args.startsWith('cancel ')`（`apps/control-plane/src/command-service.ts:559`）。
   - 用户发送裸 `/cancel` 时，`parseSheCommand('/cancel')` 得到 `cancel`，不匹配带空格分支，最终返回 `Unknown SHE command: cancel`。
   - 帮助文档里 `/cancel <task-id>` 是显式带参形式，但用户常按 `/stop` 的直觉发送 `/cancel`；至少应返回 Usage，建议直接等价为“取消当前会话最新活跃任务”。

3. **已确认缺陷 B：`/cancel <task-id>` 与 `/stop` 绕过了真正的任务取消生命周期（P0）**
   - 两条命令最终都调用 `this.deps.commands.cancelTask(...)`（`command-service.ts:1305,1393`），这里的 `commands` 是 `TaskService`，只做 `Task.status -> cancelled` 的持久化。
   - 它们没有调用 `TaskLifecycleService.cancel()`（`apps/control-plane/src/task-lifecycle-service.ts:128-139`），因此不会执行：
     - `cancelRunningTask(taskId, reason)` → `TaskCancellationRegistry.cancel()` → AbortSignal → `TaskRunner`/runtime `session/cancel`；
     - `cancelTaskWaits(taskId, reason)` → settle 活跃的 `TaskWait`；
     - 给挂起的权限审批回送 reject/cancel，释放 ACP `activePrompt`；
     - 解除 `AgentTurnCoordinator` 的 per-AgentSession 锁（该锁在 prompt 真正返回的 `finally` 才释放，`agent-turn-coordinator.ts:41-79`），也不会更新 `AgentSession.state`。
   - HTTP `POST /v1/tasks/:id/cancel` 已经通过 `TaskLifecycleService.cancel()`（`main.ts:2190-2191,2398`），但 Gateway 命令没有接入同一路径；`SheCommandService` 在 `main.ts:1786` 构造，而 `taskLifecycle` 在 `:2177` 才创建，当前无回调注入。
   - 结果：用户看到 `Task cancelled`，但 Coordinator/Worker 的模型 turn 仍在跑、会话锁仍被占、审批请求仍悬挂；后续消息排队或 409，直到 30 分钟 prompt 超时或重启 sandbox。

4. **已确认缺陷 C：外部 User Connector 的任务范围命令会失效（P0，需按实际账号路径确认是否命中）**
   - `resolveBoundConnectorRoute()` 只在存在匹配的 `ConversationRoute` 时返回 `workspaceId` / `agentSessionId`（`main.ts:1280-1293`）。
   - 普通 user 消息回写和 `rememberCommandTask` 都显式跳过 user（`main.ts:2075-2094,2113-2124`）；`/connect` 仅 owner 可用；`/session new` 需要已有 Workspace/Topic 才能创建。
   - 但 `userTaskAccessDenied()` 要求 `route.workspaceId` 或 `route.agentSessionId` 命中才能操作任务（`command-service.ts:2761-2784`），`listRouteTasks()` 对 user 又禁止 Topic 回退（`command-service.ts:1167-1191`）。
   - 因而对未持久化 principal-scoped ConversationRoute 的 user connector：
     - `/list`、裸 `/status`、`/stop` 看不到自己的任务；
     - `/cancel <task-id>`、`/status <task-id>` 返回 `forbidden`（“普通 user 只能取消自己会话中的任务”）。
   - 该问题与 `docs/20261221-待开发-Worker-Agent-Session-New缺失确认.md` 的 user scoped key 收口同源；需要保证“消息提交创建的任务范围”和“命令查询/取消看到的任务范围”使用同一个 principal-scoped 持久化路由。

5. **已确认缺陷 D：取消不级联子任务**
   - `TaskLifecycleService.cancel()` 只取消传入的单条 Task；Coordinator 根任务被取消时，`team_delegate_task` 产生的子任务仍在运行，子任务 `task.report` 仍可能回灌，或继续占用 Worker/沙箱。
   - 应在取消父任务时提供任务树策略（默认取消所有非终态后代，或至少明确提示并要求 `cancelChildren`），并对子任务执行同样的 runtime/waits 清理。

6. **已确认缺陷 E：终态任务取消报内部错误**
   - 对 `succeeded` / `failed` / `cancelled` 等终态再次 `/cancel`，`TaskService.cancelTask()` 抛 `invalid_transition`，命令层原样渲染 `SHE error (invalid_transition): ...`。
   - 应返回幂等、可理解的结果（例如“任务已结束，无需取消”，不当作系统错误）。

### 8.2 Gateway 命令静态审计（检查“是否还有其他命令失效”）

以下按 `SheCommandService.command()` 分发顺序与 `HELP_SECTIONS` 对照。结论：**没有发现所有 command 整体失效的共性问题，但存在若干参数/分发边界缺陷，且任务类命令共享 8.1 的取消与 user 范围问题。**

| 命令 | 现状 | 发现的问题 / 要求 |
|---|---|---|
| `/help`、`/help <分类>`、`/help all` | 分发与卡片正常 | `resolveCommandRoute` 在 `parseSheCommand` 之前执行（`command-service.ts:535-545`）；route 解析抛错时连 `/help` 或 Usage 都无法返回。应先解析只读帮助/语法，或把 route 错误转为可渲染错误 |
| `/list` | owner 有 route 时正常 | user route 缺失时为空；无 `limit`/分页，任务多时卡片超长 |
| `/status [task-id]` | 裸 `/status` 与带 id 均实现 | user connector 权限拒绝；taskId 未按 token 归一化，带反引号或多参数会 not found；卡片未显示任务标题 |
| `/submit <request>` | 有文本时正常 | 裸 `/submit` 落 Unknown，应返回 `Usage: /submit <request>` |
| `/cancel [task-id]` | 裸 `/cancel` -> Unknown；带 id 只改状态 | 见 8.1；建议裸 `/cancel` 等价 `/stop`，带 id 精确取消；统一走 TaskLifecycle + 任务树清理 |
| `/stop` | 仅无参，只改状态 | 与 `/cancel` 同样不 abort runtime / 不 settle waits；建议作为 `/cancel` 最新任务别名，并支持 `/stop <task-id>` 或明确文档化 |
| `/agent`、`/agent list`、`/agent alias ...` | 分发正常 | `/agent new`（不带 id）不匹配 `startsWith('agent new ')`，会落入 `startsWith('agent ')` 分支，把字符串 `new` 当 Agent id 调 `ownerConnect`（`command-service.ts:580-596`），应返回 Usage |
| `/model ...` | 分发与 help 正常 | user forbidden 为预期；确认无卡片通道时 `/model select` 的文本 fallback |
| `/session ...` | 已支持 user principal-scoped key | 依赖 route/workspace 已存在；在无 Workspace 的新 user 会话中 `/session new` 仍可能报无 Workspace；需与 user route 持久化联动验收 |
| `/tag ...` | 正常 | Topic 只是标签，不能重新成为窗口/任务路由键（与问题 1 一致） |
| `/mode ...` | 正常 | 保持 owner/权限预期，确认 user 只能读不能改 |
| `/mailbox ...` | owner/未解析 connector forbidden | `mailboxReadDenied` 当前禁止 `access.kind === 'user'`（`command-service.ts:1408-1415`）；是否应允许 user 查看自己 bound Agent 的信箱需产品确认，不能默认为故障 |
| `/approvals`、`/approve`、`/reject` | `/approvals` 正常；`/approve`、`/reject` 裸命令落 Unknown | 裸 `/approve`/`/reject` 应返回 Usage；user forbidden 为预期 |
| `/connect` | 无参列出、带参切换 | 仅 owner；user forbidden 为预期。兼容别名 `/agent <id>` 不得误吞 `new` 等保留字 |
| `/backup ...` | 分支正常 | 无参 `/backup` 返回 invalid usage，合理；确认 groupId/jobId 含空格时 token 化 |
| `/update ...` | 分支正常 | 无参查状态；`/update help` 走帮助；确认 user forbidden 与 owner 本机限制提示一致 |
| `/she <cmd>` 旧别名 | `parseSheCommand` 正确剥离 | 仅兼容用；不能因旧别名存在而让直接 `/cmd` 的语法缺陷被掩盖 |

补充：所有命令均未做统一 `taskId` 参数规范化。建议对 taskId 参数执行 `trim`、去首尾反引号/`<...>`/`#`、拒绝多 token，并返回清晰 Usage。

### 8.3 修复任务需求

- **R11-1（P0）统一取消入口**：让 `/cancel`、`/stop` 使用 `TaskLifecycleService.cancel`（或等价的统一 `cancelTaskTree` 服务），移除 Gateway 直接调用 `TaskService.cancelTask` 的旁路。
- **R11-2（P0）补齐取消动作**：取消流程必须依次完成：持久化 `cancelled`（幂等）→ 中止 runtime active prompt（`session/cancel`）→ settle 所有 task waits → 对权限审批回送 reject/cancel → 释放 per-AgentSession 锁并更新 `AgentSession.state` → 停止/回收该会话关联的 mailbox claim → 记录终止事件并产生带任务头的取消回执。runtime 不响应时在宽限时间后由 host 强制解绑锁并将会话标记待恢复，不能无限等待。
- **R11-3（P0）裸 `/cancel` 与参数语义**：`/cancel` = 取消当前会话最新活跃任务（与 `/stop` 等价）；`/cancel <task-id>` = 精确取消；`/stop <task-id>` 可选支持或明确仅最新；对终态任务返回幂等提示而不是 `invalid_transition`。
- **R11-4（P0）任务树取消策略**：取消 Coordinator/根任务时默认级联取消仍有非终态后代的子任务；至少提供 `cancelChildren?: boolean` 语义并在回执中列出受影响任务数。
- **R11-5（P0）User Connector 任务范围修复**：普通消息提交或命令提交成功后，为 user principal 持久化 principal-scoped ConversationRoute（或等价硬范围），并让 `listRouteTasks` / `userTaskAccessDenied` / `cancel` 共用同一范围；保证 user 只能查看/取消自己的任务。
- **R11-6（P1）命令分发收口**：已知命令的裸形式/缺参形式统一返回 Usage，不得落 Unknown；修正 `/agent new` 无参误走 `/connect`；`/submit`、`/approve`、`/reject` 等补 Usage；taskId 归一化。
- **R11-7（P1）route 解析顺序**：`/help` 和纯语法错误不依赖 route 解析成功；route 解析失败时返回明确 connector/agent 配置错误，而不是让所有命令一起失效。
- **R11-8（P1，体验）**：任务状态卡片提供“取消任务”交互按钮，避免用户复制长 taskId 出错。

### 8.4 验收标准

- [ ] Connector 发出的 `/cancel`（裸）与 `/cancel <task-id>` 的 `rawCommand` 原样到达 SHE；
- [ ] 裸 `/cancel` 与 `/stop` 都能取消当前会话最新活跃任务；
- [ ] `/cancel <task-id>` 取消运行中任务时，runtime 收到 `session/cancel`，task wait/审批在宽限期内结束，会话锁释放；
- [ ] 取消 `waiting_approval` 任务时，挂起权限请求收到 cancel/reject，turn 退出，不再等到 5 分钟审批过期或 30 分钟 prompt 超时；
- [ ] 取消父任务时子任务按策略取消，后续不再收到子任务 task.report 回灌；
- [ ] 取消终态任务幂等返回“任务已结束”，不暴露 `invalid_transition`；
- [ ] User Connector 可 `/list`、`/status`、`/stop`、`/cancel` 自己的任务，不能操作其他用户任务；
- [ ] `/submit`、`/approve`、`/reject`、`/agent new` 裸命令均返回 Usage；`/help` 不因 route 解析异常而不可用。

---

## 9. 问题 12：Coordinator 阻塞、必须连续重启 sandbox 才能恢复

### 9.1 结论与根因排序

该现象不是单点问题，而是 **取消链路缺失 + 会话锁/等待无超时 + 恢复机制缺失** 叠加。按已确认程度排序：

#### C1（P0，已确认）Gateway 取消没有真正中断 runtime，session 锁被长期占用

- 由 §8.1 可知，`/cancel`、`/stop` 只改 DB 状态，没有调用 `TaskCancellationRegistry.cancel`，也没有给 runtime 发 `session/cancel`。
- `AgentTurnCoordinator.run()` 在 prompt 完整返回前一直持有 `sessionStates[sessionId]` 锁（`agent-turn-coordinator.ts:41-79`）；`TaskRunner` 的 lease heartbeat 也会持续续租（`task-runner.ts:325-333`），因此队列不会回收该任务。
- ACP backend 与 HTTP client 的默认 prompt 超时均为 30 分钟（`packages/agent-runtime/src/acp-session-backend.ts:51,627-630`；`client.ts:372,445-446`）。期间新任务/邮箱投递只能等锁或报冲突。
- 重启 sandbox 会杀掉 sidecar，从而被动释放 ACP 的 `activePrompt` 和 prompt 流；这只是“外部杀进程”掩盖了 host 锁未释放，并不能修复控制面状态，所以会反复出现“必须连续重启 sandbox”。

#### C2（P0，已确认）没有 turn 级硬超时/无事件看门狗

- `TaskRunner` 没有最大运行时间，也没有“sidecar 长时间无事件”检测；只有 lease heartbeat 与 30 分钟 runtime prompt 超时。
- `CommunicationDeliveryWorker.deliverPromptBatch()` 同样直接等待 `runtime.agent.prompt()` 完整结束，只带 worker 级 abort signal，无单 turn 超时/卡死判定。
- 一旦工具执行卡住、sidecar 半失联、模型流不返回，Coordinator 在 UI/聊天侧就是无响应数十分钟，用户唯一可做的是重启 sandbox。

#### C3（P0，已确认存在逻辑风险）reply wait 与自动 `task.report` 互相等待

- Coordinator 通过 `team_send_message`（默认 `replyExpected=true`，且 actor 有 taskId）发消息时，`CoordinationService.send()` 调用 `onReplyWaitStart`（`coordination-service.ts:293-302`；`main.ts:792-800`），`TaskWaitService.beginReply()` 建立 `sessionOccupied: true` 的 durable wait。
- Coordinator turn 结束后，TaskRunner 将任务置为 `waiting_reply`（`task-runner.ts:369-378`）。
- `TaskWaitService.isSessionOccupied()` 在 wait 活跃且任务非终态时返回 true（`task-wait-service.ts:257-266`）。
- `CommunicationDeliveryWorker.deliverClaimedBatch()` 一旦发现 `isSessionBlocked(sessionId)`，会把整批消息 `releaseClaim` 而不投递（`communication-delivery-worker.ts:282-288`）。
- 如果 Worker 的完成方式是自动 `task.report`（而非显式 `team_reply_message`），`onReplyReceived` 不会被调用，wait 不会 resolve；Coordinator 的 task 卡在 `waiting_reply`，`task.report` 又被 worker 因会话占用而反复跳过，直到默认 5 分钟 reply timeout（`SHE_TASK_WAIT_REPLY_TIMEOUT_MS`，`config.ts:142,205`）把任务置 `needs_attention`。
- 这是确定存在的跨机制死锁风险；即使不是本次现场唯一触发点，也必须修复。否则重启 sandbox 也只能暂时清掉运行时，5 分钟超时/下一轮仍会复现。

#### C4（P0，已确认）孤立任务与租约没有生产恢复入口

- `TaskQueue.recoverExpiredLeases()` 已实现（`packages/control/src/task-queue.ts:311-352`），但生产代码没有任何调用方（只有测试调用）。
- 若 control-plane 崩溃/重启时任务处于 `dispatching` / `submitted` / `running`，或 `AgentSession.state` 仍为 `busy`/`starting`，这些持久化状态不会被自动清理；`claimNext()` 会按 active session/task barrier 跳过，表现就是 Coordinator 永久阻塞。
- 沙箱重启不会修改 control-plane 数据库中的 task/lease/session 行，因此无法解决此类阻塞。

#### C5（P1，已确认）Mailbox turn 不可取消

- `TaskCancellationRegistry` 只由 `TaskWorker.recordClaim()` 为 TaskRunner 任务登记（`worker.ts:53-60,130-140`），`CommunicationDeliveryWorker` 的 mailbox prompt 不在其中。
- 若 Coordinator 卡在 mailbox turn（例如 task.report 触发的唤醒、审批通知投递），`/cancel <task>` 对其无效，只能重启 sandbox。
- 应把 session 级 active turn 纳入统一中断入口；同时 `AgentTurnCoordinator` 需记录当前 turn 是 task 还是 mailbox。

#### C6（P1，需回归验证）runtime 409 / sidecar 重启后的会话状态不一致

- ACP backend / sidecar 都以“同 session 单 active prompt”为硬不变量（`acp-session-backend.ts:594-604`；`sidecar.ts:366-375`）。正常情况下 `AgentTurnCoordinator` 已做 per-session 串行，但如果 sidecar 重启、网络半开、host 异常退出或 mailbox/task 混用同一 session，仍可能出现 host 认为空闲但 sidecar `activePrompt` 未清理，或反过来。
- 需在 sidecar generation 变化、transport 断开/重连、prompt 异常结束三种事件上做 fencing/校准，而不是依赖重启 sandbox。

### 9.2 修复任务需求

- **R12-1（P0）取消链路统一**：实现 R11-1/R11-2；Gateway 与 API 共用同一取消服务，且取消服务对所有非终态任务和 mailbox turn 生效。
- **R12-2（P0）取消/中断的顺序与强释放**：
  1. 写 `cancel_requested` 审计事件并持久化 `cancelled`（幂等）；
  2. 调用 `taskCancellations.cancel(taskId)` 中止 prompt；有 ACP session 时发 `session/cancel`；
  3. 在宽限期（建议可配置，默认 5s）内等待 turn 结束；
  4. 结算所有 active `TaskWait`（reply/approval/resource/job）；挂起权限审批立即回送 cancel/reject；
  5. 无论 runtime 是否响应，host 都释放 `AgentTurnCoordinator` 锁，更新 `AgentSession`（idle 或需恢复标记），清理该任务的 mailbox claim；
  6. 产出取消 `task.report` / 事件；后续旧 turn 的迟到输出不得覆盖 cancelled 状态。
- **R12-3（P0）Turn 硬超时与停滞看门狗**：
  - 为 TaskRunner 与 mailbox turn 增加可配置的 `turnTimeoutMs`（或按 Agent/Team 配置）与 `noEventTimeoutMs`；超时走与取消相同的 abort/settle 路径，任务以 `failed` 或 `needs_attention` 结束并返回明确错误（`turn_timeout` / `runtime_stalled`），同时释放 session 锁与 lease。
  - 在 UI/日志中显示开始时间、最近事件时间、已耗时；超时前可告警，不静默等 30 分钟。
- **R12-4（P0）启动与周期性恢复**：
  - TaskWorker/control-plane 启动时及周期任务中调用 `recoverExpiredLeases()`；
  - 对比持久化 active tasks / leases / AgentSession busy 状态与当前进程活跃 turn，发现孤儿后标记 `needs_attention`（带可重试错误）并释放 session barrier；
  - 恢复动作写审计事件，记录原 lease/task/session。
- **R12-5（P0）修复 reply wait ↔ task.report 死锁**：
  - 当子任务进入终态并产生 `task.report` 时，若父任务存在指向该子任务/Coordination 消息的 active reply wait，自动解析该 wait（将结果作为 resume text 或让父任务 `ready`）；
  - 或则 `task.report` 属于控制消息，`CommunicationDeliveryWorker` 不应因 reply wait 直接丢弃；应转交 wait settlement/parent wake 路径；
  - 禁止因 `team_send_message replyExpected` 与 `team_delegate_task` 组合产生无出口等待；补测试覆盖。
- **R12-6（P1）Mailbox/session 级中断**：
  - 建立 per-AgentSession 活跃 turn 登记（来源 task/mailbox、taskId、startedAt、cancel callback），提供 owner/API 的 interrupt（如 `POST /v1/agent-sessions/:id/interrupt` 或 `/interrupt`）与取消任务联动；
  - `/stop` 在当前会话同时有 task/mailbox turn 卡住时，应能终止显示中的活动 turn 并给出归属说明。
- **R12-7（P1）sidecar 断连/重启 fencing**：
  - transport generation/进程 PID 变化时，主动失败当前 in-flight prompt，发出 `runtime_restarted` 错误；host 清理 session activePrompt 缓存、锁和 task 状态；
  - 下一次 prompt 使用新 runtime session（或显式 resume），不把旧 session 的 busy 状态继续带入。
- **R12-8（P1）可观测与用户入口**：
  - AgentSession / gateway `/status` / PWA Teams、Agents、Chat 显示：当前任务或 mailbox 来源、taskId、开始时间、最后事件、等待类型/ref/截止时间、runtime 健康；
  - 提供“取消任务 / 中断当前 turn / 重试”按钮；文档与提示不得建议“重启 sandbox”作为常规恢复手段；
  - 增加指标：active session lock 数、等待超时数、取消成功率、runtime 重启后恢复数、孤立 lease 回收数。
- **R12-9（P0）回归测试**：
  - 运行中任务经 Gateway `/cancel` 后，session 锁释放、runtime 收到 cancel、后续任务可立即执行；
  - `waiting_approval` 取消后权限请求收到 cancel、prompt 退出；
  - Coordinator `waiting_reply` + Worker `task.report` 场景不死锁（wait 自动 resolve 或 report 正常投递）；
  - 控制面重启遗留 running task/lease 时，启动恢复标记并可继续处理新任务；
  - mailbox turn 卡住可由 interrupt/超时恢复，无需 sandbox 重启；
  - 连续 20 次任务/汇报/取消循环无锁泄漏、无重复 prompt、无孤儿 wait。

---

## 10. 问题 13：Coordinator 工具调用统计、双 Task ID 与共享目录命名规则审核

### 10.1 对 Coordinator 回复的逐项核对

| Coordinator 陈述 | 代码核对 | 结论 |
|---|---|---|
| “我调用了 8 次工具……严格说 7 次工具调用 + 1 次最终汇报” | 模型自述。系统会把 `tool-call` 事件写入 `task.agent_event`（`task-runner.ts:927-951`），但目前没有统一的任务/Agent 级聚合指标，且 ACP `tool_call` + `tool_call_update` 会产生多条事件 | 计数定义不清，且不应依赖模型自报；应由 host 产出 canonical 计数 |
| “d2pi 内部工具调用次数我无法直接观测” | SHE 的 `TaskRunner` 确实持久化了 Worker 的 `tool-call` 事件，`SessionTranscriptService` 也把它们转成 transcript 消息（`session-transcript-service.ts:123-135`）；但 `team_read_result` 只返回 task/artifacts/reports（`team-tool-service.ts:1199-1208`，`packages/protocol/src/team-tools.ts:310-314`），没有任务活动/tool 事件入口；sandbox 内 DSH `session.v4.jsonl.zstd` 也没有给 Coordinator 的读取工具 | “没有现成 Team 工具可查”成立；“完全无法观测”不成立——是产品/API 缺口，不是数据不存在 |
| 父任务 `task-my17d3hq...`、子任务 `task-my17dh41...`，子任务有独立 ID/session | `team_delegate_task` 经 `taskSubmission.submit({ sessionMode: 'new' })` 新建 child task；child 有独立 `task.id`、`agentSessionId`，父任务通过 `parentTaskId` / `rootTaskId` 关联（`team-tool-service.ts:1100-1135`） | 准确 |
| 输出路径使用父任务目录名，是 Coordinator 在 brief/参数中显式指定的 | `team_delegate_task` 的 `resultPath` 会写入子任务；Worker Team prompt 优先使用 `input.resultPath`，否则才用 Worker 自己的任务目录（`team-prompt-context.ts:134-146`） | 准确；但这是显式覆盖造成的双 ID 混淆，系统本可避免 |
| 目录框架来自系统约定 `projects/<workspaceId>/tasks/<taskId>/` | `personalTaskRootAtMountPath` / `personalTaskDirAtMountPath` 定义该层级（`agent-shared-folder-service.ts:132-150`），`team-prompt-context.ts` 注入 | 准确 |
| 具体 taskId 由 Coordinator 在 brief 中指定 | `composeDelegateRequest` 会把 `result:` 行写入 Worker 请求（`team-tool-service.ts:369-391`）；Worker prompt 的 `resultPath` 覆盖默认路径 | 准确，但说明当前契约允许“不明显地覆盖默认目录” |

**对“resultPath 到底在谁的共享区”还需一次现场核对**：`normalizeSharedReference()` 只检查路径以 `/shared/` 开头、段安全、长度 ≤512（`team-tool-service.ts:353-368`），**不校验该挂载是否属于目标 Worker、是否 rw、Worker 是否有读权限**。如果 `agent-37a9...` 是 Coordinator 自己的共享区，按星型拓扑 Worker 只有 ro，写入应失败；如果它是 Worker 的共享区，则只是“在 Worker 目录下用了 parent taskId 作为子目录名”。二者含义完全不同，必须通过实际 agentSharedId 与 mount 表核对，并在代码上消除这种歧义。

### 10.2 已确认的设计缺口与优化空间

1. **双 Task ID 进入物理路径，认知成本高**：`task-my17d3hq`（父/root）和 `task-my17dh41`（child）同时出现在一条交付链，且路径由模型手工拼接，容易写错、误读、无法校验。
2. **路径只做“安全字符”校验，不做“归属 + 权限”校验**：Coordinator 可以把 Worker 的 `resultPath` 指向只读或不可达目录，错误直到 Worker 运行期才暴露；也可能指向非预期的共享资源。
3. **Coordinator 必须轮询等待**：`team_delegate_task` 立即返回，且没有阻塞等待工具；Coordinator 为了在同一个用户 turn 里拿到结果，只能 `sleep` + `team_read_result` 循环。示例中的 7 次工具调用里有 2 次 `exec_command sleep` + 2 次 `team_read_result`，属于可消除的轮询开销，同时增加沙箱负载与 turn 时长。
4. **工具调用计量不可靠**：
   - `AgentToolCallEvent` 只有 `toolName`、`status`、`detail?`（`packages/protocol/src/agent.ts:118-123`），没有 `toolCallId`、开始/结束时间、耗时；
   - `mapAcpSessionUpdate()` 对 `tool_call` 与 `tool_call_update` 每次都产出一条 `tool-call` 事件（`acp-protocol.ts:114-123`），无法在协议层区分同一次调用的 started/completed；
   - `SessionTranscriptService` 会把每条 `tool-call` 事件都变成一条 `role: 'tool'` 消息（`session-transcript-service.ts:123-135`），后续若接入 UI 会重复显示；
   - 当前没有按 task/agent 汇总 `toolCallsTotal / succeeded / failed / byTool / parallel` 的 API，因此 Coordinator 和用户只能依赖 Worker 自己写的 `execution_log.md` / `tool_call_details.md`，既耗 token 又可能不准确。
5. **Worker 被要求自写日志用于可观测性**：`execution_log.md`、`tool_call_details.md` 属于模型自己生成的“自证材料”，会消耗额外工具调用，且无法替代 host 侧事件账本。应改为 host 自动记录并按需导出；模型只写结果，不写运行统计。
6. **标题/序号没有进入路径与工具返回**：`team_delegate_task` 返回的 task 虽然带 `id`，但提示里没有把“你的当前 task id”“子任务新 id”“默认 resultPath”用固定格式讲清；容易出现父子 ID 混用。

### 10.3 优化需求

- **R13-1（P0）宿主生成并校验任务路径**：
  - 明确目录契约：
    - Coordinator 当前任务目录：`<coordinatorShared>/projects/<workspaceId>/tasks/<coordinatorTaskId>/`（brief.md、inputs/、notes/）；
    - Worker 子任务目录：`<workerShared>/projects/<workspaceId>/tasks/<childTaskId>/`（result.md、result/）；
    - 无 Workspace 时省略 `projects/<workspaceId>/`。
  - `team_delegate_task` 若未传 `resultPath`，在创建 child task 后由宿主生成并**持久化**默认 `resultPath`，返回给 Coordinator；禁止要求 Coordinator 猜 child taskId 或用 parent taskId 代替。
  - 宿主校验：
    - `briefPath` / `inputPaths`：必须位于 Coordinator 自己的共享挂载或已授权挂载内，且目标 Worker 可读；
    - `resultPath`：必须位于目标 Worker 自己的可写挂载内；若传入 Coordinator 自己的目录、Worker ro 挂载或未挂载资源，立即以可操作错误拒绝（错误中给出 Worker 实际挂载路径与权限）；
    - 路径只能指向 `/shared/` 下的安全段（保留现有防穿越校验）。
  - `team_delegate_task` 返回 `{ taskId, title, seq?, parentTaskId, rootTaskId, workerSharedPath, resultPath }`；`task.report`、`team_read_result` 使用同一持久化 `resultPath`。
- **R13-2（P0）Host 侧工具调用遥测与去重**：
  - 扩展 `AgentToolCallEvent`（向后兼容，字段可选）：`toolCallId`、`toolName`（原始名）、`toolKind?`（规范化类别，如 `bash`/`mcp`/`fs`）、`status`、`startedAt?`、`endedAt?`、`durationMs?`、`detail?`；禁止默认记录工具入参/结果正文和密钥。
  - ACP 映射按 `toolCallId` 合并 `tool_call` 与 `tool_call_update`：一次逻辑调用只产生一个开始与一个终态；`task.agent_event` 保存 `toolCallId`；`SessionTranscriptService` 按 `toolCallId` 合并，不再把 started/completed 显示成两条独立调用。
  - 新增 Task/Agent 运行摘要（可从事件聚合或物化）：`toolCallsTotal`、`completed`、`failed`、`started`、`byTool`、`durationMs`、`assistantTurns`、`userTurns`；明确口径：**tool call 按唯一 `toolCallId` 计数，final text/assistant turn 不计入 tool call**。
  - 暴露：
    - PWA Task/AgentRun 详情显示上述摘要及可展开的调用列表；
    - `team_read_result` 增加可选 `includeActivity?: boolean`（默认 false）或新增 `team_read_task_activity`，默认只返回摘要，显式请求才分页返回调用事件；限制大小/条数，防止 token 爆炸；
    - API/事件保留原始 `task.agent_event` 供审计与重建。
  - 通过 host 遥测后，Worker/Coordinator 不需要为了“工具调用明细”自写 `execution_log.md`/`tool_call_details.md`；如需审计文档，可由 host 从事件生成。
- **R13-3（P1）消除 sleep + poll，提供阻塞等待**：
  - 提供 `team_wait_for_task { taskId, timeoutMs }`（或 `team_delegate_task { wait: true, timeoutMs }`），宿主登记 durable wait，在子任务终态时恢复 Coordinator 并返回紧凑结果/报告指针；
  - 等待期间按现有规则释放 Agent 执行槽，避免占用并发；
  - 提示词明确：委派后使用等待或让 task.report 回调，不要用 `sleep` + 反复 `team_read_result` 轮询；
  - 对 `team_read_result` 和 `team_list_messages` 做调用频控/提示，防止代理自旋。
- **R13-4（P1）提示词与返回结构收口**：
  - Team prompt 明确输出：`Your task id: <id>`、`When delegating: child gets a new task id; do not use your own task id in the Worker folder; omit resultPath to let SHE generate it.`
  - `team_delegate_task` 描述去掉“由 Coordinator 传具体 resultPath”的暗示，改为“可选覆盖，默认由 SHE 生成并校验”；
  - `team_read_result` 返回 `task.id / title / seq / parentTaskId / rootTaskId / resultPath / status`，以及 `task.report` 摘要。
- **R13-5（P0）测试/验收**：
  - 默认委派不在 Worker 目录中出现 parent taskId；Coordinator 能从 `team_delegate_task` 返回或 `task.report` 直接得到 child `resultPath`；
  - 传入 Coordinator 自己的 resultPath 或 Worker ro 路径时，在任务创建前被拒绝；
  - 一次 ACP tool call 产生 `tool_call` + 多次 `tool_call_update` 时，host 统计只计 1 次，transcript 只显示 1 个调用项；
  - 10 次成功 + 1 次失败的工具调用统计精确为 total=11, failed=1；
  - `team_read_result` 默认输出有界，显式 `includeActivity` 才返回明细；
  - Coordinator 委派后不再需要 `sleep` 轮询即可获得结果（wait 或 task.report 唤醒）。

---

## 11. 问题 14：Worker 完成回执直接进入用户/Coordinator 会话，以及“任务已完成”缺少任务编号/标题

### 11.1 当前代码实际走了哪条链路

需要区分两条不同通道，二者当前都可能出现在用户可见会话：

1. **`task.report` 邮箱通道（设计上给 Coordinator）**
   - TaskRunner 在任务终态生成 `CommunicationMessage(kind: 'task.report')`，收件人是 `task.createdByAgentId`（`packages/control/src/task-runner.ts:515-616`）。
   - Team 委派完成时，`reportPointerForTask` 生成紧凑指针 `status: completed` + `result: /shared/.../result.md`（`apps/control-plane/src/main.ts:1468-1482`），再由 `decorateTaskReportSummary` 加上 `[task <id> · <title>]`（`task-runner.ts:171-183,556`）。
   - 这条消息由 `CommunicationDeliveryWorker` 投递给 Coordinator 的 mailbox；异步完成时还会为 `task.report` 创建 fresh runtime session，避免污染 Coordinator 历史（`main.ts:987`）。
   - **设计意图**：Coordinator 只收到紧凑指针，不把 Worker 全文塞回 Coordinator 上下文。

2. **Gateway task 事件通道（连接器实时进度/最终文本）**
   - 事件授权 `authorizeTaskTree()` 会沿 `parentTaskId` / `rootTaskId` 递归放行 Team 任务树（`apps/control-plane/src/event-access.ts:169-200`），因此 Worker 子任务的事件也会进入 Connector 的 `/v1/events`。
   - 事件映射 `mapDomainEventToGateway()` 输出 `task.accepted` / `task.progress` / `agent.delta` / `task.completed` / `task.failed`（`server.ts:439-533`）。`GatewayTaskEventBase` 当前只有 `taskId/topicId/workspaceId/teamGroupId/agentSessionId`，**没有 title、seq、parentTaskId、rootTaskId**（`packages/protocol/src/gateway.ts:308-326`）。
   - `task.completed` 映射没有 `summary`（`server.ts:479-491`）；`GatewayTaskCompletedEvent` 的 `summary` 为 optional 且实际为空。
   - Connector 侧 `SheIntegrationRuntime.handleTaskEvent()` 用 `taskTargets[event.taskId] ?? topicTargets[event.topicId]` 选目标（`feishu4dsh@0.29.0 src/integrations/she/runtime.ts:930-935`）。Worker 子任务没有直接的 `taskTargets`，但 Team 子任务继承了 Team `topicId`，因此回退到 `topicTargets[topicId]`——也就是最近一次渲染过该 topic 的飞书窗口。这正是“Worker 的回复直接出现在用户+Coordinator 会话”的代码路径。
   - Connector 的 task-fold 把累计到的 Worker 原始文本作为 `finalText` 发出（`task-fold.ts:378-395`；`task-fold-controller.ts:138-141`），`renderFinalText` 直接发送原始 `text`，不带任何任务头（`runtime.ts:333-343`）。状态卡标题也只显示 `任务 #<seq 或 taskId 后 8 位> · 状态`，没有任务标题（`task-progress-card.ts:68-73`）。

**结论：当前现象“合乎现有代码路径”，但不合乎产品预期。** 现有代码既可能把 Worker 原始最终答复直接发到用户会话，又无法在消息里给出任务编号/标题；同时 `task.report` 的紧凑指针与用户最终回执的形态不一致，Coordinator/用户容易混淆“这是谁的结果、对应哪个任务”。

### 11.2 用户提出的明确要求（必须实现）

> “任务已完成”的提示后面应跟随任务编号和任务标题，方便用户查看、快速理解该消息对应什么任务。

建议统一展示格式（第一行）：

```text
任务已完成 · 任务编号 #<seq> · task <taskId> · <title>
```

失败/取消等终态对应替换为：

```text
任务失败 · 任务编号 #<seq> · task <taskId> · <title>
任务已取消 · 任务编号 #<seq> · task <taskId> · <title>
任务已中断 · 任务编号 #<seq> · task <taskId> · <title>
任务等待补充信息 · 任务编号 #<seq> · task <taskId> · <title>
```

规则：

- `#<seq>` 为任务序号；`task <taskId>` 为完整任务 ID（等宽/反引号，方便复制用于 `/cancel`）；`<title>` 为任务标题；
- title 缺失时不得静默省略：任务创建时若未设置 `title`，宿主必须从请求首行派生并持久化（上限 80 字符、单行）；仍为空时用 `未命名任务`；
- 该头只加在**展示层**（连接器最终文本、状态卡、系统提示、PWA 完成提示），不得修改 `result.md`、任务 transcript 或模型原文；
- 幂等：若正文已以同样头部开头则不重复添加；流式输出只在终态前加一次；
- 卡片标题也改为包含 `#<seq>` 和 `<title>`，卡片正文显示完整 `taskId`。

### 11.3 需要的协议与连接器修改

- **R14-1（P0）协议加法字段**：
  - `GatewayTaskEventBase` 增加可选 `title?: string`、`seq?: number`、`taskRef?: string`、`parentTaskId?: string`、`rootTaskId?: string`、`sourceAgentId?: string`、`sourceAgentRole?: 'coordinator' | 'worker'`。
  - `GatewayTaskCompletedEvent` / `GatewayTaskFailedEvent` 继承上述字段，并在 `task.completed` 中填充有界的 `summary?`（当前为空）。
  - 控制面在任务写入事件时把 `title/seq`（以及 parent/root，如存在）带进 payload，或由事件映射同步补齐；不要依赖 Connector 再查一次。
- **R14-2（P0）Connector 最终渲染**：
  - feishu4dsh / dingtalk4dsh 的 task-fold 保存 `title/seq/parent/root/sourceAgent`，在 `renderFinalText` 与失败/取消 fallback 前统一加上述头部；
  - `taskProgressCard` 标题改为 `#<seq> · <title> · 状态`，完整 `taskId` 放在卡片正文/字段；
  - 兼容旧 SHE（字段缺失时退化为 `#<taskRef 或 taskId 后8位>`），兼容旧 connector（新字段可忽略）。
- **R14-3（P0）PWA 同步**：
  - ChatPage 终态系统提示（当前为“任务完成”）和任务详情卡也必须显示同一套 `任务已完成 · 任务编号 #seq · taskId · title`；
  - 任务列表/详情显示 title、seq、parent/root、resultPath。
- **R14-4（P0）修正 Worker 子任务可见性与路由**：
  - 用户会话默认只展示用户发起的根任务最终答复，或由 Coordinator 汇总后的答复；**不得把子 Worker 的原始最终文本当作无归属的独立回复直接塞给用户**。
  - 若产品需要展示子任务，必须：① 明确标注 `Worker: <displayName>` 和子任务 `taskId/title`；② 默认折叠在父任务下；③ 与 Coordinator 的汇总去重（同一结果不重复弹两条）。
  - 修复 `topicTargets` 回退（见问题 1）：子任务事件必须按 `taskTargets` / `conversationKey` / parent-root 关系定位，不能仅凭 topicId 落到最近窗口。
  - `task.report` 仍只进入 Coordinator mailbox；如果用户界面要同步显示，必须由 host 生成明确的“子任务完成通知”，不要复用 Worker 原始回复。
- **R14-5（P1）`task.report` 展示也带完整身份**：
  - `task.report` 的 summary 保持 `[task <id> · <title>]`（可补 `#seq`），并始终附 `resultPath`；`CommunicationDeliveryWorker` 的 mailbox 视图同样显示任务编号/标题，避免 Coordinator 在无标题报告里猜任务。
- **R14-6（P0）测试**：
  - Connector 最终文本首行严格匹配 `任务已完成 · 任务编号 #<seq> · task <id> · <title>`；重复事件不重复加头；
  - 无 title 时自动回退生成标题，绝不出现无标题的“任务已完成”；
  - 状态卡标题包含 title 与 seq，正文包含完整 taskId；
  - Worker 子任务完成后不会向无关窗口/用户会话直接发送未标注的原文；若配置为显示，则带 Worker 标识和任务头；
  - PWA 与飞书/钉钉展示一致；
  - `task.report` summary 含任务编号/标题/resultPath，且 `task.completed` 不再缺 summary。

### 11.4 现场确认步骤（用于确认本次样本走的是哪条路径）

1. 记下示例中的 Worker 子任务 `taskId`（应为 `task-my17...` 的子任务 ID，而非父任务 ID）；
2. 在 SHE event store 查该 `taskId` 的 `task.agent_event` / `task.status_changed` / `task.completed`，确认事件是否带有 Worker 最终文本；
3. 在 communication 表查同任务是否生成 `kind = 'task.report'`，检查其 `summary` 是否已以 `[task ...]` 开头；若 Worker 完成的是 Team 任务，正常应为 `status: completed` + `result: ...` 的紧凑指针；
4. 对照 Feishu/钉钉 connector 收到的原始事件类型：
   - 若用户看到的是 `agent.delta` 累积的原文 → 命中“Gateway task 事件直出 + 无头”路径，按 R14-1/2/4 修复；
   - 若用户看到的是紧凑 `status/result` 文本但没有任务头 → 检查 task.title 是否缺失、`decorateTaskReportSummary` 是否被绕过；
   - 若两者同时出现 → 存在重复投递/路由串窗，按问题 1 与 R14-4 一并收口。

---

## 12. 开发路线图与优先级（重构版）

> 本节替代原“按问题平铺”的 P0/P1/P2 清单。需求细节与证据仍见 §1–§11，跨问题架构口径见 §0.1；执行排期、依赖与退出条件以本节为准。

### 12.1 优先级判定口径

- **P0（正确性/可恢复性/安全）**：核心任务链路错误、状态不一致、无法取消或只能靠重启 sandbox 恢复、共享目录交付失败、事件串窗/越权。必须在本轮止血，且有端到端验收。
- **P1（能力缺口/高频可用性）**：核心路径可工作但代价高或易错，如路径手工拼接、工具调用不可观测、图谱/apply-settings 缺失、PWA 高频轮询与模型代理默认配额。应在 P0 稳定后进入。
- **P2（演进/体验）**：网络模式迁移、跨 Session 历史查询、目录预创建策略等高级能力。

排期规则：
1. **先统一事实源与控制入口，再改展示和工具**；禁止为单个问题继续新增旁路状态。
2. **协议改动一次性加法冻结**：可选字段、旧连接器可忽略、新连接器按 fallback 降级；避免 R13/R14 各加一套字段。
3. **同一能力的多入口必须落到同一服务**：取消、等待、挂载应用、镜像更新、任务头渲染均只允许一个权威实现。
4. **PWA 新面板必须建立在 F1/F2 数据面之上**；不以旧 5s 全量 snapshot 为基座。
5. **每个 P0 必须有 E2E + 故障注入**，不以单测通过代替。

### 12.2 工作包与责任边界

| 编号 | 工作包 | 范围（对应旧条目） | 优先级 | 前置依赖 | 完成判定 |
|---|---|---|---|---|---|
| **A1** | TaskOrigin、TaskRef 与协议加法冻结 | 任务创建固化 Origin；`GatewayTaskEventBase`/`task.completed` 增补 `title/seq/parentTaskId/rootTaskId/sourceAgent` 与 `conversationKey/connectorId/principalId` 填充；`TaskTerminalEnvelope` 定义；title 宿主派生（§1、R14-1、§11.2、R13-1 标题部分） | P0 | F0 契约冻结 | 新旧连接器兼容；事件不再需要连接器反查标题/父任务/目标 |
| **A2** | 连接器与事件目标路由修复 | `taskTargets` → `conversationTargets` → 任务树继承；`topicTargets` 降级为无冲突诊断回退；删除静默覆盖；Team 子任务不串窗（§1 D1–D6、R14-4 路由部分） | P0 | A1 | 两飞书话题共享同 Team/topic、PWA+飞书同 Agent、`/session new` 派生任务/审批/artifact 均不串窗 |
| **A3** | User Connector 任务所有权与命令范围 | TaskOrigin/principal-scoped 路由持久化；`/list`/`/status`/`/cancel`/`/stop` 与提交共用判权（§8.1-C、R11-5） | P0 | A1 | 用户可管理自己的任务且不能操作他人任务；`/session new` 后旧任务仍可查/可取消 |
| **A4** | Gateway 命令分发与参数收口 | 裸 `/cancel`/`/submit`/`/approve`/`/reject` Usage；`/agent new` 修正；taskId 去反引号/空白/多 token 校验；`/help` 不依赖 route；取消按钮入口（§8.2、R11-6/7/8） | P1 | A3 | 已知命令缺参不落 Unknown；`/cancel` 与 `/stop` 语义一致 |
| **B1** | 统一 AgentTurn 注册表与取消/中断服务 | 登记 task 与 mailbox turn；Gateway/API/UI/超时共用 `TaskInterruptService`；取消状态机、父任务级联、幂等终态、wait/审批结算、锁/claim 释放、迟到输出 fence（R11-1/2/3/4、R12-1/2/6） | P0 | A1；与 B2 共同设计 | runtime 收到 cancel；session 可立即接新任务；不依赖重启 sandbox |
| **B2** | Durable Wait / Wakeup 与 reply-wait 互锁修复 | `TaskWait` 绑定 correlationKeys；`task.report` 作为控制消息直接唤醒/安全投递；`CommunicationDeliveryWorker` 不再饿死 report；`team_wait_for_task` 预留同一引擎（R12-5、R13-3 基础） | P0 | B1 共同设计 | `waiting_reply + task.report` 不死锁；等待可 resolve/expire/cancel |
| **B3** | Turn 硬超时与无事件 watchdog | 为 TaskRunner 与 mailbox turn 配置 `turnTimeoutMs`/`noEventTimeoutMs`；超时走取消同一路径并进入明确失败/待处理状态（R12-3） | P0 | B1 | 卡死 turn 在配置上限内退出并释放 lock/lease |
| **B4** | 孤儿 lease/session 启动与周期恢复 | 生产调用 `recoverExpiredLeases()`；启动/周期对比持久化活跃状态与进程内 turn；标记 `needs_attention` 并释放 barrier；记录审计（R12-4） | P0 | B1 | control-plane 重启后不永久阻塞新任务 |
| **B5** | Mailbox/session 级中断与 sidecar fencing | 所有 mailbox turn 可中断；transport generation/PID 变化时失败 in-flight prompt 并校准 host 状态（R12-6、R12-7） | P1 | B1、B3 | sidecar 重启/断连后无需人工重启 sandbox 即可继续 |
| **B6** | 运行态可观测与用户入口 | `/status`、PWA 展示活跃 turn/等待类型/截止时间/runtime 健康；提供取消/中断/重试按钮；指标（锁、超时、取消成功率、恢复数）（R12-8、R11-8） | P1 | B1、B2、F2 | 用户能定位并中断卡住任务，文档不再建议重启 sandbox |
| **C1** | 任务路径契约：宿主生成、持久化与权限校验 | 规范 `coordinatorTaskDir` / `workerTaskDir`；`team_delegate_task` 默认生成并返回 `resultPath`；校验 brief/input/result 的归属与 ro/rw；Worker 自建目录并落盘；完成校验 `result.md`（R13-1、§5 R3、§4.1 口径） | P0 | A1、D1（挂载能力） | 传入 Coordinator 目录/ro 目录在创建前被拒；默认路径不含 parent taskId；仅有 `/outbox` artifact 不判成功 |
| **C2** | Host 侧工具遥测与 callId 去重 | 协议补 `toolCallId/时间/耗时/status`；ACP `tool_call` + `tool_call_update` 合并；任务/Agent 聚合摘要；`team_read_result(includeActivity)` 或专用工具，输出有界（R13-2） | P1 | A1 | 一次调用只计 1 次；可在 Task 详情/工具读取；不含 secret/原文 |
| **C3** | 阻塞等待工具 | `team_wait_for_task` 或 `team_delegate_task(wait:true)` 复用 B2；提示词禁止 sleep 轮询（R13-3） | P1 | B2、C2 | Coordinator 同一 turn 可拿到终态结果/指针，无需轮询 |
| **C4** | 委派提示词与返回结构收口 | 明确“子任务新 ID、勿用父 ID 当 Worker 目录、默认 resultPath”；返回 taskId/title/seq/parent/root/workerSharedPath/resultPath；去除模型自写统计要求（R13-4） | P1 | C1、C2 | 示例流程不再出现父子 ID 混淆和自证式 `tool_call_details.md` |
| **D1** | Runtime 镜像/资产 revision、DSH `/shared` 策略与诊断 | required overlay 不被覆盖；standard/minimal DSH 均含 `/shared`；固定 tag 不复用旧内容；`assetRevision` 校验；旧 sandbox 提示需重建；写探针/诊断（§5 R1/R2/R4/R5、§2 pin 漂移） | P0 | 镜像构建产出版本标记 | DSH Worker 可写自己 rw `/shared`、写 ro 失败；旧镜像不会被静默复用 |
| **D2** | 共享资源释放路径：批量停止、policy-only detach、删除 blocker | batch `stop`；已停止 sandbox 移除旧容器但保留 record/数据并标 `pendingRecreate`；`start` 前强制重建；删除共享资源返回结构化 blocker 与一键停止+解除（§2.9 A/B/C） | P0 | 无（可与 D1 并行） | 不删除 sandbox 也能解除共享引用并删除资源；旧容器不会继续写已删目录 |
| **D3** | Desired-State Reconciler 与 apply-settings | 统一 ApplyPlan/preflight/diff/apply/verify/rollback；覆盖 image/harness、shared mounts、resources、runtime policy、model-proxy 同族配置/配额清除；batch apply；显式 pin 更新（§6、§2.7、§7.2 清除） | P1 | D1、D2 | 一次操作可应用多项设置且失败完整回滚；持久数据保留；结果含实际生效状态 |
| **D4** | 图谱视图与“保存并应用” | 基于 D3 的只读投影 + 草稿编辑 + Save & Apply；系统 personal folder/手动 Workspace 区分；点击已连线取消；Team 派生边走源操作；跨 Team 仅 Coordinator↔Coordinator 只读且后端强校验+审计（§3） | P1 | D3、F2、X 约束 | 图谱不成为第二事实源；保存即驱动真实挂载；部分失败可见可重试 |
| **D5** | 网络模式族迁移与 sidecar 同步 | model-proxy ↔ egress-proxy ↔ egress ↔ none 事务迁移；agent managed config 备份/恢复；sidecar 镜像 drift reconcile（§6.5.3、§6 M2） | P2 | D3 | 迁移可回滚、无孤儿 sidecar/network |
| **E1** | 统一终态任务头与任务卡片 | 宿主 title 派生与持久化；`TaskTerminalEnvelope`；连接器 task-fold/final/fallback + 状态卡 + PWA Chat/详情同格式；展示层幂等、不改原文（§11.2、R14-2/3/5） | P0 | A1 | 首行严格符合 `任务已完成 · 任务编号 #seq · task <id> · <title>`；缺失 title 自动生成；三端一致 |
| **E2** | 子任务可见性与投递去重 | 用户会话默认只展示根任务/Coordinator 汇总；子任务若展示须带 Worker 标识、任务头、折叠与去重；`task.report` 仍只进 Coordinator mailbox；`task.completed.summary` 非空有界（R14-4/5/6） | P0 | A1、A2、B1 | 子任务 Worker 原文不会无归属直出；同一结果不重复弹两条 |
| **E3** | 任务详情、等待与取消交互 | 任务详情展示 seq/title/parent/root/resultPath/tool 摘要/活跃 turn/等待；取消/中断/重试按钮；任务状态卡补完整 taskId（R11-8、R12-8、R13-2、R14-3） | P1 | B6、C2、F2 | 用户无需复制 taskId 即可取消；状态可解释 |
| **F1** | PWA 高频轮询与渲染止血 | 去掉全局 5s `/v1/snapshot`；Tasks/Gateway/Sandboxes/Agents 去重与降频；隐藏 tab 暂停；Sandboxes health 懒加载/缓存；ChatPage O(1)/节流/有界；去 sidebar blur（§7.1 P0 项） | P1 | 无 | 非 Dashboard 不拉 500 任务；空闲请求显著下降；长流式不卡 |
| **F2** | PWA 页面级数据面与聚合 API | 页面级 query/store + SSE/增量；TTL/ETag/SWR；分页/虚拟滚动；Dashboard/Agents/Sandbox health 聚合端点；旧数据不覆盖新页面（§7.1 P0/P1） | P1 | F1 | 图谱/遥测/状态等新面板可直接复用；大列表不卡/内存有界 |
| **F3** | 模型代理配额默认值与清零 | 创建/转换/Team 路径默认无限；后端 0/null 规范化；已有 1000 capability 可“设为无限”（集成 D3）；本地 quota 与上游 429 区分（§7.2） | P1 | 无；清零入口依赖 D3 | 新 capability 不含 `maxRequests`；旧 sandbox 无需删除即可恢复 |
| **X** | 安全/审计与验证门禁 | 任务所有权、路径归属、跨 Team 后端校验、secret 脱敏、force 操作审计；P0 黄金路径 E2E + 故障注入 + 指标 | P0（贯穿） | 各主线 | 无越权路径；P0 场景全部在真实链路通过 |
| **P2** | 演进项 | 任务子目录预创建策略评估；受控跨 Session 历史查询；高级图谱能力 | P2 | 各自前置能力 | 单独评审，不阻塞 P0/P1 |

### 12.3 分阶段实施顺序与退出条件

#### Phase 0：契约冻结（先于所有跨端改动）

- 一次性冻结加法协议与数据形状：`TaskOrigin`、`TaskRef/TaskTerminalEnvelope`、`TurnDescriptor`、`WaitCorrelation`、`TaskPath`、`ApplyPlan/PreflightResult`、`AgentToolCallEvent` 扩展。
- 所有新字段可选、向后兼容；连接器与 PWA 在字段缺失时有明确 fallback。
- 明确单一写入口：取消只进 B1；等待只进 B2；挂载/镜像/配置变更只进 D3；任务头只由 A1/E1 生成。

#### Phase 1：P0 正确性止血（A/B/D 可并行）

并行轨道：
1. **任务身份与路由轨道**：A1 → A2、A3；A1 完成后即可接 E1、E2。
2. **执行控制与委派轨道**：B1 + B2 共同设计 → B3 → B4；C1 在 D1 挂载能力明确后接入（宿主路径元数据、权限校验与默认 `resultPath` 生成一并完成）。
3. **沙箱/共享轨道**：D1 与 D2 并行；D1 解决 DSH `/shared` 与旧镜像；D2 解除共享删除死锁。
4. **展示轨道**：E1、E2；依赖 A1（和 E2 依赖 B1 的终态事件）。
5. **横向门禁**：X 的权限/审计/E2E 随每个包同步补齐，不后置。

Phase 1 退出条件（全部满足才进入 P1）：
- [ ] 裸 `/cancel`、`/cancel <id>`、`/stop` 与 API cancel 走同一取消服务；运行中/等待审批/等待回复/mailbox turn 可在宽限期恢复，父任务级联子任务，终态幂等；后续新任务立即可跑，无需重启 sandbox。
- [ ] control-plane 重启与 sidecar 断连后自动回收孤儿 lease/session 并释放 barrier；`waiting_reply + task.report` 不再互锁；卡死 turn 有硬超时与无事件 watchdog。
- [ ] 两飞书话题共享同 Team/topic、PWA 与飞书混用、`/session new` 后派生子任务/审批/artifact、不同用户之间均不串窗/不越权；用户命令可管理自己的任务。
- [ ] DSH Worker 能把结果写入自己 rw 的 `/shared/.../tasks/<childTaskId>/`，Coordinator 可只读读取；旧 worker 镜像会被识别并阻止静默复用；仅写 `/outbox` artifact 不会误判 Team 交付成功。
- [ ] 已停止 sandbox 可 policy-only detach 并删除共享资源，不必删除 sandbox；`pendingRecreate` sandbox 不能直接启动旧容器。
- [ ] 所有用户可见终态消息首行带任务编号、完整 taskId 与标题；Worker 子任务原文不会无归属直出；同一结果不重复投递。

#### Phase 2：P1 能力补齐（依赖 Phase 1 稳定）

建议顺序：
1. **F1 → F2**：先治理 PWA 轮询/渲染并建立页面级数据面，后续图谱和遥测才有承载基础。
2. **B5/B6**：补齐 mailbox 中断、sidecar fencing 与运行态可见/取消入口。
3. **C2 → C3 → C4**：在 Phase 1 已完成的 C1 路径契约之上，补齐宿主工具遥测、阻塞等待、提示词与返回结构收口。
4. **D3 → D4**：先统一 Desired-State Reconciler/apply-settings，再做图谱“保存并应用”；跨 Team 后端约束随 D4 原子上线。
5. **E3 / F3**：任务详情与取消交互、模型代理默认无限与旧 capability 清零（清零复用 D3）。

Phase 2 退出条件：
- [ ] Coordinator 委派无需手拼 `resultPath`，不再用 `sleep` + `team_read_result` 轮询；默认返回 child taskId/title/seq/parent/root/resultPath。
- [ ] 工具调用按 `toolCallId` 去重统计准确；Task 详情可见有界摘要；模型无需自写 `tool_call_details.md`。
- [ ] 一次 apply-settings 可同时变更镜像/共享挂载/资源/runtime 策略/同族 proxy 配置，失败完整回滚；镜像 pin 更新和 quota 清零有显式入口。
- [ ] 图谱编辑进入草稿，“保存并应用”批量驱动真实挂载；部分失败可见可重试；跨 Team 仅 Coordinator↔Coordinator 只读且受后端强制约束。
- [ ] PWA 无全局 5s 500 任务快照、无重叠轮询/N+1；大列表与流式对话流畅，内存有界。
- [ ] 新创建路径与旧 capability 不再出现默认 1000 次请求限制；本地 quota 与上游 429 可区分。

#### Phase 3：P2 演进

- D5 网络模式族迁移与 sidecar 同步；
- 任务子目录是否由宿主预创建的专项评估（当前口径仍为宿主定路径、Worker 自建目录）；
- 受控跨 Session 历史查询能力；
- 高级图谱布局/跨 Team 治理能力。

### 12.4 对旧 §12 清单的处置说明

- 旧 P0 中的共享删除死锁、DSH `/shared`、target 路由、取消/恢复、终态头与子任务可见性，全部保留为 **Phase 1**。
- 旧 P0 中的“跨 Team 后端强制策略”调整为 **D4 原子交付（P1）**：该能力本身尚未上线，后端约束应与图谱/API 同批落地，避免在没有功能入口时单列一个不可验收的 P0。
- 旧 P1 中的“Host 路径生成与工具遥测”拆分：**权限校验与默认 `resultPath`（C1）提升到 P0**，因为它直接影响 Team 交付正确性；**工具遥测/阻塞等待/提示词收口（C2–C4）保留 P1**。
- 旧 P1 的 PWA 性能、apply-settings、图谱、模型代理默认无限全部保留，按 F1/F2 → D3 → D4 的顺序落地。
- 旧 P2 全部进入 Phase 3；未删除任何已有需求，只调整分组、依赖与优先级口径。

### 12.5 变更控制规则

1. **不允许新增状态旁路**：任何新入口若需要改任务状态、挂载、镜像或配额，必须接入 B1/B2/D3 之一。
2. **协议只做加法**：SHE 先发可选字段，连接器/PWA 在旧字段缺失时按回退规则工作；不得要求用户同时升级三端才能恢复基本功能。
3. **展示层无副作用**：任务头、状态词、折叠/去重只影响渲染，不写回 `result.md`、任务 transcript 或模型原文。
4. **失败必须结构化**：预检/取消/挂载/路径失败都返回机器可读 code + 可操作说明 + 当前实际状态，不能只返回字符串或让 UI 显示“成功”。
5. **安全边界不可用“方便”换**：不得取消 image pin 校验、不得绕过 Docker ro、不得让 Worker 跨 Team 直接挂载、不得向 Agent/PWA 暴露 provider secret。
6. **每次发布核对指标**：active turn/锁数、孤儿 lease 回收数、取消成功率、等待超时数、串窗事件数、共享交付失败数、PWA 请求数/内存趋势。

## 13. 验证清单

> 以下为按问题拆分的细节验收项；跨问题架构门禁与 Phase 退出条件以 §12.3 为准，统一架构口径见 §0.1。

### 问题 1
- [ ] 两飞书话题共享同一 Team/topic 时，Coordinator 子任务与审批不会串窗；
- [ ] PWA 发起任务不会显示到飞书窗口；
- [ ] `/session new` 后直接任务、子任务、artifact 均回当前话题。

### 问题 2
- [ ] 修复镜像 pin 后重跑一键同步，Coordinator 文件夹出现 1 rw + N-1 ro；
- [ ] 每个 Worker 文件夹出现 1 rw（自己）+ 1 ro（Coordinator）；
- [ ] 再次同步幂等、无多余 recreate。

### 问题 3
- [ ] 节点形状、集群背景、Team 名称、跨 Team 长虚线、Workspace 六边形符合规范；
- [ ] 添加 Agent → 点击两节点 → 确认连线流程可用；
- [ ] 一键 Team 共享自动铺开中心/边缘节点并连线；
- [ ] 跨 Team 非 Coordinator 连线在后端被拒绝。

### 问题 4
- [ ] Agent 可自行创建并使用 `/shared/.../tasks/<taskId>/`；
- [ ] `/home/agent` 下 `.codex` 与 `.local/state/she` 可被 sandbox 内进程读取（非权限拒绝）；
- [ ] 跨 Session 历史仍按设计隔离，除非显式打开受控能力。

### 问题 5（DSH 共享目录写入回归）
- [ ] 当前 DSH worker 镜像的 `sandbox-policy.additionalWritableRoots` 包含 `/outbox` 与 `/shared`；
- [ ] DSH Worker 可在自己的 rw 共享目录创建 `helloworld.txt` / `result.md`，Coordinator 可只读读取；
- [ ] DSH Worker 对 ro 共享目录写入被拒绝；
- [ ] `/outbox + task_publish_artifact` 不再被当作 Team 共享目录交接成功的替代；
- [ ] 旧 worker 镜像不会再被固定 tag 静默复用，旧 sandbox 会显示需重建并可在重建后通过测试。

### 问题 6（重建/设置变更）
- [ ] 同镜像重建与换新镜像重建在 UI/结果中明确区分；只有新 image 才更新 sidecar/harness；
- [ ] 一次“应用设置”可同时变更 harness/image、系统共享文件夹、资源；持久数据不丢；
- [ ] proxy 配置可在不删除 sandbox 的情况下更新，网络模式族切换可回滚且无孤儿 sidecar/network；
- [ ] 旧 AgentSession 在 harness 版本变化后不会被错误 resume；
- [ ] 任何失败场景均完整回滚到旧容器/旧 spec/旧 capability。

### 问题 7（解除绑定、一键停止与删除共享区）
- [ ] 批量操作区在“批量重启/重建”旁提供“批量停止 sandbox”，遵守 skip/wait/force busy 策略与审计；
- [ ] 旧 sandbox 即使 image pin 漂移/重启无效，也能在停止后执行“仅解除策略挂载并移除旧容器”，保留 sandbox 记录与 `/home/agent` 等数据，标记 `pendingRecreate`；
- [ ] 解除全部绑定后可以删除共享文件夹/资源，不必删除 sandbox；
- [ ] `pendingRecreate` sandbox 在再次 `start` 前必须重建，不能直接启动引用已删除资源的旧容器；
- [ ] 重启按钮不再被当作 image pin 漂移的修复方式；错误界面给出“使用当前镜像并重建”或“停止后仅解除”选项。

### 问题 8（自动 personal folder、图谱连线切换与保存应用）
- [ ] 新版 dev 自动创建的 `agent-*` personal folders 在图谱中明确显示并标注“系统自动”，无需用户手动创建；
- [ ] 图谱中手动创建的 `shr-*`/自定义 workspace 仍用空心正六边形表示，与 personal folder 图元区分；
- [ ] 对已存在的手动连线，点击第一节点再点第二节点进入“待删除”，再次点击可撤销；Team 星型派生边不直接删除，而是引导到移出成员/更换 Coordinator 等源操作；
- [ ] 所有编辑先进入草稿，不立即修改后端；
- [ ] 点击“保存并应用”后一次性校验并批量停止/重建受影响 sandbox，使共享挂载真实生效；未受影响 sandbox 不变；
- [ ] 系统自动 personal folder 可查看详情、上传、管理额外 share2x/展示名；删除保护为“Team/Agent 仍存在时不可删除”。

### 问题 9（PWA 页面卡顿）
- [ ] 非 Dashboard 页面不再每 5s 拉 `/v1/snapshot`（500 条任务）；全局仅做低频 health 或 SSE；
- [ ] Tasks/Gateway/Sandboxes/Agents/Dashboard 无重复或重叠轮询；隐藏 tab 暂停；N+1 聚合；
- [ ] Sandboxes 的 model-proxy health 缓存/懒加载，服务端不再每次轮询都做 capability 列表 + docker exec；
- [ ] 查询缓存 TTL 提升或支持 stale-while-revalidate/ETag，轮询不再必打网络；
- [ ] SharedWorkspace/Tasks/Teams/Sandboxes 大列表分页或虚拟化，无 O(workspaces × agents) checkbox DOM；
- [ ] ChatPage 流式 delta 合并更新、O(1) 消息定位、滚动节流，`seenEvents`/消息有界；
- [ ] sidebar 去掉全高 backdrop-filter blur，降低合成开销；
- [ ] DevTools 采样确认典型页面流畅、内存不持续增长。

### 问题 10（模型代理限流与默认无限）
- [ ] Sandboxes 创建、转换和 TeamAgentCreatePanel 默认 `maxRequests` 为无限（0/省略），不再硬编码 1000；
- [ ] `maxTotalTokens`/`maxEstimatedCostUsd` 保持默认无限，界面统一标示 0=无限；
- [ ] 后端将 `undefined | null | 0` 统一视为无限，capability 中不持久化上限；
- [ ] 已有 `maxRequests=1000` 的旧 sandbox/capability 可在不删除 sandbox 的前提下清除上限并立即恢复请求；
- [ ] 本地 quota 429 与上游 provider 429 可区分，前者提供“设为无限”修复入口；
- [ ] 显式有限配额仍正常生效并返回清晰 `model_proxy_quota_exceeded`。

### 问题 11（`/cancel` 与 Gateway 命令审计）
- [ ] Connector 入站 `rawCommand` 原样到达 SHE；裸 `/cancel` 与 `/cancel <task-id>` 均可取消当前会话自己的活跃任务；
- [ ] 取消运行中任务时 runtime 收到 `session/cancel`，active wait/审批在宽限期内结束，per-AgentSession 锁释放，后续任务可立即执行；
- [ ] 取消 `waiting_approval` 任务时挂起权限请求收到 cancel/reject，不等到 5 分钟过期或 30 分钟 prompt 超时；
- [ ] 取消 Coordinator 根任务时按策略取消非终态子任务，子任务不再回灌 task.report；
- [ ] 对终态任务再次 `/cancel` 返回幂等说明，不暴露 `invalid_transition`；
- [ ] User Connector 可 `/list`、`/status`、`/stop`、`/cancel` 自己的任务，且不能操作其他用户任务；
- [ ] `/submit`、`/approve`、`/reject`、`/agent new` 裸命令返回 Usage；`/help` 不因 route 解析异常而失效；
- [ ] taskId 参数去反引号/首尾空白/多 token 校验生效。

### 问题 12（Coordinator 阻塞与自动恢复）
- [ ] Gateway `/cancel` 与 API cancel 走同一生命周期实现，均触发 runtime abort、wait settle、锁释放；
- [ ] TaskRunner 与 mailbox turn 具有可配置 turnTimeoutMs / noEventTimeoutMs，超时后任务进入明确失败/待处理状态并释放锁/lease；
- [ ] Coordinator `waiting_reply` 期间收到 Worker 自动 `task.report` 时 wait 自动 resolve 或 report 正常投递，不再互锁到 5 分钟超时；
- [ ] control-plane 重启遗留的 dispatching/running task 与 lease 在启动时被回收或标记 needs_attention；
- [ ] busy/starting 的 AgentSession 在进程重启或 sidecar generation 变化后能自动校准，不永久占位；
- [ ] 卡住的 mailbox turn 可通过中断/超时恢复，不需要重启 sandbox；
- [ ] PWA/Gateway `/status` 可看到当前活跃 turn 来源、taskId、开始时间、最后事件、等待类型与取消入口；
- [ ] 连续 20 次 task/report/cancel 压测无锁泄漏、无重复 prompt、无重复 task.report。

### 问题 13（工具调用、双 Task ID 与共享目录命名）
- [ ] 默认委派时 Worker 结果落在 `<workerShared>/projects/<workspaceId>/tasks/<childTaskId>/result.md`，不出现 parent taskId 作为 Worker 目录名；
- [ ] `team_delegate_task` 返回 child taskId/title/seq/parentTaskId/rootTaskId/resultPath；Coordinator 可直接使用，无需拼路径；
- [ ] 传入 Coordinator 自己的目录、只读挂载或未挂载共享资源作为 Worker `resultPath` 时，在任务创建前被拒绝并给出实际可写路径；
- [ ] `AgentToolCallEvent` 带 `toolCallId`；一次 ACP 工具调用的 `tool_call` + 多次 `tool_call_update` 在 host 统计中只算 1 次、transcript 只显示 1 条；
- [ ] 工具调用摘要包含 total/completed/failed/byTool/duration，可通过 Task 详情与 `team_read_result`（可选明细）读取，且输出有界、不含 secret/原文参数；
- [ ] Coordinator 委派后可通过 host 阻塞等待或 task.report 获得结果，无需 `exec_command sleep` + 循环 `team_read_result`；
- [ ] Worker 不再必须自写 `execution_log.md` / `tool_call_details.md` 来满足管理侧观测。

### 问题 14（Worker 完成回执与任务编号/标题）
- [ ] 所有用户可见终态消息首行采用 `任务已完成 · 任务编号 #<seq> · task <taskId> · <title>`（失败/取消等使用对应状态词）；
- [ ] 任务未显式设置 title 时，宿主自动从请求派生并持久化，展示中不出现无标题的“任务已完成”；
- [ ] Feishu/钉钉状态卡标题包含 seq + title，正文/消息含完整 taskId；PWA 终态提示同格式；
- [ ] 头部只在展示层添加，幂等不重复，不修改 `result.md` 与 transcript 正文；
- [ ] `GatewayTaskEventBase` 及 task.completed/failed 携带 title/seq/parent/root/source 信息；task.completed 的 summary 非空有界；
- [ ] Worker 子任务原始最终文本不会无归属地直接进入用户会话；若展示则明确标注 Worker 与任务头，并默认折叠/去重；
- [ ] 子任务事件按 taskTargets/conversationKey/任务树路由，不再仅凭 topicId 回退到其他窗口；
- [ ] `task.report` 对 Coordinator 仍为紧凑指针，并一致包含任务编号、标题、resultPath。
