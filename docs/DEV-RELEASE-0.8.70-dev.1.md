# SHE dev release 0.8.70-dev.1 / core 0.4.67-dev.1

> Channel: `dev`
> Companion: `0.8.70-dev.1`
> Core: `0.4.67-dev.1`
> 主题：Connector 首条消息默认 Workspace 引导与 User principal 隔离修复
> 状态：待发布。

## 发布内容

### 1. 修复 Connector 首条消息被 `workspaceId` 校验拒绝

- 现场：DingTalk/Feishu connector 与 SHE 已正常握手（`connect success`、`ready`、`running (SHE backend)`），但首次入站消息提交 `/v1/messages` 时卡片显示 `SHE error: workspaceId, topicId, teamGroupId or parentTaskId is required`；失败消息留在 connector inbound spool 中，每次重启后重复恢复并再次失败。
- 根因：Topic 降级 Phase 4.1d 移除 `conversationKey`-only 自动建 Topic 兜底后，`resolveBoundConnectorRoute()` 仅在已有且 Agent 匹配的 `ConversationRoute` 上返回 `workspaceId`。新会话尚未写路由（而路由又只在提交成功后回写），形成首条消息死锁。
- 修复：新增 `resolveConnectorWorkspace()`，按以下确定性顺序解析硬范围并回传：
  1. 既有 `ConversationRoute.workspaceId`；
  2. 既有路由 Topic 标签派生的 Workspace；
  3. Connector 显式 `defaultWorkspaceId`；
  4. legacy TeamGroup Topic 派生 Workspace；
  5. 确定性、路径安全的 per-connector 虚拟默认 Workspace（`workspace-connector-<slug>-<hash>`）。
- `ConversationRoute.workspaceId` 在 Agent/session 变化时保留并透传；`/session` 与 `/submit` 在空白会话上复用同一默认 Workspace。

### 2. User Connector principal 隔离

- User Connector 自动创建的默认 Workspace 使用 `principal:<principalId>` 作为哈希隔离 scope，避免 open/allowlist 模式下不同外部用户共享 Agent+Workspace Session preference 或写锁范围。
- 既有显式 ConversationRoute Workspace 与 Connector 显式默认 Workspace 行为保持不变。

### 3. Connector 默认 Workspace 配置与 PWA

- Protocol `ConnectorInstanceView` 新增 additive 可选字段 `defaultWorkspaceId`；Connector Registry 解析并持久化。
- Control-plane 保存 Connector Registry 时校验默认 Workspace 存在且为 active；运行时解析到缺失/归档 Workspace 时返回明确错误，不再落入模糊 scope 校验失败。
- PWA Gateway 页面新增“默认 Workspace（可选）”选择器与状态标签；留空时走自动解析链路。

## 审核结论

| 问题 | 级别 | 状态 | 位置 |
| --- | --- | --- | --- |
| Connector 首条消息无 ConversationRoute 时缺少硬范围，任务提交被拒 | P1 | 已修复 | `apps/control-plane/src/main.ts`、`connector-workspace-routing.ts`、`workspace-service.ts` |
| User Connector 自动默认 Workspace 若按 Connector 共享会跨 principal 复用 Session preference | P1 | 已修复 | `apps/control-plane/src/workspace-service.ts`、`main.ts` |
| `activeAgentId` 不一致时丢弃既有 route Workspace | P2 | 已修复 | `apps/control-plane/src/main.ts` |
| Connector 无法显式绑定默认 Workspace | P2 | 已修复 | `packages/protocol/src/management.ts`、`connector-registry.ts`、`apps/pwa/src/components/GatewayPanel.vue` |
| 首条消息回归缺少自动化覆盖 | P2 | 已修复 | `connector-workspace-routing.spec.ts`、`workspace-service.spec.ts`、`connector-registry.spec.ts`、`connector-form.spec.ts` |

审核确认：SQLite schema 无变更；新增字段为 additive optional；无凭据、SSRF、权限边界或现有 Gateway wire contract 破坏性变更；既有显式 Workspace/ConversationRoute 优先级未回退。

## 验证

```text
pnpm release:check-versions              ✓ companion=0.8.70-dev.1 core=0.4.67-dev.1
pnpm security:check                      ✓ release hygiene ok
pnpm notices:check                       ✓
pnpm typecheck                           ✓
pnpm test                                ✓ __TEST_SUMMARY__
pnpm pwa:build                           ✓
git diff --check                         ✓
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ 0.4.67-dev.1 (control=ok, broker=ok)
verify-companion-bundle                  ✓ 0.8.70-dev.1
runtime image manifest                   ✓ __RUNTIME_SUMMARY__
release hygiene (tracked + generated)    ✓ __HYGIENE_SUMMARY__
```

## 产物校验值

```text
sha256 core:      __CORE_SHA__
bytes core:       __CORE_BYTES__

sha256 companion: __COMPANION_SHA__
bytes companion:  __COMPANION_BYTES__

sha256 launcher:  __LAUNCHER_SHA__
bytes launcher:   __LAUNCHER_BYTES__

sha256 companion manifest: __COMPANION_MANIFEST_SHA__
bytes companion manifest:  __COMPANION_MANIFEST_BYTES__

sha256 core manifest:      __CORE_MANIFEST_SHA__
bytes core manifest:       __CORE_MANIFEST_BYTES__

sha256 runtime images:     __RUNTIME_MANIFEST_SHA__
bytes runtime images:      __RUNTIME_MANIFEST_BYTES__

sha256 install-companion.sh:   __INSTALL_SH_SHA__
sha256 install-companion.ps1:  __INSTALL_PS1_SHA__

buildId:           __BUILD_ID__
source commit:     __SOURCE_COMMIT__
```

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

- 待发布后复核。

## 兼容性与已知限制

- SQLite schema 无变更；`ConnectorInstanceView.defaultWorkspaceId` 为 additive optional 字段，旧 connector registry 无需迁移。
- 既有 `ConversationRoute` 与显式 Workspace 优先；仅在无已有路由/显式配置时创建无 root 的确定性虚拟默认 Workspace。
- 自动默认 Workspace 会在首次消息或 `/session` 命令时创建并保留；可在 PWA Workspaces 页面重命名或切换为显式 Workspace。
- 已有 connector 进程无需升级；但需使用包含本次 control-plane/PWA 修复的 core `0.4.67-dev.1`。
- core `0.4.67-dev.1` 随 dev 通道统一版本号并包含本次 control-plane/protocol/PWA 修复。
