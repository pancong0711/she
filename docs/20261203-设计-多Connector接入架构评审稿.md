# 设计评审稿：多 Connector 接入架构

> 日期：2026-12-03
> 状态：**评审稿，待确认后再实施**
> 目标：让 SHE 以最小核心复杂度接入 Feishu、钉钉、企业微信、微信等外部 IM/Connector。
> 关联：`docs/20261202-实现-Feishu-SHE-Secretary路由.md`、`docs/20261202-需求-feishu4dsh-gateway状态契约与companion托管适配.md`、`docs/GATEWAY.md`

## 0. 结论先行

1. **平台连接能力继续放在 connector 侧，SHE 只保留通用路由/身份/会话/任务能力。**
   Feishu 的 App ID/Secret、WebSocket/长连接、卡片、文件、平台重试、平台消息格式、平台 API 限流都由 connector 处理；SHE 不 import 任何飞书/钉钉/微信 SDK。

2. **把现有 `gateway.v1` 从“Feishu 专用”收敛为“Connector Gateway v1”。**
   保留当前 Feishu 路径兼容，但事件中增加 `connectorId`、`channel`、`capabilities`、`replyTarget` 等通用字段。

3. **一个 connector 实例 = 一个平台应用/机器人 = 一个外部连接身份。**
   `connectorId` 是一等身份，不再用 `channel` 单独标识连接。这样不同 Feishu App 的 open_id 冲突、不同钉钉租户冲突都可以在 SHE 侧被明确区分。

4. **SHE 只维护“连接注册 + 身份绑定 + 会话路由 + 投递目标”，不维护平台协议状态机。**
   PWA 只配置 connector 实例、显示状态、编辑路由；不持有 App Secret，不代理平台长连接。

5. **钉钉/微信 connector 应作为独立 connector 实现或独立仓库，不应塞进 SHE core。**
   如果 feishu4dsh 项目扩展到多平台，它应保持“SHE 外部 connector”定位；SHE 只依赖稳定的 connector 协议。

## 1. 已核实的 feishu4dsh 现状

截至 2026-12-03：

- 本机 feishu4dsh checkout 当前 main 为 `v0.21.1`；
- 仓库公开分支只有 `main`；
- 代码搜索未发现 `dingtalk`、`dingding`、`wecom`、`wechat`、`微信` 的 connector 实现；
- 当前仓库主要是 Feishu/Lark connector 与 secretary 能力。

同时，DSH 生态中确实存在第三方钉钉/企微/微信 connector 插件，例如：

- `dsh-dingtalk` 系列；
- `dsh-im` / `dsh-message` / `dsh-im-gateway` 等多 IM 项目；
- 各类微信/企微桥接项目。

但这些项目不是 feishu4dsh 当前实现的一部分，不能默认它们已经满足 SHE 的 gateway 契约和 secret 边界。

**结论：** 如果钉钉连接已经开发，需要确认具体仓库/分支/本地路径；当前 SHE 能确认的 feishu4dsh main 只有飞书连接。多平台架构设计不应假设钉钉实现已经存在。

## 2. 职责边界

| 能力 | Connector 侧（feishu4dsh 或独立 connector） | SHE 侧 |
|---|---|---|
| 平台登录/OAuth/App Secret | 持有并刷新 | 不读取、不保存 |
| WebSocket/长连接/webhook | 建立、重连、心跳 | 不参与 |
| 平台事件解析 | 转换为 connector 事件 | 只消费标准化事件 |
| 消息发送/卡片/文件 | 平台渲染、上传、下载 | 只发 RenderIntent/DeliveryTarget |
| 平台限流/重试/去重 | connector 内处理 | 只处理 connector 级幂等 |
| connector 实例身份 | 上报 `connectorId/channel/version/capabilities` | 注册、展示、健康检查 |
| 外部用户/会话绑定 | 提供稳定外部身份与 conversation key | 映射 principal/tenant/topic |
| secretary/worker 路由 | 不决定 | SHE 决定 |
| AgentSession/Task | 不管理 | SHE 管理 |
| Mailbox/agent 间通信 | 不参与 | SHE 管理 |
| 审计/权限 | connector 侧平台日志 | SHE 侧统一审计与权限 |

设计原则：

```text
Connector 做“平台方言翻译”
SHE 做“身份、路由、会话、任务、策略”
```

## 3. 标准化 Connector 协议

建议在现有 `gateway.v1` 基础上做向后兼容扩展，而不是立即引入完全不同的协议。

### 3.1 实例注册与状态

Connector 启动后应能提供：

