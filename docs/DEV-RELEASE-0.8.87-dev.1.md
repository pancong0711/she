# SHE dev release 0.8.87-dev.1 / core 0.4.84-dev.1

> Channel: `dev`
> Companion: `0.8.87-dev.1`
> Core: `0.4.84-dev.1`
> 主题：SHE × dws-cli 钉钉通道接入 Codex sandbox（custom 桥接、`/session`、`/compact` 与 companion 纳管）
> 状态：已发布并完成 GitHub Release `dev` 资产与 Pages dev 在线 manifest/bundle/launcher 复核；CI、Pages 与 Platform Smoke 均 success。

## 发布内容

本版本建立在已发布的 `0.8.86-dev.1` 之上，新增 `SHE + dws-cli + sandbox-codex` 的完整代码链路。dws 作为宿主侧 Connector 负责钉钉 Stream 与消息收发；SHE 继续作为会话、路由、任务、权限、模型代理与 sandbox 的唯一权威。

### 1. DWS custom 桥接与任务终态等待

- 新增 `scripts/dws-she-bridge.mjs`，通过 `dws dev connect --channel custom --agent-cmd "node <repo>/scripts/dws-she-bridge.mjs"` 接入：
  - 普通消息提交到 `POST /v1/messages`，`/` 开头输入提交到 `POST /v1/commands`；
  - 使用 scoped connector token + control-plane Unix socket，不接触模型 key，sandbox 不接触钉钉凭据；
  - 通过 `GET /v1/tasks/:taskId/wait?timeoutMs=...` 有界轮询任务终态并取最后回答；
  - 兼容未来 `DWS_CONVERSATION_ID` / `DWS_SENDER_STAFF_ID` / `DWS_MESSAGE_ID` env；当前 dws v1.0.74 未注入时回退到 `SHE_DWS_CONVERSATION_KEY` 固定会话；
  - 将 `/help`、`/status`、`/list`、`/session`、`/model` 等只读命令返回的 `CardRenderIntent`（text/fields/list/divider/actions fallback）渲染为纯文本。
- 新增 `GET /v1/tasks/:taskId/wait` 与 `@she/client` `waitTask()`：
  - owner 与 connector scoped token 均可访问，connector token 必须通过任务归属/硬范围授权；
  - `timeoutMs` 1–120000，超时返回 `terminal:false, timedOut:true`；
  - `replyText` 只取最后一条 `task.user_message` 之后的 `text-delta`，单次最多 32000 字符并标记 `replyTruncated`。

### 2. `/session` 管理与群共享会话

- `/session list|new|use <id>|resume <id>` 支持显式查看、创建、切换与恢复 AgentSession；`/compact` 已加入 HELP 一级命令。
- User Connector 新增 `groupConversationMode: per-user | shared`：
  - 默认 `per-user` 保持发送者隔离；
  - `shared` 仅对 `conversation.kind=group` 的群聊退化为 connector + conversationId 路由，让群成员共享 route/AgentSession；
  - 发送者仍记录在消息 `actor.id`、Task `originPrincipalId` 与审计事件；事件流/任务等待授权继续按 connector allowlist/open 与硬范围校验；
  - PWA Connector 表单提供该选项，且仅允许 `accessRole=user`。

### 3. `/compact [N] [问题]`

- 从当前 AgentSession 的 Task/EventStore 提取最近 N 轮原始对话（默认 0，最大 50）：
  1. 在当前 runtime session 提交内部总结指令；
  2. 等待总结任务（最长 180s）并规范化 Markdown 摘要；
  3. 原子写入 `<workspace>/.she/compact/<stamp>-<sessionId>.md` 与 handover JSON（0600）；
  4. **归档成功后才**创建新 AgentSession 并切换 ConversationRoute；
  5. 无问题路径将摘要 + 可选 tail 记录为一次性 handover metadata，在新会话首轮 `promptContext` 中注入并消费；带问题路径直接提交交接 opener 任务并返回 taskId。
