# SHE 接驳 dws 管理 Codex（钉钉通道）

> 日期：2026-12-31
> 状态：第一阶段（SHE 侧任务结果等待接口 + dws custom 桥接脚本）与第二阶段（companion/PWA 纳管 dws：进程、env/凭据、scoped token、健康状态与配置表单）均已实现；文件/卡片/流式与严格每会话隔离留待后续阶段。
> 关联：`docs/GATEWAY.md`、`docs/CONTROL-PLANE-SERVER.md`、`scripts/dws-she-bridge.mjs`

## 1. 结论

1. **dws CLI 与桥接脚本运行在宿主侧，不进入 sandbox。** 普通 Codex sandbox（`she-codex-acp-worker` / `codex-acp` recipe）直接复用，不预装 dws、不挂载钉钉凭据、不放桥接脚本。`dws-cli` 的一键安装只发生在宿主侧，不使用、也不需要 `dws-codex` 专用 sandbox 镜像。
2. **dws daemon 与桥接脚本运行在宿主侧**，与 control-plane 同机，作为 Connector 层（类比 feishu4dsh / dingtalk4dsh），通过 SHE control-plane Unix socket 通信：
   - dws 负责钉钉 Stream 连接与机器人凭据；
   - `scripts/dws-she-bridge.mjs` 负责把一条钉钉消息转成一次 SHE gateway turn，并把最终回答打到 stdout；
   - SHE 仍负责 ConversationRoute、AgentSession、Task、Codex sandbox、模型代理与权限策略。
3. **she 仓库需要一次小范围更新**：原 gateway.v1 只把任务异步提交给事件流，connector scoped token 既不能读取 `/v1/tasks/:id`，也没有“等待终态并取最后回答”的接口。本阶段新增 `GET /v1/tasks/:id/wait`（带任务归属授权）与桥接脚本；其余 gateway.v1、ConversationRoute、TaskSubmission、sandbox 生命周期和 model-proxy 均原样复用。
4. **apikey / model-proxy / Codex 二进制全部复用，0 修改**。dws 只连接钉钉，不接触模型 key；Codex 仍在 model-proxy sandbox 内由 SHE 执行。

## 2. 链路

```text
钉钉 App / 群聊
  ↕ Stream（机器人 clientId/clientSecret）
dws dev connect --channel custom --agent-cmd "node /abs/scripts/dws-she-bridge.mjs"
  │ 每条消息执行一次，问题作为最后一个参数；stdout 作为回复
  ▼
dws-she-bridge（宿主）
  │ UNIX socket + connector scoped token
  ├─ POST /v1/messages（普通问题）或 POST /v1/commands（/ 开头命令）
  └─ GET  /v1/tasks/:taskId/wait?timeoutMs=30000（有界轮询终态）
  ▼
SHE control-plane
  ├─ Connector Registry / ConversationRoute / AgentSession
  ├─ TaskSubmission → TaskQueue → Codex sandbox（codex-acp sidecar）
  └─ 最终回复文本 → 桥接 stdout → dws → 钉钉
```

dws 侧职责只有“机器人 Stream + 文本收发”；SHE 侧职责仍是“会话 / 任务 / 沙箱 / 权限 / 模型”。这保留了 SHE 语义，同时使用 dws 官方 `--channel custom --agent-cmd` 扩展点，不修改 dws。

## 3. 为什么 dws daemon 不放进 sandbox

| 维度 | 宿主运行（推荐） | 放进 Codex sandbox |
|---|---|---|
| 网络 | 可访问钉钉 Stream 与公网 | model-proxy sandbox 只有 internal network + 模型 sidecar，不能直连钉钉；egress 模式才可出网但会绕开统一出网治理 |
| 生命周期 | 独立于 sandbox；sandbox restart/recreate/批量重建不影响钉钉在线 | sandbox 重建、停止、`batch-lifecycle` 会杀掉 daemon；需在 bootstrap 中重装/重拉 |
| 凭据边界 | 机器人 secret、connector token 留在宿主 0600 文件，不进入 agent 可读环境 | agent 与 daemon 同容器，Agent 可读取 env/文件中的机器人凭据与 connector token |
| 单实例语义 | 一个机器人一个 Connector，和 SHE Connector Registry 对齐 | 一个机器人绑定一个 sandbox；多 Agent/多 sandbox 无法共享，且与 sandbox 1:1 耦合 |
| 控制面访问 | 直接使用 control-plane Unix socket | sandbox 内没有 control-plane socket（只有 model-proxy sidecar） |

