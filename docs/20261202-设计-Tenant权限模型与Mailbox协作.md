# 设计讨论稿：Scope、Secretary/Worker 分离与 Worker 公共池

> 日期：2026-12-02 ｜ 状态：讨论稿，待确认后拆分实施  
> 目标：简化 worker 权限模型，明确 owner/tenant/secretary 关系、公共 worker 池、任务设计与执行分离、mailbox 信息共享边界。  
> 关联：`docs/TOPIC-CENTRIC-MANAGEMENT-MODEL.md`、`docs/SANDBOX-BROKER.md`、`docs/AGENT-WORKER.md`

## 1. 结论摘要

本轮讨论收敛为以下方向：

1. **Secretary 和 Worker 分离**：
   - secretary 负责理解、设计、拆分和分配任务；
   - worker 是唯一实际执行者；
   - secretary 分配完任务立即回到会话，保持用户可继续对话。

2. **一个 sandbox 只运行一个 agent**：
   - secretary 有自己的 sandbox；
   - 每个 worker 有自己的 sandbox；
   - 不在一个 sandbox 内混放 secretary 和 worker。

3. **Worker 是公共池资源，不属于 tenant，也不作为 owner 专属资源**：
   - worker 可由 owner 管理；
   - 通过 `allowedTenantIds` 动态开放给 tenant；
   - 被开放的 tenant 都可以向该 worker 提交任务；
   - 同一 worker 形成共享任务队列。

4. **一个用户只需要一个 primary secretary**：
   - owner 有自己的 secretary；
   - 每个 tenant 用户有对应 tenant secretary；
   - 不同 tenant 不复用 secretary/session；
   - tenant 内是否每个用户一个 secretary，可配置，但默认按用户隔离。

5. **跨 tenant 的 session 绝不复用**：
   - worker 的镜像和执行能力可以共享；
   - session、workspace、memory、artifact 必须 tenant/task scoped；
   - 不允许 tenant A 的上下文进入 tenant B 的任务。

6. **Worker 不跨 scope 发信**：
   - worker 只向分配它的 secretary 返回 TaskResult、问题和状态；
   - 是否对外共享、是否继续安排新任务，由 secretary 和用户决定。

7. **Mailbox 用于信息共享，不用于任务执行**：
   - owner secretary ↔ tenant secretary 可进行 info/question/digest 通信；
   - 跨 scope 不通过 mailbox 直接派发任务；
   - 实际执行必须走 TaskSpec + Scheduler。

8. **Worker 访问权限动态变更**：
   - 可增加/减少开放给某 tenant 的 worker；
   - 撤销 grant 时取消该 tenant 在目标 worker 上的 queued/running 任务；
   - 变更需审计并通知 secretary/用户。

## 2. 维度拆分

### 2.1 Principal scope：谁在使用

```ts
type PrincipalScope =
  | { kind: 'owner' }
  | { kind: 'tenant'; tenantId: string }
```

- owner 只有一位；
- tenant 可以有多个；
- 每个 principal 属于一个 scope；
- tenant 用户不能变成 owner，也不能借用 owner session。

### 2.2 Agent role：agent 做什么

```ts
type AgentRole = 'secretary' | 'worker'
```

- `secretary`：面向用户，负责任务设计和调度，不执行具体任务；
- `worker`：执行任务，返回结构化结果，不直接面向用户。

### 2.3 Agent scope：agent 属于谁

```ts
type AgentScope =
  | { kind: 'owner' }
  | { kind: 'tenant'; tenantId: string }
  | { kind: 'shared' }       // 仅 worker 使用
```

建议约束：

- secretary 的 scope 只能是 owner 或 tenant；
- public worker 的 scope 是 shared；
- worker 由 owner 管理，但不归属于 owner 的业务数据；
- 如未来需要 tenant 私有 worker，再单独增加 tenant-owned worker 模式，不复用 shared worker 的数据面。

### 2.4 WorkerAccessPolicy：谁能使用 public worker

不再使用复杂的 per-agent 三勾选。  
建议把“动态 access”实现为 worker 上的访问策略：

```ts
interface WorkerAccessPolicy {
  allowedTenantIds: readonly string[]
  ownerUsable: boolean
  maxConcurrentTasks: number
  maxConcurrentTasksPerTenant?: number
  maxQueuedTasks?: number
  allowedCapabilities?: readonly string[]
  updatedByPrincipalId: string
  updatedAt: number
}
```

说明：

- `allowedTenantIds` 就是最简单的“开放给哪些 tenant”；
- 默认空数组，表示不向任何 tenant 开放；
- owner 可以动态增加/删除 tenant id；
- 同一 worker 被多个 tenant 共享时，共享的是 worker 的执行能力和队列，不是数据；
- 如果后续需要每个 tenant 独立配额、过期时间、审计原因，再引入 `WorkerTenantGrant` 明细表；
- 不建议第一版就做复杂 grant 对象，先用 worker access policy + 审计即可。

#### WorkerGrant 粒度说明

这里所谓 grant 不是第三层 agent，也不是“每个 agent 单独建一条专线”。

它只是：

```text
tenant-a 是否被允许向 worker-w1 提交任务
```

最小粒度就是：

```text
一个 tenant + 一个 worker
```

第一版甚至可以直接放在 worker 上：

```json
{
  "workerAgentId": "shared:worker-w1",
  "allowedTenantIds": ["tenant-a"],
  "maxConcurrentTasks": 2
}
```

后续如果有需要，再扩展为：

```text
tenant-a 对 worker-w1 的权限 = 提交任务 + 查看状态 + 读取 artifact
tenant-b 对 worker-w1 的权限 = 只读状态，不可提交
```

但第一版不需要这么复杂。

## 2.5 Tenant 与 User 的关系

当前讨论中有一个概念需要固定：

```text
Tenant = 隔离/计费/配额边界
User   = 具体外部身份（Feishu open_id 等）
Secretary = 每个 user 的 primary agent
```

推荐不要把 tenant 直接等同于 user，但第一版可以强制 1 tenant = 1 user：

```text
tenant-a
  └─ principal user-a
      └─ secretary-a
          └─ topic/workspace
```

这样模型可以自然扩展为“一个 tenant 多个用户”，而不会在数据层制造两套概念：

```text
tenant-a
  ├─ user-a → secretary-a
  └─ user-b → secretary-b
```

每个用户独立 secretary 和 workspace 的实现方式：

```text
tenantId      = tenant-a
principalId   = user-a
secretaryId   = tenant-a/user-a/secretary
workspaceRoot = tenants/tenant-a/users/user-a/topics/<topicId>
```

如果第一版产品上把 tenant 等同于用户，也没有问题：创建 tenant 时自动创建一个 owner principal 即可。但代码中仍保留 `tenantId + principalId` 两层，不要用 tenantId 代替 user 身份。

### 2.5.1 第一版建议：Tenant = User（1:1）

为了降低第一版复杂度，建议把 tenant 和 user 做成 1:1：

```text
Tenant A = User A
  ├─ 一个 Feishu bot / connection
  ├─ 一个 principal
  ├─ 一个 primary secretary sandbox
  ├─ 一个 workspace root
  └─ 一个 mailbox namespace
```

这时：

- tenant 是隔离/删除/备份的单位；
- user 是 Feishu 身份和可登录主体；
- 二者 ID 可以不同，但一一对应；
- 不存在多个 user 共用一个 secretary；
- 创建 tenant 时同时创建 user principal、secretary sandbox、workspace 根目录和 Feishu connection；
- 删除 tenant 时级联删除其 connection、secretary、workspace、topics、tasks、sessions、artifacts、mailbox 和 secret。

