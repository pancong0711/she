# 说明：PWA 信息架构、页面职责与 CLI/API 边界

> 日期：2026-12-13
> 状态：当前 PWA 信息架构基线
> 目的：方便人类和 AI 理解页面职责、避免功能重叠，并明确 PWA、CLI、control-plane 的关系。

## 0. 结论

1. **PWA 不是 CLI 的界面壳。**
2. PWA、CLI 都是 SHE control-plane 的客户端：

```text
PWA
  -> 本机 companion HTTP API
  -> control-plane HTTP/Unix-socket API

CLI
  -> control-plane Unix socket

Control-plane
  -> 唯一业务状态机、持久化、授权与审计
```

3. PWA 负责 owner 管理面和可视化工作台；CLI 负责脚本/自动化/AI 调用；两者共享同一套服务与数据。
4. 页面按“用户任务”拆分，而不是按后端 repository 或 CLI 命令拆分。
5. 长期授权统一收敛到 `Authorizations` 页面；Team 卡只保留团队作用域摘要。

## 1. 页面职责矩阵

| 页面 | 主要职责 | 不负责 |
|---|---|---|
| Dashboard | readiness、health 聚合、最近任务/资源摘要 | 配置、审批、详细任务操作 |
| Chat | 面向 Topic/AgentSession 的对话与任务执行 | Team/Agent 管理 |
| Topics | Topic、conversation binding、AgentSession、默认 Agent | 任务详情、审批 |
| History | Tasks + Events 统一历史视图 | WorkTask 结果、长期授权 |
| Schedules | 定时/周期任务与运行历史 | 普通任务详情 |
| Teams | TeamGroup tab 工作台：概览 / 成员 / 能力 / 授权 / 任务 / 消息 / 审计 | 全局授权中心、Connector 配置 |
| Approvals | 待处理/已处理审批决策 | 长期 Grant 创建 |
| Authorizations | ApprovalGrant / TaskExecutionGrant / WorkerGrant 长期授权管理 | 具体审批决策 |
| Results | WorkTask 结果、执行进度、验收摘要 | 原始 Task/Event 历史 |
| Agents | Agent registry、health、能力、模型、诊断 | Connector 渠道配置 |
| Sandboxes | Sandbox 生命周期、Agent recipe、资源、命令执行 | Agent 逻辑路由 |
| Workspaces | 宿主机目录授权注册表 | Sandbox 运行状态 |
| Model Access | 宿主 API key、Provider Route、model-proxy capability | Agent runtime 选择 |
| Gateway | Connector 渠道配置、Owner/User 身份、Entry Agent、用户访问、进程状态 | Team 任务内容、审批决策 |
| Install & Doctor | companion/core/broker 安装、更新、环境检查 | 业务数据管理 |
| Packages | 软件包与依赖清单、安装入口 | 运行时状态 |
| Agent Migration | 本机 Agent 发现、迁移计划与执行 | 日常 Agent 管理 |
| Settings | companion URL、服务状态、worker/workspace 配置 | Team/Grant/Connector 业务配置 |
| Help | 概念、边界、操作说明、文档链接 | 业务操作 |

## 2. 本轮信息架构调整

### 2.1 合并 Grants 与 Run Grants

旧导航：

```text
Approvals
Grants
Run Grants
```

新导航：

```text
Approvals
Authorizations
```

`AuthorizationsPage` 内部按授权意图分 tab：

```text
工具代批   -> ApprovalGrant
任务推进   -> TaskExecutionGrant
共享执行池 -> WorkerGrant
```

原因：

- 三者都是“长期授权”，用户心智一致；
- 但底层语义不同，不能合并数据库表；
- 旧 `#/grants` 与 `#/execution-grants` 深链在 PWA 中重定向到 `#/authorizations`。

### 2.2 Team 卡保留团队作用域授权摘要

Team 卡负责：