因此：**dws 是宿主侧 Connector，sandbox 只跑 Codex agent**。dws 与 Codex 是两个独立平面：宿主侧 dws CLI 连接钉钉 Stream，sandbox 侧只需普通 Codex runtime（`codex-acp`）。sandbox 重建后，dws 仍在宿主运行，下一条消息由 SHE 路由到重建后的 Codex sandbox；多轮上下文由 SHE AgentSession/Codex 会话恢复负责。

## 4. 凭证注入

- **钉钉机器人凭据**：只在 dws daemon 的环境中（`DWS_CLIENT_ID` / `DWS_CLIENT_SECRET`，或 `--robot-client-id/--robot-client-secret`）；推荐 0600 env 文件 / systemd `EnvironmentFile`，不写进 SHE Connector Registry。
- **SHE connector token**：为该 Connector 生成 scoped token（`~/.config/she/connector-tokens/<id>.token`，0600），`connector-tokens.json` 只存 SHA-256 hash；桥接通过 `SHE_CONNECTOR_TOKEN_FILE` 读取，只能调用 gateway 端点，不能调用 owner 管理 API。
- **dws 不接触模型 key**；**sandbox 不接触钉钉或 connector 凭据**。
- 仓库现有 companion `ensureConnectorScopedToken()` 已实现 scoped token 的生成与登记；手动部署时按同样格式写入文件与 hash 即可（见 §5）。

## 5. 部署步骤（Phase 1：宿主直接运行）

### 5.1 准备 Connector 与 token

在 `connectors.json`（伴随当前 `SHE_CONFIG_HOME` / `SHE_HOME` 布局，通常是 `~/.config/she/connectors.json` 或 `$SHE_HOME/config/connectors.json`）加入一个 owner Connector。`channel` 仍填平台 `dingtalk`，`processMode` 填 `external`（进程不由 companion 拉起）；`defaultAgentId` 指向已存在的 Codex sandbox Agent：

```json
{
  "schema": 1,
  "connectors": [
    {
      "id": "dingtalk-owner",
      "channel": "dingtalk",
      "label": "钉钉（dws → Codex）",
      "defaultAgentId": "sandbox:<codex-sandbox-name>:codex",
      "ownerPlatformUserId": "<owner-staff-id>",
      "accessRole": "owner",
      "processMode": "external",
      "capabilities": ["text.inbound", "text.outbound", "markdown.outbound"],
      "enabled": true
    }
  ]
}
```

注意：

- 若旧 dingtalk4dsh Connector 也在用同一机器人，先停掉旧进程，避免同一机器人两个 Stream 消费者；
- `ownerPlatformUserId` 必须与桥接环境变量 `SHE_DWS_ACTOR_ID` 一致（默认 `SHE_DWS_ACTOR_ID` 等于 connectorId；建议显式设置为 owner 的真实 staffId）；
- token 文件与 hash 注册：

```bash
CONNECTOR_ID=dingtalk-owner
mkdir -p ~/.config/she/connector-tokens
openssl rand -hex 32 > ~/.config/she/connector-tokens/$CONNECTOR_ID.token
chmod 600 ~/.config/she/connector-tokens/$CONNECTOR_ID.token
# 取 sha256 后写入 ~/.config/she/connector-tokens.json 的 tokens[]:
# { "connectorId": "dingtalk-owner", "tokenHash": "<sha256-of-token>" }
```

> 路径随 `SHE_HOME` / `SHE_CONFIG_HOME` 布局不同；若 control-plane 使用 `$SHE_HOME/config`，把上面的 `~/.config/she` 换成实际 config root，或用 `SHE_CONNECTOR_TOKEN_FILE` 显式指定 token 文件。

### 5.2 启动 dws（宿主）

先做 dry-run：

