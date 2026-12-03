# 需求：feishu4dsh 多 Connector 与 DSH/SHE 双后端开发清单

> 日期：2026-12-03
> 状态：交付给 feishu4dsh 侧评审
> 来源：SHE 多 Connector 架构评审稿
> 目标：平台能力只开发一次，同时支持“接 DSH”和“接 SHE”两种后端。

## 0. 背景

SHE 计划支持多 App / 多 Connector：

- Feishu / Lark
- DingTalk
- WeCom / 微信
- 后续其他 IM 或企业渠道

SHE 侧只负责通用连接注册、身份、路由、Topic/Task/AgentSession、审计。

具体平台协议、卡片、文件、审批、secret、重连、限流应放在 feishu4dsh / connector 侧。

feishu4dsh 后续也可能把这些 app 连接直接做成 dsh 插件。为避免同一套平台能力给 DSH 和 SHE 各写一份，建议 feishu4dsh 把架构拆成：

```text
Platform Adapters
  Feishu / DingTalk / WeCom / WeChat / ...
        ↓
Connector Core
  - 标准化事件
  - 去重、重连、状态、能力协商、限流
        ↓
Backend Adapters
  ├─ DSH backend：接 dsh host/plugin
  └─ SHE backend：通过 Connector Gateway v1 接 SHE
```

## 1. 当前 feishu4dsh 现状确认

截至 2026-12-03 复核：

- feishu4dsh remote main 已到 `v0.24.0`；
- commit：`5c59bce3e8575e12fa209326d6dc2c32935dae6c`；
- 公开分支仍为 `main`；
- 已新增多 Connector 与 DingTalk 平台层；
- DingTalk 已具备 DSH backend 和 SHE backend 首期实现。

已确认新增：

```text
src/connector/**
src/channel/**
src/gateway/**
src/integrations/she/**
src/platforms/dingtalk/**
src/platforms/connector-status.ts
src/platforms/status-server.ts
```

当前状态：

| 需求 | 状态 |
|---|---|
| PlatformAdapter / Connector Core | 基本完成 |
| 统一 connector envelope | 完成 |
| capability 协商 | 完成首版 |
| `/health` `/ready` `/status` | 完成 |
| Feishu SHE backend | 完成 |
| DingTalk SHE backend | 首期完成 |
| DingTalk DSH backend | 首期完成 |
| Feishu 回归 | 有测试记录 |
| DingTalk 文本/Markdown | 完成 |
| DingTalk 卡片/文件/审批 | 未完成 |
| WeCom / 微信 | 未开始 |
| 跨仓库 contract fixtures | 未接 |

因此后续需求重点已经从“是否有钉钉”转为：

- DingTalk 能力补齐；
- WeCom / 微信；
- SHE/DSH 双 backend contract parity；
- 跨仓库测试和真实联调。

## 2. 需求项

### F4D-01 PlatformAdapter / ConnectorRuntime 抽象

要求：

- 抽出一个明确平台无关的核心接口；
- Feishu 当前能力先迁移到 `FeishuPlatformAdapter`；
- Connector Core 不 import dsh 或 SHE 的具体包；
- 平台 SDK 只在 PlatformAdapter 内使用。

建议能力：

```ts
interface PlatformAdapter {
  readonly channel: string
  start(): Promise<void>
  stop(): Promise<void>
  sendMessage(target, message): Promise<void>
  sendCard?(target, card): Promise<void>
  uploadFile?(target, file): Promise<void>
  onEvent(handler): () => void
  status(): Promise<PlatformStatus>
}
```

具体接口名可调整，但边界不能反。

### F4D-02 统一入站事件 envelope

Connector 输出给 DSH/SHE 的标准事件应包含：

```json
{
  "schema": 1,
  "connectorId": "feishu-owner",
  "channel": "feishu",
  "eventId": "unique-platform-event-id",
  "eventType": "message",
  "occurredAt": 1790000000000,
  "actor": { "id": "ou_xxx", "displayName": "..." },
  "conversation": { "id": "oc_xxx", "kind": "group", "threadId": null },
  "message": { "id": "om_xxx", "text": "...", "format": "plain" },
  "replyTarget": { "...": "connector-owned opaque data" },
  "capabilities": ["text.inbound", "text.outbound"]
}
```

