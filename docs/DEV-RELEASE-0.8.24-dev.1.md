# SHE dev release 0.8.24-dev.1 / core 0.4.21-dev.1

> Channel: `dev`
> Companion: `0.8.24-dev.1`
> Core: `0.4.21-dev.1`
> 主题：Connector Entry Agent 与 Team Coordinator 职责拆分

## 变更摘要

- 明确 Connector 只负责渠道和入口 Agent：Owner Connector 的候选 Agent 只要求
  `canBeEntry`，不再强制 `canCoordinate`；
- Team Coordinator 收敛为 TeamGroup 级唯一授权：
  - 必须是 Team 成员；
  - 必须具备 `canCoordinate=true` 且 `teamTools=full`；
  - 同一 Team 只能有一个 active Coordinator；
- Teams 页面过滤无协调能力的成员，并明确 Coordinator 不等于 Gateway Connector 的
  Entry Agent；
- Gateway 页面将 “Coordinator Agent” 更名为 “Entry Agent”，并只读展示当前 Team
  Coordinator；
- `team-coordinator` Conversation Entry Route 必须指向当前 Team Coordinator；
- `/connect <agent-id>` 成为 owner 切换当前会话 Entry Agent 的标准命令；
- `/agent <agent-id>` 保留兼容别名并走同一套 owner entry route 校验；
- `/agent new <agent-id>` 保留为“切换并创建新 AgentSession”的高级路径；
- 旧版 owner/user 混合 Connector 仅兼容已有配置，不再允许新建；
- Owner Connector 保存时排除被 user exclusive grant 占用的 Agent。

## 行为变化

升级 Core 并重启后：

- 在 Teams 中给普通 Worker 设置 Coordinator 会返回明确冲突错误；
- 已经有 active Coordinator 的 Team 必须先撤销再设置新的 Coordinator；
- Owner Connector 可以选择任意 `canBeEntry` 的 Agent，即使它不是 Coordinator；
- Gateway 只读显示当前 Coordinator；
- 高级 Conversation Entry Route 的 `team-coordinator` 模式不再接受任意
  coordinator-capable Agent，必须与当前 Team Coordinator 一致；
- 远程 `/connect` 和兼容 `/agent <id>` 只改会话入口，不修改 Team Coordinator。

## 验证

```text
pnpm typecheck                    ✓
pnpm test                         ✓ 179 files / 863 tests
pnpm notices:check                ✓
pnpm security:check               ✓
pnpm e2e:pwa-layout               ✓ GitHub Actions Node 22 / Node 24
```

重点测试：

- `team-lead-grant-service.spec.ts`
  - 能力不足成员不能成为 Coordinator；
  - 同一 Team 不能创建第二个 active Coordinator。
- `conversation-entry-route-service.spec.ts`
  - `team-coordinator` route 必须通过当前 Coordinator 校验。
- `command-service.spec.ts`
  - `/connect` 与 `/agent <id>` 使用同一个 owner entry route；
  - `/agent new` 保持高级 Session 行为。

## 产物校验值

```text
sha256 core:      8d7b0ee7a58332ea8617aca3420fb4b27139afa96d609dd13d434ae4174e362f
bytes core:       355609

sha256 companion: a5ae7dda6c1de09a60da2648db8d0f9fdd245ad290e05e7dbd2f3f32c9e87f6a
bytes companion:  1737965

sha256 launcher:  ce8f843be06cc54919ef03b1794254a29243203a83e8d89c50307da8e3b286ef
bytes launcher:   36006

buildId:          20261214185653
source commit:    0574b49147d4fa01a76e090b912cf16cdc4d6b91
```

## 安装与更新

Dev manifests：

```text
https://github.com/pancong0711/she/releases/download/dev/core-release-manifest.json
https://github.com/pancong0711/she/releases/download/dev/companion-release-manifest.json
```

Release URL：

```text
https://github.com/pancong0711/she/releases/tag/dev
```

## 文件与兼容性

- 数据表 schema 未变；
- `defaultAgentId` 继续作为 Connector Entry Agent 字段；
- `agentId` 继续作为 legacy alias；
- `legacy-grant` Connector 可加载和保存，但 PWA 不再新建；
- 无 capability profile 的旧 Agent 仍允许 legacy `secretary` 角色作为 Coordinator；
- 本轮不删除 UserAgentGrant / ConversationEntryRoute / TeamLeadGrant。

## 去敏与发布卫生

- `scripts/check-release-hygiene.mjs --tracked` 通过；
- 生成 bundle 解包目录扫描通过；
- dev manifest 与 PWA public/dev manifest 版本一致；
- 文档未包含真实平台 ID、App Secret、访问 token 或本机绝对路径；
- 发布前复核 core / companion / launcher 的 SHA-256 与 manifest 一致。

## 发布状态

- GitHub fixed Release `dev` assets 已上传：
  - `she-core-0.4.21-dev.1.tar.gz`
  - `she-companion-0.8.24-dev.1.tar.gz`
  - `she-launcher.mjs`
  - core / companion release manifests
  - `DEV-RELEASE-0.8.24-dev.1.md`
- Pages dev 通道已更新：
  - `https://pancong0711.github.io/she/dev/companion-release-manifest.json`
  - `https://pancong0711.github.io/she/dev/core-release-manifest.json`
- Pages workflow run：`49271886296`（success）；
- CI workflow run：`49271886270`（success，Node 22 / Node 24）；
- 已在线下载 core / companion bundle 并复核 SHA-256 与 manifest 一致；
- 远端 `main` 与 `dev` tag 已指向发布记录 commit。

## Known limits

- 真实飞书 / 钉钉群聊的 owner-only 与 user allowlist 行为仍需部署环境验证；
- Team Coordinator 暂不提供普通聊天命令修改，仍以 Teams 管理面显式操作为准；
- 本地环境无 Chrome/Chromium 时 PWA 布局 E2E 会跳过，本版已在 GitHub Actions Node 22 / Node 24 通过。
