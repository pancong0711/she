# SHE dev release 0.8.57-dev.1 / core 0.4.54-dev.1

> Channel: `dev`
> Companion: `0.8.57-dev.1`
> Core: `0.4.54-dev.1`
> 主题：Team MCP 工具按角色加载与 User Connector Session 管理
> 状态：已发布到 GitHub Release `dev`；Pages dev 通道、Release asset digest 与产物 SHA-256 已复核，CI / Platform Smoke / Pages workflow 均通过。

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

```text
pnpm typecheck                           ✓
pnpm test                                ✓ 216 个测试文件 / 1157 个测试
pnpm notices:check                       ✓
pnpm security:check                      ✓ release hygiene ok: 1307 files scanned
pnpm release:check-versions              ✓ companion=0.8.57-dev.1 core=0.4.54-dev.1
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ 0.4.54-dev.1 (control=ok, broker=ok)
verify-companion-bundle                  ✓ 0.8.57-dev.1
release hygiene (tracked + generated)    ✓ 1445 files scanned
```

## 产物校验值

```text
sha256 core:      cfc3e233a8c9df769eb09d5db663578c46b19ead294e779a03f2058ce7558753
bytes core:       427360

sha256 companion: ecd85ed0987b83d334b976a565543b2569c9231ee828fdc148da9785628ef8f1
bytes companion:  3193733

sha256 launcher:  7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997
bytes launcher:   37987

sha256 companion manifest: 0350f070af13f0bbfe53c898cb86927ee82093666b5fb35798d4ea8c9baf1c3d
sha256 core manifest:      689a60a5cce10ae56659d10387fc06f2555e3b1a7665534553cc50763083e261
sha256 runtime images:     66b59371d4e3e7f322eb190ecfe7410306f4172d1c28e60906864f80435c56d2

sha256 install-companion.sh:   0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
sha256 install-companion.ps1:  e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75

buildId:           20261221200253
source commit:     4f5140ea26ddce0ff31b249f41293d6ac9615c49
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

- 本地构建与校验完成：core/companion bundle smoke、companion bundle verify、PWA build 与 release hygiene（1445 files）通过；
- GitHub fixed Release `dev` 已更新为 `SHE dev 0.8.57-dev.1`（prerelease），上传 core/companion bundle、launcher、dev manifests、`runtime-image-manifest.json`、installers、`DEV-RELEASE-0.8.57-dev.1.md` 与 `DEV-RELEASE.md`；Release asset digest 与本地 staging 一致；
- Pages dev 在线复核通过：`/dev/core-release-manifest.json` 与 `/dev/companion-release-manifest.json` 返回 `0.4.54-dev.1` / `0.8.57-dev.1`（buildId `20261221200253`），在线 core/companion bundle 与 launcher SHA-256 均与下方校验值一致；
- GitHub Actions（发布提交 `36f6f0e`）：CI run `50797630456` success、Platform Smoke run `50797630450` success、Pages run `50797630379` success；
- 本次发布已完成去敏检查：无真实凭据、租户 ID、附件 ID 或开发者本地路径进入提交、发布说明与发布资产。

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