- 与当前 Team 相关的 ApprovalGrant / TaskExecutionGrant；
- 与本团队成员相关的 shared WorkerGroup WorkerGrant 摘要；
- 创建/撤销入口。

全局 `Authorizations` 负责跨团队管理。两者是不同视图，不重复实现业务逻辑。

### 2.3 不合并但保持相邻的页面

- Approvals vs Authorizations：一个是具体决策，一个是长期授权。
- Topics vs Chat：一个是容器/绑定管理，一个是具体对话执行。
- History vs Results：一个是 Task/Event 原始历史，一个是 WorkTask 结果/验收。
- Sandboxes vs Workspaces：一个是运行实例，一个是宿主机目录授权。

## 3. Owner/User 相关 UI

Owner/User 不新增独立设置页。相关配置在 Gateway → Connector 卡：

```text
Connector
  - 渠道凭据 / 状态 / 启停
  - Owner platform user ID
  - Allow user access
  - Owner default entry Agent
  - 用户访问
      - Platform user ID
      - Bound entry Agent
      - UserAgentGrant
      - ConversationRoute
```

规则：

- Bot 是渠道，不是 Owner；
- Owner 是 `ownerPlatformUserId` 对应的平台用户；
- User 必须有 active exclusive UserAgentGrant；
- 普通 User 只允许 direct 绑定一个 leaf worker；
- Owner 可以选择任意非 exclusive Agent；Gateway 使用 `/connect` / `/connect <agent-id>` 列出和选择目标。
- PWA 管理面仍 owner-only，由 loopback/SSH -L 保护。

## 4. 页面与 API 的关系

PWA 页面只调用 `apps/pwa/src/api/*`，不直接访问 store、Docker 或文件系统。

```text
Page
  -> apps/pwa/src/api/<domain>.ts
  -> companion HTTP
  -> control-plane route
  -> domain service
  -> repository / runtime / broker
```

禁止：

- 页面直接调用 broker socket；
- 页面直接读写 SQLite；
- 页面直接实现 Task/Grant 状态机；
- 页面用 UI 状态替代服务端授权。

## 5. 帮助与文档约定

### 5.1 PWA Help

`HelpPanel.vue` 应维护：

- PWA/CLI/API 边界；
- Owner/User/Connector 身份；
- 页面职责表；
- 常见故障排查；
- 文档深链。

### 5.2 CLI

CLI 是同一 control-plane 的客户端，不复制业务逻辑。

新增 `she help` / `she --help` 输出，包含：

- global options；
- command groups；
- JSON envelope 说明；
- PWA/CLI/API 边界提示。

### 5.3 AI 使用建议

- 优先调用 CLI 的 `--json` 输出；
- 需要写操作时先确认目标 Topic/Agent/Team/Grant；
- 不读取或打印平台 Secret；
- Owner/User 身份由 Connector + actor.id 决定，不允许 AI 自行切换；
- 授权/审批操作必须保留审计。

## 6. 本轮 UI 组件收敛

- `TeamAuthorizationPanel` 使用 `GrantGroupSection`、`GrantSummaryCard`、`GrantExpiryBadge`；
- Teams 页面改为 tab 工作台，避免所有卡片纵向堆叠；
- Team 授权仍通过 `TeamAuthorizationSummary` 聚合 API 加载；
- 旧 Grants / Run Grants 深链继续兼容；
- 能力 tab 复用 `AgentCapabilityMatrix`。

## 7. 后续重构候选

1. 抽取通用 `PageHeader` / `SectionCard` 组件，减少页面标题和卡片重复；
2. 抽取通用 Grant 列表/表单组件；
3. Team 页面拆分 tab：成员 / 能力 / 授权 / 任务 / 消息 / 审计；
4. Approvals 与 Authorizations 可进一步共享筛选/状态 badge；
5. Help 页面从静态长文拆成概念、页面、故障排查三块；
6. 增加 PWA 浏览器级 E2E 覆盖深链兼容和页面切换。