```text
GET /health   liveness：HTTP 服务活着
GET /ready    readiness：当前能否接消息并转发 SHE
GET /status   结构化状态；HTTP 200，body.ok 表示业务 ready
```

建议状态结构：

```json
{
  "schema": 1,
  "ok": true,
  "connector": {
    "id": "feishu-owner",
    "channel": "feishu",
    "version": "0.21.1",
    "instanceLabel": "Owner Feishu Bot"
  },
  "process": { "state": "running", "pid": 1234 },
  "platform": {
    "connected": true,
    "lastEventAt": 1790000000000,
    "account": { "id": "cli_xxx", "label": "SHE bot" }
  },
  "she": {
    "connected": true,
    "lastHelloAt": 1790000000000,
    "capabilities": ["text.inbound", "markdown.outbound", "card.outbound", "file.inbound", "reply.thread"]
  },
  "reconnecting": false,
  "startupFailure": null
}
```

SHE companion 只消费 `/status` 的 `ok`、`connector.id`、`channel`、`capabilities` 和错误摘要；不依赖平台原始对象。

### 3.2 入站事件 envelope

在 `GatewayMessageEvent`/`GatewayCommandEvent` 的基础上，建议新增通用字段：

```ts
interface ConnectorInboundMessage {
  schema: 1
  connectorId: string
  channel: 'feishu' | 'dingtalk' | 'wecom' | 'wechat' | string
  eventId: string
  eventType: 'message' | 'command' | 'interaction' | 'reaction' | 'lifecycle'
  occurredAt: number
  actor: {
    id: string             // platform-scoped id, never assumed globally unique
    displayName?: string
  }
  conversation: {
    id: string
    kind: 'direct' | 'group' | 'thread'
    threadId?: string
    title?: string
  }
  message: {
    id: string
    text?: string
    format?: 'plain' | 'markdown' | 'rich'
    attachments?: ConnectorAttachmentRef[]
    replyToMessageId?: string
  }
  replyTarget: Record<string, unknown>  // opaque connector-owned token
  capabilities: string[]
  extensions?: Record<string, unknown>
}
```

关键规则：

- `connectorId` 必须存在；
- `actor.id` 只在同一 `connectorId` 内唯一；
- `replyTarget` 对 SHE 不透明；
- 平台特定字段只放 `extensions`，不污染 SHE 领域模型；
- `eventId` 用于幂等，同一 connector 内唯一。

### 3.3 出站投递

沿用 SHE 现有的 `RenderIntent` / `DeliveryTarget` 模型，增加：

- `connectorId`；
- `deliveryTarget` 由 connector 原样存储并返回；
- 能力检查：connector 不支持卡片时，SHE 降级为 text/markdown；
- 文件/附件引用交给 connector 完成平台上传，不让 SHE 持有平台 token。

### 3.4 Capability 协商

建议统一 capability 名：

```text
text.inbound
text.outbound
markdown.outbound
card.outbound
file.inbound
file.outbound
image.inbound
image.outbound
reply.thread
reaction
approval.card
streaming.update
```

SHE 只按 capability 选择渲染能力，不按 channel 硬编码判断。

## 4. SHE 侧数据模型

### 4.1 ConnectorInstance

```ts
interface ConnectorInstance {
  id: string                  // SHE 稳定 ID，如 feishu-owner
  channel: string
  label: string
  processMode: 'companion-managed' | 'external'
  statusEndpoint: string      // 只允许 loopback
  capabilities: string[]
  version?: string
  enabled: boolean
  // 不包含 secret；只可保存 env file 的路径/引用
  credentialRef?: string
}
```

### 4.2 ExternalIdentity

```ts
interface ExternalIdentity {
  connectorId: string
  externalUserId: string
  principalId: string
  tenantId?: string
  displayName?: string
  verifiedAt: number
}
```

### 4.3 ConversationBinding

```ts
interface ConversationBinding {
  connectorId: string
  externalConversationId: string
  threadId?: string
  topicId: string
  principalId: string
  createdAt: number
}
```

### 4.4 SecretaryRoute 扩展

现有 route 字段增加 `connectorId`，建议匹配优先级：

```text
1. connectorId + externalUserId
2. connectorId + conversationKey
3. channel + externalUserId
4. conversationKey
5. defaultAgentId
```

兼容旧 Feishu route：没有 `connectorId` 的记录视为只匹配对应 `channel`。

## 5. SHE 侧 API 与 PWA

### 5.1 companion API