```bash
env \
  DWS_CLIENT_ID=<robot-client-id> \
  DWS_CLIENT_SECRET=<robot-client-secret> \
  SHE_CONTROL_SOCKET=$XDG_RUNTIME_DIR/she/control.sock \
  SHE_CONNECTOR_TOKEN_FILE=$HOME/.config/she/connector-tokens/dingtalk-owner.token \
  SHE_DWS_CONNECTOR_ID=dingtalk-owner \
  SHE_DWS_ACTOR_ID=<owner-staff-id> \
  SHE_DWS_CONVERSATION_KEY=dws:dingtalk-owner \
  dws dev connect \
    --channel custom \
    --agent-cmd "node /absolute/path/to/she/scripts/dws-she-bridge.mjs" \
    --agent-memory=false \
    --allowed-users <owner-staff-id> \
    --dry-run
```

确认后去掉 `--dry-run`，加 `--daemon --alwayson`（或由 systemd/launchd 托管前台进程）：

```bash
dws dev connect \
  --channel custom \
  --agent-cmd "node /absolute/path/to/she/scripts/dws-she-bridge.mjs" \
  --agent-memory=false \
  --allowed-users <owner-staff-id> \
  --daemon --alwayson
```

建议：

- 用 `--allowed-users` / `--allowed-groups` 把机器人限定在 owner 或单群。custom 渠道没有任何发送者/会话参数传给 `--agent-cmd`，开放多人多群会把所有人写入同一个 SHE 会话（见 §6）；
- `--yolo` / `--agent-permission-mode` 对 custom 命令不注入任何权限，SHE sandbox 与任务审批仍是唯一权限权威；无需为 dws 打开额外权限；
- `dws` 默认 `--agent-timeout 0`（不限制）；桥接自身默认总等待 30 分钟（`SHE_DWS_TIMEOUT_MS`），可在 dws 侧设 `--agent-timeout 1860` 作为外层兜底；
- 机器人 secret 建议用 `--unified-app-id` 或 0600 env 文件，避免出现在 `ps` 命令行。

### 5.3 「/」命令

桥接把以 `/` 开头的输入发给 `POST /v1/commands`，只读命令（`/help`、`/status`、`/list`、`/session`、`/agent`、`/model` 检查等）直接把 `renderIntents` 的文本打印回钉钉；`/submit`、`/compact ... <问题>` 等返回 taskId 的命令继续等待终态回答。

注意 dws 会在调用 `--agent-cmd` 之前拦截精确的 `/new`、`/start`、`/reset`、`/clear`；custom 渠道下这些指令由 dws 本地应答，桥接收不到，因此**不能**用来重置 SHE 会话。需要新会话时在钉钉发送 SHE 的 `/session new`（或 `/agent new <agent-id|alias>` 切换 Agent 并新建会话；桥接都会转发为 SHE 命令），或在 SHE 工作台处理。

会话管理命令：

- `/session new`：为当前会话（私聊 per-user route / 群共享 route）创建新的 `AgentSession` 并设为 active，等价于重置上下文；用户权限仍由 Connector 的 `accessRole` / `accessMode` / `allowedPlatformUserIds` 校验（`/session` 列出、`/session use|resume <id>` 切换）。
- `/compact [N] [问题]`：压缩当前会话上下文（feishu4dsh R46 机制移植）。流程：抽取最近 N 轮原文 tail → 在当前 runtime session 发一次总结指令 → 摘要规范化后写入 `<workspace>/.she/compact/<stamp>-<sessionId>.md` → **归档落盘后才**创建新 `AgentSession` 并切换 route → 把摘要 + tail（+ 可选问题）交接给新会话。N 默认 0（仅摘要），最大 50；问题会作为新会话首个任务提交，桥接等待并打印模型回答。总结轮超时 180s；归档/总结失败时原会话与 route 保持不动，可重试。
- 压缩期间的保护：同一 conversation 同时只允许一个 `/compact`（单飞）；压缩期间该 conversation 的普通消息与 `/submit` 返回 conflict 提示稍后重试；`/stop`、`/cancel`、`/session new|use|resume`、`/connect`、`/agent new` 会中止进行中的压缩。
- 与 feishu4dsh 的差异：dws custom 渠道每次消息是一次性 bridge 进程，无法在钉钉侧 hold 消息，因此“compaction 期间 hold 新消息”降级为 SHE 侧拒绝新提交；`/compact` 通过 bridge 的 `/v1/commands` 同步执行，bridge 对该命令使用独立超时 `SHE_DWS_COMPACT_TIMEOUT_MS`（默认 240000ms，覆盖 SHE 侧 180s 总结超时）。