要求：

- `actor.id` 只在同一 connectorId 内唯一；
- `connectorId` 是稳定实例身份；
- 平台原始字段放 `extensions`；
- 所有事件必须带幂等键/eventId。

### F4D-03 能力协商

统一 capability 名称，至少：

```text
text.inbound
text.outbound
markdown.outbound
card.outbound
form.outbound
file.inbound
file.outbound
image.inbound
image.outbound
thread.reply
mention
reaction
approval.interactive
```

SHE 只按 capabilities 选择渲染能力，不写死 channel 判断。

### F4D-04 Connector status 契约

必须实现：

```text
GET /health   liveness；HTTP 200 只表示服务活着
GET /ready    readiness；未就绪返回 503 + 结构化原因
GET /status   HTTP 200 + body.ok 表示是否 ready
```

`/status` 至少包含：

- schema、ok；
- connector.id、channel、version、instanceLabel；
- process.state；
- platform.connected / lastEventAt；
- she.connected / lastHelloAt / capabilities；
- reconnecting；
- startupFailure。

只监听 loopback；不得返回平台 secret。

### F4D-05 SHE backend：Connector Gateway v1 客户端

需要支持：

- 入站消息、命令、interaction 投递到 SHE；
- SHE 返回的 RenderIntent 渲染；
- 卡片/文件/approval/form 能力映射；
- 断线重连；
- 幂等转发；
- connectorId/channel 随事件传递；
- 错误码和重试策略。

### F4D-06 DSH backend：保留现有 dsh 插件路径

要求：

- 现有 dsh 插件用户不回归；
- DSH backend 和 SHE backend 共享 PlatformAdapter / Connector Core；
- backend adapter 只负责宿主协议差异；
- 不同时维护两套飞书消息/卡片/文件逻辑。

### F4D-07 Feishu PlatformAdapter 回归

把现有飞书能力整理为第一个平台适配器：

- 文本消息；
- 卡片；
- 文件收发；
- thread/reply；
- 审批/表单；
- 平台重连和去重；
- 现有 env 文件和服务安装方式保持兼容。

### F4D-08 DingTalk PlatformAdapter

在确认钉钉实现仓库/分支后：

- 钉钉 Stream/事件接入；
- 机器人发送消息；
- 卡片能力；
- 文件能力；
- 审批/互动；
- 连接状态；
- 会话/用户身份归一化；
- 通过同一个 Connector Core 输出标准事件。

要求先做技术验证，再决定完整实现。

### F4D-09 WeCom / 微信边界

- 企业微信可作为正式 PlatformAdapter；
- 个人微信需要单独评估账号风险、合规和协议稳定性；
- 不把个人微信协议塞进 Connector Core；
- 微信是否支持卡片/文件/审批由平台能力决定，SHE 不假设。

### F4D-10 审批/交互统一

- 平台卡片和按钮由 connector 渲染；
- SHE 只接收结构化 interaction、approval、form 响应；
- connector 不能把平台原始卡片 JSON 泄漏给 agent；
- 审批决策仍由 SHE/agent 策略决定。

### F4D-11 Secret 边界

- 平台 App ID / Secret / token 只存在 connector 自己的 0600 配置/进程；
- connector 的 SHE backend 不读取/返回 secret；
- 日志必须脱敏；
- connector 不保存 SHE broker/control token 之外不需要的 secret；
- agent 无法通过 API 读取 connector secret。

### F4D-12 测试矩阵

至少包含：

- mock platform event；
- 同一事件同时喂 DSH backend 和 SHE backend；
- outbound text/card/file 能力降级；
- 重复事件幂等；
- 断线重连；
- 平台限流；
- status/ready 错误态；
- 启动失败但 status server 仍可访问。

### F4D-13 版本与能力声明

- connector 上报 `connectorId`、`channel`、`version`、`protocolVersion`、`capabilities`；
- SHE 对未知 capability 或未知必要字段 fail-closed；
- 不静默改变 v1 字段语义。