后续如果需要团队：

```text
Tenant A
  ├─ User A1 → Secretary A1 → workspace A1
  └─ User A2 → Secretary A2 → workspace A2
```

仍然保持一个 user 一个 secretary，不共享。

### 2.5.2 Sandbox 不“设置为 tenant 服务多个 user”

Sandbox 不直接面向多个 user。推荐：

- sandbox 属于某个 tenant/user；
- secretary sandbox 归属一个 principal；
- worker sandbox 属于公共池，但每次 TaskRun 只挂载/使用一个 tenant 的 task workspace；
- 即使未来 tenant 有多个 user，也不会让一个 secretary sandbox 同时服务多个 user。

创建顺序建议：

```text
1. 创建 tenant
2. 创建 tenant 的 owner principal
3. 创建/绑定 Feishu connection（一个 user 一个 bot）
4. 创建 secretary sandbox，记录 tenantId/principalId/agentId
5. 创建 workspace root:
   tenants/<tenantId>/users/<principalId>/topics/<topicId>/workspace
6. 创建 topic/session
7. 用户发消息后，由 SHE 根据 connection/open_id 找到 principal，再路由到 secretary
```

文件位置不能由 agent 自行猜：

- task/topic/workspace 路径由 control-plane 根据 `tenantId + principalId + topicId + taskId` 解析；
- broker 只把解析后的 task workspace 挂载/映射给 worker；
- worker 看到的是自己的 `/workspace`，即当前 task 的 scoped workspace；
- 不允许 worker 拿到宿主路径或其他 tenant/task 路径。

### 2.5.3 一个 Agent 连接多个 Bot 时，Workspace 由谁保证隔离

技术上，一个 agent 可以接收来自多个 Feishu/DingTalk/WeChat bot 的消息，但不建议把 workspace 隔离责任交给 agent 自己。

正确边界：

```text
多个 bot
  → 各自 connector
  → SHE gateway
  → 根据 (connectionId, externalUserId, chatId/threadId) 解析 principal/topic
  → 只给本次会话对应的 workspace
```

规则：

- 一个 bot 可以被多个 user 私聊，但第一版建议一个 user 一个 bot；
- 即使一个 agent 服务多个 bot，SHE 也必须为每个 bot/connection 绑定明确的 principal/tenant/topic；
- workspace 选择由 SHE 根据 binding 决定，不由 agent 自由选择；
- agent 不能拿到多个 bot 的其他 workspace；
- 连接器的 App ID/key 不进入 agent workspace；
- 如果 agent 自己维护多 bot 会话，它至少只能看到 SHE 注入的当前会话上下文，不能访问其他会话目录。

结论：

> **agent 可以“有多个连接入口”，但 workspace 隔离必须由 SHE/connector binding 强制执行，不能依赖 agent 的设计自觉。**

### 2.5.4 Feishu Bot 配置放在哪里

虽然产品上可以理解成“一个 user 一个 sandbox 里的 agent”，但不建议把 Feishu App ID/Secret 直接交给 agent sandbox 内的 agent。

推荐：

```text
Connector 进程（feishu4dsh）在 sandbox 外，由 companion 管理
  ├─ 读取 tenant/user 对应的 0600 env
  ├─ 连接 Feishu
  └─ 通过 gateway.v1 连接 SHE
SHE 根据 connection 绑定找到 principal/secretary
secretary sandbox 只接收会话消息，不读取 App Secret
```

配置方式：

- PWA/CLI/CLI API 由用户填写 App ID/Secret；
- 写入 tenant connector 的 0600 env 文件；
- 写入后不回显 secret；
- companion 负责 start/stop/status/logs；
- agent sandbox 不挂载该 env 文件。

如果强行把 connector 放进 secretary sandbox：

- agent 和 connector 同一用户/容器，agent 可能读取 bot secret；
- 升级、重启、状态管理都耦合到 agent sandbox；
- 不推荐作为默认架构。

因此第一版建议：

```text
一个 tenant/user 一个 Feishu bot
  → tenant connector（sandbox 外）
  → SHE
  → 该 user 的 secretary sandbox
```

### 2.5.5 Sandbox 网络与 Agent 服务可见性

每个 sandbox 是独立容器/网络命名空间，因此：

- sandbox A 内的 `127.0.0.1:8080` 只属于 A 自己的 loopback；
- sandbox B 不能通过自己的 `127.0.0.1:8080` 访问 A；
- 默认情况下，不同 sandbox 之间不能通过 loopback 互通；
- model-proxy sandbox 使用 internal network，不发布 host TCP 端口，控制面通过 sidecar 的 host UDS 访问 agent HTTP API；
- 其他 sandbox 不应直接访问该 UDS。

如果 B 调用了 A 暴露的 HTTP 服务，A 的进程会以 A 的文件权限执行，这会产生 confused-deputy 风险。因此：

- 不让一个 agent 直接调用另一个 agent 的任意 HTTP 服务；
- 需要跨 agent 能力时，走 SHE 的 task/tool API；
- 如果确实需要暴露服务，必须用 scoped capability、只读接口和独立网络策略；
- 不允许一个 sandbox 通过该服务读取另一个 sandbox 的任意路径。

### 2.5.6 Sandbox 内 Agent 如何获得外部凭据

原则：**尽量不让 sandbox 看到原始凭据。**

不同凭据分别处理：

1. **Feishu bot App ID/Secret**  
   由 sandbox 外的 connector 持有。agent 不直接连接 Feishu，不读取该 secret。

2. **LLM API key**  
   由 host model-proxy / credential broker 持有；sandbox 只拿 placeholder、capability token 或内部 proxy URL。

3. **Git 凭据**  
   由 Git gateway 或 host credential broker 持有；agent 拿短期 scoped token 或通过 gateway push。

4. **其他第三方 API key**  
   优先使用 control-plane credential broker + sidecar；  
   sidecar 在转发时注入真实凭据，sandbox 只看到 opaque capability。

如果某个 agent 必须直接拿 secret（例如必须在容器内登录某个私有服务），需要明确标记为高风险，并使用：

- 短期 token；
- 项目/tenant scope；
- 只读或最小权限；
- 任务结束撤销；
- 不写日志、不回显；
- 审计。

不推荐把长期 secret 直接写到 agent 的 `/workspace`、`/home` 或 prompt。

### 2.5.7 Feishu4dsh + dsh 作为 Secretary 起点是否可行

连接器方向可行：

```text
Feishu
  ↔ feishu4dsh connector（sandbox 外，持有 App ID/Secret）
  ↔ gateway.v1
  ↔ SHE
  ↔ secretary agent（sandbox 内）
```

先把“安装方式”和“运行方式”区分开：

- sandbox 镜像中可以安装完整的 dsh 包/CLI；
- 当前问题不是“只装了 one-shot 版 dsh”，而是 SHE 的 dsh driver 以
  `headless one-shot` 方式调用它；
- 具体实现见 `apps/control-plane/src/agent-runtime/dsh-driver.ts`：它通过
  `broker.exec()` 执行 dsh 命令，并等待进程结束；
- 文档 `docs/AGENT-RUNTIME-RECIPES.md` 也把 dsh 标为
  “Chat/Task routable（headless one-shot；无原生 session resume）”。

因此：

```text
安装：完整 dsh 包/CLI
运行：SHE 每次通过 broker.exec 启动一个 one-shot 任务
```

为什么第一版是 one-shot：