### 5.4 群共享模式（可选，user Connector）

`accessRole: 'user'` 的 Connector 默认仍按发送者隔离（`connector:<id>:user:<principal>:conversation:<conversationId>`）。若希望「群聊内所有用户共享一个 SHE 会话、任一群成员可用 `/session new` 开启新会话」，在 `connectors.json` 的该 Connector 上设置：

```json
{
  "id": "feishu-group-bot",
  "channel": "feishu",
  "label": "Team group bot",
  "defaultAgentId": "sandbox:<sbx>:codex",
  "accessRole": "user",
  "accessMode": "allowlist",
  "allowedPlatformUserIds": ["ou_a", "ou_b"],
  "groupConversationMode": "shared",
  "capabilities": []
}
```

- 只有 `conversation.kind = 'group'` 的消息退化为 `connectorId + conversationId` 路由键；私聊仍按发送者隔离；
- 发送者身份仍记录在消息 `actor.id`、Task `originPrincipalId` 与审计事件中，只是不参与路由键；
- 默认/`per-user` 与现有 Connector 行为完全一致；切换为 `shared` 不会自动合并旧 per-user route，首次群消息会新建共享 route/Workspace/AgentSession（旧 route 保留可回滚）；
- 群共享模式下，同群成员可在 `/list`、`/status`、`/cancel` 中看到并操作本群共享会话的历史任务（同 Connector + 同 conversationKey）。
- `groupConversationMode` 仅允许 `accessRole: 'user'` 的 Connector（owner Connector 天然按会话路由且仅 owner 可用；legacy-grant 不启用群共享）。

### 5.5 companion / PWA 纳管 dws（Phase 2）

SHE 现在可以在 PWA 的 Gateway 页面以 **钉钉 (dws)** 类型新增 Connector，并由 companion 托管进程生命周期。

**Connector 配置（`connectors.json`，不含任何 secret）**

```json
{
  "id": "dws-owner",
  "channel": "dws",
  "label": "钉钉 (dws) Connector",
  "accessRole": "owner",
  "accessMode": "owner-only",
  "ownerPlatformUserId": "staff-owner",
  "defaultAgentId": "sandbox:sbx:codex",
  "processMode": "companion-managed",
  "envFile": "/home/me/.config/feishu4dsh/20261231-dws-owner.env",
  "command": "/home/me/.local/bin/dws",
  "restartPolicy": "on-failure",
  "restartDelayMs": 2000,
  "capabilities": ["text.inbound", "text.outbound", "markdown.outbound"],
  "enabled": true
}
```

- `command` 可选：显式 dws 可执行文件；省略时按 `SHE_DWS_BINARY` → companion 受管安装（`<SHE_HOME>/tools/dws/current.json` 指向的固定版本）→ `PATH` 的 `dws` → `~/.local/bin/dws` 解析；找不到时 PWA/进程管理给出安装提示。PWA Gateway 可一键运行 `dws-cli-install` job，把固定版本 `dingtalk-workspace-cli@1.0.74` 安装到当前用户目录（不执行 sudo、不进入 sandbox、不读写机器人 secret）；安装时设置 `DWS_NO_SKILLS=1`，跳过上游 postinstall 向各类 Agent home 安装 Skills 的副作用。
- `channel` 必须是 `dws` 才会走 companion 的 dws launcher/env/健康探测；§5.1–§5.2 中手工配置的 `channel: "dingtalk", processMode: "external"` 仍保持外部手工启动 dws 的语义，可在 PWA 新建一个 `dws` Connector 后停止旧手工作业，或继续保留外部托管。
- `groupConversationMode`（`per-user`/`shared`）在 PWA User Connector 表单中可选，语义同 §5.4。

**env 模板（由 companion 写入 0600，PWA 只展示脱敏状态）**

