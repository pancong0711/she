# SHE dev release 0.8.57-dev.1 / core 0.4.54-dev.1

> Channel: `dev`
> Companion: `0.8.57-dev.1`
> Core: `0.4.54-dev.1`
> 主题：Team MCP 工具按角色加载与 User Connector Session 管理
> 状态：构建与发布准备中。

## 发布内容

### 1. Team MCP 工具按角色加载

- 宿主按 Agent 当前启用的 Team 成员关系与实时 Coordinator 身份计算工具面：
  - Worker：10 个工具（含 `team_list_messages`、`team_get_message`）；
  - Coordinator：全部 21 个工具；
  - 无团队 Agent：仅 `task_publish_artifact`。
- Runtime 创建/恢复协议新增可选 `allowedTeamTools`；TaskRunner 与 mailbox delivery 每轮注入最新工具面。
- ACP sidecar 将工具面绑定到会话 token，`tools/list` 返回会话允许的工具；调用被过滤工具返回明确引导错误；宿主侧权限校验保持不变。
- 未传 `allowedTeamTools` 时保持全量工具面，兼容新旧宿主/sidecar 混用。
- 统一 Team 工具名清单来源，Qoder 补齐 `team_list_pending_approvals`、`team_decide_permission`。

### 2. User Connector Session 管理

- 新增 `GatewaySessionCommandService`，User Connector 的 `/session`、`/session new`、`/session use`、`/session resume` 使用 principal-scoped `conversationKey` 查找 Topic。
- User 路径将当前会话记录到 `TopicAgentSessionPreference`，不写共享 `ConversationRoute`；下一条普通消息自动进入新选择的 Session。
- Owner 路径继续使用 `ConversationRoute`，行为保持不变。
- Session 切换/恢复校验 Topic 与 Agent 归属，阻止跨用户 Session 枚举。
- 新增 `agent_session.command` 审计事件。
- 新建 Session 初始状态改为 `idle`，修复未使用 Session 卡在 `starting` 导致无法恢复/关闭或阻塞 Coordinator 切换的问题。

## 验证

待构建完成后补充。

## 产物校验值

待构建完成后补充。

## 安装与更新

Dev manifests：

```text
https://github.com/pancong0711/she/releases/download/dev/core-release-manifest.json
https://github.com/pancong0711/she/releases/download/dev/companion-release-manifest.json
```

Pages dev channel：

```text
https://pancong0711.github.io/she/dev/core-release-manifest.json
https://pancong0711.github.io/she/dev/companion-release-manifest.json
```

Release URL：

```text
https://github.com/pancong0711/she/releases/tag/dev
```

## 发布状态

- 构建与发布准备中。

## 兼容性

- 不修改 SQLite schema、gateway.v1 既有必填字段、model-proxy capability/token 持久化格式或 feishu4dsh connector `0.29.0` pin；
- 新增 `allowedTeamTools` 为可选字段，未传时回退全量 Team 工具；
- 旧 worker 镜像需重建后获得按角色过滤能力；
- companion `0.8.57-dev.1`、core `0.4.54-dev.1`。

## 已知限制

- OpenCode 等 sidecar 级固定 token 的 runtime 无法按会话区分工具面，仍回退全量工具；
- 无团队 Agent 若 `teamToolsPolicy=none` 则不会注入 Team MCP，此时没有 `task_publish_artifact`；
- 历史遗留的 User Connector 误写 `ConversationRoute` 不做破坏性清理，当前代码不再读取；
- TT-7 prompt 注入压缩、TT-8 schema 瘦身与真实 runtime 请求抓取仍为后续独立优化项。