1. 现有 broker 的 `exec()` 适合一次命令执行，不是长期进程/PTY 管理器；
2. one-shot 进程的生命周期清晰，失败隔离简单；
3. 不需要在 sandbox 内长期维护一个 dsh server 的健康、重启和日志；
4. dsh 当前没有稳定的 ACP/SDK 长连接 session transport；
5. 先验证 Feishu ↔ connector ↔ SHE ↔ dsh sandbox 的闭环成本最低。

如果正式做 resident secretary，需要新增：

```text
- dsh 长连接 server / ACP / SDK transport；
- sandbox 内长期运行的 dsh daemon（或受控 PTY）；
- broker 的进程/健康/日志/重启管理；
- host-side Unix socket tunnel；
- SHE 的 DshSessionDriver（session create/prompt/events/resume）；
- 会话持久化和恢复测试。
```

所以当前不是“dsh 不完整”，而是 **SHE 的 dsh 集成还停留在 one-shot driver**。  
正式 secretary 可以先选 OpenCode HTTP，或者补齐 dsh 的长期 session transport。

### 2.5.8 直接在 sandbox 内运行 dsh + feishu4dsh 的可行性

技术上可以做成一个 standalone appliance：

```text
sandbox
  ├─ full dsh host（长期运行）
  ├─ feishu4dsh plugin
  └─ Feishu WebSocket/Webhook
```

但这与 SHE 的集中式架构有冲突：

- Feishu App ID/Secret 必须进入 sandbox，违反外置 secret 边界；
- model-proxy internal network 不能直接访问 Feishu，需要额外 egress allowlist；
- sandbox 必须长期运行并维护 Feishu 长连接、重连、日志、升级；
- 没有 SHE 的 tenant/topic/task/session/worker 路由；
- 无法自然接入公共 worker pool、mailbox、审计和配额；
- 升级/迁移 agent 时要同时处理 bot 连接；
- prompt injection 可能直接获得 bot secret 并对外发消息。

如果只是做单用户独立 appliance，可以作为实验模式；  
如果目标是平台化 secretary/worker，推荐：

```text
Feishu bot
  → connector（sandbox 外）
  → SHE
  → dsh/OpenCode agent（sandbox 内）
```

sandbox 不是消息路由器，SHE 才是控制面。  
Bot 不应该直接连接某个 agent 进程；它应该连接 SHE，由 SHE 做 binding、路由和审计。

### 2.5.9 OpenCode、dsh、Hermes 的 runtime transport 对比

| Runtime | 当前 SHE 接入方式 | 是否长连接 | Session | 说明 |
|---|---|---|---|---|
| OpenCode | `opencode serve` HTTP daemon | 是 | 是 | SHE 通过 HTTP API 创建/恢复 session、prompt、轮询 message、表单和 interrupt |
| dsh | `dsh --profile headless "<job>"` | 否 | 逻辑 session，无原生 resume | 当前是 one-shot command；如提供 server/ACP/SDK 可改成长连接 |
| Hermes | ACP stdio server | 是（ACP 双向 JSON-RPC） | 是（取决于 ACP） | 当前 broker exec 无法维持长连接双向通道，因此 install-only |

OpenCode HTTP 服务不是普通网页 UI，而是 agent daemon：

```text
opencode serve --service --hostname 0.0.0.0 --port 4096
```

SHE 调用它的 REST API：

```text
POST /api/session                 创建 session
POST /api/session/:id/prompt      提交 prompt（异步）
GET  /api/session/:id/message     轮询消息/结果
GET  /api/session/:id/form        交互表单
POST /api/session/:id/interrupt   取消
```

model-proxy sandbox 中，broker 通过 sidecar 的 host UDS 隧道访问 OpenCode HTTP，不发布公网 TCP。

dsh web 如果只是人类浏览器 UI，不等价于稳定的 agent API。  
要用于 secretary，需要确认它是否提供：

- session create/resume；
- prompt 提交；
- 事件/消息 API；
- interrupt/cancel；
- 健康检查；
- 鉴权。

Hermes 的方向和 OpenCode 类似，但需要 broker 提供长期进程 + 双向 stdio/JSON-RPC transport，而不是当前一次性 `exec`。

### 2.5.10 dsh 长连接能力由 core 还是 plugin 提供

结论：通常是 core + plugin + broker/SHE 三层共同完成，不是单纯某一个插件能完全补齐。

```text
dsh core:
  session 生命周期、上下文、prompt 执行、事件、取消、持久化

dsh plugin / profile:
  暴露 transport（HTTP/UDS/stdio/ACP）、鉴权、健康检查、
  把外部请求映射到 dsh session API

broker/SHE:
  长期进程管理、host UDS tunnel、agent health/restart、
  DshSessionDriver、session 映射与恢复
```

可行性判断：

- 如果 dsh core/plugin API 已能创建、恢复 session 并流式提供事件，  
  可以写一个 `dsh-she-bridge` / ACP/HTTP plugin，通过 profile 加载；不需要改 dsh core。
- 如果 dsh 只有 headless one-shot 入口，没有可复用的 session server/API，  
  则需要 dsh core 或上游先提供长连接 session transport。
- 当前仓库没有可直接复用的 dsh 长连接桥插件；需要做一次技术 spike：
  1. 检查 dsh plugin/session API 与 dsh web 是否暴露稳定 session/prompt/event 接口；
  2. 做一个最小 bridge plugin，暴露 health/session create/prompt/events/cancel；
  3. broker 增加长期进程与双向 transport；
  4. SHE 增加 DshSessionDriver。

不建议把 `dsh web` 的浏览器 UI 当作 API；必须是稳定的 session/prompt/event 协议。

## 3. Secretary 设计

### 3.1 一个用户一个 primary secretary，不共享

已确认：tenant 内按用户分配 secretary，secretary 不共享。

```text
owner principal      → owner secretary
tenant-a user-a      → tenant-a secretary-a
tenant-a user-b      → tenant-a secretary-b
tenant-b user-c      → tenant-b secretary-c
```

规则：

- 每个用户只有一个 primary secretary；
- secretary 不跨用户共享；
- 每个 secretary 运行在独立 sandbox，一个 sandbox 一个 agent；
- secretary 不与其他 tenant/用户共享 session；
- secretary 可以保持长期会话，以便用户随时回来继续。

### 3.2 Secretary 不实际执行

Secretary 的职责：

- 理解用户需求；
- 设计任务；
- 选择需要的能力；
- 创建 TaskSpec；
- 请求 scheduler 选择 worker；
- 查看进度；
- 接收 worker 问题并询问用户；
- 汇总结果并回复用户；
- 决定是否创建后续任务。

Secretary 不应该：

- 直接修改用户 workspace；
- 直接运行项目构建/测试；
- 直接操作 Docker/broker；
- 直接连接 worker 的 session；
- 直接和别的 tenant 的 worker 通信。

### 3.2.1 Secretary sandbox 常驻

已确认：secretary sandbox 应常驻。

原因：

- 用户通过 Feishu/PWA 连接的是 SHE，路由到自己的 secretary；
- 如果 secretary 不在线，用户无法继续与同一会话的 agent 交互；
- secretary 需要保持 session/topic 上下文和收件能力。

要求：

- secretary sandbox 由 owner/companion 常驻监管；
- 崩溃后自动重启；
- session/topic/task 等业务状态持久化在控制面，不只存在 sandbox 内；
- 重启后能够恢复 secretary 的 conversation binding；
- secretary 不可用时，Feishu 侧应收到明确错误，而不是无响应。

### 3.3 Secretary 分配完就返回

任务提交后，secretary 应立即返回会话：