```dotenv
SHE_DWS_CONNECTOR_ID=dws-owner
SHE_DWS_ACTOR_ID=staff-owner            # 默认取 connector.ownerPlatformUserId 或 connectorId
SHE_DWS_CONVERSATION_KEY=dws:dws-owner  # 可选，高级设置可改
# SHE_DWS_COMPACT_TIMEOUT_MS=240000     # 可选
SHE_CONTROL_SOCKET=/run/user/1000/she/control.sock
SHE_CONNECTOR_TOKEN_FILE=/home/me/.local/share/she/config/connector-tokens/dws-owner.token
DWS_CLIENT_ID=<robot-client-id>
DWS_CLIENT_SECRET=<robot-client-secret>
# DWS_UNIFIED_APP_ID=<unified-app-id>   # 可选；填写后优先使用，secret 不出现在命令行
DWS_ALLOWED_USERS=staff-owner,staff-2   # 可选；--allowed-users
DWS_ALLOWED_GROUPS=openConvId-1         # 可选；--allowed-groups
```

- `DWS_CLIENT_SECRET` 属于 secret key：与 FEISHU/DINGTALK secret 一样只进参与附件，不进入 `connectors.json`、PWA 响应或日志。
- companion 只把 `envFile` 路径传给 `apps/companion/dws-connector-launcher.mjs`；shim 解析 0600 文件，优先用 `--unified-app-id`，否则把 `DWS_CLIENT_ID/DWS_CLIENT_SECRET` 作为 `dws` 参数传入（v1.0.74 仅接受 flags 或 `--unified-app-id`），并**不**把 secret 放进 `dws` 子进程环境或 bridge 环境。使用 Client ID/Secret 时 dws 自身会警告 secret 短暂出现在 supervisor argv（`ps` 可见）；生产建议 `DWS_UNIFIED_APP_ID`。
- `SHE_CONNECTOR_TOKEN_FILE` 指向 companion 自动生成的 scoped token（`connector-tokens/<id>.token`，0600）；`connector-tokens.json` 仅登记 `{connectorId, tokenHash: SHA-256}`，沿用既有 token 机制。

**进程拉起与日志**

- companion 以 `dws dev connect --channel custom --agent-cmd "node <repo>/scripts/dws-she-bridge.mjs" --agent-memory=false --daemon --alwayson <credentials/allowed flags>` 拉起 dws daemon；`--allowed-users`/`--allowed-groups` 由 launcher shim 从 env 模板转换为 flags。
- shim 是 companion 管理的长驻子进程：它启动/接管 `dws dev connect --daemon --alwayson` 的 supervisor（解析 `connect daemon started (pid N)` / `logs:`），把 `daemon.log` 追加 tail 到自身 stdout（进入现有 connector `logs`），并监控 supervisor pid：
  - wrapper 收到 SIGTERM/SIGINT（PWA 停止/重启、companion 退出）时停止 dws supervisor 再退出；
  - wrapper 发现 supervisor 消失时以非零码退出，触发既有 `restartPolicy: on-failure` 自动重启；
  - wrapper 发现父进程（companion）消失时自动停止 daemon，避免孤儿进程/单实例锁残留。
- 已有外部启动的 dws daemon 在 companion 重启后会被 shim 接管（读取 `$DWS_CONFIG_DIR` 或 `~/.dws/connect/<dirKey>/daemon-state.json`），不会重复起第二个实例。
- 手动启动的 `processMode: external` dws Connector 仍保持原样，可继续由 systemd/launchd 托管。

**健康状态**

- companion 优先通过 shim 执行 `dws dev connect status --json`，解析 `state`（`healthy`/`degraded`/`down`/`not_running`）、`pid`、`uptimeSec`/`connectedAgoSec`/`lastPushAgoSec`/`lastReplyAgoSec`、`lastError`、`supervised`、`detail`，并附带 `logPath`；结果进入 `/api/connectors/status` 与统一 operational-health 汇总（PWA Gateway 状态 pill/诊断）。
- 若 status 探测失败且 Connector 配置了 `statusEndpoint`，回退到现有 loopback `/status` 探测；两者都不可用时展示明确探测错误。
- PWA 的 dws CLI 状态（是否安装/版本/路径/是否 companion 受管/目标版本/安装提示）由 `GET /api/dws/status` 提供；Gateway 可一键运行 `dws-cli-install` job 安装固定版本（见 §8）。

## 6. 会话身份限制（dws v1.0.74 实测源码）

我们检查了 dws v1.0.74 源码 `internal/helpers/connect_stream.go` / `connect_streaming.go`：

