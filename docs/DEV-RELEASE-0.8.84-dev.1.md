# SHE dev release 0.8.84-dev.1 / core 0.4.81-dev.1

> Channel: `dev`
> Companion: `0.8.84-dev.1`
> Core: `0.4.81-dev.1`
> 主题：修复 `/session new` + `/tag new` 后首条提示词写入旧 Topic 偏好触发 SQLite 校验失败
> 状态：已发布并完成 GitHub Release `dev` 资产与 Pages dev 在线 manifest/bundle/launcher 复核；CI、Pages 与 Platform Smoke（Windows + macOS）均 success。

## 发布内容

本版本建立在已发布的 `0.8.83-dev.1` 之上，修复 Gateway 会话在 `/session new` 后执行 `/tag new`、再发送提示词时，旧 Topic preferred-session 兼容写入触发 SQLite 触发器并导致任务提交失败的问题。

### 1. 修复改标签后首条提示词报 `topic session preference references invalid topic/agent/session`

- 根因：`/session new` 创建的 Workspace Session 的 `agent_sessions.topic_id` 为创建时快照（通常为 `NULL`）；`/tag new` 只更新 ConversationRoute 的 Topic 软标签并保留原 Workspace Session。下一条提示词进入 `TaskSubmissionService.submit()` 后，原逻辑在任务带 Topic 标签时无条件双写 legacy `topic_agent_session_preferences(topic_id, agent_id, session_id)`。SQLite 触发器要求对应 Session 的 `topic_id` 等于写入的 Topic，二者不匹配即抛出 `topic session preference references invalid topic/agent/session`，任务事务回滚并被 gateway-sdk 包装为 `SHE is unavailable: ...`，因此消息无法到达 Sandbox Agent。
- `TaskSubmissionService`：仅在 Task 带 Topic 标签且 `session.topicId === topic.id` 时双写 legacy Topic 偏好；Workspace 维度的 `agent_session_preferences` 继续作为权威首选键。Workspace Session 改标签后仍可正常复用。
- `GatewaySessionCommandService.selectSession()`：`/session new|use|resume` 对 user 会话执行同样保护，避免选择同 Workspace 但 Topic 快照不匹配的 Session 时写入非法 legacy 偏好。
- SQLite `topic_agent_session_preferences` 的 Topic/Agent/Session 触发器保持不变；本次修复由写入方遵守既有不变量，不需要 schema 迁移。

### 2. 未改变的部分

- Topic 仍是可选软标签，不参与 Workspace、权限、队列、TaskQueue 或文件可见性；Workspace/Agent 硬边界不变。
- 不重写历史 `AgentSession.topicId` 与历史 Task 的 `topicId`；`/tag` 改标签仍不要求新建 Session。
- 不修改 Gateway/Companion/PWA 协议、Sandbox Agent 连接逻辑或模型路由。
- feishu4dsh connector 保持已审核的 `0.31.1`。

## 兼容性与部署

- 无数据库迁移、无 API/协议变更；旧库直接兼容。
- 已有 Workspace 偏好 `agent_session_preferences` 与 legacy Topic 偏好回退读取保持原语义。
- 修复前受影响的运行实例升级 Core 后即可恢复 `/session new` → `/tag new` → 提示词流程。
- Dev 渠道：Companion `0.8.84-dev.1` / Core `0.4.81-dev.1`。

## 验证

```text
pnpm release:check-versions              ✓ companion=0.8.84-dev.1 core=0.4.81-dev.1
pnpm notices:check                       ✓
pnpm security:check                      ✓ release hygiene ok: 1474 files scanned
pnpm typecheck                           ✓
pnpm test                                ✓ 258 files / 1613 tests
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ 0.4.81-dev.1 (control=ok, broker=ok)
companion bundle verify                  ✓ 0.8.84-dev.1
runtime image manifest                   ✓ 10/10 present
release hygiene (tracked + generated)    ✓ 1626 files scanned
```

生成物内容核对：

