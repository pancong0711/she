# ADR-0009：PWA 权限管理与远程连接用户边界

> 日期：2026-12-13
> 状态：建议采纳；当前实现仍以本地单用户 + 全局 Bearer token 为主
> 关联：ADR-0002、ADR-0005、ADR-0006、`docs/REQUIREMENTS.md`、`docs/20261213-修复-运行时P0与FlatTeam可靠性.md`

## 1. 问题

两个容易混淆的问题是：

1. 是否应该把 SHE 的全部权限都放到 PWA 网页上管理？
2. 远程连接 SHE 时，是否只给一个“用户权限”就足够？

结论先说：

- **PWA 可以是权限管理的主要 UI，但不能成为权限的权威来源。**
- **远程连接不能只停留在“已登录用户”这一级；必须是可审计、可撤销、对象级 scoped actor。**
- 本地 owner 权限、远程用户权限、Agent capability 和沙箱内 capability 是四个不同平面，不能合并成一个布尔值。

## 2. 四个权限平面

### 2.1 本机系统权限

例如 Docker socket、文件系统绝对路径、安装/更新、root-ish 操作。

- 只由 launcher / companion / broker 的受控动作持有；
- PWA 不直接持有 Docker socket；
- Agent 和远程用户永远不能直接获得本机 root 或任意路径写入能力；
- 这是 ADR-0002、ADR-0005 已确定的边界。

### 2.2 控制面 actor 权限

也就是“谁可以命令 SHE 做什么”。

建议的最小 actor：

```text
Principal
  id
  kind: local-owner | remote-user | gateway-service | agent
  tenantId / homeId
  scopes[]
  topicGrants[]
  channelBindings[]
  disabledAt?
```

控制面每个 HTTP/CLI/网关命令都必须先解析 actor，再检查 scope 和对象归属。Bearer token 只证明“请求来自某个受信客户端或用户”，不能直接等价于全部 admin 权限。

### 2.3 Team / Agent capability

例如：

- `canExecute`
- `canDelegate`
- `canReadTeamResults`
- `canCancelOwnChildren`
- `allowedDelegateTargets`
- `modelPolicy`

这些是**Agent 在团队中的能力**，不是人类用户的权限。PWA 管理它们，但执行时由 `TeamToolService` / `TaskSubmissionService` 在服务端校验。

### 2.4 Sandbox runtime capability

例如：

- 是否能调用 host-mediated Team MCP tools；
- 是否允许模型切换；
- 是否暴露事件流；
- 沙箱内的 MCP token、model-proxy token、OpenCode service credential。

这些由 sidecar/runtime 声明并验证，不能由 PWA checkbox 自行“授予”。PWA 只能展示和做允许范围内的配置。

## 3. PWA 应该负责什么

合理：

- 作为本地 owner 的管理 UI 与审批 UI；
- 展示 agent health、sandbox 状态、team membership、模型策略、预算、事件；
- 启动受限 broker/companion action；
- 对危险动作显示影响范围并收集二次确认；
- 展示当前 actor 的 scopes，避免“UI 上看不到但 API 能调用”；
- 管理远程用户的 channel binding 和 topic grant（服务端持久化）。

不合理：

- 只在 Vue 页面里隐藏按钮，API 不校验；
- 把 `admin` 或 `owner` 布尔值塞进 localStorage 作为权限；
- PWA 页面直接持有 Docker socket、provider key、shell 权益；
- 把全部危险动作都做成一个“PWA 已登录即可调用”的 API；
- 把 team capability 写进前端后由 Agent 自己声明。

原则：

> **PWA 是 policy 的编辑器和展示面；control-plane 是 policy 的唯一执行点。**

## 4. 远程连接不应只是“用户权限”

当前 gateway 侧的基本模式是：

```text
Feishu / channel
  -> gateway adapter
  -> gateway.v1
  -> control-plane
```

如果远程连接只区分“用户已认证/未认证”，会有几个问题：

- 不能限制用户只能操作某个 Topic；
- 不能阻止远程用户管理 agent、sandbox、credential 或更新；
- 不能在某人被移出团队后立即撤销所有历史 channel 的能力；
- 不能做独立审计：到底是哪个外部用户触发了危险动作；
- 被共享的机器人/群聊会把一个人的权限扩散给所有人。

建议引入显式 gateway identity binding：