- `--channel custom` 走 `execForwarder`，**只把消息文本作为最后一个参数追加**；
- custom 渠道 `sessions == nil`，不注入任何会话/模型/权限参数，也不向子进程传 `conversationId`、`msgId`、`senderStaffId`（子进程只继承 daemon 环境）；
- 官方文档也明确：custom 的持续会话需自定义命令自行管理，并提醒不要用全局“最近会话”作为多员工、多会话共同上下文。

本阶段桥接的处理：

1. 若运行环境提供 `DWS_CONVERSATION_ID`（或 `DWS_OPEN_CONVERSATION_ID` / `DWS_CHAT_ID`）、`DWS_SENDER_STAFF_ID`、`DWS_CONVERSATION_TYPE`、`DWS_MESSAGE_ID`，优先用它们构造真正的每会话 `conversation.id`、发送者 `actor.id` 与幂等键；
2. 否则回退到 `SHE_DWS_CONVERSATION_KEY`（默认 `dws:<connectorId>`）这个固定会话键。这样仍能多轮续聊（SHE 复用同一个 topic/AgentSession），但所有钉钉会话共享同一上下文，必须用 dws 的 `--allowed-users` / `--allowed-groups` 限制为 owner/单群使用；
3. 长期建议（不在本任务修改 dws）：给 dws 的 custom forwarder 增加向子进程注入 `DWS_CONVERSATION_ID` / `DWS_CONVERSATION_TYPE` / `DWS_SENDER_STAFF_ID` / `DWS_MESSAGE_ID` 环境变量（或等价参数）。桥接已兼容该契约，dws 升级/打补丁后无需再改桥接即可获得每会话隔离。

## 7. SHE 侧新增接口

### `GET /v1/tasks/:taskId/wait?timeoutMs=30000`

- 认证：owner token 或 connector scoped token；
- connector token 必须通过任务归属授权（与 `/v1/events`、`/v1/snapshot` 相同的 `eventAuthorization`；owner 免）；
- `timeoutMs`：1–120000，默认 30000；只阻塞有界窗口，未终态返回 `terminal:false, timedOut:true`，桥接自行循环；
- 响应 `TaskWaitResultView`：

```ts
interface TaskWaitResultView {
  task: GatewayTaskSnapshot
  terminal: boolean
  timedOut: boolean
  replyText?: string     // 最后一轮 assistant 可见文本（text-delta 拼装，按最后 task.user_message 分界）
  replyTruncated?: boolean // 超过 32000 字符时截断
}
```

- 任务终态包括 `succeeded`、`failed`、`interrupted`、`cancelled`、`needs_attention`；
- `replyText` 只取最后一次 `task.user_message` 之后的 text-delta，避免把等待恢复前旧轮次文本重复发回钉钉；
- 客户端：`@she/client` 新增 `client.waitTask(taskId, { timeoutMs }, signal?)`；
- 实现：`apps/control-plane/src/task-result-wait-service.ts`、`apps/control-plane/src/routes/tasks.ts`。

## 8. 已知限制（Phase 1）

- **入站附件**：custom 渠道不会把图片/文件上传给 SHE；本轮只支持纯文本（dws 若把本地图片路径追加到问题末尾，SHE sandbox 内无法读取该宿主机路径）。
- **出站文件/卡片/表单**：桥接只返回最终文本；`/outbox` artifact、审批卡片、交互表单暂不在钉钉渲染，任务进入 `needs_attention` 时桥接提示“到 SHE 工作台处理”。
- **流式输出**：custom 为一次性调用，钉钉看到的是最终回答，不是逐字流式。
- **多会话隔离**：见 §6；需 dws 传递会话上下文或限定 owner 单会话（或使用 §5.4 的群共享模式）。
- **/compact 限制**：总结轮依赖当前 AgentSession 的 runtime 上下文（Codex thread）自行总结；`/compact` 经 bridge 同步执行，若 dws 侧对 `--agent-cmd` 有短于 180s 的超时，需要在 dws 侧放宽或依赖 `SHE_DWS_COMPACT_TIMEOUT_MS`；bridge 一次性进程无法 hold 钉钉侧消息，压缩期间到达的消息会收到“稍候再试”的拒绝提示而非自动挂起转发。
- **审批**：Codex sandbox 权限仍由 SHE 控制；若任务等待人工审批，`/wait` 会按终态返回 `needs_attention`（或 wrapper 超时提示任务仍在执行），不会在钉钉弹审批卡。
- **companion 托管**：Phase 2 已实现 `channel=dws` + `processMode=companion-managed` 的 env 模板、scoped token、进程拉起/重启/日志与健康探测；仍保留 `external` 兼容模式。真实钉钉凭据下的端到端联调未验证。
- **dws 发行物安装**：默认优先复用显式 `command` / `SHE_DWS_BINARY`，其次使用 companion 一键安装并登记的固定版本（当前 `dingtalk-workspace-cli@1.0.74`，位于 `<SHE_HOME>/tools/dws/<version>`），最后回退 PATH 与 `~/.local/bin/dws`。安装 job 只落用户目录、不做 sudo、不把 dws 放进 sandbox；若需要完全离线或自管版本，仍可填写 `command` / `SHE_DWS_BINARY`。
- **dws 凭据命令行暴露**：v1.0.74 的 `dws dev connect` 不接受 env 文件，也不从通用 env 读取 robot secret；使用 `DWS_CLIENT_ID/DWS_CLIENT_SECRET` 时 secret 会出现在 dws supervisor argv（`ps` 可见）。推荐使用 `DWS_UNIFIED_APP_ID`（dws 运行时取 secret），详见 §5.5。

