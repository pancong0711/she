# SHE dev release 0.8.20-dev.1 / core 0.4.17-dev.1

> Channel: `dev`（固定 GitHub Release tag：`dev`）
> Companion: `0.8.20-dev.1`
> Core: `0.4.17-dev.1`
> 主题：全功能 dev 基线整合与实机问题修复

## 本版重点

### 1. 全功能 dev 基线合并

- 合并 Approval/Task 线的 Agent 能力矩阵、Conversation Entry Route、Owner/User Gateway、UserAgentGrant 与 Authorizations 工作台；
- 合并 Group Backup 线的百度网盘备份/恢复、Baidu PCS/OAuth、客户端加密、catalog、backup hold 与用户批准 restore；
- 合并 ACP runtime 线的 dsh/Qwen 并发 session、共享 Agent transport、Team MCP server 与 Agent Work Scheduler；
- 合并 PWA 路由级动态加载、Teams 组件拆分、请求去重和布局压力门禁。

### 2. feishu4dsh 与 SHE client

- feishu4dsh 固定到 SHE 已验证的 `0.27.3`；
- `@she/client` 目标版本提升到 `0.1.4`；
- 上游更新检查继续区分 `newer_verified` / `newer_unverified`，未验证版本不会自动安装；
- 已安装 `@she/client 0.1.4` 时不再因过时的目标 `0.1.3` 被判定为需要重装。

### 3. SQLite migration v24 修复

修复多个集成线重复使用 schema version 22/23 引发的实机问题：

- 旧数据库升级后 `user_agent_grants` 不存在（`no such table`）；
- Approval 线把新的 entry route 结构写进旧 `conversation_routes` 表后与主线的 active route 结构冲突；
- 新增条件修复迁移 v24：
  - 按真实表结构判断，而不是只信 `schema_migrations` 版本；
  - 创建/保留 `user_agent_grants`；
  - 将 approval 线旧表里的 entry routes 无损迁移到 `conversation_entry_routes`；
  - 恢复主线 `conversation_routes` active-agent 表结构。

### 4. 审批 principal 修复

- 标准 companion 通过 `run-core` 在本机启动 core 时，显式注入本地 PWA principal `pwa:local-user`；
- 修复 PWA 审批动作报错：`approval actions require an explicit authenticated principal`；
- connector 携带的签名 actor assertion 仍然优先；非法或过期签名继续 fail-closed，不会回退为本地 principal。

### 5. PWA 文案与页面职责

- 成员页不再重复展示紧凑能力矩阵；能力仍在独立“能力”tab 只读展示；
- Gateway Connector 卡片统一展示 Agent Group、Entry/默认 Agent、Owner platform user ID、allow user access、UserAgentGrant 与 Conversation Entry Route。

## 验证

```text
pnpm typecheck                    ✓
pnpm test                         ✓ 178 files / 850 tests
PWA build                         ✓
SQLite migration collision tests  ✓
notices:check                     ✓
git diff --check                  ✓
```

## 升级说明

- 安装新版 companion 后需更新 core 到 `0.4.17-dev.1` 并重启 core，SQLite 会自动应用 v24 修复迁移；
- 审批动作的本地 principal 由新 `run-core.mjs` 注入；外部自定义 core 启动方式仍应显式设置 `SHE_APPROVAL_PRINCIPAL_ID` 或 `SHE_APPROVAL_ACTOR_SECRET_FILE`；
- 旧 Connector 建议在 Gateway 中补齐 Owner platform user ID，或明确配置为 user-only bot；
- external user 的 UserAgentGrant 仍只允许 direct，不能获得 team-coordinator 或 Team 工具权限。

## Known limits

- 同 bot owner/user 的真实 Docker + Gateway E2E 仍需在部署机复验；
- 浏览器级 PWA E2E（Entry Route、UserAgentGrant、Grant 工作台、旧深链）待补；
- 百度网盘 OAuth / 上传 / 恢复仍需部署机账户与网络环境复验；
- ExecutionSlot/ResourcePool/per-session 并发仍为后续阶段。

## 产物校验值

```text
sha256 core:      55af578dffcc98585235ed55ee5a6b00323df361eff2d84b3881145cc2e36ffb
bytes core:       352691

sha256 companion: f2f4953b1138546d7807462930ffb672c38f993e5e1e7fdf54acc8e99fceed41
bytes companion:  1736907

sha256 launcher:  ce8f843be06cc54919ef03b1794254a29243203a83e8d89c50307da8e3b286ef
bytes launcher:   36006

buildId:          20261213231203
source commit:    cdb4377facd9d110152a698717e39d8102951f4b
```
