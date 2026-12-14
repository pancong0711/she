# SHE dev release 0.8.21-dev.1 / core 0.4.18-dev.1

> Channel: `dev`
> Companion: `0.8.21-dev.1`
> Core: `0.4.18-dev.1`
> 主题：Connector 访问模型简化、Owner/User 分层与术语统一

## 本版重点

### 1. Connector 类型简化

- Owner Connector：
  - `accessRole=owner`
  - `accessMode=owner-only`
  - 必须填写 ownerPlatformUserId
  - 固定绑定 Coordinator Agent
  - 非 owner 消息明确拒绝
- User Connector：
  - `accessRole=user`
  - `accessMode=allowlist|open`
  - 访问名单模式必须填写平台用户 ID
  - 固定绑定无 Team 工具的 Direct Worker Agent
  - 不需要 UserAgentGrant

### 2. UI 优化

- Gateway 普通界面移除 UserAgentGrant 创建入口；
- 用“Connector 类型 / 访问名单 / Coordinator Agent / Direct Worker Agent”替代 grant 术语；
- Conversation Entry Route 改为高级可选项；
- conversationId 仅在需要按具体平台会话固定 Agent 时填写；
- Teams 用户可见角色改为 Coordinator Agent / Worker Agent。

### 3. 会话隔离

- user 的 Topic/Session key 包含：
  - connectorId
  - platformUserId
  - conversationId
- 两个 user 即使在同一平台群聊中对同一个 User Connector 发消息，也不会共享同一个 Topic/Session key；
- owner 保持原有 conversationKey，避免破坏已有 Topic。

### 4. 兼容性

- 保留 `legacy-grant` 模式：旧 Connector 的 ownerPlatformUserId + allowUserAccess + UserAgentGrant 行为继续可用；
- UserAgentGrant 表和 API 未删除；
- 允许同一 owner 配置多个 Owner Connector，便于多个项目/多个 Bot。

## 验证

```text
pnpm typecheck                    ✓
pnpm test                         ✓ 179 files / 855 tests
notices:check                     ✓
release hygiene                   ✓
```

## 升级说明

- 新配置建议：
  - Owner Bot → Owner Connector + Coordinator Agent；
  - User Bot → User Connector + allowlist + Direct Worker Agent；
- 旧 Connector 可保持 legacy-grant，或在 Gateway 中显式迁移；
- 升级 Core 后 user 会话 key 会变化，旧 user 共享 Topic 不会自动迁移；如需保留历史，请在实机验证时人工确认；
- owner Bot 默认不向 user 开放。

## 产物校验值

```text
sha256 core:      24e4689960e74dd1bc7a4eaaf5719e4882270dc1e32870293c7244f977057095
bytes core:       354034

sha256 companion: c22f335e840f963b83d46bd09a524077115c7d039159303946da721fe79e9b6c
bytes companion:  1738243

sha256 launcher:  ce8f843be06cc54919ef03b1794254a29243203a83e8d89c50307da8e3b286ef
bytes launcher:   36006

buildId:          20261214130329
source commit:    7a5c4e0f5b3938f2aeaa973fa9e419fb35614d63
```