```text
GET    /api/connectors
POST   /api/connectors
PATCH  /api/connectors/:id
POST   /api/connectors/:id/start
POST   /api/connectors/:id/stop
GET    /api/connectors/:id/status
POST   /api/connectors/:id/install   # 可选，实际包管理仍由外部脚本/connector 自己负责
```

约束：

- 只能启动/停止已注册 connector；
- 不能返回 secret；
- 状态来自 connector `/status`；
- 不在 PWA 内维护平台 websocket。

### 5.2 控制面 API

```text
GET/PUT /v1/secretary-routes
GET     /v1/connections
GET     /v1/connections/:id/bindings
POST    /v1/connections/:id/bind-principal
```

第一版可以只做 `secretary-routes` 扩展和只读 connection 视图。

### 5.3 PWA 页面

Gateway 页面收敛为 Connectors 页面：

```text
Connectors
  ├─ Feishu Bot（外部 feishu4dsh）
  ├─ DingTalk Bot（待确认实现仓库）
  ├─ WeCom Bot（待定）
  ├─ 状态/能力/最近事件
  └─ Secretary Routes
```

PWA 不再新建/编辑 legacy 内置 Feishu gateway。

## 6. 部署模型

### 推荐

```text
SHE companion
  ├─ 管理 control-plane/broker
  ├─ 读取 connectors.json
  ├─ 可选 spawn connector 子进程
  └─ 通过 loopback /status 观察状态

Connector 进程（feishu4dsh 等）
  ├─ 独立 0600 env 文件持有平台 secret
  ├─ 通过 gateway.v1 连 SHE
  └─ 平台 SDK/websocket 只在 connector 内
```

companion 不读取 connector env 文件内容，只保存路径和进程状态。

### 不推荐

- 在 SHE core 里实现 Feishu/DingTalk/微信 SDK；
- PWA 持有平台 App Secret；
- 一个 connector 进程连接多个平台 App；
- 把平台原始事件直接塞进 Topic/Task 模型；
- 通过公网直接暴露 connector 的 management API。

## 7. feishu4dsh 侧开发需求清单（供 dsh 插件复用）

> 这一节是给 feishu4dsh 项目的需求输入，不是要求 SHE 去实现平台协议。
> 目标：**平台连接能力一次开发，同时能被“连 dsh”和“连 SHE”复用。**

### 7.1 建议的内部结构

feishu4dsh 可以把自己的代码分成三层：

```text
Platform Adapters
  Feishu / DingTalk / WeCom / WeChat / ...
  - 平台登录、事件解析、消息发送、卡片、文件、审批
        ↓
Connector Core
  - 标准化事件、去重、重连、状态、能力协商、限流、幂等
        ↓
Backend Adapters
  - DSH backend：作为 dsh 插件/宿主能力调用
  - SHE backend：通过 Connector Gateway v1 连 SHE
```

关键原则：

- 平台适配层只做一次；
- Connector Core 不依赖 dsh 或 SHE 的具体实现；
- 后端适配层只负责把标准事件/投递/交互映射到对应宿主；
- 不允许出现两套飞书卡片/文件/审批实现，一套给 dsh、一套给 SHE。

### 7.2 需求项

| ID | 需求 | 验收 |
|---|---|---|
| F4D-01 | 抽出平台无关的 `PlatformAdapter` / `ConnectorRuntime` 接口 | Feishu 现有能力不回归；核心不 import dsh/SHE |
| F4D-02 | 定义统一入站事件 envelope，包含 `connectorId/channel/eventId/actor/conversation/message/capabilities` | 同一个 mock 平台事件可同时投递给 DSH backend 和 SHE backend |
| F4D-03 | 出站消息/卡片/文件/审批能力通过统一 connector 能力集暴露 | SHE 可按 capability 降级，不按 channel 硬编码 |
| F4D-04 | 实现 `/health`、`/ready`、`/status` 契约 | `ok:false` 时 `/status` 仍返回 200 且含原因；companion 能正确显示 ready/not-ready |
| F4D-05 | 实现 SHE backend：Connector Gateway v1 客户端 | 支持 `connectorId`、入站消息、RenderIntent、交互/审批、断线重连、幂等 |
| F4D-06 | 保留 DSH backend：同一平台层继续作为 dsh 插件使用 | 两套 backend 共享平台层；只替换 backend adapter |
| F4D-07 | 把 Feishu 现有能力抽象为第一个 PlatformAdapter | 飞书文本、卡片、文件、审批、会话行为保持回归测试通过 |
| F4D-08 | 增加钉钉 PlatformAdapter 的技术验证 | 确认钉钉 Stream/事件、机器人发送、卡片、文件与审批能力；先在独立分支/仓库确认实现 |
| F4D-09 | 预留企业微信/微信 PlatformAdapter 边界 | 不把个人微信协议写入 Connector Core；单独评估账号风险和合规性 |
| F4D-10 | 审批/交互统一为 connector interaction | SHE 只收到结构化 interaction/decision；平台卡片由 connector 渲染 |
| F4D-11 | Secret 边界：平台 App Secret 只存在 connector 进程/0600 env | dsh/SHE/agent 都无法通过 API 读取 secret；日志脱敏 |
| F4D-12 | 测试矩阵：mock platform + backend contract tests | 同一个标准事件在 DSH/SHE backend 下产生等价行为；断线、重连、重复事件、限流可测 |
| F4D-13 | 版本与能力声明 | connector 上报 protocol/version/capabilities；SHE 对未知能力 fail-closed |
| F4D-14 | 迁移/兼容现有 feishu4dsh 用户 | 现有飞书安装方式、env 文件和用户服务不破坏 |