- 保护语义：摘要/归档/总结失败、超时、取消均不改动原会话与 route；同 conversation 同时只允许一个 `/compact`（首个 await 前同步占位，关闭并发窗口）；压缩期间普通消息和 `/submit` 返回 conflict；`/stop`、`/cancel`、`/session new|use|resume`、`/connect`、`/agent <id>` 会中止进行中的压缩。

### 4. companion / PWA 纳管 dws Connector

- 新增 Connector `channel=dws`：
  - 0600 env 模板保存 `DWS_CLIENT_ID/DWS_CLIENT_SECRET` 或 `DWS_UNIFIED_APP_ID`、allowlist、`SHE_DWS_*` 与 `SHE_CONNECTOR_TOKEN_FILE`；secret 不写 `connectors.json`、不返回 PWA 响应、不进日志；
  - 自动生成并登记 scoped connector token，`connector-tokens.json` 只存 SHA-256；
  - 进程监督 shim 拉起/接管 `dws dev connect --daemon --alwayson`，转发日志、处理 SIGTERM 与父进程退出、按 `restartPolicy` 重启；
  - 优先通过 shim 执行 `dws dev connect status --json` 解析健康状态，失败时可回退 `statusEndpoint`；`GET /api/dws/status` 检测 dws 安装与版本；
  - PWA Gateway 页新增钉钉 (dws) 类型与完整配置/状态展示。
- 审核修复：`operationalHealthStatus` 与 `/api/connectors/status` 统一传入 companion `childEnv`，保证 DWS 二进制定位一致。

### 5. 兼容性与限制

- 无数据库迁移；新增接口、协议字段和 Connector 字段均为可选/向后兼容。
- sandbox 模板未改动；Codex 仍由 `she-codex-acp-worker` / `codex-acp` 执行，dws 与桥接运行在宿主侧。
- dws v1.0.74 custom 渠道不会向 `--agent-cmd` 注入 conversationId/senderId/messageId/sessionId，也不会提供 conversation→session 映射；当前所有钉钉会话按固定 `SHE_DWS_CONVERSATION_KEY` 连接，建议用 `--allowed-users`/`--allowed-groups` 限制范围。桥接已兼容未来 dws 注入这些 env。
- 使用 `DWS_CLIENT_ID/DWS_CLIENT_SECRET` 时，dws supervisor argv 会短暂出现 secret（`ps` 可见）；生产建议使用 `DWS_UNIFIED_APP_ID`。
- `/compact` 的交接标记在首条任务构建 prompt 时消费；若该任务尚未送达模型即失败重试，摘要可能不会自动重放。上下文连续性依赖 Codex/sandbox 外部会话持久化。
- **真实钉钉机器人凭据 + 真实 dws Stream + 真实 Codex sandbox 的端到端联调尚未执行**；本版本验证覆盖单元/集成、bundle smoke 与发布门禁。真实环境验收步骤见 `docs/DWS-BRIDGE.md`。

## 验证

```text
pnpm release:check-versions              ✓ companion=0.8.87-dev.1 core=0.4.84-dev.1
pnpm notices:check                       ✓
pnpm security:check                      ✓ release hygiene ok: 1490 files scanned
pnpm typecheck                           ✓
pnpm pwa:build                           ✓
pnpm test                                ✓ 263 files / 1677 tests
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ 0.4.84-dev.1 (control=ok, broker=ok)
companion bundle verify                  ✓ 0.8.87-dev.1
runtime image manifest                   ✓ 10/10 present
release hygiene (tracked + generated)    ✓ 1645 files scanned
```

生成物内容核对：

- core bundle `VERSION=0.4.84-dev.1`，解包 smoke 通过，control-plane 与 broker health 均 ok；
- companion bundle `VERSION=0.8.87-dev.1`，包含 `scripts/dws-she-bridge.mjs`、`apps/companion/dws-connector.mjs`、`apps/companion/dws-connector-launcher.mjs` 与 PWA dws Connector 构建产物；
- companion bundle 继续内嵌 feishu4dsh connector 0.31.2 与 SHE packages 固定资产；
- 定向回归覆盖 DWS 桥接轮询/截断/命令卡片渲染、`/compact` 单飞/取消/失败回滚/一次性注入、任务等待授权、群共享权限、dws Connector env/生命周期/健康探测。