```text
channel: feishu
externalUserId: ou_xxx
externalChatId: oc_xxx
  -> SHE Principal: remote-user:<id>
  -> topicGrants: [{ topicId, scopes }]
```

默认远程 scopes：

```text
topic.read
message.send
task.submit
task.read
interaction.respond
model.view
```

默认不授予：

```text
agent.manage
sandbox.manage
team.manage
credential.manage
workspace.grant
model.credential.manage
gateway.manage
update.install
admin.*
```

高风险动作必须进入审批：

- sandbox create/stop/destroy/recreate；
- model proxy/credential 绑定和轮换；
- workspace 授权变更；
- Team member/capability/modelPolicy 变更；
- 远程用户提升 scope；
- 导出大量历史/事件。

## 5. 推荐对象与 scope

建议最小 scope 词汇：

```text
topic.read
message.send
task.submit
task.read
task.cancel.own
interaction.respond
team.read
team.manage
agent.read
agent.manage
sandbox.read
sandbox.manage
workspace.grant
credential.manage
gateway.manage
admin.store
admin.update
```

关键规则：

1. scope 必须与对象绑定：`topic:<id>`、`team:<id>`、`sandbox:<name>`。
2. gateway 用户默认只能访问其绑定的 Topic，不自动拥有同 home 下全部 Topic。
3. 管理动作使用独立 scope，不由 `topic.read` 推导。
4. 远程用户不能把权限再委托给其他用户，除非显式拥有 `grant` scope。
5. 每次 scope 变更、审批和危险动作写 audit event。
6. token 不包含权限快照，只表示 actor 身份；权限从服务端主存储实时查询，避免撤销延迟。

## 6. 当前实现差距

当前代码的主要边界：

- control-plane/broker 使用本地 Unix socket + 单一 Bearer token；
- 适合“本机单 owner + 受信 CLI/PWA”的部署；
- gateway.v1 已有 channel/conversation 身份信息，但尚未形成通用 Principal/scope 层；
- PWA 大量页面直接调用本地 admin API；
- Team capability 在控制面校验，但远程人类 actor 权限体系尚未独立建模；
- 还没有通用的 approval 数据模型和 audit actor 链。

因此当前方案可以继续用于本地开发/单用户环境，但不能把“远程用户已连接”直接解释为“可执行全部用户操作”。

## 7. 落地顺序

### Phase A：只读与防扩散

- 引入 `Principal` 与 `Actor`；
- control-plane 路由记录 actor；
- gateway channel user 映射到 principal；
- 远程默认只开 `topic.read`、`task.read`、`interaction.respond`。

### Phase B：对象级写入

- 增加 topicGrants 与 scope 校验；
- `message.send` / `task.submit` 只对绑定 Topic 生效；
- 增加 audit event 的 actor/channel 字段。

### Phase C：危险动作审批

- approval request/decision 持久化；
- 远程用户不能直接执行 admin/sandbox/credential 操作；
- PWA 显示审批队列并服务端记录决定。

### Phase D：PWA 权限 UI

- PWA 展示 actor、scope、topic grant 和审批历史；
- 管理 UI 只能写服务端 policy，不保存权威状态；
- 增加负例测试：隐藏的按钮对应 API 仍必须被拒绝。

## 8. 验收标准

- 远程用户即使知道完整 HTTP 路径，也只能访问被 grant 的 Topic；
- `/v1/admin/*`、broker exec、sandbox destroy、credential、gateway 配置对远程用户返回 403；
- 同一 channel 被多人使用时，命令归属到正确的 principal；
- scope 撤销后，下一个请求立即失效；
- 所有危险动作有 actor、scope、对象、approval、result 的审计链；
- PWA 不保存可被篡改的 admin 权限布尔值；
- 没有 PWA 的情况下，CLI 与 gateway 仍遵守同一套服务端 policy。

## 9. 结论

**把全部权限都放到 PWA 网页上不合理；远程连接只有一个“用户权限”也不合适。**

更合理的模型是：

```text
PWA = 本地 owner 的管理/审批 UI
control-plane = 唯一权限执行点
gateway = 远程用户身份与 channel 边界
Team/Agent = 独立 capability 平面
Sandbox/Sidecar = 独立 runtime capability 平面
```

在实现通用 Principal/scope/approval 之前，应把远程连接明确标注为**单用户受信 gateway**，不要用它承载多用户或高风险管理操作。
