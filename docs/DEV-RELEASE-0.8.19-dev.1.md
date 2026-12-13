# SHE dev release 0.8.19-dev.1 / core 0.4.16-dev.1

> Channel: `dev`（固定 GitHub Release tag：`dev`）
> Date: 2026-12-13
> Companion: `0.8.19-dev.1`
> Core: `0.4.16-dev.1`
> 主题：小团队基础建设、Owner/User Gateway、能力矩阵与授权工作台

## 本版重点

### 1. Agent 能力矩阵

- 新增 `canExecute` / `canBeEntry` / `canCoordinate` / `teamTools` 四项有效能力 profile；
- 由 runtime recipe、health/handshake 和 deployment policy 合成；
- PWA Agents / Teams 能力 tab 只读展示；
- dsh-web 明确为 direct entry / leaf worker，不能成为 team coordinator；
- Connector 入口校验优先使用 `canBeEntry`，旧未 profile Agent 保留 secretary 角色兼容。

### 2. SHE 会话入口路由

- 新增 `ConversationRoute`：connector + platform user + conversation → entry Agent；
- SQLite migration v22；
- 显式 route 需要有效 UserAgentGrant 覆盖；
- Topic 内 entry Agent 固定，切换目标需要新会话/新 route；
- owner 可通过 `/connect` 选择目标 Agent；
- user 目标由 grant + route 固定，不能切换 Agent。

### 3. Owner/User Gateway 身份

- Connector 增加 `ownerPlatformUserId` / `allowUserAccess`；
- Bot 是渠道，不是 Owner；Owner 是 inbound actor.id 与 Connector 配置匹配的平台用户；
- 同一 Bot 可区分 owner / user；
- user-only bot 支持无 owner id，只走 UserAgentGrant；
- 新增 `GatewayPrincipalResolver`；
- user gateway 权限收紧：
  - 不能 `/agent`、`/model agent`、`/model`、`/connect`；
  - `/list`、`/stop`、`/status`、`/cancel` 限定 bound Agent；
  - 不能查看整个 TeamGroup 或分发任务。

### 4. UserAgentGrant 与 exclusive binding

- 新增 UserAgentGrant 数据/API/PWA 管理；
- external user 只允许 direct mode；
- user 目标必须是 non-coordinator leaf worker；
- 每 user + connector 最多一个 active exclusive Agent binding；
- 同一 Agent 不能被两个 user exclusive 绑定；
- owner 不能直接复用 user exclusive Agent；
- SQLite migration v23。

### 5. Grant 工作台与 Team 授权

- PWA `Authorizations` 合并 ApprovalGrant / TaskExecutionGrant / WorkerGrant；
- Team 页面 tab 化：概览 / 成员 / 能力 / 授权 / 任务 / 消息 / 审计；
- 新增 `TeamAuthorizationSummary` 聚合 API：
  - `GET /v1/agent-groups/:id/authorization-summary`；
- 新增通用 UI 组件：
  - `GrantGroupSection`；
  - `GrantSummaryCard`；
  - `GrantExpiryBadge`。

### 6. Help / CLI / 文档

- PWA HelpPanel 增加 PWA/CLI/API 边界、Owner/User/Connector、页面职责；
- CLI 新增 `she help` / `she --help`；
- 新增：
  - `docs/20261213-设计-人机小团队能力矩阵与SHE入口路由.md`
  - `docs/20261213-规划-Connector身份与OwnerUser网关权限.md`
  - `docs/20261213-审核-PWA-Grant整合与Team工作台.md`
  - `docs/20261213-说明-PWA信息架构与CLI-API边界.md`

## 验证

```text
pnpm typecheck                    ✓
pnpm test                         ✓ 157 files / 749 tests
PWA vue-tsc                       ✓
vite production build             ✓
core bundle smoke                 ✓
companion bundle verify           ✓
third-party notices check         ✓
git diff --check                  ✓
```

## 产物

```text
she-core-0.4.16-dev.1.tar.gz
she-companion-0.8.19-dev.1.tar.gz
she-launcher.mjs
core/core-release-manifest.json
companion/companion-release-manifest.json
```

## 校验值

```text
sha256 core:      811af0ad243011f2d94bc652c492a822b273c9720d74f1469f2f7552b026c62b
bytes core:       317399

sha256 companion: 322ad110a5055271214de705ead03cad54b73b1fd411fdd2796ef71627bcfaa5
bytes companion:  985038

sha256 launcher:  75d0a79127c7379e8d4e3d22ea54228834c7833d3fa8a9583e94d1a05c4ca978
bytes launcher:   34777

buildId:          20261213192227
source commit:    46249303bd34cad53aa379936ebfcc16c5153391
```

## 升级说明

- Companion/Core 可通过 dev 通道更新；
- SQLite schema 自动升级到 v23；
- 旧 Connector 如果没有 `ownerPlatformUserId`：
  - 固定 entry Agent 兼容行为保留；
  - user access 需要 owner 在 Connector 卡补全 owner id 或明确设为 user-only bot；
- 旧 ConversationRoute 如果没有 UserAgentGrant：
  - 新显式 route 必须补 grant；
  - 旧数据建议在部署机验证时逐条确认；
- user 绑定 Agent 必须是非 coordinator leaf worker；
- 本版不改变 Gateway/control-plane 基础协议版本。

## Known limits

- 同 bot owner/user 的真实 Docker + Gateway E2E 尚未在部署机执行；
- 远程部署机 companion URL / CORS / Private Network Access 尚未实机验证；
- PWA 浏览器级 E2E（Team tabs、Authorizations、旧深链）待补；
- owner 多 Connector canonical principal 映射尚未实现；
- ExecutionSlot / ResourcePool / per-session 并发仍为后续阶段。

## 发布记录

- GitHub fixed Release：`dev`
- Pages dev channel：`https://pancong0711.github.io/she/dev/`
- Companion manifest：`https://pancong0711.github.io/she/dev/companion-release-manifest.json`
- Core manifest：`https://pancong0711.github.io/she/dev/core-release-manifest.json`

## 发布状态

- GitHub Release `dev` assets 已上传；
- Pages dev manifests 已更新并完成在线 SHA-256 复核；
- PWA/companion 更新检查可读取：
  - `https://pancong0711.github.io/she/dev/companion-release-manifest.json`
  - `https://pancong0711.github.io/she/dev/core-release-manifest.json`
- Pages 部署 run：`49105387040`（success）；
- 远端发布 manifest commit：`08f006914cb597f2bce2114b81b4300b5d4c43fb`；
- 远端集成分支内容 commit：`2674f65dcbf21ddafc5152fbc4003c0784c18cdf`。