## 9. 验证

- 单元/集成测试（无需真实钉钉凭据）：
  - `apps/control-plane/tests/task-result-wait-service.spec.ts`：最后轮文本提取、截断、超时、中止、缺失任务；
  - `apps/control-plane/tests/server.spec.ts`：owner 与 connector token 的 `/v1/tasks/:id/wait` 授权、参数校验、`client.waitTask`；
  - `apps/control-plane/tests/dws-she-bridge.spec.ts`：mock Unix socket 服务端验证消息提交、多轮 wait、命令转发（含 `/compact` 超时与 taskId 等待）、会话环境变量兼容、截断与错误兜底；
  - `apps/control-plane/tests/context-compaction-service.spec.ts`：`/compact` 参数解析、总结→归档（先于 reset）→新会话→handover 一次性注入、问题路径 opener、失败/超时/取消/单飞/忙碌保护；
  - `apps/control-plane/tests/command-service.spec.ts`：`/compact` 分派与结果文本、压缩期间消息/`/submit` 拒绝、`/stop`/`/session new` 取消、群共享任务可见性；
  - `apps/control-plane/tests/connector-access.spec.ts` / `connector-registry.spec.ts` / `event-access.spec.ts`：群共享路由键、配置校验、allowlist principal 授权；
  - `apps/control-plane/tests/gateway-session-commands.spec.ts`：群共享模式下任意成员 `/session new` 共享新会话；
  - `apps/companion/tests/dws-connector.spec.ts` / `connector-env.spec.ts` / `connector-process-manager.spec.ts` / `connectors.spec.ts` / `dws-connector-server.spec.ts`：dws 二进制解析、launcher 参数与凭据隔离、env 模板读写 0600、daemon 监督/日志/状态解析、健康聚合与 fallback、scoped token + SHA-256 登记、迁移；
  - `apps/pwa/tests/connector-form.spec.ts` / `connector-setup.spec.ts`：dws 表单草稿、`groupConversationMode`、脱敏 env 状态与默认 id/env 路径；
  - `apps/control-plane/tests/connector-registry.spec.ts`：`command` 字段校验与保留。
- 真实 dws v1.0.74 手工集成（无真实钉钉凭据、fake credentials）：launcher `--status-json`、`--daemon --alwayson` 启动/日志 tail/`status`、SIGTERM 停止 supervisor 已验证；真实钉钉鉴权失败会走 `degraded`/`down` 与 `--alwayson` 重试路径。
- 手工 dry-run：`dws dev connect --channel custom --agent-cmd "..." --dry-run` 可确认 custom invocations、`agent.memory=unsupported`、命令识别。
- **未验证**：真实钉钉凭据下的端到端 Stream 收发、真实 dws daemon + 真实 Codex sandbox 的联调、CLI Access 管控是否影响建连、真实 Codex thread 上的 `/compact` 总结轮耗时与 dws `--agent-timeout` 交互、群共享模式在真实钉钉群消息（多发送者/多群）下的端到端会话归属（需用户环境验证）。