- core bundle `control-plane.mjs` 包含两处 `session.topicId === topic.id` 守卫（TaskSubmissionService 与 GatewaySessionCommandService），`VERSION=0.4.81-dev.1`；
- companion bundle `VERSION=0.8.84-dev.1`，PWA 构建资源包含 `0.8.84-dev.1`；
- companion bundle 内嵌 `connector-assets/0.31.1/`（`feishu4dsh-0.31.1.tgz`、`she-client-0.1.6.tgz`、`she-protocol-0.1.4.tgz`）。

新增/更新回归覆盖：

- `apps/control-plane/tests/task-submission-service.spec.ts`：真实 `SqliteStore` 复现题述触发器错误，验证同 Workspace 复用 Session 切换 Topic 标签后不再写非法 legacy 偏好，Workspace 偏好与 integrity 检查保持正确；
- `apps/control-plane/tests/gateway-session-commands.spec.ts`：改标签后的 user Session 选择不写入不匹配的 legacy Topic preference；
- `docs/TOPIC-SESSION-RELATION.md`：同步 legacy Topic preference 仅在 Session `topicId` 匹配时双写的规则。

## 产物校验值

```text
sha256 core:                    56fb3622c9fc1ec4fd1ba371cea96dc4cf7b846c04f39b1d0a6a769b8f7f5df6
bytes core:                     558018

sha256 companion:               08796a9bcd131d98a4edff8bd1ace044f33b693a3dac7c534107ab3bfd4769b3
bytes companion:                5442012

sha256 launcher:                7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997
bytes launcher:                 37987

sha256 companion manifest:      327866c04d1f9bb93536152306f349d2a901c153580143e2446b5f19720fb27f
bytes companion manifest:       1201

sha256 core manifest:           dff67fe153aac599457ae27ddae56b72a325185710003dfd16f352891a04ddf3
bytes core manifest:            773

sha256 runtime images:          73a927116dbb2dc21793832a646acac85955c919e1a5129c09a6535bbc206f5a
bytes runtime images:           9115

sha256 install-companion.sh:    0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
bytes install-companion.sh:     3455

sha256 install-companion.ps1:   e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75
bytes install-companion.ps1:    2776

buildId:            20261229164023
source commit:      f7016cb7ebec2c92337cea6496a51e1150b9a71b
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

- 本地构建与门禁通过：版本一致性、tracked release hygiene（1474 files）、第三方 notices、typecheck、完整测试（258 files / 1613 tests）、dev release bundle、core bundle smoke、companion bundle verify、runtime image manifest（10/10）与生成产物 release hygiene（1626 files）均通过；
- GitHub fixed Release `dev` 已更新为 `SHE dev 0.8.84-dev.1`（prerelease，target `main`），上传 core/companion bundle、launcher、dev manifests、`runtime-image-manifest.json`、installers、`DEV-RELEASE-0.8.84-dev.1.md` 与 `DEV-RELEASE.md` 共 10 个资产；Release asset size 与 SHA-256 digest 和本地 staging 逐一一致；
- Pages dev 在线复核通过：`/dev/core-release-manifest.json` 与 `/dev/companion-release-manifest.json` 与仓库提交内容一致，返回 `0.4.81-dev.1` / `0.8.84-dev.1`（buildId `20261229164023`，source commit `f7016cb7`）；在线 core/companion bundle 与 launcher 的 SHA-256/bytes 均与 manifest 一致；在线解压 core bundle 确认包含 2 处 `session.topicId === topic.id` 守卫，companion bundle 确认 `VERSION=0.8.84-dev.1`、PWA 构建版本一致且内嵌 `connector-assets/0.31.1/feishu4dsh-0.31.1.tgz`；
- GitHub Actions：发布 manifests 提交 `7a8b89da` 的 CI run `52484142419` success（Node 24 首轮通过；Node 22 PWA layout smoke 首轮出现已知 `ECONNREFUSED 127.0.0.1:37017` 抖动，重跑后成功）、Pages run `52484142528` success、Platform Smoke run `52484142368`（Windows + macOS）均 success；
- 发布前与发布后已完成去敏检查：tracked + generated release hygiene、提交 diff 与发布说明未发现真实凭据、租户 ID、附件 ID、内部工单或开发者本地路径。