### F4D-14 兼容与迁移

- 现有 feishu4dsh 用户安装和 env 文件不破坏；
- 新 backend 可选启用；
- 多平台 connector 的配置不混在一个进程实例中；
- 一个 connector 实例只对应一个平台应用/机器人。

## 3. Connector Gateway v1 需要双方确认的字段

建议 SHE 先冻结最小 v1：

```text
Inbound:
  connectorId
  channel
  eventId
  eventType
  occurredAt
  actor
  conversation
  message
  replyTarget
  capabilities
  extensions

Outbound:
  connectorId
  conversation
  replyTo
  renderIntent
  sequence
  final

Status:
  schema
  ok
  connector
  process
  platform
  she
  reconnecting
  startupFailure
```

## 4. 验收标准

- [ ] Feishu 当前功能回归；
- [ ] DSH backend 和 SHE backend 共用同一平台层；
- [ ] `/status` 的 ready 语义正确；
- [ ] 多 Feishu App 不会发生 open_id 路由冲突；
- [ ] 同一标准事件可被两个 backend 消费；
- [ ] 卡片/文件/审批只实现一套平台层；
- [ ] secret 不出 connector；
- [ ] 钉钉实现位置确认后，可按同一接口接入；
- [ ] 有 contract fixtures 和双端测试。

## 5. 交付方式建议

feishu4dsh 侧建议分支：

```text
feat/connector-core
feat/she-gateway-backend
feat/dingtalk-platform
```

每个阶段先提 PR/评审，不直接在当前 SHE 仓库内修改 feishu4dsh 代码。

契约 fixtures 建议由 SHE 提供，例如：

```text
docs/contracts/connector-v1/*.json
```

feishu4dsh 侧在测试中消费相同 fixtures，避免协议漂移。

## 5.1 SHE 联调新增需求（v0.24.0 后）

### F4D-15 Connector status endpoint 固定约定

feishu4dsh 需要在文档中明确：

```text
FEISHU4DSH_HEALTH_PORT -> /health /ready /status
DINGTALK_HEALTH_PORT   -> /health /ready /status
```

SHE companion 只允许 loopback `statusEndpoint`，并会读取 `/status` 的：
`ok / connectorInfo / process / platform / she / reconnecting / startupFailure / capabilities`。

### F4D-16 connectorId 一致性

- `connectorId` 必须在 connector 配置、status body、gateway.v1 event 中完全一致；
- 一个进程只允许一个活跃 connectorId；
- 多 App 时 connectorId 必填且唯一；
- SHE Connector Registry 的 `id` 必须与 connector 上报值一致。

### F4D-17 进程契约

- foreground headless；
- 支持 `--env-file`；
- 不自 daemonize；
- 不自行启动浏览器；
- 退出码稳定；
- 启动失败时 `/status` 仍可访问并返回 `startupFailure`；
- stdout/stderr 可脱敏。

### F4D-18 能力降级声明

DingTalk 首期只声明：

```text
text.inbound
text.outbound
markdown.outbound
```

对卡片、文件、审批、图片、主动推送必须明确 unsupported，不得静默丢弃。

### F4D-19 跨仓库 contract fixtures

建议 feishu4dsh 消费 SHE 提供的 connector-v1 fixtures：

- inbound message；
- command；
- interaction；
- status；
- capability set；
- startupFailure；
- she reconnect。

### F4D-20 真实联调验收

- Feishu App → connector → SHE → secretary；
- DingTalk Stream → connector → SHE → secretary；
- companion 启动 connector 并探测 `/status`；
- SHE SecretaryRoute 使用 connectorId；
- 两个 connector 同时存在时事件不串线。

## 6. 待确认

1. 钉钉连接开发在哪个仓库/分支？
2. feishu4dsh 是否愿意采用 PlatformAdapter / Connector Core / Backend Adapter 三层结构？
3. 现有 DSH 插件入口是否作为第一个 backend adapter 保留？
4. 多 App connector 是否接受“一实例一进程”？
5. SHE backend 是否接受 loopback only + `/status` readiness？
6. 是否接受 SHE 提供的 connector contract fixtures 作为跨仓库测试源？