```text
secretary:
  "已创建任务 T123，当前排队/运行中。
   你可以继续和我讨论，也可以 /status T123 查看进度。"

用户继续对话
  → secretary 继续处理新需求
  → worker 完成后通过事件通知 secretary
  → secretary 在合适时机向用户汇总
```

用户不需要等待 worker 完工才能继续和 secretary 交流。  
这是“用户始终可联系”的关键。

### 3.4 Secretary 可向 Worker 提供什么

Secretary 可以自行决定提供工作所需的普通上下文，例如：

- 项目说明、需求、验收标准；
- 非敏感的配置文件；
- 仓库快照、git bundle、patch；
- 用户明确允许分享的文件；
- 之前任务的 result/artifact。

Secretary 不可以提供：

- Feishu/DingTalk/WeChat bot 的 App ID/Secret；
- LLM API key、model-proxy capability token；
- SHE token / broker token；
- 其他 tenant/user 的 workspace/session/mailbox；
- 部署机凭据、Docker socket、SSH key。

因此 secret 不应该进入 secretary 的工作区。  
连接器 secret 在 connector；模型 key 在 model-proxy/credential store；secretary 只拿非敏感任务上下文。

## 4. Worker 设计

### 4.1 公共 worker 池

```text
shared worker pool
  ├─ W1 (OpenCode, 2 cores, 2 slots)
  ├─ W2 (Qwen Code, 4 cores, 4 slots)
  ├─ W3 (dsh, 2 cores, 1 runtime session)
  └─ ...
```

W1/W2 可以被 owner 动态开放给某些 tenant：

```text
W1.allowedTenantIds = [tenant-a, tenant-b]
W2.allowedTenantIds = [tenant-a]
```

被开放的 tenant 都可以向 W1 提交任务，但每个任务仍带自己的 tenant/task 数据范围。

### 4.2 Worker 不拥有 tenant session

- worker 是执行资源，不是 tenant 的长期 agent；
- worker 的 AgentSession 必须带 `tenantId`、`taskId`；
- 不同 tenant 的 task 不能复用同一个 session；
- 同一 tenant 不同 task 默认也建议新 session，除非明确是同一任务的重试；
- worker 的长期记忆只能保留非敏感的运行能力信息，不能保留 tenant 对话/文件内容。

### 4.3 Worker 不跨 scope 发信

worker 只把结果发给：

- 分配它的 secretary；
- 或 control-plane 的 task 结果通道。

worker 不直接向 owner 或其他 tenant 发 mailbox。  
需要跨 scope 沟通时：

```text
worker → 本任务 secretary → secretary/用户决定是否共享
```

这样隐私和决定权留在 secretary + 用户一侧。

### 4.4 Worker 常驻、离线与升级

第一版 worker 采用常驻模式：

- worker sandbox 由 owner 创建并保持运行；
- owner 可以通过模板/命令一键创建 worker；
- worker 离线时，已有任务标记失败并通知 secretary/用户，不自动迁移到其他 worker；
- worker 故障不自动换机器，用户/secretary 可重新提交任务；
- 后续再扩展动态启停和故障迁移。

Worker 模板建议包含：

```text
runtime: opencode | qwen-code | dsh | ...
image
cpu / memory / pids
maxConcurrentTasks
capabilities
network mode (model-proxy 推荐)
workspace isolation mode
allowedTenantIds
```

升级策略需要区分：

- 镜像/agent 版本升级：创建新 generation worker，旧 worker 排空后替换；
- CPU/内存调整：需要重建容器，建议先停止接收新任务、等待运行中任务结束或显式取消；
- worker 名称保持稳定，内部 generation/version 变化；
- 升级失败可回滚到上一 generation。

### 4.5 Worker generation 升级窗口

已确认采用“暂停/排空 + 新 generation + 重新排队”的方式。

推荐流程：

```text
1. owner 发起 worker 升级
2. worker 进入 upgrading/draining 状态，不再接收新任务
3. 暂停当前 worker 的全部任务
4. 正在运行任务取消，并按策略重新入队（第一版可从头重做）
5. 保留队列中的任务顺序/优先级
6. 创建新 generation worker
7. 健康检查通过后恢复队列
8. 旧 generation 停止并保留回滚窗口
9. 失败则回滚旧 generation 并通知 owner/secretary
```

说明：

- 第一版升级时运行中任务不保证可续跑，默认重新排队从头执行；
- 如有 `TaskCheckpoint`，后续可支持从 checkpoint 续跑；
- 升级期间用户可见“worker 升级中，任务排队”；
- 取消/重做都应记录审计和通知 secretary。

## 5. Worker 并发与排队

### 5.1 并发上限由 owner 配置

已确认：worker 并发数由 owner 手动设置，不做自动按 CPU 核心数分配。

建议字段：

```ts
interface WorkerConcurrencyConfig {
  maxConcurrentTasks: number          // owner 配置的主开关
  maxConcurrentTasksPerTenant?: number
  maxQueuedTasks?: number
}
```

最终运行时可启动数量仍受安全上限约束：

```text
effectiveConcurrency =
  min(
    ownerConfiguredMaxConcurrentTasks,
    runtimeMaxConcurrentSessions,
    resourceSafetyLimit
  )
```

说明：

- `ownerConfiguredMaxConcurrentTasks` 是 owner 在 worker 管理页设置的值；
- `runtimeMaxConcurrentSessions` 由 runtime driver 声明，owner 不能超过 runtime 实际能力；
- `resourceSafetyLimit` 是 CPU/内存/PIDs 的安全保护，不是自动扩容策略；
- 第一版默认建议从 `1` 开始，确认 workspace/session 隔离后再调高；
- CPU 核数只作为 owner 设置时的参考提示，不直接决定并发数。

### 5.2 队列与公平性

每个 worker 一个任务队列：

```text
incoming tasks
  → 校验 tenant 是否在 allowedTenantIds
  → 校验能力、配额
  → 入队
  → 有空闲 slot 时启动
```

建议：

- 队列 FCFS + priority；
- 按 tenant 设置 `maxConcurrentTasksPerTenant`，避免一个 tenant 占满 worker；
- 同一 worker 多 tenant 时，按公平队列分配 slot；
- 超时/取消/失败进入明确的终态；
- worker 不可用时，任务回到队列或失败并通知 secretary。

### 5.3 任务提交立即返回

用户在 Feishu 中看到：

```text
已受理，任务 T123 正在排队/运行
```

而不是等待任务完成。  
worker 完成后，secretary 再发进度或结果。

### 5.4 Workspace 隔离的硬规则

这是 shared worker 的关键安全边界。

结论：

> **同一 sandbox 中的同一 Unix 用户下，单纯做 per-task 子目录不能防止 agent 删除其他 task 的目录。**

因为 worker agent 的 shell 仍然可以访问同一 sandbox 内的其他路径：

```text
/workspace/tasks/A
/workspace/tasks/B
```

Agent 没有 OS 级隔离时，理论上可以读取或删除 B。

因此建议第一版采用：

```text
1 worker = 1 active write task
```

并把 owner 配置的 `maxConcurrentTasks` 作为“调度上限”，但实际安全并发需要由 runtime/隔离模式决定：

```text
safeConcurrency =
  min(ownerConfiguredMaxConcurrentTasks, runtimeIsolationCapability)
```

第一版：

- 写任务默认 `safeConcurrency=1`；
- 只读任务可以另行评估是否允许并发；
- 队列中的任务等待当前任务结束；
- owner 调高并发前，必须确认 worker 的隔离模式支持。

后续如需真正并发，必须采用以下之一：

