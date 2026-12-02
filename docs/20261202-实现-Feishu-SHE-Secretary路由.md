# 实现说明：Feishu → SHE → Secretary 路由

> 日期：2026-12-02 ｜ 状态：第一切片已实现，待真机联调
> 工作树：`.worktrees/feishu-secretary`
> 分支：`feat/feishu-secretary-route`
> 目标：让 connector 把普通消息交给 SHE，由 SHE 根据明确的用户/会话路由到对应 secretary agent，并复用同一 AgentSession 做多轮对话。

## 1. 实现边界

本切片只做：

```text
Feishu connector（sandbox 外）
  → gateway.v1 POST /v1/messages
  → SHE SecretaryRouter
  → TaskSubmissionService
  → 指定 secretary agent
  → 复用该 conversation + agent 的 AgentSession
```

本切片不做：

- 不做 tenant 完整权限模型；
- 不做 mailbox；
- 不做 worker 任务分派；
- 不做 PWA/CLI 动态编辑路由；
- 不改变 connector 的连接方式；
- 不把 Feishu App ID/Secret 放进 agent sandbox。

## 2. 为什么用路由文件

第一版不引入完整 Connection/Tenant 数据库，先用一个受控 JSON 文件表达：

```text
哪个外部用户/会话 → 哪个 secretary agent
```

配置文件：

```text
$SHE_CONFIG_HOME/secretary-routes.json
默认：$SHE_HOME/config/secretary-routes.json
```

可用环境变量覆盖：

```sh
SHE_SECRETARY_ROUTES_FILE=/path/to/secretary-routes.json
```

配置入口已经接入 PWA Gateway 页面：

```text
Gateway → Secretary 路由
  ├─ 默认 Agent
  ├─ 默认 Workspace
  ├─ 添加/删除路由
  ├─ channel
  ├─ externalUserId
  ├─ conversationKey
  ├─ secretary agent
  └─ workspaceKey
```

控制面 API：

```text
GET /v1/secretary-routes
PUT /v1/secretary-routes
```

PWA 通过 companion 的 `/v1` 代理访问；保存使用原子写入和 0600 权限。

示例见：

```text
docs/examples/secretary-routes.example.json
```

## 3. 路由结构

```json
{
  "schema": 1,
  "defaultAgentId": "host:opencode-default",
  "defaultWorkspaceKey": "default",
  "routes": [
    {
      "id": "feishu-owner",
      "channel": "feishu",
      "externalUserId": "ou_owner_open_id",
      "agentId": "sandbox:secretary-owner:opencode",
      "workspaceKey": "owner"
    }
  ]
}
```

匹配优先级：

```text
1. channel + externalUserId（最高）
2. conversationKey
3. defaultAgentId
```

规则：

- 路由只依据 connector 提供的身份/会话元数据；
- 不从 prompt 文本推断 agent；
- 不允许 agent 自己选择路由；
- 路由文件不包含任何 secret；
- 外部用户 ID 是 Feishu open_id 等平台标识。

## 4. 关键代码

```text
apps/control-plane/src/secretary-routing.ts
  - SecretaryRouter
  - parseSecretaryRoutesConfig
  - loadSecretaryRouter

apps/control-plane/src/command-service.ts
  - resolveMessageRoute
  - submitMessage
  - ordinary message 不再固定走 TaskService 默认路径

apps/control-plane/src/main.ts
  - 加载 secretary-routes.json
  - 使用 TaskSubmissionService 提交消息
  - 复用 AgentSession

apps/control-plane/tests/secretary-routing.spec.ts
apps/control-plane/tests/command-service.spec.ts
```

## 5. AgentSession 复用

普通消息不再直接调用 `TaskService.submit`，而是调用 `TaskSubmissionService.submit`：

```text
conversationKey
  + routed agentId
  + workspaceKey
  + sessionMode: reuse
```

效果：

- 同一个 conversation + agent 优先复用已有 AgentSession；
- 第一次消息创建 topic，并把路由 agent 设为 topic defaultAgentId；
- 后续消息继续同一 session；
- Feishu thread/reply target 仍由 connector 的 RenderTarget 关联。

## 6. 启动与配置

1. 启动 control-plane；
2. 设置：

```sh
export SHE_SECRETARY_ROUTES_FILE="$SHE_CONFIG_HOME/secretary-routes.json"
```

3. 放入路由文件；
4. 确认目标 agent 在 `GET /v1/agents` 中健康且具有 `agent.prompt` capability；
5. Feishu connector 通过 `POST /v1/messages` 发送消息；
6. SHE 返回 `taskId/topicId`，后续 task event/RenderIntent 按原 target 回传。

如果 route 目标 agent 不存在、没有 `agent.prompt` 或不可用，`TaskSubmissionService` 会返回明确错误，不会静默退回默认 agent。

## 7. 当前限制

1. **没有 connectionId**
   当前路由键是 actor.id + channel，或 conversation.id。
   一个 SHE 连接多个 Feishu App 时，不同 App 的 open_id 可能冲突，后续需要 connector 在 extensions 中传 `connectionId` 或 appId。

2. **路由文件是静态配置**
   第一版没有 PWA/CLI 动态编辑 API。后续应增加 Connection 管理 API。

3. **slash command 仍走旧命令通道**
   本切片只路由普通消息；`/submit`、`/list` 等命令的 agent 路由和会话语义仍需后续统一。