### 7.3 不建议 feishu4dsh 承担的事情

- 不做 SHE 的 agent 选择、Topic/Task 状态机、secretary/worker 路由；
- 不做 SHE 的 mailbox/agent-to-agent 任务调度；
- 不保存 SHE 的 broker/control-plane token；
- 不在 connector 暴露公网管理 API；
- 不把平台原始消息结构直接泄漏给 agent prompt；
- 不为多平台强行统一平台 UI 细节，只统一 SHE 需要的语义能力。

### 7.4 交付节奏

建议 feishu4dsh 侧按以下顺序交付：

1. 先抽象 Feishu PlatformAdapter + Connector Core；
2. 保留现有 DSH backend 并加 contract test；
3. 增加 SHE backend adapter，SHE 只消费标准 connector 事件；
4. 再用同一套 core 接钉钉，验证“平台实现复用”是否成立；
5. 钉钉验证通过后，再评估 WeCom/微信。

这样 SHE 可以先做 Connector Registry/路由/身份模型，而不需要等待所有平台适配完成。

## 8. SHE 侧分阶段路线

### Phase 0：稳定 Feishu

- 完成真实 Feishu → feishu4dsh → SHE 联调；
- 冻结 `/status`、gateway.v1 入站/出站 envelope；
- 新增 `connectorId` 但保持旧 Feishu 兼容。

### Phase 1：Connector Registry

- SHE 数据模型/配置增加 `connectors.json`；
- companion/PWA 显示 connector 状态；
- SecretaryRoute 增加 `connectorId`；
- 多 App open_id 冲突测试。

### Phase 2：钉钉 Connector

- 先确认钉钉实现所在仓库/分支；
- 按 Connector Gateway v1 输出标准化事件；
- 钉钉 Stream/Webhook、卡片、文件能力由钉钉 connector 自行处理；
- 复用同一个 SecretaryRouter / TaskSubmissionService / AgentSession。

### Phase 3：企业微信/微信

- 企业微信应用/机器人、群消息、文件能力；
- 微信个人号需额外评估合法接入方式、账号风险和平台限制；
- 不把个人微信协议细节放进 SHE。

### Phase 4：多 Connector 路由与租户

- connectionId + principal + tenant 绑定；
- 多 bot 冲突提示；
- 跨 connector 的 owner/tenant 隔离；
- 审计与健康历史。

## 9. 评审问题

请在实施前确认：

1. `connectorId` 是否作为一等 ID，且一个 connector 实例只对应一个平台应用？
2. connector 是否继续由 companion spawn，还是允许用户完全手工/systemd 管理？
3. connector 的 `/status` 是否作为唯一 readiness 来源？
4. 是否需要把 connector install/update 也交给 companion？建议第一版不负责平台 SDK 安装。
5. 钉钉/WeCom/微信各自放在哪个仓库？
6. PWA Gateway 页面是否直接改名为 Connectors？
7. Connector 是否允许一个进程服务多个 bot？建议不允许。

## 10. 非目标

- 不在 SHE core 内实现平台 SDK；
- 不做通用机器人协议抽象层之外的第二套平台状态机；
- 不让 PWA 持有平台 secret；
- 不承诺微信个人号接入的稳定性和合规性；
- 不在本设计阶段做 A2A mailbox 实现。

---

## 11. 审核结论栏

- [ ] 职责边界通过
- [ ] connectorId / channel 数据模型通过
- [ ] gateway.v1 扩展方案通过
- [ ] connector 进程托管方式通过
- [ ] 分阶段路线通过
- [ ] 可以进入实现