1. **per-task sandbox**：每个任务一个独立 sandbox/workspace（隔离最强，但资源消耗高）；
2. **per-task OS 隔离**：独立用户 + mount namespace + 只挂载本 task workspace（实现复杂）；
3. **runtime 级隔离**：agent runtime 明确支持 per-session cwd/workspace 且禁止访问其他 task 根目录；
4. **只读/无写任务**：允许在只读输入上并发，写操作仍串行或进入单独 sandbox。

不建议只靠“约定 agent 不要删除别的目录”来保证安全。

### 5.5 优先级与抢占

第一版队列采用：

```text
FIFO（按提交时间）
  + priority（high/normal/low）
  + per-worker maxConcurrentTasks
```

优先级建议：

- 只用于排队顺序，不默认抢占正在运行的任务；
- 正在运行任务被抢占需要 checkpoint/取消协议，第一版不建议；
- 高优先级任务可以插队，但不能突破当前 worker 的安全并发；
- owner 可以调整 worker 的队列策略；
- 后续如需 preemption，只允许标记为 preemptible 的任务被抢占，并仍走 cancel/checkpoint 流程。

## 6. 任务设计与任务执行分离

```text
用户
  → secretary
      → 设计 TaskSpec
      → scheduler
          → 按 allowedTenantIds/capability/queue 选择 worker
          → worker 在 task-scoped sandbox/session 执行
          → TaskResult
      → secretary 汇总
  → 用户
```

### TaskSpec

```ts
interface TaskSpec {
  id: string
  tenantId: string
  topicId: string
  designerAgentId: string        // secretary
  originPrincipalId: string
  objective: string
  requiredCapabilities: readonly string[]
  requestedWorkerAgentId?: string
  constraints?: readonly string[]
  budget?: {
    maxEstimatedCostUsd?: number
    timeoutMs?: number
  }
}
```

### TaskRun

```ts
interface TaskRun {
  id: string
  taskSpecId: string
  executorAgentId: string        // worker
  sessionId: string
  sandboxName?: string
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'
  result?: TaskResult
}
```

约束：

- designer 必须是 secretary；
- executor 必须是 worker；
- scheduler 必须校验 worker 是否对 tenant 开放；
- worker 执行使用 tenant/task scoped session/workspace；
- 结果回到 secretary，不直接发外部用户。

## 6.1 Git/文件交付流程

你的思路是合理的：

```text
secretary 准备任务输入
  → 打包/快照到 worker inbox
  → worker 在 task workspace 内工作
  → worker 把 git 结果/产物写 outbox
  → worker 回结果给 secretary
  → secretary/审核者决定是否合并
```

但需要注意两个边界：

1. **不能直接把宿主机的 git worktree 挂给 worker**  
   worker 只能看到自己的 sandbox 和 task workspace。  
   推荐使用 git bundle、patch 或 archive 传入 inbox，而不是共享宿主 repo。

2. **合并/提交也是实际执行动作**  
   如果严格遵守“只有 worker 执行实际任务”，那么 secretary 只做审核/决策，真正的 merge/test/commit 应交给一个受控的 integration worker，或由 control-plane 的专用 integration service 执行。  
   不要让 secretary 直接操作宿主 repo。

推荐流程：

```text
authoritative repo（tenant 存储）
  → secretary 创建 task snapshot / git bundle
  → broker 写入 worker inbox
  → worker 在 task workspace 中修改
  → worker 输出 git bundle/patch + result manifest + artifacts 到 outbox
  → proprietary control-plane 收集
  → secretary 审核 diff / 结果
  → integration worker 在隔离 workspace 中 apply/merge/test
  → 审核通过后由 integration worker 提交到租户仓库
  → secretary 向用户汇报
```

Git 方案建议：

- 大仓库：使用 `git bundle` 或增量 patch，避免整仓 tar；
- 小任务：使用 patch/diff；
- 每个 task 唯一分支/提交基线，禁止多个 task 共用同一 writable worktree；
- worker 输出必须包含 base commit、commit/branch、diff、测试结果和 artifact 清单；
- worker 只能读取本 task 的 inbox，只能写本 task 的 outbox；
- inbox 内容不可变，outbox 写入建议 temp + rename + manifest；
- 文件传输需要 sha256、大小限制、路径/压缩包逃逸校验。

## 6.2 Integration Worker 的隔离

一个全局共享的 integration worker 能看到所有项目，这确实是风险，不建议。

推荐三种方案，按隔离强度：

### 方案 A：项目级 integration worker（推荐第一版）

```text
project P1 → integration worker I1
project P2 → integration worker I2
```

- I1 只挂载/接收 P1 的 repo snapshot；
- I2 只处理 P2；
- worker 模板可以相同，但数据面隔离；
- 每个 integration worker 同时只处理一个写任务；
- 能 merge/test/commit 但只接触本项目。

适合项目数量可控、需要持续集成的情况。

### 方案 B：每个 integration 任务创建临时 sandbox（隔离最强）

```text
task run
  → 创建 integration sandbox
  → 只挂载/复制本项目 repo snapshot
  → merge/test/commit
  → destroy sandbox
```

优点：

- 不留下跨项目缓存；
- 失败即销毁；
- 不受上一个任务残留影响。

缺点：

- 启动成本更高；
- 需要项目 checkout 和依赖缓存策略。

### 方案 C：secretary 直接 merge/commit

技术上可行，但有明显问题：

- 违反“secretary 不执行实际任务”的角色分离；
- secretary 获得仓库写权限；
- 审计上无法区分“设计决策”和“执行动作”；
- 如果 secretary 是用户私有且只访问自己的项目，风险相对低，但模型会变得不一致。

因此建议：

> **secretary 负责审核 diff、决定是否合并；实际 merge/test/commit 由项目级或临时 integration worker 执行。**

如果资源紧张，可以让同一个 worker 镜像/模板轮流创建不同项目 integration worker，但每次只开放一个项目的数据面。

## 6.2.1 工作循环中的角色拆分

可以把完整工作循环拆成四个角色：

```text
secretary  设计任务、审核结果、与用户沟通
worker     实现任务、产出 patch/bundle/artifact
integrator 在隔离 repo 中 apply/merge/rebase/test
committer  将验证后的候选提交推送到远端/创建 PR/合并
```

其中：

- `integrator` 和 `committer` 可以由同一个 worker 兼任，但权限要分开考虑；
- worker 只负责实现，不直接 push 主分支；
- secretary 不直接操作仓库，只做审核和决策；
- committer 需要受控的仓库凭据，最好由 control-plane Git gateway 或短期 token 完成；
- integrator 只能接触当前项目/任务的 repo 数据。

### Git 凭据边界

如果 secretary sandbox 里配置了 git auth，**其他 sandbox 不会自动拥有该登录状态**。  
除非把 credential 文件/ssh key 复制或挂载到其他 sandbox，而这正是要避免的。

建议：

- 不使用长期 `.git-credentials` 放在 agent sandbox；
- 仓库凭据由 host/control-plane 的 credential store 持有；
- integrator 通过短期、项目范围的 token 或 Git gateway 获取只读/写权限；
- committer 使用独立、受限、可撤销的 push token；
- 推送权限与任务/tenant/project 绑定；
- 所有 push/merge 记录审计；
- worker/secretary 的普通工作区不包含远端凭据。

### 推荐集成流程

```text
secretary 创建 worker task
  → worker 在 task workspace 实现
  → worker 输出 patch/git bundle/artifact 到 outbox
  → secretary 创建 integration task
  → integrator 仅读取该 source task 的 outbox/artifact
  → 在隔离 repo 中 apply/merge/test
  → 输出 integration bundle + test report + candidate commit
  → secretary 审核
  → committer 推送/创建 PR/合并
  → secretary 向用户汇报
```