## 产物校验值

```text
sha256 core:                    275f0c8003feacfd7bfad806c31d4dac4e3adec5748023b5e73319133cea3f26
bytes core:                     568102

sha256 companion:               a0bdeb7cdc40100bee423de57f1b2a2f571198f0a4b7be9be18ab22da106db97
bytes companion:                6383525

sha256 launcher:                7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997
bytes launcher:                 37987

sha256 companion manifest:      e11dc502ef8be6ac3c4bc852ece84c57aea161d9ce31516271f70065cc8f51f1
bytes companion manifest:       1201

sha256 core manifest:           9a45cea5aa5c4a5fe9533860adf0627308cec439626a474e3afc1e01f26013cc
bytes core manifest:            773

sha256 runtime images:          502a3800af4fbbebbc95a967d8d21d9f9da81beed81032d819f95b0744d2c180
bytes runtime images:           9115

sha256 install-companion.sh:    0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
bytes install-companion.sh:     3455

sha256 install-companion.ps1:   e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75
bytes install-companion.ps1:    2776

buildId:            20261231214638
source commit:      68de7ac3bfd71b77b7bcf8ed3cda68bf9ce4a8da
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

- 本地构建与门禁通过：版本一致性、tracked release hygiene（1490 files）、第三方 notices、typecheck、PWA build、完整测试（263 files / 1677 tests）、dev release bundle、core bundle smoke、companion bundle verify、runtime image manifest（10/10）与生成产物 release hygiene（1645 files）均通过；
- GitHub fixed Release `dev` 已更新为 `SHE dev 0.8.87-dev.1`（prerelease，target `main`），上传 core/companion bundle、launcher、dev manifests、`runtime-image-manifest.json`、installers、`DEV-RELEASE-0.8.87-dev.1.md` 与 `DEV-RELEASE.md` 共 10 个资产；Release asset size 与 SHA-256 digest 和本地 staging 逐一一致；
- Pages dev 在线复核通过：`/dev/core-release-manifest.json` 与 `/dev/companion-release-manifest.json` 返回 `0.4.84-dev.1` / `0.8.87-dev.1`（buildId `20261231214638`，source commit `68de7ac3`）；在线下载的 core、companion bundle 与 launcher SHA-256/bytes 均与 manifest 一致；在线解压 companion bundle 确认 `VERSION=0.8.87-dev.1`、包含 `scripts/dws-she-bridge.mjs` / `apps/companion/dws-connector.mjs` / `apps/companion/dws-connector-launcher.mjs`、PWA 构建版本为 `0.8.87-dev.1`，并内嵌 connector 0.31.2 资产；
- Pages connector mirror 在线复核通过：`/connectors/0.31.2/feishu4dsh-0.31.2.tgz` 790,051 bytes / SHA-256 `0e109441471c53678a3e16bc1554c3b52cafd938cda8693e9ae3ef780465939a`，`she-client-0.1.6.tgz` 41,727 bytes / `ece643b6367fb1ed06f02cc218854ff1ef4e5b54eedd5a6aaeb56c4720e51cec`，`she-protocol-0.1.4.tgz` 88,021 bytes / `6456df3b787dca58f83e7aaec8d03913ea7944615cfcee4dcde72fe87bcd6f40`；
- GitHub Actions：发布 manifests 提交 `50db3799` 的 CI run `52976002865` success（Node 22/24 均通过；Node 24 首轮 qoder runtime-sidecar cancel 时序测试偶发失败，重跑失败 job 后通过）、Pages run `52976002887` success、Platform Smoke run `52976002805`（Windows + macOS）均 success；
- 发布前与发布后已完成去敏检查：tracked + generated release hygiene（1490 / 1645 files）、提交 diff 与发布说明未发现真实凭据、租户 ID、附件 ID 或开发者本地绝对路径。
