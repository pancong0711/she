# Gateway：飞书 / 钉钉 Connector 与 Agent Group

> 状态：PWA 单一入口；legacy 内置 Feishu gateway 已移除
> 入口：PWA → Gateway
> 关联：`docs/20261203-实现-ConnectorRegistry与Communication底座.md`、[feishu4dsh](https://github.com/pancong0711/feishu4dsh)

## 0. 唯一正式链路

```text
飞书 App / Bot                        钉钉 App / Robot
  ↕ Feishu WebSocket                   ↕ DingTalk Stream Mode
feishu4dsh-gateway                     dingtalk4dsh-gateway
  （一个 App 一个进程）                （一个 App 一个进程）
  └──────────────┬─────────────────────┘
                 ↕ gateway.v1 over SHE control Unix socket
          SHE control plane
                 ↕ Connector → Group
                 ↕ ConversationRoute → active Agent / AgentSession
          Group 内的 Agent(s)
```

SHE 不再提供内置平台 gateway，也不再在 PWA 中配置单独的 adapter status URL。
飞书/钉钉连接、状态聚合、进程生命周期、Group 归属和默认 Agent 由 Connector Registry 管理；逐会话 Agent 由 ConversationRoute 管理。
平台 SDK、WebSocket/Stream 连接、消息格式和平台凭据全部留在 feishu4dsh connector 内。

## 1. PWA 操作闭环

所有首次配置都可以在 PWA 完成，不需要 terminal：

1. Gateway → Connector 实例；
2. 如果没有可执行文件，点击“安装 feishu4dsh Connector”；
3. 点击“添加飞书 Connector”或“添加钉钉 Connector”，选择所属 **Agent Group** 和一个**默认 Agent**；
4. 页面自动生成：
   - 唯一 `connectorId`：
     - 飞书默认 `feishu-owner`，冲突时 `feishu-owner-2`；
     - 钉钉默认 `dingtalk-owner`，冲突时 `dingtalk-owner-2`；
   - 空闲 loopback status 端口：
     - 飞书从 `9090` 起分配；
     - 钉钉从 `9190` 起分配；
   - 带日期前缀和 connectorId 后缀的 env 文件路径，
     例如 `~/.config/feishu4dsh/20261203-dingtalk-owner.env`；
   - `companion-managed`、`on-failure`、2 秒重启延迟；
   - 平台对应的默认 capability 和 `/status` endpoint；
5. 填写平台凭据：
   - 飞书：App ID、App Secret；
   - 钉钉：Client ID、Client Secret，可选 Robot Code；
6. 确认 Agent Group 和默认 Agent 已选择；
7. 点击“保存并启动”；
8. 查看同一卡片的 env / process / 平台 transport / SHE / ready / agent bound 状态；
9. 在飞书或钉钉私聊/群聊 @ 机器人发消息验证。

> 正式模型是 **Connector → Group → ConversationRoute → active Agent**。Connector 只提供 `defaultAgentId` 作为新会话的初始路由。
> 实际会话由 SHE 的 ConversationRoute 动态决定，用户可在聊天中使用 `/agent <id>` 或 `/agent new <id>` 切换。
> `defaultAgentId` 必须是 Group 内 enabled 成员；旧 `agentId` 作为兼容 alias 读取。PWA 不再提供 SecretaryRoute 编辑器。
> 详细路由规则见 `docs/CONVERSATION-ROUTING.md`。

### 1.1 Connector 版本与安装策略

PWA 不直接在运行时解析上游 mutable tag，而是安装 SHE 已验证的固定版本：

- 当前 `latest`（SHE 已验证版本）：`0.26.3`；
- tarball、`@she/client`、`@she/protocol` 均有固定 SHA-256；
- `latest` 只指向 `FEISHU4DSH_CONNECTOR_RELEASES` 中经过验证的条目，不是上游动态 tag；
- 新版本接入时，先验证协议兼容、真实安装和健康检查，再更新 allowlist 与 `LATEST_FEISHU4DSH_CONNECTOR_VERSION`。

安装器优化：

- “检查上游并更新”会先读取 feishu4dsh GitHub latest release；
- 当前版本等于上游最新时直接提示“已是最新已验证版本”；
- 发现上游新版本但不在 SHE allowlist 时，明确提示“尚未验证”，不会自动安装；
- 只有已验证且已固定 SHA-256 的新版本才会进入安装 job；
- 同版本两个 gateway binary 都已可运行时，直接跳过下载和 `npm install`；
- companion bundle 内置当前最新已验证 connector 的三个 tarball，首次安装优先使用本地 bundle 资产；
- 未内置的历史版本优先从 SHE Pages 镜像下载，GitHub Release 作为 fallback：
  - `https://pancong0711.github.io/she/connectors/<version>/<file>`
- Pages workflow 会把 allowlist 中的 connector 资产按版本目录 staging；
- connector tarball 缓存在 `$SHE_HOME/tools/feishu4dsh/.cache/<version>/`；
- npm 缓存持久化在 `$SHE_HOME/tools/feishu4dsh/.npm-cache/`；
- 多个 release 资产并行下载并逐个校验 SHA-256。

升级后的 Connector 进程同步：

- Companion 启动时会检查已安装 Core：若 control/broker 不可达则自动启动 Core 并等待健康检查，
  然后一旦 control-plane socket 可达，自动启动 Registry 中 `enabled=true` 且
  `processMode=companion-managed` 的 Connector；若状态端口仍被上一次 companion 遗留的同 Connector
  进程占用，会终止旧 PID 后启动新进程，避免继续运行旧代码；
- Core 以独立进程组运行，stdout/stderr 写入持久日志文件（默认
  `$SHE_STATE_HOME/core/core.log`，可用 `SHE_CORE_LOG_FILE` 覆盖），不依赖 companion 的管道；
  App Shell 更新重启 companion 后 Core 继续运行，新 companion 直接复用并拉起 Connector；
- Core 升级并通过健康检查后，自动重启当前运行中的 companion-managed Connector，使其重新连接新的 Core；
- `feishu4dsh` Connector 安装/升级完成后，自动重启运行中的 Connector，使子进程切到新的 wrapper/版本；
- Companion 正常退出或 App Shell 更新重启前会停止托管的 Connector 子进程，下次启动再自动拉起；
- Connector 启动前要求 Core 已可达，避免 connector 首次握手失败后停留在 unavailable；若 Core 尚未安装，
  会在用户安装并启动 Core 后补做自动启动；若 Core 已安装但未运行，companion 启动时会自动启动它。

### 1.2 Worker-only Gateway 与 Team Coordinator

Connector 绑定不会改变 Agent 的 Team 角色：

- Team Coordinator 的唯一权威仍是 `AgentGroup.coordinatorAgentId`，其余成员按 Worker 处理；
- 普通入站消息由 Connector 的 `defaultAgentId` / ConversationEntryRoute 决定直接交给哪个 Agent；
- 如果 DingTalk / 飞书 gateway 的 Entry Agent 是 worker-only Agent，消息会进入该 Worker，**不会自动复制给 Coordinator**；
- 要让 Coordinator 直接回复，Owner Connector 的 Entry Agent 应选择 Team Coordinator，或在 owner 会话中执行 `/connect <coordinator-agent-id>`；
- User Connector 绑定 Direct Worker 时，Worker 可通过 `team_escalate_to_coordinator` 上报；Coordinator 与 Worker 之间的 mailbox 投递和任务执行都依赖 core 任务 worker 已启用。
- 入站消息/`/submit` 在入队前会检查目标 Agent 的模型可用性：如果 runtime 诊断明确显示无可用模型或已配置模型不在模型目录中，会直接拒绝并提示 owner 使用 `/model select` / Agents 页面设置模型；普通 user 会收到“联系 owner 配置模型”的提示。未设置 SHE 每 Agent 模型覆盖但 runtime 有原生/model-proxy 默认模型时不会被误拦截。

如果 PWA 显示 **Core 任务 worker 未启用**，所有 Agent 的任务（包括 Coordinator）都会保持 queued，与 Team 角色或 gateway 绑定无关。
需要在 Settings → Agent Worker 勾选“启用 core 任务 worker”并保存/重启 core；只使用 sandbox / Team Agent 时不要求宿主 OpenCode 健康。

### 1.3 Gateway 更新 SHE 命令

Owner 可以在已连接的飞书 / 钉钉 gateway 中触发 SHE 更新：

```text
/update [stable|dev]          # 按 release channel 检查并应用 App Shell + Core 可用更新
/update status [stable|dev]   # 比较本机版本与所选通道线上最新版
/update core [stable|dev]     # 只更新 Core
/update app [stable|dev]      # 只更新 App Shell
```

省略 `stable|dev` 时使用 companion 配置的 `SHE_UPDATE_CHANNEL`（默认 `stable`）；显式指定时只切换本次更新检查/应用的 release channel，不接受任意 manifest URL。

- `stable` 是稳定发布通道，`dev` 是开发预发布通道；两者分别对应 Pages 上不同的 release manifest（`/she/*-release-manifest.json` 与 `/she/dev/*-release-manifest.json`）；
- `/update dev` 会读取 dev 通道的**线上最新** App Shell/Core manifest，并与本机版本比较；只有线上版本比本机新（或 buildId 更新）时才应用，不会为了切换通道而强制降级；
- `/update status [stable|dev]` 会明确列出“本机版本”和所选通道的“线上最新版本”以及是否需要更新，因此可以直接判断当前 SHE 是否是该通道最新版；省略通道时使用 companion 默认 `SHE_UPDATE_CHANNEL`。

- 独立 `feishu4dsh-gateway` / `dingtalk4dsh-gateway` 直连 SHE 时，把以 `/` 开头的输入原文透传为命令；飞书和钉钉都直接使用 `/update`、`/update status`、`/update core`、`/update app`。不再需要 `/she` 前缀；`/she <command>` 仅作为旧版兼容别名保留；
- 只有 owner（Owner Connector 匹配 `ownerPlatformUserId`）或本机 PWA 可以执行；User Connector 的普通 user 与 agent actor 均会被拒绝；
- control plane 通过 `SHE_COMPANION_API_URL` 调用 companion `POST /api/updates/apply`，只启动后台 `she-update` job 并立即返回，不阻塞 gateway 请求；
- 外部 connector 命令必须解析为 Connector owner；缺失或空 `actor.id` 的 `/v1/commands` 请求会以 `protocol_mismatch` 拒绝，不能绕过 owner 校验走本机路径；
- 更新顺序为先 Core（复用现有 SHA-256 校验、健康检查和失败回滚），再 App Shell（复用 supervisor 校验安装与重启）；没有更新时返回 already up to date；
- 更新使用服务器配置的 `SHE_UPDATE_CHANNEL` / `SHE_*_MANIFEST_URL` 和 PWA 相同通道；不使用命令参数接受任意 manifest URL；显式指定 `/update dev` / `/update stable` 时会切到该通道的内置 manifest，不会被相反通道的 `SHE_*_MANIFEST_URL` 配置钉住，自定义 file:// / loopback 预览地址仍保留；
- Core 更新会等待旧 core 的 control/broker Unix socket 真正释放（必要时清理残留 socket owner）后再启动新 core，避免旧进程退出竞态导致误报 `new core failed health check`；
- 更新期间 Core/companion 可能短暂重启，稍后发送 `/update status` 确认最终版本；
- 如果当前运行的是存在该竞态问题的旧 dev 版本（如 companion `0.8.43-dev.1`），请先执行 `/update app dev` 安装修复后的 companion，再执行 `/update core dev` 或 `/update dev`；
- 更新检查始终优先按 semver 判断版本更新，`buildId` 仅用于同版本重建；manifest 请求带缓存破坏参数，避免 GitHub Pages 的 10 分钟缓存返回旧版本导致“App Shell 无需更新”的假象；
- 最近一次 `she-update` job 摘要会持久化到 `state/last-she-update.json`，Companion 重启后 `/update status` 仍能看到上一次更新的状态与失败原因；
- 残留 socket 清理同时识别 core bundle 的 `control-plane.mjs`/`broker.mjs` 与 `run-core.mjs`，避免旧 Core 子进程未被回收阻塞新版本启动。

## 2. Connector 与 Registry 的关系

- Connector 进程：
  - 飞书：`feishu4dsh-gateway --env-file <path>`；
  - 钉钉：`dingtalk4dsh-gateway --env-file <path>`；
- Connector Registry：SHE 对这个进程的身份与生命周期记录；
- 必须满足：

```text
Connector Registry.id
  == FEISHU4DSH_CONNECTOR_ID / DINGTALK_CONNECTOR_ID
  == /status 的 connectorInfo.id

Connector Registry.defaultAgentId
  == 一个已注册、enabled、具备 agent.prompt 的 Agent
  == Connector 所属 Group 的 enabled 成员（Group 已配置时）
```

一个飞书 App 只能有一个活跃连接进程。多 App 使用多个 Connector，每个 Connector 必须有：

- 唯一 connectorId；
- 唯一 loopback status endpoint 端口；
- 唯一 env 文件；
- 独立平台凭据（Feishu App ID/Secret 或 DingTalk Client ID/Secret）。

新增 Connector 时 PWA 会自动解决 id、端口和 env 文件冲突；保存时 control plane
也会再次校验重复的 id、statusEndpoint 和 envFile。

钉钉首期能力为 `text.inbound / text.outbound / markdown.outbound`。卡片、文件、审批、
图片和主动推送尚未实现；SHE 按 connector 声明的 capabilities 展示可用能力，不假设钉钉具备飞书的全量能力。

## 2.1 PWA 状态刷新与飞书聊天命令

Gateway 页面每 4 秒自动刷新 Connector 状态，不需要在飞书发消息后手工点刷新。
状态卡片同时展示：

- `process.state` / PID；
- 平台 transport connected（Feishu / DingTalk）；
- SHE runtime state；
- 平台 / SHE 最近错误；
- startup failure；
- last event 时间。

飞书/钉钉聊天中的 `/help`、`/list`、`/model` 等斜杠命令由 SHE 处理；connector 只负责转发。
独立 connector 直连 SHE 时，飞书和钉钉都把普通文本作为 `GatewayMessageEvent` 交给 SHE，把任意 `/` 开头的输入作为 `GatewayCommandInvocation` 原文透传；不再要求 `/she` 前缀。

帮助采用两级结构：

- `/help`：按功能分类显示名称和**一级命令**（例如 Tasks: `/submit` `/list` `/status` `/cancel` `/stop`；Models: `/model`），不展开完整参数；
- `/help <分类>`：展开该分类下的命令、参数与说明，例如 `/help models`；`/help all` 可展开全部；
- `/xx help` 与 `/help xx` 渲染同一份分类帮助（例如 `/model help` 与 `/help model`、`/status help` 与 `/help status` 一致）；
- 分类包含 tasks / agents / mailbox / models / sessions / modes / routing / updates / backup / general；
- 飞书和钉钉都直接发送 `/help`、`/help models`；`/she <command>` 仅保留为兼容别名，不再出现在帮助中。

Mailbox 查看（owner-only）：

```text
/mailbox                         # 查看当前入口 Agent 收件箱最近 10 条
/mailbox sent [limit]            # 查看当前 Agent 发件箱
/mailbox all [limit]             # 查看当前 Agent 收发件
/mailbox show <message-id>       # 查看单条消息完整内容与附件引用
```

- 先用 `/connect <agent-id|alias>` 选中 Coordinator 或 Worker，再执行 `/mailbox` 查看该 Agent 的持久信箱；
- 如果之前 `/connect` 选中的 Agent 被删除，Feishu/钉钉侧的 `/connect` 与 `/help` 仍必须可用，以便直接切换入口 Agent；普通消息在 connector 默认 Agent 仍可用时会自动回退到默认 Agent，否则返回包含 `/connect` 指引的明确错误；
- `task.assignment`、`task.report`、`coordination.*`、`user.escalation` 都会出现在对应收件人或发件人的 mailbox 中；
- 外部 User Connector 的普通 user 不能查看 mailbox；Agent、owner 以外的 actor 均 fail-closed；
- `/mailbox show` 只返回当前所选 Agent 作为 sender 或 recipient 的消息，不能跨 Agent 读取；
- 消息正文与附件引用按 Communication Log 展示，Agent 生成内容标记为不可信数据。

入站附件（SHE 侧接收契约）：

```text
POST /v1/attachments?fileName=<name>&mediaType=<type>
content-type: application/octet-stream
body: 原始文件字节
→ { ok: true, value: { attachment: AttachmentRef } }
```

- connector token 可以使用该端点；control plane 将上传字节存入 `$SHE_HOME/state/attachments/`（默认 `SHE_ATTACHMENT_MAX_BYTES=10485760`，上限 64 MiB）；
- 附件归属边界以认证主体为准：只有 connector scoped token 上传/引用时按 `connectorId` 严格隔离；owner 认证（含无 token 本地安装）不受客户端自报 `message.connectorId` 约束；跨 connector 引用仍拒绝；
- broker 的 `inbox-files` 物化上限和 base64 请求体预算同步使用 `SHE_ATTACHMENT_MAX_BYTES`；connector 的 `FEISHU4DSH_MAX_INBOUND_ATTACHMENT_BYTES` 默认同为 10 MiB，调整大文件时两侧需同步；
- connector 下载平台文件后上传，拿到服务端 `AttachmentRef`，再放入 `GatewayMessageEvent.attachments` / `GatewayCommandInvocation.attachments`；
- SHE 在任务执行前把附件写入目标沙箱只读 `/inbox/attachments/<taskId>/<file>`，并把 Agent 可见路径写入 prompt 的 `[SHE task attachments]` 块；host workspace Agent 写入 `.she/attachments/<taskId>/<file>`；
- Coordinator 通过 `team_delegate_task` 委派时，父任务附件会继承给子任务并在 Worker 沙箱重新物化；
- 旧 connector 只发送 `<file key="...">` / `![image](...)` 占位文本、没有上传字节时，SHE 会明确拒绝并提示升级 connector，不再让 Agent 误以为文件已经进入沙箱。

出站文件（Agent → 用户）在最新 dev 中通过 task artifact 受控回传：

- Agent 把文件写到 sandbox `/outbox`，调用宿主工具 `task_publish_artifact`（只传相对 outbox 路径、caption、delivery）；
- control-plane 通过 broker `outbox-exports` 校验并保存为 task artifact，发出 `artifact.created`；
- connector 收到事件后调用 `GET /v1/artifacts/:id/download`；connector scoped token 只能在 artifact 所属 task/topic 已授权给该 connector 时读取；
- connector 仍按自身 `file.outbound` capability 和群聊文件审批策略发送，不绕过平台审批；
- Agent 不能指定 userId、chatId、connectorId 或平台 target；接收人由 task/conversation 路由隐式决定；
- 详细设计见 `docs/20261221-实现-Agent用户文件出站.md`。

模型切换：

```text
/model                                  # 查看当前 active Agent 的模型和可用模型
/model <provider/model>                 # 切换当前 Agent/session 模型
/model <agent-id|alias>                 # 查看指定 Team Agent 的模型目录
/model <agent-id|alias> <provider/model> # owner 设置指定 Team Agent 的默认模型（新 session 生效）
/model list                             # 列出 TeamGroup Agent 及当前模型
/model select                           # 飞书交互卡片：选择 Team Agent，再选择默认模型
/model effort <level>                   # 设置当前模型 reasoning effort
```

旧的 `/model agent <agent-id> [...]` 继续兼容，但帮助和推荐用法以 `/model <agent-id|alias>` 直接形式为准。
`/model` 解析的是当前会话的 active Agent（`/connect` 或 `/agent new` 切换后即跟随新的 Agent），因此 Coordinator 与 Worker 各自关联不同 Provider Route/API key 时会显示各自不同的模型列表。

模型 Provider 显示规则：

- 通过 SHE host model proxy（`model-proxy` / `egress-proxy`）访问的模型统一使用路由提供方的 SHE provider 名，而不是 sandbox 内 harness 上报的上游名（例如 Codex 的 `openai`）；
- 单条 Provider Route 显示为 `she-proxy/<model>`；
- 同一 Agent 绑定多条 Provider Route（多个 API key）时，按对应 route 显示为 `she-proxy-<route-id>/<model>`，其中 `<route-id>` 即 Model Access 中该 API key/Provider Route 的 credential id，便于区分不同 provider 与各自允许的模型；
- 选择模型时仍会映射回 harness 实际接受的值；对 Codex 等只暴露单一上游 provider 的 ACP harness，底层模型选择按唯一 model id 映射。

Agent 别名（owner-only，用于替代长 Agent ID）：

```text
/agent alias                                  # 列出 Agent ID、显示名与已有别名
/agent alias <agent-id|alias> <new-alias>     # 设置或修改别名
/agent alias remove <agent-id|alias>          # 删除别名
```

别名保存在 Agent registration metadata 中，重启后保留；可在 `/model`、`/connect`、`/agent new` 的 `<agent-id>` 位置直接使用。
设置/修改/删除只允许 Connector owner 或本机 owner，普通 user 与 agent actor 会被拒绝；保留命令关键字（如 `list`、`select`、`effort`）不能作为别名。
Team Coordinator 的成员上下文与 `team_list_members` 会只读展示同组成员别名；`team_delegate_task.workerAgentId` 和 `team_send_message.recipient.agentId` 也可直接使用同组成员别名，由 SHE 解析回规范 Agent ID。Worker 仍看不到其他成员别名，别名解析也不会绕过成员资格校验。

交互选择说明：

- 飞书 connector 0.29.0 声明 `card.outbound`；SHE 优先使用卡片按钮完成两阶段选择（先选 Agent，再选模型）。
  这样不依赖 connector 0.27.x 的 `FormRenderIntent` 渲染路径：该路径把 `div` 直接放进卡片 JSON 1.0 的 `form` 容器，
  而飞书表单容器不允许直接内嵌 `div`，客户端会渲染为“该消息不支持预览”的占位；
- 仍只有 `form.outbound` 的通道继续走原两阶段表单；`card.outbound` 与 `form.outbound` 都没有时返回文本降级指引；
- SHE 以短期 pending token 绑定 Connector、owner actor 和交互步骤，卡片翻页/返回不会重复消费 token，只有最终选定模型才消费并执行 owner/Team 成员权限校验；
- `/model` 状态卡片在支持卡片或表单的通道上会附带“选择 Team Agent 模型”按钮，价值与 `/model select` 相同；按钮同时携带一次性 `interactionId` 与 `value` token，connector 回传任一字段都能打开选择器；
- 钉钉 connector 0.29.0 仍是纯文本交互适配，不声明 `card.outbound`/`form.outbound`，因此 `/model select` 会返回文本降级指引；
  若要在钉钉里也使用交互按钮或卡片，需要 `feishu4dsh` 侧增加钉钉交互卡片渲染与回调，再发布新的已验证 connector 版本。
- 交互 token 保存在当前 control-plane 进程内存中，TTL 10 分钟并限制最多 512 个挂起交互；Core 重启、多 control-plane 或超时后旧卡片会提示重新发送 `/model select`；
- `/model select` 设置的是目标 Agent 的默认模型，对新 session 生效，不会热切换当前已存在 session；
- 交互最终仍调用与文字命令相同的 owner/Team 成员资格校验，不能绕过 `/model` 权限。

注意：SHE 的任务查询命令是 `/status <task-id>`；不带参数发送 `/status` 会返回当前会话最近任务的状态摘要与用法提示，不再是无输出/unknown command。
这里说的 connector `/status` 是 connector 进程的本地 HTTP endpoint，由 PWA/companion 读取，例如：

```text
http://127.0.0.1:9090/status
```

因此：

- `/help`、`/list` 有正常输出，说明飞书 → connector → SHE 的命令链路已经工作；
- `/model` 可跨当前 active Agent 的多个 Provider Route 切换模型；
- `/agent <id>` 切换当前 conversation 的 active Agent，`/agent new <id>` 创建新 session；
- PWA 短时间显示 `not ready` 时先等待自动刷新，或查看 SHE state / last error；
- 如果始终显示 `not ready`，以 `/status` 的 `ok`、`platform.connected`、
  `she.connected`、`she.state` 和 `startupFailure` 为准，而不是用聊天命令判断。

## 2.2 删除 Connector

“删除并停止”会先停止 companion-managed 进程，再立即保存 Registry 删除结果。
只有 Registry 中真正不存在该 connector 后，下一次添加才会重新从 `feishu-owner`、
`9090` 和对应 env 文件名开始尝试。仅删除页面行但不保存不会释放 id/端口。

## 3. 状态语义

`GET /status` 是唯一 readiness 来源：

```json
{
  "ok": true,
  "connectorInfo": { "id": "feishu-owner", "version": "0.26.3" },
  "process": { "state": "running" },
  "platform": { "connected": true, "lastEventAt": 1790000000000 },
  "she": { "connected": true },
  "reconnecting": false,
  "capabilities": ["text.inbound", "text.outbound", "card.outbound"]
}
```

- HTTP 200 + `ok=false` 表示状态端点可达但 connector 未就绪；
- `platform.connected=false`：平台凭据、事件订阅或网络问题；
- `she.connected=false`：control socket、token 或 gateway.v1 协议问题；
- PWA 还会读取 companion 的进程状态和脱敏后的最近日志。

## 4. 凭据边界

PWA 通过 loopback 将飞书 App ID/Secret 或钉钉 Client ID/Secret 提交给本地 companion。companion：

- 校验字段；
- 把 connector 需要的配置写入 mode `0600` 的 env 文件；
- 不把 secret 写入 Connector Registry、浏览器持久存储、审计日志或 agent prompt；
- 读取 env 摘要时只返回“是否已配置”和非 secret 字段；
- 启动 connector 时只传 `--env-file <path>`，由 connector 自己读取。

env 文件必须直接位于 `~/.config/feishu4dsh/`（或 `$XDG_CONFIG_HOME/feishu4dsh/`）下。

## 5. Companion API

Connector Registry 仍由 control plane 管理：

```text
GET /v1/connectors
PUT /v1/connectors
```

`/v1/secretary-routes` 仅作为旧安装的兼容后端保留，PWA 不再提供编辑入口，也不再作为新配置路径维护。

Companion 提供 PWA 需要的本地能力：

```text
GET  /api/connectors/defaults?channel=feishu|dingtalk
GET  /api/feishu4dsh/connector
GET  /api/feishu4dsh/connector/latest
GET  /api/connectors/:id/env
POST /api/connectors/:id/env
GET  /api/connectors/status
GET  /api/connectors/:id/process
POST /api/connectors/:id/start
POST /api/connectors/:id/stop
POST /api/connectors/:id/restart
```

`POST /api/connectors/:id/env` 和进程写操作要求 `X-SHE-Local-Action: 1`。

## 6. 已移除的 legacy 内容

以下旧入口已从运行时和 PWA 中删除：

- `apps/feishu-gateway` 内置 gateway；
- `apps/companion/feishu-gateway-manager.mjs`；
- `GET/POST /api/feishu/gateway/*`；
- `GET/POST /api/gateway` 与 `gateway.json` adapter 状态 URL；
- PWA 的“外部 feishu4dsh connector 状态 URL”卡片；
- PWA 的 legacy Feishu gateway 迁移卡片。

旧部署如需继续使用内置 gateway，必须回退到旧 companion 版本；当前主线只支持
feishu4dsh standalone connector。

## 7. 绑定失败语义

Connector 没有绑定 Agent、绑定的 Agent 不可用或 Agent 被其他 Connector 占用时：

- PWA 不允许保存/启动；
- 运行期消息返回明确错误；
- 不 fallback 到其他 Agent；
- 平台侧应显示可操作的提示，例如：
  - `connector feishu-owner has no default Agent. 请在 SHE Gateway 中为这个机器人配置 Group 和默认 Agent 后再发送消息。`
  - `connector dingtalk-owner has no default Agent. 请在 SHE Gateway 中为这个机器人配置 Group 和默认 Agent 后再发送消息。`
  - `... bound to an unavailable Agent ... 请检查 sandbox/Agent 健康状态后再试。`

## 8. 真机验收

- [ ] PWA 安装 connector 成功；
- [ ] 新增 Connector 自动得到唯一 id、端口和 env 文件；
- [x] Connector 必须配置默认 Agent；未配置时不能保存/启动；
- [ ] 一个 Agent 不能绑定第二个 Connector；
- [ ] Agent 绑定创建后不可通过普通编辑切换；
- [ ] PWA 填写飞书 App ID/Secret 或钉钉 Client ID/Secret 后 env 文件为 0600；
- [ ] 保存并启动后 `/status.ok=true`；
- [ ] PWA 显示平台 connected、SHE connected、ready、agent bound；
- [x] PWA 不再显示 Secretary 路由编辑区；
- [ ] 重复点击安装同一 connector 版本时，日志显示已安装并跳过下载/npm install；
- [ ] Gateway 能显示 feishu4dsh 上游最新版本，并区分已验证 / 未验证版本；
- [ ] 飞书私聊或钉钉 Stream 文本消息收到默认/active Agent 的回复；
- [ ] 删除/禁用绑定 Agent 后，Bot 消息返回明确配置错误且不 fallback；
- [ ] 第二个 App 自动使用不同 connectorId/端口/env 和不同 Agent，消息不串线；
- [ ] Agent prompt 和 sandbox 中不包含飞书/钉钉用户身份或平台 secret。
- [ ] 钉钉群聊按 `DINGTALK_REQUIRE_MENTION` 正确处理 @ 机器人。
- [ ] 钉钉首期卡片/文件/审批不被误报为可用能力。