注意：integrator 不应该拥有“读取所有 worker inbox/outbox”的全局权限。  
它应只接收被明确传入的 source task 产物，权限粒度是 task，而不是整个 worker 池。

## 6.3 Worker 不等待 Secretary 输入

已确认：worker 不在运行中无限等待用户。

推荐流程：

```text
worker 缺少信息/需要用户决定
  → 将问题写入 outbox: task.input_required
  → worker 结束本次 TaskRun（或安全暂停）
  → secretary 收到通知
  → secretary 精简为一条用户可回答的问题
  → 用户回答
  → secretary 创建续跑任务（携带原 task artifacts/checkpoint）
```

规则：

- worker 不阻塞在“等待回复”状态占用 worker slot；
- 任务状态可以标记为 `input_required`，但运行进程应尽快释放；
- 用户不回复超过 TTL，secretary 可标记 `abandoned`；
- 续跑使用新的 TaskRun，但关联原 TaskSpec 和 checkpoint；
- secretary 可以自行决定普通上下文，不把 bot/LLM secret 提供给 worker。

## 6.4 Model-proxy 与依赖安装

`model-proxy` sandbox 使用 internal network，只允许访问模型代理，没有普通公网 egress，因此：

- 不能直接 `pip install` / `npm install` 访问公网；
- 不能临时拉取任意依赖；
- 这是安全边界，不应为了效率随便放开。

建议通过以下方式解决依赖：

1. **预构建 worker 镜像**：按项目/技术栈预装常用 Python、Node、系统包；
2. **内部包缓存/镜像**：部署受控的 PyPI/npm 镜像或 wheelhouse，仅允许白名单包；
3. **依赖准备任务**：在受控 egress 的依赖构建环境生成 wheel/tarball，再作为 artifact 传入 model-proxy worker；
4. **项目级 lockfile + 预构建缓存**：worker 使用固定依赖集，不从公网随机安装。

不建议：

- 为了安装包直接给 worker 公网；
- 把长期 LLM key/仓库 token 放进 worker；
- 让 worker 从任意 URL 下载代码/依赖。

如需临时 egress，建议作为单独的“依赖准备/构建”任务，使用受控网络和审计，而不是修改正常 worker 的 model-proxy 网络模式。

## 6.5 Committer、短期 Token 与 Git Gateway

### 6.5.1 Secretary 能不能生成 token 给 committer？

技术上：

- 如果 secretary 持有的是 GitHub/GitLab 的长期 token 或 SSH key，它不能凭空生成新的 provider token；
- 如果使用 GitHub App / OAuth App，控制面可以按 installation 生成短期 token；
- 如果 secretary 只是持有长期凭据，再把凭据转给 committer，会造成 secret 在 agent 间流转，不推荐。

建议不要让 secretary 直接分发原始 git token。  
正确方式：

```text
secretary 提交 commit request
  → control-plane Git gateway 校验 tenant/project/task
  → Git gateway 使用 host 持有的 GitHub App/SSH key 生成短期令牌或直接代理 push
  → committer/integrator 只拿“提交能力”或短期 scoped token
  → token 不进入聊天、prompt、workspace、mailbox
```

如果确实需要把短期 token 给 committer sandbox：

- 由 control-plane 在任务启动时注入；
- 只对特定 repo/branch 有效；
- TTL 很短；
- 不可读回、不写日志；
- 任务结束立即撤销；
- 不允许 secretary 通过 mailbox 转发 token。

### 6.5.2 Git gateway 代理 push 是什么

Git gateway 是 SHE 控制面的一个受控服务，agent 不直接连接远端 Git，而是请求 gateway：

```text
committer/integrator
  → 提交 candidate commit/bundle/ref + tenant/project/task 证明
  → Git gateway
  → 用 host-held credential 推送到 GitHub/GitLab
  → 返回 push/PR 结果
```

好处：

- agent sandbox 内没有长期 Git 凭据；
- 所有 push 集中审计；
- 可以强制 branch protection、PR、review；
- 可限制 tenant/project/branch；
- 可统一处理 GitHub App / SSH key / deploy key。

推荐第一版采用 Git gateway 或至少 host-side credential injection，而不是让 secretary 分发 token。

## 6.6 Secretary 下载依赖并转发给 Worker

如果 secretary 默认有网络访问，可以让它帮助下载依赖，但不应让它任意 curl/下载。

建议做成受限能力：

```text
secretary 生成依赖请求
  → control-plane dependency tool
  → 受控 PyPI/npm mirror 或 allowlist URL
  → 下载/校验 sha256
  → 保存为 tenant artifact
  → 放入 worker inbox 的 wheels/tarballs
  → worker 离线安装：
      pip install --no-index --find-links /inbox/deps ...
      npm ci --offline ...
```

要求：

- 包名、版本、来源白名单；
- lockfile/hash 校验；
- 大文件限额；
- 不允许从任意 URL 下载；
- 不允许下载后由 secretary 执行；
- 依赖 artifact 带 tenant/task 归属；
- 依赖准备失败有结构化错误返回给 secretary。

这样 secretary 负责“获取和转发”，worker 仍只在 model-proxy 内部执行，不直接访问公网。

## 6.7 TTL 与 Checkpoint

### TTL

TTL = time-to-live，这里指：

> worker 发出 `input_required` 后，等待用户回答的最长时间。

例如：

```text
input_required_ttl = 24h
```

超过 TTL 后：

- task 标记 `abandoned`；
- worker slot 已释放；
- secretary 通知用户“任务因未收到回复已放弃”；
- artifacts/checkpoint 按保留策略处理。

### Checkpoint

Checkpoint 是任务可续跑所需的最小状态，不等于整个 sandbox 快照。例如：

```ts
interface TaskCheckpoint {
  taskId: string
  taskRunId: string
  baseCommit?: string
  headCommit?: string
  patchArtifactId?: string
  workspaceSnapshotRef?: string
  completedSteps?: string[]
  pendingQuestion?: string
  requiredInputs?: string[]
  createdAt: number
}
```

用途：

- worker 因缺少输入结束时保存；
- 用户回复后，secretary 创建新的 TaskRun；
- 新 worker 可从 patch/bundle/checkpoint 继续，而不是从零开始；
- 第一版可以先只保存 git bundle/patch + 说明，后续再增强 snapshot。

## 6.8 Git Gateway 现状与临时 Repo 挂载

### Git gateway 是否现成？

当前 SHE 没有现成的 Git gateway 实现。现有能力主要是：

- 宿主 credential / model-proxy；
- broker sandbox；
- agent runtime；
- 任务/artifact 体系。

因此 Git gateway 需要新开发，至少包括：

```text
POST /v1/git/commit-request
POST /v1/git/push
GET  /v1/git/status
```

或者用 CLI/内部服务实现等价能力。

### 临时 Repo 挂载怎么实现？

当前 Docker sandbox 的 host mount 是创建时固定的，运行中不能给常驻 integration worker 动态换挂载。可选方案：

#### 方案 A：文件传输 + workspace 内 clone（第一版推荐）

```text
secretary 把 repo bundle/patch 放入 integration worker inbox
  → integration worker 在 task workspace 内 clone/worktree
  → 完成后把 result bundle/patch 放 outbox
  → 清理 task workspace
```

优点：

- 不需要动态 Docker mount；
- 与现有 inbox/outbox 机制一致；
- 每个 task 有独立目录；
- 一个 user 一个 integration worker，跨 user 风险为零。

限制：