4. **resident secretary runtime 仍是前提**
   目标 agent 应使用 OpenCode HTTP 或已补齐长连接的 dsh；one-shot dsh 不适合作为持续 secretary。

5. **没有 tenant 权限隔离**
   本切片不实现 tenant/principal/agent scope。不要把租户 agent 的访问控制交给路由文件单独兜底。

## 8. 验证

已运行：

```sh
./node_modules/.bin/tsc -b apps/control-plane/tsconfig.json --pretty false
./node_modules/.bin/vitest run apps/control-plane/tests --reporter=dot
```

结果：

```text
13 test files passed
57 tests passed
```

新增测试覆盖：

- 路由文件 schema 校验；
- channel + externalUserId 精确匹配；
- conversationKey 匹配；
- defaultAgentId 回退；
- prompt 文本不参与路由；
- message → submitMessage(route) 调用链。

## 9. 文件管理与并行开发

本工作树：

```text
/home/bot2603/Projects/2611she/.worktrees/feishu-secretary
branch: feat/feishu-secretary-route
```

dsh 长连接探索工作树：

```text
/home/bot2603/Projects/2611she/.worktrees/dsh-long-session
branch: feat/dsh-long-session
```

文件所有权：

| 线 | 主要文件 |
|---|---|
| Feishu→Secretary 路由 | `secretary-routing.ts`、`command-service.ts`、`main.ts`、`command-service.spec.ts`、`secretary-routing.spec.ts` |
| dsh 长连接 | `packages/adapters/agent-dsh/**`、`agent-runtime/dsh-driver.ts`、`dsh-driver.spec.ts`、broker transport 相关文件 |

不要在两个工作树同时修改同一文件。
dsh 线若确实需要改 `main.ts`，应先在自己的交付文档中记录冲突点，由主线合并时处理。

## 10. 下一步

1. 真机验证：Feishu bot → connector → SHE → OpenCode secretary；
2. 增加 Connection/Tenant 模型和 `connectionId`；
3. 增加 Connection/Tenant 模型并增强路由权限；
4. 与 dsh 长连接线汇合，支持 dsh secretary；
5. 再进入 secretary→worker 任务通道。


## 11. 与 feishu4dsh 的关系

本切片**没有从头实现 Feishu 连接器**。

使用的仍是现有 feishu4dsh standalone connector：

```text
Feishu
  ↔ feishu4dsh connector（外部进程，持有 App ID/Secret）
  ↔ gateway.v1
  ↔ SHE
  ↔ 路由到 secretary agent
```

SHE 侧新增的是：

- secretary route resolver；
- TaskSubmissionService 消息提交；
- AgentSession 复用；
- PWA Gateway 页面口径修正。

没有复制 feishu4dsh 的 transport、卡片、文件、审批或飞书 SDK。

## 12. PWA Gateway 页面修正

同一分支修正了 `apps/pwa/src/components/GatewayPanel.vue`：

- 主路径改为外部 feishu4dsh connector；
- 移除了“在 dsh profile 中安装插件”作为飞书连接前置条件；
- 移除了 legacy 内置 gateway 的新建/保存表单；
- legacy 只保留检测和停止入口；
- connector 探测改用 `/status` 语义提示；
- companion probe 现在区分 `reachable` 与 `ready`，HTTP 200 + `body.ok=false` 不会显示成 connected；
- 增加 Secretary 路由编辑器：
  - 默认 Agent / Workspace；
  - 路由列表增删改；
  - channel、externalUserId、conversationKey、agentId、workspaceKey；
  - agent 输入支持从健康 Agent Registry 补全；
  - 保存后立即更新 SHE 内存路由，无需重启 control plane；
- 明确 SHE/agent 不读取 Feishu secret。

验证：

```sh
apps/pwa/node_modules/.bin/vue-tsc -p apps/pwa/tsconfig.json --noEmit
cd apps/pwa && ./node_modules/.bin/vite build
```

均通过。

新增 companion 测试：`/status` 返回 HTTP 200 但 `body.ok=false` 时，
`reachable=true, ready=false`，不会再误报 connected。

## 13. 另一台电脑通过 PWA 测试

如果测试电脑上同时安装 SHE、connector 和浏览器，直接打开：

```text
http://127.0.0.1:8787
```

不需要 SSH 隧道。

如果从开发电脑访问测试电脑上的 PWA，再使用 SSH 端口转发：

```sh
ssh -L 8787:127.0.0.1:8787 user@test-machine
```

前提：

1. 测试电脑上的 companion/core 已启动；
2. 外部 feishu4dsh connector 已启动并配置 `/status` 端口；
3. PWA Gateway 页面填写 connector status URL，例如：
   `http://127.0.0.1:9090/status`；
4. PWA Gateway → Secretary 路由中填写并保存路由；
5. control plane 能发现目标 secretary agent，且 agent 健康、支持 `agent.prompt`。

测试顺序：

```text
PWA 打开 Gateway
  → 看到 control plane reachable
  → connector ready
  → 在 Secretary 路由中添加 open_id → secretary agent
  → 保存成功
  → Feishu 私聊 bot
  → connector 发出 message
  → SHE 返回 taskId/topicId
  → Feishu 收到 secretary 回复
```

如果 PWA 页面很旧，先强制刷新或注销 service worker。
