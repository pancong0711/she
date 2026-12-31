# SHE 接驳 dws 管理 Codex（钉钉通道）

> 日期：2026-12-31
> 状态：第一阶段已实现（SHE 侧任务结果等待接口 + dws custom 桥接脚本）；companion 托管与文件/卡片能力留待第二阶段。
> 关联：`docs/GATEWAY.md`、`docs/CONTROL-PLANE-SERVER.md`、`scripts/dws-she-bridge.mjs`

## 1. 结论

1. **不需要特别的 sandbox。** 现有 Codex sandbox（`she-codex-acp-worker` / `codex-acp` recipe）直接复用，不预装 dws、不挂载钉钉凭据、不放桥接脚本。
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

因此：**sandbox 模板不做任何改动**；dws 是宿主侧 Connector，Codex sandbox 继续只跑 Codex agent。sandbox 重建后，dws 仍在宿主运行，下一条消息由 SHE 路由到重建后的 Codex sandbox；多轮上下文由 SHE AgentSession/Codex 会话恢复负责。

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
- **companion 托管**：本阶段 Connector `processMode=external`，由用户/系统服务启动 dws；companion 的 PWA 配置、env 模板、进程拉起与 token 自动生成为 Phase 2。

## 9. 验证

- 单元/集成测试（无需真实钉钉凭据）：
  - `apps/control-plane/tests/task-result-wait-service.spec.ts`：最后轮文本提取、截断、超时、中止、缺失任务；
  - `apps/control-plane/tests/server.spec.ts`：owner 与 connector token 的 `/v1/tasks/:id/wait` 授权、参数校验、`client.waitTask`；
  - `apps/control-plane/tests/dws-she-bridge.spec.ts`：mock Unix socket 服务端验证消息提交、多轮 wait、命令转发（含 `/compact` 超时与 taskId 等待）、会话环境变量兼容、截断与错误兜底；
  - `apps/control-plane/tests/context-compaction-service.spec.ts`：`/compact` 参数解析、总结→归档（先于 reset）→新会话→handover 一次性注入、问题路径 opener、失败/超时/取消/单飞/忙碌保护；
  - `apps/control-plane/tests/command-service.spec.ts`：`/compact` 分派与结果文本、压缩期间消息/`/submit` 拒绝、`/stop`/`/session new` 取消、群共享任务可见性；
  - `apps/control-plane/tests/connector-access.spec.ts` / `connector-registry.spec.ts` / `event-access.spec.ts`：群共享路由键、配置校验、allowlist principal 授权；
  - `apps/control-plane/tests/gateway-session-commands.spec.ts`：群共享模式下任意成员 `/session new` 共享新会话。
- 手工 dry-run：`dws dev connect --channel custom --agent-cmd "..." --dry-run` 可确认 custom invocations、`agent.memory=unsupported`、命令识别。
- **未验证**：真实钉钉凭据下的端到端 Stream 收发、真实 dws daemon + 真实 Codex sandbox 的联调、CLI Access 管控是否影响建连、真实 Codex thread 上的 `/compact` 总结轮耗时与 dws `--agent-timeout` 交互、群共享模式在真实钉钉群消息（多发送者/多群）下的端到端会话归属（需用户环境验证）。