- 同一 integration worker 内，旧 task 目录如果未清理可能被后续任务看到；
- 需要严格串行 + 任务结束清理；
- 不是 OS 级隔离，只有逻辑隔离。

#### 方案 B：每个 integration task 创建临时 sandbox

```text
integration task
  → 创建临时 sandbox
  → 只挂载当前项目/task repo
  → merge/test
  → 收集结果
  → destroy
```

隔离最强，但启动成本高，不符合“integration worker 常驻”的第一版目标。

#### 方案 C：per-user 常驻 integration worker + 项目级 worktree

integration worker 内维护：

```text
/repos/<projectId>/main.git
/worktrees/<taskId>/
```

用 `git worktree` 创建每个 task 的工作树，任务结束删除 worktree 和 branch。  
该方案依赖 integration worker 的 workspace 清理纪律，仍需串行和审计。

建议第一版采用方案 A/C 的组合：

- integration worker 常驻；
- 每个 user 一个；
- 一次只处理一个 integration task；
- 输入通过 inbox/bundle 进入；
- 输出通过 outbox 返回；
- 任务结束清理 workspace；
- 后续需要更强隔离时升级为临时 sandbox。

### Testifier 角色

可以增加一个独立 `testifier`，但建议后置：

```text
worker 实现
  → testifier 验证/运行测试/审查 diff
  → 反馈给 worker 修改
  → 直至通过
  → integrator/committer push
```

优点：

- 验证与实现分离；
- 减少 worker 自测自签；
- 给用户更可信的结果。

代价：

- 多一个 agent/sandbox 和上下文传递；
- 需要定义测试输入、失败反馈格式、重试上限；
- 与 integration worker 的职责可能重叠。

第一版建议：

- integration worker 先承担 apply/test；
- secretary 审核 diff；
- worker 根据反馈修改；
- 后续再拆出独立 testifier。

## 6.9 Model-proxy 出站白名单与包安装

### 6.9.1 能否直接加到 model-proxy？

可以，但建议把它设计成一个**受控包/网络出口代理**，而不是给 sandbox 普通公网。

推荐结构：

```text
worker sandbox（internal network）
  → package egress sidecar / proxy（同 internal network）
  → allowlisted external package mirrors
```

sidecar 应支持：

- HTTPS CONNECT 代理或 HTTP 代理；
- 域名 allowlist；
- 仅允许包管理器访问指定 mirror；
- 禁止 IP 字面量、回环、私网地址、云 metadata 地址；
- 请求大小、下载大小、超时、并发限制；
- 主机名与 TLS SNI 校验；
- 审计下载域名、字节数、退出码；
- 不需要给 sandbox 提供任意公网 DNS。

容器内设置：

```bash
PIP_INDEX_URL=https://mirror.example/simple
UV_DEFAULT_INDEX=https://mirror.example/simple
npm_config_registry=https://registry.npmmirror.com
HTTP_PROXY=http://package-proxy.internal:port
HTTPS_PROXY=http://package-proxy.internal:port
```

国内镜像可选：

- PyPI：清华 TUNA、阿里云、USTC、腾讯云等；
- npm：npmmirror；
- uv：复用 PyPI index，Python 解释器建议预装镜像，避免运行时下载；
- apt/yum：建议镜像预构建，不建议 worker 运行时安装系统包。

### 6.9.2 更安全的替代方案

即使有 allowlist，也不建议让所有 worker 随时安装依赖。

优先顺序：

1. **预构建镜像**：项目常用 Python/Node/uv 依赖预先安装；
2. **内部镜像/wheelhouse**：受控包缓存；
3. **Secretary 代下载**：生成依赖 artifact 后放入 worker inbox；
4. **allowlist 包代理**：只在需要临时包时开启；
5. **普通公网**：默认关闭。

建议 package egress 配置由 owner 控制，按 tenant/worker 授权，并记录审计。

### 6.9.3 为什么不能让 sandbox 任意联网

- 防止 prompt injection 把 tenant 数据发到外部；
- 防止 agent 下载任意恶意包；
- 防止访问云 metadata/内网服务；
- 保持 model-proxy 的凭据隔离；
- 便于成本和带宽控制。

因此“网络白名单”是合理的，但必须由受控代理执行，而不是简单给 Docker bridge/egress。

## 7. 跨 tenant session 与隐私

明确规则：

- session 带 `tenantId`；
- tenant A 的 session 不能被 tenant B 复用；
- shared worker 的镜像可以在多个 tenant 间共用；
- shared worker 的 workspace、home、cache、inbox/outbox、artifact、memory 不能跨 tenant 复用；
- 任务结束后，worker 的临时 workspace 应按策略清理或归档到 tenant 自己的 artifact store；
- owner 默认不能读取 tenant session 内容；
- 所有跨 tenant 访问返回 `not_found`，避免泄漏存在性。

## 8. Mailbox 边界

### 8.1 两类通道

```text
任务通道：
  secretary → scheduler → worker → TaskResult → secretary

Mailbox：
  secretary ↔ secretary（跨 scope 信息共享）
```

### 8.2 跨 scope mailbox 允许的内容

```text
info.share
info.request
question
answer
digest
status
```

不允许：

```text
task.assign
worker.invoke
跨 scope 直接执行任务
```

如果 owner 想让 tenant worker 执行任务，必须走：

```text
WorkerAccessPolicy（worker 对 tenant 开放）
  + TaskSpec
  + Scheduler
```

而不是 mailbox。

### 8.3 Worker mailbox

- worker 只与本任务 secretary 通信；
- worker 不直接跨 scope 发 mailbox；
- worker 的问题、结果、artifact 交给 secretary；
- secretary 再决定是否与用户或其他 secretary 共享；
- 任何跨 scope 信息共享需要明确授权和审计。

### 8.4 Agent 之间的通信是什么

这里的 agent-to-agent 通信不是“一个 agent 直接访问另一个 agent 的 HTTP 服务”，而是经 SHE 控制面的结构化消息。

分两类：

1. **任务通道**
   ```text
   secretary → TaskSpec
     → scheduler
     → worker
     → TaskResult/question
     → secretary
   ```
   用于任务分派、状态、结果、补充输入和取消。

2. **Mailbox 信息通道**
   ```text
   secretary ↔ secretary
   ```
   用于 info.share / question / answer / digest。
   跨 tenant 默认禁止；worker 不跨 scope 发 mailbox。

Agent 之间不直接共享 workspace、session、secret 或网络端口。  
它们看到的是 SHE 根据权限与 task/topic 上下文投影出来的有限消息和 artifact。

## 9. Worker 访问撤销

当 owner 从某 worker 的 `allowedTenantIds` 移除 tenant 时：

1. 立即拒绝该 tenant 的新任务提交；
2. 取消该 tenant 在该 worker 上 queued 的任务；
3. 对 running 任务发送取消信号：
   - 能安全中断则中断；
   - 不能立即中断则标记 `cancelling`，在安全点停止；
4. 已产生的 artifact 按数据保留策略处理；
5. 通知该 tenant 的 secretary 和用户；
6. 写审计：谁、何时、撤销了哪个 worker 对哪个 tenant 的访问、取消了哪些任务。

其他 tenant 在该 worker 上的任务不受影响。

## 10. Docker / sandbox 资源映射

每个 secretary/worker sandbox 需要：

```text
tenantId
scope
agentId
agentRole
taskId（worker 执行时）
```

Docker labels 建议：

```text
she.scope=owner|tenant|shared
she.tenant=<tenantId>
she.agent=<agentId>
she.agentRole=secretary|worker
she.task=<taskId>
```

路径：

