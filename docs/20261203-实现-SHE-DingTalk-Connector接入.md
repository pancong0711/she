# 实现：SHE DingTalk Connector 接入

> 日期：2026-12-03
> 状态：PWA/companion 首期接入完成，待真实钉钉应用联调
> 开发基线：`integration/feishu-secretary-dsh`，包含 `feat: bind each connector to a dedicated secretary agent`（c8ced98）
> 平台实现：feishu4dsh `0.24.2` 的 `src/platforms/dingtalk/**`

## 1. 为什么在这个 worktree 开发

SHE 当前正在整合 Connector Registry、companion 托管和 Secretary Agent 绑定。
本次直接在 `integration/feishu-secretary-dsh` 上继续，不另起一套 connector 模型，复用：

- Connector Registry 的 `id/channel/agentId/statusEndpoint/processMode/envFile/restartPolicy`；
- `connectorId -> 专用 Secretary Agent` 的 fail-closed 路由；
- companion-managed 进程启动、停止、重启和日志脱敏；
- 现有 Gateway PWA 页面和状态聚合。

## 2. 接入链路

```text
钉钉 Stream Mode
  ↕ dingtalk-stream SDK
dingtalk4dsh-gateway --env-file <0600 env>
  ↕ gateway.v1 over SHE control Unix socket
SHE control plane
  ↕ Connector Registry: connectorId -> agentId
专用 Secretary Agent
```

SHE core 仍然不 import 钉钉 SDK，不保存钉钉 Client Secret，不持有钉钉 reply webhook。

## 3. 已实现

### 3.1 Connector 安装与进程

- 固定 release 安装校验同时要求：
  - `feishu4dsh-gateway --version`
  - `dingtalk4dsh-gateway --version`
- companion 安装后同时生成两个 launcher wrapper；
- `ConnectorProcessManager` 将 `channel=dingtalk` 映射到固定命令
  `dingtalk4dsh-gateway --env-file <path>`，不接受任意 shell；
- 钉钉 Connector 复用现有 `never/on-failure` 重启、0600/0400 env 权限校验和日志脱敏。

### 3.2 PWA Connector 配置

Gateway 页面现在提供：

- “添加飞书 Connector”和“添加钉钉 Connector”两个入口；
- 钉钉默认：
  - connectorId：`dingtalk-owner`，冲突时递增；
  - status endpoint：`127.0.0.1:9190` 起的空闲端口；
  - capabilities：`text.inbound,text.outbound,markdown.outbound`；
- 钉钉凭据字段：Client ID、Client Secret、可选 Robot Code；
- ACL 字段：Allowed sender IDs、Allowed conversation IDs；
- 必填专用 Secretary Agent，一个 Agent 不能绑定多个 Connector；
- 保存后写入 0600 env 文件，Registry 只存路径与非 secret 元数据；
- 状态卡按 channel 显示钉钉/飞书 transport 与错误。

### 3.3 companion env 管理

通用化 `connector-env.mjs`，支持：

- `nextConnectorDefaults(existing, { channel })`；
- `serializeConnectorEnv(input)` / `readManagedConnectorEnv()`；
- 飞书 env 保持原格式；
- 钉钉 env 写入：

```text
DINGTALK_CONNECTOR_ID=<connectorId>
DINGTALK_HEALTH_PORT=<status port>
DINGTALK_CLIENT_ID=<client id>
DINGTALK_CLIENT_SECRET=<secret>
DINGTALK_REQUIRE_MENTION=1|0
DINGTALK_ROBOT_CODE=<optional>
DINGTALK_ALLOWED_SENDER_IDS=<optional csv>
DINGTALK_ALLOWED_CONVERSATION_IDS=<optional csv>
SHE_CONTROL_SOCKET=<control socket>
SHE_TOKEN_FILE=<token file>
DINGTALK_SHE_CURSOR_FILE=<cursor file>
```

读取接口只返回 `clientIdConfigured/clientSecretConfigured/credentialsConfigured` 等摘要，不返回 secret 值。

### 3.4 路由

- Connector Registry schema 本身已支持任意 `channel`；
- Connector→Agent 路由没有 Feishu 特判，钉钉 Connector 同样按 `connectorId` 解析专用 Secretary Agent；
- legacy SecretaryRoute 的 Channel 下拉已启用 DingTalk，但新配置仍应以 Connector 绑定 Agent 为主路径。

## 4. 测试

新增/更新：

- companion connector env：钉钉默认 id/端口/env、0600 写入、secret 不回显；
- companion process manager：DingTalk launcher 解析；
- control-plane connector routing：DingTalk connector 也能绑定专用 Secretary Agent；
- PWA 类型检查与现有 connector setup 测试。

验证结果：

```text
tsc -b                                      ✓
vue-tsc --noEmit                            ✓
vitest run                                  ✓ 80 files / 386 tests
```

## 5. 当前边界

钉钉 connector 首期仅支持 Stream Mode 文本/Markdown 双向：

- 不支持卡片；
- 不支持文件发送；
- 不支持审批/表单；
- 不支持图片；
- 不支持主动推送，回复依赖钉钉 `sessionWebhook`；
- 群聊需按 `DINGTALK_REQUIRE_MENTION` 配置 @ 机器人；
- 尚未使用真实钉钉租户完成端到端验收。

因此当前状态是“PWA 可配置、companion 可托管、协议链路可联调”，不是“钉钉全能力生产可用”。

## 6. 真机验收清单

- [ ] PWA 安装 connector 后两个 binary 都可用；
- [ ] 添加钉钉 Connector 自动分配 `dingtalk-owner`、9190 端口和 env 文件；
- [ ] 绑定专用 Secretary Agent 后保存并启动；
- [ ] `/status` 显示 DingTalk transport connected、SHE connected、ready；
- [ ] 钉钉单聊文本消息进入正确 Topic/Task，并返回该 Agent 的 Markdown/文本回复；
- [ ] 群聊 @ 机器人与不 @ 的行为符合配置；
- [ ] 钉钉 ACL 拒绝未授权 sender/conversation；
- [ ] Connector 重启后 cursor 恢复且不重复建 Task；
- [ ] 两个钉钉 App 使用不同 connectorId/env/Agent，消息不串线；
- [ ] Agent prompt、Registry、日志中均不出现 Client Secret。
