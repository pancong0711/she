# 任务单：Connector 访问模型简化与术语统一

> 日期：2026-12-14
> 状态：已实施，待 dev 实机验证
> 目标：把 Owner/User、用户访问、会话路由和 Team 授权四层概念拆开，简化固定小团队的 Connector 配置。

## 1. 背景

当前 Gateway 同时暴露：

- `ownerPlatformUserId`
- `allowUserAccess`
- `UserAgentGrant`
- `Conversation Entry Route`
- `direct / team-coordinator`
- ApprovalGrant / TaskExecutionGrant / WorkerGrant

对“一个 owner + 1~2 个固定 user”的小团队来说，普通用户难以判断这些字段之间的关系。尤其是：

- 在 Teams 创建的 Grant 不会出现在 Connector 的 UserAgentGrant 列表；
- `direct / team-coordinator` 容易被误解为 user/owner 角色；
- 一个 Bot 同时服务 owner 和 user 会把不同人的消息带入共享 Topic/Session 风险。

## 2. 采用的简化模型

### Owner Connector

```text
accessRole: owner
ownerPlatformUserId: 必填
accessMode: owner-only
defaultAgent: Coordinator Agent
其他平台用户: 拒绝
```

- owner 只对应一个 Coordinator Agent；
- 非 owner 消息由 Connector/control-plane 返回明确拒绝错误；
- 默认不向 user 开放；
- 不再要求 UserAgentGrant。

### User Connector

```text
accessRole: user
ownerPlatformUserId: 禁止填写
accessMode: allowlist | open
allowedPlatformUserIds: allowlist 时必填
defaultAgent: Direct Worker Agent
```

- allowlist 是推荐模式；
- open 必须显式选择；
- user 不需要 UserAgentGrant；
- user 只能 direct；
- Agent 必须无 Team 工具、不能 coordinator。

### 兼容模式

旧版 Connector 如果已有 `ownerPlatformUserId + allowUserAccess`，保留 `legacy-grant` 兼容路径：

- 继续按 UserAgentGrant 判断非 owner 用户；
- UI 标记为“旧版共享模式”；
- 新配置默认不生成该模式。

## 3. 任务拆分

| ID | 任务 | 状态 | 验收 |
|---|---|---|---|
| C1.1 | Protocol 增加 Connector accessRole/accessMode/allowedPlatformUserIds | [x] | owner/user profile 类型与测试 |
| C1.2 | Connector Registry 解析与校验新访问模型 | [x] | 多 owner connector 允许；user connector 名单/open 校验 |
| C1.3 | GatewayPrincipalResolver 支持 owner-only / allowlist / open | [x] | 无 UserAgentGrant 的 allowlist/open 测试 |
| C1.4 | Owner Connector 非 owner fail-closed | [x] | 有 legacy grant 也拒绝 |
| C1.5 | User Connector 只允许 direct leaf Worker Agent | [x] | coordinator/teamTools 负例 |
| C1.6 | PWA Connector 类型与访问名单 UI | [x] | Owner/User 分支、Agent 候选过滤、保存校验 |
| C1.7 | 去掉 Connector 普通 UI 中的 UserAgentGrant 创建入口 | [x] | 保留后端 API 与旧数据兼容 |
| C1.8 | Conversation Entry Route 降级为高级可选配置 | [x] | 普通场景无需填写 conversationId |
| C1.9 | user 会话按 principal 隔离 Topic/Session key | [x] | `connector + platform user + conversation` 单元测试 |
| C1.10 | 术语统一：Team / Owner / User / Coordinator Agent / Worker Agent | [x] | Gateway/Help/Teams 用户可见文案 |
| C1.11 | 文档与 dev release | [x] | 任务单、release note、manifest |

## 4. 非目标

- 本轮不删除 UserAgentGrant SQLite 表/API；
- 本轮不重命名内部 `AgentGroup`、`secretary`、`TeamLeadGrant` 等兼容类型；
- 本轮不实现完整 per-session workspace 隔离；
- 本轮不实现自动扫描历史会话生成 Entry Route。

> **2026-12-15 修正**：Owner Connector 的 `defaultAgent` 只是该 bot 的入口
> Agent，要求 `canBeEntry`，不要求 `canCoordinate`；Team Coordinator 的唯一
> 权威是 TeamGroup 的 active TeamLeadGrant，只在 Teams 页面设置，Gateway 只读
> 展示。详见 `docs/20261215-修复-Connector入口与Team-Coordinator职责拆分.md`。

## 5. 后续建议

1. 真实飞书群里验证 owner-only 拒绝回复；
2. 两个 user 共用同一 User Connector 时验证 Topic/Session 不交叉；
3. 再评估是否把 UserAgentGrant 完全合并为 Connector access list；
4. 统一内部类型命名时保留 protocol/API 兼容层。