```text
$SHE_HOME/
  owner/
    sandboxes/
      secretary-owner/
  tenants/
    tenant-a/
      sandboxes/
        secretary-a/
        workers/          # 如果 worker 数据面在 tenant 侧临时挂载
      workspaces/
      secrets/
```

公共 worker 的容器和镜像可以是共享池，但 task 运行时的 workspace/artifact 数据必须落到对应 tenant 命名空间。

## 11. UI 设计

### Worker 管理页

- worker 名称、runtime、能力、CPU/内存；
- 当前并发/队列；
- `allowedTenantIds` 列表，可增删；
- `maxConcurrentTasks`、`maxConcurrentTasksPerTenant`；
- 状态、日志、最近任务；
- 撤销访问时展示将取消的任务。

### Secretary 管理页

- 所属 owner/tenant；
- 绑定的 principal；
- 会话数、运行状态；
- 任务设计历史；
- 不显示其他 tenant 的 session/topic/task。

### 用户界面

- 用户只看到自己的 secretary；
- 不直接看到 worker 池；
- 任务进度由 secretary 汇总；
- 高级用户可通过受控命令查看任务状态，但不能直接管理 worker。

## 12. 实施顺序

### P0：Scope 与访问策略底座

- Principal scope；
- Agent scope/role；
- WorkerAccessPolicy；
- secretary/worker 角色约束；
- one-user-one-secretary 映射；
- owner 可配置 worker 并发；
- sandbox 标签与路径命名空间；
- 后端统一授权校验。

### P1：Secretary 与 Worker 分离

- 一个 sandbox 一个 agent；
- secretary 任务设计、worker 执行；
- TaskSpec/TaskRun；
- worker 队列与并发控制；
- 任务异步结果回到 secretary；
- secretary 立即返回会话。

### P2：公共 Worker 池

- worker 能力/并发/队列；
- allowedTenantIds 动态开放；
- per-tenant 并发上限；
- 撤销访问取消任务；
- 审计和通知。

### P3：Mailbox

- secretary 之间跨 scope 信息共享；
- worker 只与本任务 secretary 通信；
- mailbox 消息类型限制；
- 事件驱动唤醒；
- digest/轮询作为补偿。

## 13. 验收不变量

- [ ] 一个 sandbox 只有一个 agent；
- [ ] secretary 不执行实际任务；
- [ ] worker 不直接连接 Feishu 用户；
- [ ] worker 是公共资源，不归 tenant 所有；
- [ ] tenant 只能使用 allowedTenantIds 中包含自己的 worker；
- [ ] 同一 worker 可被多个 tenant 排队使用；
- [ ] worker 并发不超过配置/CPU/runtime 上限；
- [ ] 跨 tenant 的 session/workspace/memory 不得复用；
- [ ] worker 只向 secretary 回结果，不跨 scope 发信；
- [ ] 跨 scope mailbox 只能发信息，不直接发任务；
- [ ] 撤销 worker 访问后新任务拒绝、旧任务取消；
- [ ] owner 不能使用 tenant secretary，tenant 不能使用 owner secretary；
- [ ] 所有授权和资源操作可审计。

## 14. 已确认事项

- [x] Tenant 内每个用户一个 primary secretary，secretary 不共享；
- [x] Worker 并发数由 owner 配置，第一版默认从 1 开始；
- [x] Worker 是公共池资源，不归 tenant 所有；
- [x] Worker 通过 `allowedTenantIds` 动态开放给 tenant；
- [x] 跨 tenant 的 session 不复用；
- [x] Worker 不跨 scope 发信，只向分配它的 secretary 返回结果；
- [x] 撤销 worker 访问会取消该 tenant 在该 worker 上的排队/运行任务。

## 15. 仍需讨论的问题

已确认：

- [x] tenant 内一个用户一个 primary secretary，不共享；
- [x] secretary sandbox 常驻；
- [x] worker 常驻，离线任务失败并通知，不自动迁移；
- [x] worker 并发由 owner 配置，第一版安全并发按隔离能力钳制；
- [x] 写任务默认 1 worker 同时 1 个；
- [x] 队列先 FIFO + priority；运行中任务默认不抢占；
- [x] 第一版 tenant = user（1:1），一个 user 一个 bot，一个 secretary，一个 workspace root；
- [x] 删除 tenant 时级联删除其全部关联资源；
- [x] worker 升级采用新 generation 迁移，不原地改运行中容器；
- [x] integration worker 不全局共享，按 project/tenant 隔离；
- [x] file 不跨 scope 共享，统一经 secretary；
- [x] integration worker 常驻；owner 创建或用户申请后由 owner 批准；
- [x] integrator/committer 可以拆分；git 凭据不进入 agent sandbox；
- [x] worker 不等待输入，input_required 后结束/暂停本次 TaskRun；
- [x] secretary 可取消 worker 正在运行的任务；
- [x] model-proxy worker 通过预构建镜像/内部包缓存解决依赖，不直接放开公网；
- [x] 多 bot 场景由 SHE binding 强制隔离 workspace，不依赖 agent 自觉；
- [x] 一个 user 一个 integration worker；
- [x] integration worker 升级时暂停全部任务，排队到新 generation；
- [x] Git 凭据不通过 secretary 原样转交，优先 Git gateway/短期 scoped token；
- [x] secretary 可协助下载依赖，但通过受控依赖工具/白名单 mirror；
- [x] worker input_required 有 TTL，checkpoint 用于续跑；
- [x] tenant 删除默认不保留数据；
- [x] owner 不查看 tenant workspace/session 内容；
- [x] 每个 sandbox 网络独立，其他 sandbox 不能通过自己的 127.0.0.1 访问；
- [x] agent 不直接持有 Feishu/LLM/Git 长期 secret，使用 connector/model-proxy/Git gateway；
- [x] Git gateway 当前不存在，需要新建；
- [x] 临时 repo 第一版通过 inbox/outbox + per-task worktree，不依赖动态 Docker mount；
- [x] testifier 作为后续独立角色，第一版由 integration worker + secretary 审核承担；
- [x] Feishu App ID/Secret 由 sandbox 外 connector 持有，agent 不读取原始 secret；
- [x] feishu4dsh + dsh 可做链路验证，但 dsh 当前是 one-shot，不是天然 resident secretary；
- [x] model-proxy 可增加受控 package egress allowlist，但不能直接开放普通公网。

仍需讨论：

1. 正式常驻 secretary 的 runtime 选型：OpenCode HTTP，还是先补 dsh ACP/SDK 长连接。
2. 真正允许并发时采用哪种隔离：per-task sandbox、per-task OS namespace，还是 runtime per-session workspace？这是后续提高 worker 并发的硬前提。
3. Integration worker 的 repo 生命周期：第一版采用持久 worktree + 任务结束清理，还是每个 integration task 临时 sandbox。
4. Git gateway 的具体实现：GitHub App、GitLab OAuth、SSH deploy key，还是 host-side credential broker。
5. Package egress proxy 的 allowlist：PyPI/npm 国内镜像域名、是否允许 uv python 下载、是否允许 apt。
6. Secretary 代下载依赖的 artifact 流程和缓存策略。
7. Testifier 是否进入第二版，以及 testifier 与 integration worker 的职责边界。
8. Worker `input_required` 的 TTL 默认值、secretary 可自动决定的范围、续跑 checkpoint 的格式。
9. Worker generation 升级窗口的默认时长和回滚策略。
10. 一个 user 一个 bot 的 Feishu allowlist/身份绑定。
11. Tenant 删除后的审计元数据是否保留。
12. Feishu connector 的 secret 存储、连接实例管理、升级和多 bot 状态管理。
