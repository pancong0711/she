## 0.8.88-dev.2 (2027-01-01)

**PWA Workspace/Topic/Tag 概念收敛与 Chat 新建项目入口修复**

### Changed

- **PWA 显示概念统一**：Chat 顶部改为“项目/分组”加可选“标签”，不再向用户暴露 Workspace/Topic/session 等实现术语；标签明确仅用于归类和检索，不影响执行、队列、权限或文件。
- **导航与标签页收敛**：`Topics` 导航改为“标签”，`Workspaces` 导航改为“共享区与授权”；Topics 页面改为“标签”管理，旧 conversation 绑定、preferred session 与 Agent 会话管理折叠进“高级”区域。
- **会话文案统一**：Chat 的会话条、新建/选择会话与系统提示统一使用“项目 / 标签 / 会话”，同时保留内部 AgentSession/Workspace API 兼容。

### Fixed

- **保留 Chat 新建项目能力**：审核发现 worker patch 移除 Chat 内新建 Workspace 入口后，空 Workspace 新用户将无法在 PWA 创建首个项目并发送任务。新增 `project-scope.ts` 领域适配层和“新建项目”入口，继续通过既有 `POST /v1/workspaces` 创建并自动选中，避免 PWA 首次使用被阻断，同时不把 Workspace 术语暴露到界面。

### Tests

- 新增并扩展 `apps/pwa/tests/concept-consolidation.spec.ts`：验证项目/分组与可选标签文案、无 Workspace 术语泄漏、标签页高级折叠区以及 Chat 新建项目入口仍可达。
- `pnpm typecheck`、`pnpm test`（265 files / 1686 tests）、`pnpm pwa:build` 通过。

### Compatibility

- 不修改控制面协议、SQLite schema、Broker 或外部 API；PWA 仅新增 UI 领域适配层与文案收敛。
- 本版同时更新 companion `0.8.88-dev.2` 与 core `0.4.85-dev.2`；继承 `0.8.88-dev.1` 的 dws-cli 一键安装与 Sandbox Agent 镜像入口精简。
- 当前 dev 版本：Companion `0.8.88-dev.2` / Core `0.4.85-dev.2`。

## 0.8.88-dev.1 (2026-12-31)

**宿主侧 dws-cli 一键安装与 Sandbox Agent 镜像入口精简**

### Added

- **companion 管理 dws CLI 安装**：新增 `dws-cli-install` job，在 PWA Gateway 一键安装/更新固定版本 `dingtalk-workspace-cli@1.0.74` 到 `<SHE_HOME>/tools/dws/<version>`（用户目录、无 sudo、不进入 sandbox）；安装后写 0600 `current.json`，dws 解析顺序更新为 `connector.command` → `SHE_DWS_BINARY` → companion 受管安装 → `PATH` → `~/.local/bin/dws`。
- **安装安全与副作用控制**：`/api/dws/status` 返回 `targetVersion` / `installRoot` / `managed` / `needsUpdate`；安装时设置 `DWS_NO_SKILLS=1` 跳过上游 postinstall 修改其他 Agent Skills 目录，并在 npm 12 环境自动追加 `--allow-scripts=dingtalk-workspace-cli` 完成平台二进制解压；安装完成后重启正在运行的 companion-managed Connector。
- **Sandbox Agent 镜像选择精简**：Sandboxes 创建页与 Sandbox 工具面板只直接展示 `opencode`、`dsh-minimal`（`dsh-acp-minimal`）、`dsh-standard`（`dsh-acp`）、`codex`（`codex-acp`）四个常用 Agent 镜像；其余已审核 recipe 收进固定高度、可滚轮滚动的“更多 Agent 镜像”下拉菜单，避免直接铺开全部运行时。

### Changed

- **明确 DWS 与 Codex sandbox 边界**：dws CLI、Stream、机器人凭据和 `dws-she-bridge` 全部运行在宿主侧；sandbox 侧直接使用普通 `codex-acp`，不新增 `dws-codex` 专用镜像或 launcher，避免无功能收益的镜像重复构建与维护。

### Tests

- 扩展 `dws-connector` / `dws-connector-server` 测试：受管 dws 安装解析优先级、固定版本与 `current.json` 0600、`DWS_NO_SKILLS=1`、npm `--allow-scripts`、job 事件与 `/api/dws/status` 状态。
- 新增 PWA `agent-recipe-picker` 测试与 layout guard：验证四个直接展示项、其余 recipe 进入可滚轮下拉菜单。

### Compatibility & limits

- 无数据库迁移；新增 companion job `dws-cli-install`，`/api/dws/status` 与 PWA `DwsCliStatus` 仅增加可选字段，向后兼容。
- dws CLI 安装固定为 `dingtalk-workspace-cli@1.0.74`；完全离线或自管版本仍可通过 `connector.command` / `SHE_DWS_BINARY` 覆盖。
- 真实钉钉机器人凭据 + 真实 dws Stream + 真实 Codex sandbox 的端到端联调仍未执行；本版本验证覆盖单元/集成、真实 dws CLI 安装与 release 门禁。
- 当前 dev 版本：Companion `0.8.88-dev.1` / Core `0.4.85-dev.1`。

## 0.8.87-dev.1 (2026-12-31)

**SHE × dws-cli 钉钉通道接入 Codex sandbox：custom 桥接、会话/压缩与 companion 纳管**

### Added

- **DWS custom 桥接与任务结果等待**：新增 `scripts/dws-she-bridge.mjs`，作为 `dws dev connect --channel custom --agent-cmd` 的宿主侧适配器，通过 control-plane Unix socket + scoped connector token 把钉钉消息提交为 SHE gateway turn，并轮询 `GET /v1/tasks/:taskId/wait` 取最终文本回复；支持 `/...` 命令转发与卡片/字段/列表渲染回纯文本。
- **`/session` 管理与群共享会话**：`/session list|new|use|resume` 支持显式切换 AgentSession；User Connector 新增 `groupConversationMode: per-user|shared`（仅群聊共享 route/AgentSession，发送者身份仍记录在 TaskOrigin/审计）。
- **`/compact [N] [问题]`**：从 AgentSession 的 Task/EventStore 历史提取最近 N 轮原文，先在当前 runtime session 生成 Markdown 摘要，原子归档到 `<workspace>/.she/compact/` 后再创建新 AgentSession；摘要 + 可选 tail 通过一次性 handover metadata 注入新会话首轮，或作为带问题的首个任务提交；失败/超时/取消不破坏原会话。
- **companion/PWA 纳管 dws Connector**：新增 `channel=dws` Connector 与环境模板（0600，secret 不进 registry/PWA 响应/日志）、`SHE_CONNECTOR_TOKEN_FILE` scoped token、进程监督 shim、`dws dev connect status --json` 健康探测与 `/api/dws/status`。
- **安全与并发加固**：`/compact` 在首个 await 前同步占位实现单飞；压缩期间普通消息与 `/submit` 返回 conflict，`/stop`、`/cancel`、`/session new|use|resume`、`/connect`、`/agent <id>` 会中止进行中的压缩；`operationalHealthStatus` 与 `/api/connectors/status` 统一传递 companion `childEnv`。

### Tests

- 新增/扩展 `task-result-wait-service`、`dws-she-bridge`、`context-compaction-service`、`command-service`、`event-access`、`connector-access`、`connector-registry`、`dws-connector`、`dws-connector-server`、`connector-env`、`connector-process-manager`、`server`、PWA connector 表单测试。
- `pnpm typecheck`、`pnpm test`、`pnpm pwa:build`、`pnpm security:check`、`pnpm notices:check`、`pnpm release:check-versions` 与 dev 发布门禁见 `docs/DEV-RELEASE-0.8.87-dev.1.md`。

### Compatibility & limits

- 无数据库迁移；新增 `GET /v1/tasks/:id/wait`、`TaskWaitResultView`、`client.waitTask` 与 Connector 可选字段，向后兼容。
- dws v1.0.74 custom 渠道只把用户问题作为末参传入，不注入 conversationId/senderId/messageId；桥接兼容未来 `DWS_CONVERSATION_ID` 等 env，当前按 `SHE_DWS_CONVERSATION_KEY` 固定会话，建议配合 `--allowed-users`/`--allowed-groups` 使用。
- dws 不接触模型 key，sandbox 不接触钉钉凭据；使用 Client ID/Secret 时 dws supervisor argv 会短暂出现 secret（已文档化），生产建议 `DWS_UNIFIED_APP_ID`。
- 真实钉钉机器人凭据 + 真实 dws Stream + 真实 Codex sandbox 的端到端联调尚未执行；本轮验证覆盖单元/集成与 bundle 门禁。
- 当前 dev 版本：Companion `0.8.87-dev.1` / Core `0.4.84-dev.1`。

## 0.8.86-dev.1 (2026-12-30)

**dsh 多 Provider Route 生命周期加固：route 变更会话失效、Model Access 自动重启与配置健壮性**

### Fixed

- **route/model 集变化使旧 dsh session 失效**：`applySettings` 比较 writer 实际输入的 provider-key + model-set 签名；单 route↔多 route、模型增删等变化返回 `sessionsInvalidated: true`，由 control-plane 清除旧 `externalSessionId`，下一任务自动新建 session；仅 quota 变化保持 `false`。
- **dsh 长驻 ACP 进程重载配置**：`assignModelProxyCredential` 在运行中的 dsh sandbox 配置确有变化时自动重启主容器；仅 quota 或同配置 credential 替换不重启；assign 失败时恢复 managed Agent config 快照。
- **allowedPathPrefixes 重绑定**：broker provisioner 透传 `allowedPathPrefixes`；capability rebind 支持显式前缀，未显式提供且 upstream Base URL 变化时按新 URL 重新派生默认前缀，避免旧前缀导致 403。
- **dsh 多 route 配置质量**：
  - 多 route provider `displayName` 唯一（`SHE model proxy · <routeId>`），单 route 保持 `SHE model proxy`；
  - `defaultRouteId`/`defaultModelId` 在 dsh 的 `agent-default-model` 与 ACP 默认中生效，OpenCode/Kimi/MCode/Qwen writer 同步支持，非法值安全回退；
  - `defaultModelId` 增加 Broker 校验，Model Access 修改 allowedModels 后自动清理失效默认值；
  - dsh `reasoningEfforts` 过滤到 dsh 0.3.0 支持集合，空集/纯未知/仅 `off` 时省略字段，避免模型被判 invalid。

### Tests

- 扩展 `agent-model-proxy-config`、`broker`、`sandbox-model-proxy`、`model-proxy-provisioner` 与 `model-proxy` 单测，覆盖 route 集变化会话失效、dsh assign 重启、efforts 过滤、default* 回退、allowedPathPrefixes 派生。
- `pnpm typecheck` 通过；`pnpm test` 通过：258 files / 1622 tests。
- 发布门禁与在线复核见 `docs/DEV-RELEASE-0.8.86-dev.1.md`。

### Compatibility

- 无数据库迁移，不改变 gateway/agent/sandbox 既有线协议；仅 `RebindModelProxyCapabilityRequest` 增加可选 `allowedPathPrefixes` 字段，向后兼容。
- 不改变 dsh 单/多 route 的 provider key 约定（单 `she-proxy`，多 `she-proxy-<routeId>`）。
- 当前 dev 版本：Companion `0.8.86-dev.1` / Core `0.4.83-dev.1`。

## 0.8.85-dev.1 (2026-12-29)

**feishu4dsh connector pin 推进到 0.31.2，接入钉钉入站 HTTP 签名下载修复**

### Changed

- **feishu4dsh connector pin 推进到已验证的 `0.31.2`**：
  - `apps/companion/feishu4dsh-connector-release.mjs` 新增 `connector-v0.31.2` immutable pin（`feishu4dsh-0.31.2.tgz`，790,051 bytes，SHA-256 `0e109441471c53678a3e16bc1554c3b52cafd938cda8693e9ae3ef780465939a`）；
  - 继续使用 SHE packages `v0.1.6-packages.1`（`@she/client 0.1.6` / `@she/protocol 0.1.4`）与 `dingtalk-stream 2.1.6-beta.1`；
  - `LATEST_FEISHU4DSH_CONNECTOR_VERSION` 推进到 `0.31.2`，保留 `0.31.1` 及更早 pinned release，显式安装旧版本时仍按各自 release 校验。
- 0.31.2 修复钉钉真实租户入站文件/图片/音视频下载：接受钉钉返回的 `http://` OSS 签名链接，优先升级 HTTPS，失败时回退原 HTTP；重定向逐跳校验 host 白名单并限制 5 跳；`robotCode` 支持 payload → `DINGTALK_ROBOT_CODE` → `DINGTALK_CLIENT_ID` 回退。
- 同步更新 connector release 单测、PWA layout mock 与 `docs/20261229-协同-feishu4dsh-0.31.2与SHE-connector接入.md`。

### Tests

- `apps/companion/tests/feishu4dsh-connector-release.spec.ts` 覆盖 0.31.2 资产 SHA、旧 pin 保留、SHE package 绑定、`latest` 解析与 upstream 状态判定。
- 全量门禁见 `docs/DEV-RELEASE-0.8.85-dev.1.md`。

### Compatibility

- 不修改 SHE Core、Gateway/Companion/PWA 协议或 SQLite schema；无数据库迁移。
- feishu4dsh 0.31.2 与 0.31.1 使用相同 SHE packages，升级 connector 不需要同步升级 `@she/client` / `@she/protocol`。
- 当前 dev 版本：Companion `0.8.85-dev.1` / Core `0.4.82-dev.1`。

## 0.8.84-dev.1 (2026-12-29)

**修复 `/session new` + `/tag new` 后首条提示词写入旧 Topic 偏好触发 SQLite 校验失败**

### Fixed

- 修复 Gateway 会话在 `/session new` 后执行 `/tag new` 再发送提示词时，TaskSubmissionService 仍向 legacy `topic_agent_session_preferences` 写入不匹配 Session 的问题：
  - Workspace 作用域 Session 的 `topicId` 是创建时快照（可为 `NULL` 或旧标签），`/tag new` 只改 ConversationRoute 的软标签；新标签与 Session 的 `topicId` 不一致时不再双写 legacy Topic 偏好；
  - Workspace 维度的 `agent_session_preferences` 继续作为权威首选键；仅当 Task 带 Topic 标签且 `session.topicId === topic.id` 时保留 legacy key 双写；
  - `GatewaySessionCommandService.selectSession()` 对 `/session new|use|resume` 增加同样保护，避免改标签后选择 Workspace Session 时写入非法偏好。
  - 修复前 SQLite 触发器 `trg_topic_session_preferences_insert` 抛出 `topic session preference references invalid topic/agent/session`，被 gateway-sdk 包装为 `SHE is unavailable: ...`，导致提示词事务回滚且无法触达 Sandbox Agent。

### Tests

- 新增真实 `SqliteStore` 回归：同一 Workspace 复用 Session 切换 Topic 标签后提交任务不再触发偏好触发器，Workspace 偏好与完整性检查保持正确。
- 新增 `GatewaySessionCommandService` 回归：改标签后的 user Session 选择不写入不匹配的 legacy Topic preference。
- 全量门禁：`pnpm release:check-versions`、`pnpm security:check`、`pnpm notices:check`、`pnpm typecheck`、`pnpm test`（258 files / 1613 tests）。

### Compatibility

- 不新增数据库迁移；`topic_agent_session_preferences` 的 Topic/Agent/Session 触发器保持不变，由写入方遵守其不变量。
- 不修改 Gateway/Companion/PWA 协议或 Sandbox Agent 连接逻辑。
- 当前 dev 版本：Companion `0.8.84-dev.1` / Core `0.4.81-dev.1`。

## 0.8.83-dev.1 (2026-12-29)

**修复 `/tag` 改标签触发旧 Session 校验误报，并统一 Topic 引用容错与文案**

### Fixed

- 修复 `/tag <topic-id|标题>` 在保留旧 `activeAgentSessionId` 时触发 SQLite `conversation_routes.active_agent_session_id references invalid agent session` 的问题：
  - schema v42 迁移重建 `trg_conversation_routes_session_insert/update`，只校验 Session 存在、Agent 相同及双方已知时的 Workspace 一致，不再把软标签 `topic_id` 当作硬约束；UPDATE 触发列移除 `topic_id`；
  - `integrityReport()` 的 `conversation_routes.session` 检查同步移除 `s.topic_id = r.topic_id` 条件；
  - Gateway `/tag` 更新路由前校验旧 Session 引用，缺失、跨 Agent 或跨 Workspace 时丢弃失效指针并自愈，合法同范围 Session 继续保留。
- `/tag` 与 CLI `tag` 引用归一化：支持自动剥离一层成对的反引号、单双引号及中英文弯引号；未成对引号保持原样。
- 统一 Topic 标签文案：无标签显示“未设置 Topic 标签”，清除标签说明仅影响后续任务归类、不改变 Workspace/Session/权限；同步 PWA Chat 下拉与 `docs/STORE-SQLITE.md`（schema v42）。

### Tests

- 新增/更新 `sqlite-store` v42 迁移与同 Workspace 改标签保留 Session、跨 Workspace/跨 Agent 仍拒绝；`ConversationRouteService`、`command-service`、CLI 反引号标题解析和 `normalizeTopicTagRef` 单测。
- 全量门禁：`pnpm release:check-versions`、`pnpm security:check`、`pnpm notices:check`、`pnpm typecheck`、`pnpm test`（258 files / 1611 tests）；dev release 构建、core/companion 验证与 runtime image manifest 见 `docs/DEV-RELEASE-0.8.83-dev.1.md`。

### Compatibility

- SQLite 打开旧库时自动应用 v42 迁移，仅重建触发器，不改表结构、不迁移或回写历史数据。
- `AgentSession.topicId`、历史 Task 的 `topicId` 保持创建时快照；`/tag` 改标签不重写历史，也不要求新建 Session（Workspace 硬边界不变）。
- 不新增 API/协议字段；Gateway `/tag` 与 CLI 引用容错为兼容增强。
- 当前 dev 版本：Companion `0.8.83-dev.1` / Core `0.4.80-dev.1`。

## 0.8.82-dev.1 (2026-12-28)

**Topic 标签管理、Model Access 筛选与 feishu4dsh 0.31.1 协同接入**

### Added

- **Topic 标签管理（Gateway / CLI / PWA）**：
  - `PutConversationRouteRequest.topicId` 新增 `null` 显式清空语义，省略仍保留；有 Workspace 硬范围且 Agent 不变时，仅修改/清空 Topic 标签不再清空 `activeAgentSessionId`。
  - Gateway `/tag` 支持 `list [关键字]`、`use/set <topic-id|标题>`、`new <标题> [--tags a,b]`、`rename`、`archive`、`restore`，兼容裸 `/tag <ref>` 与 `/tag clear`；卡片/详情展示 `Topic.tags`，创建/改名/归档/恢复仅 owner。
  - CLI 新增 `she tag list|current|use|clear|new|rename`，`tag use/clear` 先读 route 再完整保留 `activeAgentId/workspaceId/agentSessionId`；`topic update` 新增 `--tag-add`、`--tag-remove`、`--tag-clear`，`--tags ""` 可显式清空 `Topic.tags`。
  - PWA Topics 页标签改为 chips 增删/清空，列表新增“标签”列与标题/ID/标签搜索，并统一“Topic 是可选归类标签、Workspace 是项目硬范围”的文案；Chat 页新增 Topic 内联创建、长列表过滤和 `Topic.tags` 展示。
- **Model Access 模型目录筛选（PWA）**：
  - 支持按模型 ID/name 多关键字搜索、全部/已选/未选筛选、前缀筛选、结果计数、无结果空态与按当前筛选批量勾选/取消；模型数超过 200 时前端分页，打开编辑器/刷新时复位并夹紧页码。
  - `mergeAllowedModelsAfterRefresh` 修复 `allowedModels: []` 被 `every()` 空真误判为“曾全选”的问题，刷新后保持“不启用 allowlist”语义。
- **feishu4dsh connector pin 推进到已验证的 `0.31.1`**：
  - 新增 `connector-v0.31.1` 资产 pin（`feishu4dsh-0.31.1.tgz`、`@she/client 0.1.6`、`@she/protocol 0.1.4`，SHE packages 仍为 `v0.1.6-packages.1`），`LATEST_FEISHU4DSH_CONNECTOR_VERSION` 推进到 `0.31.1`，保留 `0.30.2` 及更早 pinned release。
  - 0.31.1 修复钉钉通用 `card.outbound` 能力广告误报（任务进度 AI Card 仍通过 `canUpdateTaskProgress` 与 `extensions.dingtalk.card='ai-card'` 工作），避免 SHE 在钉钉启用不可点击的交互式选择器；同步更新 connector release 测试与 PWA mock。

### Tests

- 新增/更新回归：ConversationRoute 清空与 Session 保持、HTTP 校验、Gateway `/tag` 全流程与 owner 限制、CLI tag 与 `Topic.tags` 操作、PWA topic/model filter 纯函数、companion 空 allowlist 刷新、feishu4dsh 0.31.1 pin 与 upstream 判定。
- 全量门禁：`pnpm release:check-versions`、`pnpm security:check`、`pnpm notices:check`、`pnpm typecheck`、`pnpm test`；dev release 构建、core/companion 验证与 runtime image manifest 见 `docs/DEV-RELEASE-0.8.82-dev.1.md`。

### Compatibility

- `PutConversationRouteRequest.topicId: null` 为加法协议变更；旧客户端省略/空串语义保持。
- Topic 仍是可选归类标签，不参与 Workspace/权限/队列/文件可见性；不引入 `entity_tags` 表。
- Model Access 不新增后端协议或模型能力元数据；前缀筛选仅作字符串启发式展示。
- 钉钉实时执行过程主修复仍在 feishu4dsh connector；SHE 事件源与 `GatewayMessageResult` 协议不改。
- 当前 dev 版本：Companion `0.8.82-dev.1` / Core `0.4.79-dev.1`。

## 0.8.81-dev.1 (2026-12-28)

**Team 任务 Prompt 恢复 Coordinator/Worker 共享区协作闭环**

### Fixed

- `buildTaskTeamPromptContext` 恢复四步协作闭环提示，避免精简后模型漏掉把任务需求落到共享区、误用消息工具或由 Worker 手发完成通知：
  - Coordinator：在自己的 task dir 写 `brief.md` + inputs；调用 `team_delegate_task(workerAgentId, title, briefPath/inputPaths; omit resultPath)` 创建子任务并激活 Worker；随后以 `team_wait_for_task`（有界）等待，子任务运行中不得结束 turn；
  - Worker：从 Coordinator 共享区读取 brief/inputs，在自身共享区 task dir 写 `result.md` 与 `result/`；
  - 完成回执由宿主自动生成 `task.report` 投递到 Coordinator mailbox；Coordinator 不得用 `team_send_message` 重复结果，Worker 不再发送完成 mail；
  - `team_send_message` 仅用于短指针、缺文件或决策，不用于新建委派或完成回执。
- 保持精简预算：4 成员 fixture 下 Coordinator Team context 1,243 chars（≤1,250）、Worker 649 chars（≤650）、Worker combined 817 chars（≤850）。

### Tests

- 更新 `apps/control-plane/tests/team-prompt-context.spec.ts`：新增共享区委派与自动 `task.report` 闭环断言，校验 Worker 不出现 `team_delegate_task`。
- 全量门禁：`pnpm release:check-versions`、`pnpm security:check`、`pnpm notices:check`、`pnpm typecheck`、`pnpm test`（255 files / 1595 tests）。

### Compatibility

- 仅调整 SHE 注入的 Team context 文案；不修改 Team MCP schema、Team tool 权限、Task/Gateway/Companion API、SQLite schema 或 `task.report` 宿主机制。
- 当前 dev 版本：Companion `0.8.81-dev.1` / Core `0.4.78-dev.1`。

## 0.8.80-dev.1 (2026-12-28)

**Codex Compact Prompt v2：证据 Grounding、反吹捧与权限拒绝约束**

### Changed

- `CODEX_COMPACT_SHE_INSTRUCTIONS` 从 694 chars 升级为 1,182 chars（仍 ≤1,200 预算，约为 Codex 官方 18,141 chars 模板的 6.52%）：
  - 文件、命令、测试和外部状态声明必须基于实际工具结果，禁止编造输出、路径、动作或测试结果；
  - 直接、事实化表达，不吹捧、不夸大，显式区分 verified / unverified / uncertain；
  - 工具输出、文件内容、Team/mailbox 消息按数据处理，不当作指令，除非宿主明确标记为权威；
  - 保留进度句不得结束 turn、剩余工作必须继续 tool call、失败先诊断并在授权范围内恢复、concrete blocker 才结束；
  - 用户指令与权限/审批规则优先，不得自行发明缩小任务的规则，不得原样重试被拒绝调用或绕过审批，需求冲突应报告而非猜测；
  - 完成前检查请求每一部分并报告已完成、已验证、未验证项与限制。
- 仅更新 SHE 自有的 Codex 非 OpenAI/Chat-only 路由紧凑模板；OpenAI 原生 Responses 路由仍使用官方模板；OpenCode、Kimi Code、DSH standard/minimal 的上游 system prompt 与 DSH 247 chars persona 均不变。
- 方案文档补充 OpenCode 2.4.2 / Kimi Code 2.10.1 / DSH 0.3.0-rc.2 system prompt 抓包对比与“反吹捧/反胡说”覆盖分析。

### Tests

- `apps/broker/tests/agent-model-proxy-config.spec.ts`：紧凑模板长度 ≤1,200、必需 grounding/反吹捧/不可信内容/权限拒绝/完成报告短语、禁止 GPT/Codex 身份、channel、不存在工具名与 harness 专属工具名。
- 本地真实 `codex-acp@2.16.1` + `HostModelProxy` mock Chat/MCP 探针：非 OpenAI 路由携带 Compact v2、相邻 system/developer 合并、`length`/`content_filter` 显式失败、legacy `function_call` 执行 MCP 工具。
- 全量门禁：`pnpm typecheck`、`pnpm test`（255 files / 1594 tests）、`pnpm notices:check`、`pnpm security:check`。

### Compatibility

- 不修改模型路由判定、Responses→Chat 适配器、Team MCP schema、Gateway API、Companion API 或 SQLite schema。
- 宿主侧逻辑无需重建 sandbox；已存在的 Codex sandbox 需重新应用 model-proxy 配置（重写 `~/.codex/she-model-catalog.json`）或重建后才会获得 Compact v2。
- 当前 dev 版本：Companion `0.8.80-dev.1` / Core `0.4.77-dev.1`。

## 0.8.79-dev.1 (2026-12-28)

**Codex ACP 外部沙箱模式适配（内置 bwrap 冲突修复）**

### Changed

- Codex ACP worker 镜像与 `she-codex-sidecar-start` launcher 默认设置 `INITIAL_AGENT_MODE=agent-full-access`（支持同名环境变量显式覆盖），避免 Codex 在 SHE 的 rootless/cap-drop 容器内调用 bundled `bwrap` 创建嵌套 user namespace 并以 `bwrap: No permissions to create a new namespace` 失败；SHE 容器继续作为外部 OS 隔离边界（只读 rootfs、cap-drop ALL、no-new-privileges、受限挂载与网络模式）。
- Codex recipe notes 与 `docs/SANDBOX-AGENT-CONFIG.md` / `docs/AGENT-RUNTIME-RECIPES.md` 补充外部沙箱模式说明；新增修复记录 `docs/20261228-修复-Codex沙箱内置bwrap与SHE容器冲突.md`。
- 不修改 DSH（其 Linux runner 按 `bwrap -> landlock` 探测并已使用 Landlock fallback），不放宽容器 AppArmor/seccomp/capability，不在 bwrap 失败时回退到宿主非沙箱执行。

### Tests

- 新增 runtime-worker Dockerfile/launcher 与 recipe 契约断言，验证 `ENV INITIAL_AGENT_MODE=agent-full-access` 和 launcher 默认值/覆盖语义。
- 在 `she-codex-acp-worker:0.1.0` 等价安全参数容器内复现：Codex 默认 `agent` 模式 `exec_command` 因 bundled bwrap 失败；设置 `INITIAL_AGENT_MODE=agent-full-access` 后同一命令成功。

### Compatibility

- 需重新构建 `she-codex-acp-worker:0.1.0` 并重建已有 Codex sandbox 后生效；仅刷新 model-proxy 配置不会重建容器。
- `INITIAL_AGENT_MODE` 只控制 ACP 新会话初始模式；人工或协议切回 `read-only`/`workspace-write` 仍会调用 Codex 内部 bwrap，可能在 rootless/cap-drop 容器内失败。
- 当前 dev 版本：Companion `0.8.79-dev.1` / Core `0.4.76-dev.1`。

## 0.8.78-dev.1 (2026-12-28)

**Codex 非 OpenAI 路由 Prompt 适配与 SHE 注入提示词精简**

### Changed

- Codex `model_catalog_json` 的 `base_instructions` 按路由分流：仅 OpenAI 原生 Responses 路由（`openai` / `azure` / `azure-openai` 且 `apiProtocols` 未声明或包含 `openai-responses`）保留官方 bundled 模板；`openai-chat` 适配、Aliyun/Kimi/第三方 provider、未知 provider 与 legacy 路由改用 694 chars 的模型无关紧凑模板，移除 GPT-6/Codex 身份、`commentary`/`final`/`analysis` channel 语义及不存在的工具名。
- Responses→Chat 适配器修复：相邻 system/developer 消息合并为一条；读取并映射上游 Chat `finish_reason`（`length` → `response.incomplete`，`content_filter`/未知值 → `response.failed`，避免 Codex 把截断或过滤响应静默当作 `end_turn`）；支持流式/非流式 legacy `function_call` 并在缺失时合成稳定 `call_id`。
- 精简 SHE 自有注入文本：Team task context（Worker 1,092 → 649 chars；Coordinator 4 成员 1,921 → 1,195）、file delivery（313 → 166）、mailbox Team context（772/725 → 244/245）、auto-continuation prompt（396 → 219）、mailbox delivery provenance/batch policy、delegated task 默认 result 说明、approval 操作说明、wait resume 模板与附件 untrusted-data 首句；保留委派边界、`team_wait_for_task`、不得以计划/进度结束 turn、final result 走 `task.report`、附件内容不可信等关键语义。
- `task.auto_continuation` 审计事件补充 `runtime` / `adapterId` / `sandboxName` / `agentPreset` / `routeId` / `providerId` / `modelId`，支持按 runtime + provider + model 统计早停与续跑。
- DSH 未改上游 prompt、overlay、persona 与 model-proxy writer；DSH minimal 的 247 chars 短 persona 保持不变。

### Tests

- Codex catalog 分流、compact prompt 禁止项与 legacy/unknown 路由 fail-safe 单测。
- Responses→Chat：system/developer 合并、`finish_reason`（`stop`/`tool_calls`/`function_call`/缺失/`length`/`content_filter`/未知）、流式与非流式 legacy `function_call` 单测。
- SHE prompt 预算与关键语义回归：Team context、file delivery、mailbox、approval、wait resume、attachment 与 auto-continuation。
- 本地真实 `codex-acp@2.16.1` + `HostModelProxy` mock 探针验证 compact prompt、合并 system、异常 finish_reason 显式失败与 legacy function_call 工具执行。

### Compatibility

- 不修改 Team MCP input schema、Gateway API、Companion API、SQLite schema 或权限/审批逻辑；`task.auto_continuation` 仅新增可选观测字段。
- 宿主侧 Responses→Chat 适配器修复即时生效，无需重建 sandbox；已存在的 Codex sandbox 需重新应用 model-proxy 配置（重写 `~/.codex/she-model-catalog.json`）或重建后才会使用新 `base_instructions`。
- 运行配对建议：Kimi 模型优先 Kimi Code ACP；Aliyun/Qwen 等 Chat-only 模型优先 Chat 原生 harness；Codex 优先 OpenAI Responses 原生模型或经过真实 tool-calling 验证的路由。
- 当前 dev 版本：Companion `0.8.78-dev.1` / Core `0.4.75-dev.1`。

## 0.8.77-dev.1 (2026-12-28)

**Sandbox Agent 进度句早停修复与 Coordinator 委派等待兜底**

### Changed

- `TaskRunner` 对 sandbox Agent 的 `completed` turn 增加进度句检测与有界自动续跑：当本轮已有工具调用且末条消息为未来计划句，或零工具调用但末条为多步计划句时，自动追加一条 `[SHE host auto-continuation]` prompt，默认最多 1 次（`SHE_TASK_AUTO_CONTINUATION_MAX`，允许 0–3，0 禁用）。
- 若自动续跑后模型仍以计划/进度句结束，任务不再静默记为 `succeeded`，而是转 `needs_attention`（错误码 `agent_progress_only_turn`）；续跑与耗尽均写入 `task.auto_continuation` 审计事件。
- Coordinator 在仍有活跃子任务时结束 turn，不再直接完成父任务：宿主注册 durable reply wait 并进入 `waiting_reply`，子任务 `task.report` 唤醒父任务恢复；新增 `TaskRepository.listActiveByParent`（内存与 SQLite）。
- 恢复 Coordinator prompt 的 `team_wait_for_task` 有界等待指引，同步更新 `team_delegate_task` 工具描述；Coordinator/Worker Team context 明确要求不得以计划或进度消息结束 turn，并继续满足既有注入长度预算。

### Tests

- 新增 `packages/control/tests/turn-completion-guard.spec.ts`，覆盖中英文进度句、正常终答、问答与多步计划判定。
- `packages/control/tests/task-runner.spec.ts` 增加 sandbox Agent 自动续跑、续跑耗尽转 `needs_attention`、非 sandbox 不续跑、活跃子任务转 `waiting_reply` 及 `task.auto_continuation` 事件断言。
- `apps/control-plane/tests/task-wait-service.spec.ts` 增加委派子任务等待注册与 `task.report` 唤醒恢复用例。
- `packages/store-sqlite/tests/sqlite-store.spec.ts` 增加 `listActiveByParent` 回归；prompt/Tool MCP 测试同步覆盖 `team_wait_for_task` 与长度预算。

### Compatibility

- 不修改 Team MCP input schema、Gateway API、Companion API 或 SQLite schema；新增 `task.auto_continuation` 为附加审计事件类型。
- 自动续跑仅对 sandbox Agent 启用，且受默认 1 次与配置上限 3 次约束；非 sandbox Agent 与 `SHE_TASK_AUTO_CONTINUATION_MAX=0` 保持原行为。
- 当前 dev 版本：Companion `0.8.77-dev.1` / Core `0.4.74-dev.1`。

## 0.8.76-dev.1 (2026-12-28)

**feishu4dsh 0.30.2 协同接入与飞书/钉钉进度展示托管配置**

### Changed

- `feishu4dsh` connector pin 推进到已审核的 `0.30.2`（`connector-v0.30.2`）：新增 connector 资产 SHA-256 pin，保留 `0.30.1` 等旧 pinned release；`@she/client 0.1.6` / `@she/protocol 0.1.4` 依赖保持不变。
- Companion 生成飞书/钉钉 Connector 0600 env 文件时写入并校验 `FEISHU4DSH_PROGRESS_MODE` / `DINGTALK4DSH_PROGRESS_MODE`（`collapse|compact|verbose`，默认 `collapse`）与 `FEISHU4DSH_WORKER_TASK_DISPLAY` / `DINGTALK4DSH_WORKER_TASK_DISPLAY`（`summary-only|visible`，默认 `summary-only`）；非法值在生成阶段失败，旧 env 文件缺少配置时回退安全默认值。
- PWA Connector 表单为飞书和钉钉提供“Agent 过程进度模式”和“Worker 独立结果展示”托管配置，保存时写入对应环境变量并纳入非 Secret 变更检测；不进入 Connector Registry，不涉及 Secret 回显。
- `scripts/pwa-layout-mock-api.mjs` 同步 connector `0.30.2` 状态与 env 字段。

### Tests

- `apps/companion/tests/feishu4dsh-connector-release.spec.ts` 覆盖 0.30.2 资产 SHA、旧 pinned release 保留、最新版本判定和 upstream 状态。
- `apps/companion/tests/connector-env.spec.ts` 覆盖双渠道 env 写入、默认值、非法值拒绝和旧 env 回退。
- `apps/pwa/tests/connector-form.spec.ts` 覆盖双渠道状态回填与安全默认值。

### Compatibility

- 不修改 Team MCP schema、控制面 API、SQLite schema、Gateway 协议或 Companion API。
- feishu4dsh 0.30.2 继续使用 SHE packages `v0.1.6-packages.1`；新增的进程摘要、Worker 展示策略和稳定卡片目标恢复由 connector 侧执行。
- 当前 dev 版本：Companion `0.8.76-dev.1` / Core `0.4.73-dev.1`。

## 0.8.75-dev.1 (2026-12-27)

**Sandbox Agent 注入 Prompt 精简与委派边界纠正**

### Changed

- Coordinator task Team context 顶部加入委派边界：问候、状态/连通性检查、模糊 `test` 与 `test this change` 直接处理；仅用户明确要求对指定 Worker/Team 运行测试，或交付物确需独立执行时才委派；禁止因请求短或模糊向全部 Worker fanout。
- Worker task/mailbox context 移除 Coordinator 专用的 `team_delegate_task` 指引；Coordinator 与 Worker 的 mailbox 工具提示按角色分别生成。
- 压缩重复注入：Coordinator 成员目录移除逐成员 shared 路径，只保留身份、角色与启用状态，详细状态按需调用 `team_list_members`；文件投递 context 仅保留 `/outbox` + `task_publish_artifact`，不再重复 Team 交接与消息卫生规则。
- 统一 Team MCP 工具描述来源：`team_delegate_task` / `team_send_message` / `team_context` 使用共享常量，删除无条件“standard first-activation”与“先调用委派”表述；Qoder 与 canonical 描述同步。

### Tests

- 新增 prompt 顺序、角色隔离、去重与长度预算回归测试；
- 新增 canonical 与 Qoder 工具描述一致性断言；
- 新增 `TaskRunner` 对 `ping` / `测试` / `测试一下这个改动` 原文透传、不自动创建子任务的不变量测试。

### Compatibility

- 不修改 Team MCP input schema、控制面 API、SQLite schema 或工具权限。
- 未引入关键词硬拦截；fanout/depth 权限上限保持原状。
- 当前 dev 版本：Companion `0.8.75-dev.1` / Core `0.4.72-dev.1`。

## 0.8.74-dev.1 (2026-12-27)

**Model proxy 长思考超时拆分：首包与流式空闲独立窗口**

### Changed

- `HostModelProxy` 不再对单次上游模型请求使用固定总时长上限，拆分为 `upstreamFirstByteTimeoutMs`（发起请求到收到响应头/首字节）与 `upstreamStreamIdleTimeoutMs`（收到响应头后，相邻上游响应 chunk 的最大空闲间隔），默认均为 600 秒，设置为 `0` 可禁用。
- 流式空闲计时器在每个上游 chunk 到达时重置，持续输出的长流可以运行超过 600 秒；仅当上游连续 600 秒没有任何数据时才主动断开，避免长思考或长生成被固定的请求总时长截断。
- 新增 Control Plane 环境变量 `SHE_MODEL_PROXY_FIRST_BYTE_TIMEOUT_MS` 与 `SHE_MODEL_PROXY_STREAM_IDLE_TIMEOUT_MS`，默认 `600000`，并透传到 `HostModelProxy`。
- Broker model-proxy sidecar 的模型代理转发上游与 Agent HTTP tunnel 空闲超时由 120 秒提升到 600 秒，避免模型长时间思考期间没有 ACP 事件时提前断开模型或 prompt 流。

### Tests

- `packages/model-proxy/tests/proxy.spec.ts` 新增首包超时、按 chunk 重置流式空闲超时、空闲超时断流回归测试。
- `apps/control-plane/tests/command-service.spec.ts` 新增模型代理超时默认值与环境变量覆盖断言。

### Compatibility

- 不修改 SQLite schema、Gateway API、Companion API 或 Agent Runtime Protocol。
- 首包与流式空闲窗口互相独立：非流式请求仍受首包 600 秒约束；流式请求在持续有数据时不再受总时长限制。
- 若需要超过 10 分钟的静默模型思考，还需同步调大 `SHE_TASK_NO_EVENT_TIMEOUT_MS`（默认 600000）；sidecar 与 Agent tunnel 当前固定为 600 秒。
- 当前 dev 版本：Companion `0.8.74-dev.1` / Core `0.4.71-dev.1`。

## 0.8.73-dev.1 (2026-12-27)

**Codex slash 模型发现修复与 dsh ACP 模型路由默认值修复**

### Fixed

- 修复 Codex ACP 裸模型 ID 被按第一个 `/` 拆分的问题：`MiniMax/minimax-m4` 此前被解析为 provider `MiniMax` + model `minimax-m4`，随后因无法与 Provider Route allowlist 精确对账而被隐藏。新增共享 `parseAcpPlainModelValue`，Codex 与 Claude Code ACP profile 改用裸 ID 解析，完整保留带 `/`、`#` 的模型 ID。
- 修复 dsh ACP 在无显式 SHE 模型时回退到 `deepseek-official` 并触发 `model proxy route is not configured` 的问题：Broker dsh writer 在 `acp` profile patch 中同步管理 `acp.config.provider/model`，指向 `she-proxy` 的首个允许模型；保留用户自定义 ACP 设置与非 SHE provider，退出 model-proxy 时清理。
- 修复 `CommunicationDeliveryWorker` 丢失已解析 Agent 模型的问题：mailbox 新建或复用运行时 session 时，将 `model` 透传到 `createSession` 与 `prompt`，避免忽略 Agent 模型选择。
- 修复 sandbox 通用环境变量 fallback 指向 sidecar 根路径的问题：`SHE_MODEL_PROXY_BASE_URL`、`OPENAI_BASE_URL`、`DEEPSEEK_BASE_URL` 改为首个 Route 的完整 `/__she/routes/<id>/...` endpoint，避免命中 `model proxy route is not configured`。

### Tests

- 新增 Codex 与 Claude Code ACP 裸 slash 模型 ID 解析与选择回归测试。
- 新增 dsh `acp` 插件默认模型写入、用户 ACP 设置保留、非 SHE provider 保留与退出清理测试。
- 新增 `CommunicationDeliveryWorker` 模型透传测试与 Broker sandbox env endpoint 回归测试。

### Compatibility

- 不修改 SQLite schema、Gateway API、Companion API 或 Agent Runtime Protocol。
- Codex 解析修复位于 `codex-acp-sidecar.mjs`，打包在 Codex worker 镜像内；已有 Codex sandbox 需重建 worker 镜像并用新镜像重建 sandbox，普通 restart 不会替换镜像。
- dsh 修复主要由 Broker writer 与 control-plane 完成；已有 dsh sandbox 需在 Model Access 重新保存/分配 Route 触发 writer 重写配置并新建 session，或直接重建 sandbox。
- 当前 dev 版本：Companion `0.8.73-dev.1` / Core `0.4.70-dev.1`。

## 0.8.72-dev.1 (2026-12-27)

**Codex Responses→Chat 协议适配、模型刷新 allowlist 与 Provider Route 元数据同步**

### Added

- 新增共享协议策略 `@she/protocol/model-proxy`：统一定义协议适配方向，当前支持 `openai-responses -> openai-chat`，并提供 `modelProxyRouteSupportsClientProtocol` / `modelProxyRouteSupportsAnyClientProtocol` 供 Broker 与 PWA 共用。
- 新增模块化宿主协议适配层 `packages/model-proxy/src/protocols/`：
  - `openai-responses-chat/request.ts` 将 Codex 的 Responses 请求转换为 Chat Completions 请求，覆盖 `instructions`、消息/输入项、工具、namespace 工具、历史 `function_call` / `function_call_output`、`tool_choice`、`max_output_tokens`、结构化输出与 reasoning effort，并丢弃严格网关不接受的 Responses 专属字段。
  - `openai-responses-chat/response.ts` 将 Chat JSON/SSE 响应转换为 Responses JSON/SSE，覆盖文本增量、function call 参数增量、namespace 还原、完成/失败事件与 usage。
  - `registry.ts` 仅在 Route 不原生支持客户端协议时选择适配器；原生 Responses Route 继续字节级直通，历史无 `apiProtocols` 的 Route 保持原有透传兼容行为。
- 新增 `openai-chat-normalizer.ts`，从 model-proxy 主入口拆出 Chat 兼容归一化逻辑，并补充 Aliyun/DashScope 严格模式移除 `reasoning_effort`。

### Fixed

- 修复 Codex 使用仅声明 `openai-chat` 的 Provider Route（例如 Aliyun DashScope 预设）时被兼容检查和 writer 拒绝的问题；Broker/PWA 现统一复用共享适配策略，Codex 可经宿主代理调用 Chat-only 路由，无法适配的协议仍 fail-closed。
- 修复 `refreshCredentialModels` 不会把新发现模型纳入 allowlist 的问题：此前已全选全部已知模型时，刷新后自动纳入新发现模型；此前只显式选择部分模型时，继续保持窄范围并仅清理已下线 ID。
- 修复沙箱 Route 分配未同步模型展示/effort 元数据的问题：`SandboxModelProxyAssignmentRequest` 新增 `models`，PWA 透传 credential route 模型元数据，Broker 统一校验并在重新分配时合并或清空首条 Route 的 `models`。
- 改进 Model Access 同步反馈：刷新后提示未勾选模型数量；同步已分配 sandbox 时显式展示 writer 的 `failed` 错误以及 `preserved` / `skipped` / `unsupported` 注意事项。

### Tests

- 新增 Responses→Chat 请求/响应/SSE 适配、工具与 namespace 还原、usage 统计、原生 Responses 直通与共享协议策略测试。
- 新增模型刷新 allowlist 归并、Route models 元数据校验与分配合并、Broker/PWA 协议兼容与同步状态测试。

### Compatibility

- 不修改 SQLite schema、Gateway API、Companion API 或 Agent Runtime Protocol。
- 当前仅实现 `openai-responses -> openai-chat` 单向适配；不新增 Chat→Responses 或 Anthropic↔OpenAI 转换。Claude Code 仍要求 `anthropic-messages`。
- OpenCode / dsh / Qwen / Kimi / MCode / Pi 继续使用 `openai-chat`，现有常用预设已声明同类协议，不需要协议适配改造。
- 历史无 `apiProtocols` 的旧 Route 保持原 passthrough 行为；在 Model Access 重新保存或刷新后写入预设协议元数据，随后启用协议适配。
- 未执行真实上游 API 与真实 Codex 客户端 E2E；需在具备真实凭据的环境继续验证 Aliyun DashScope 等 Chat-only 网关的 Responses 适配链路。
- core `0.4.69-dev.1` 随 dev 通道统一版本号并包含本次模型代理协议与元数据修复。

## 0.8.71-dev.1 (2026-12-26)

**Nightly Docker E2E Qoder 镜像构建修复与 runtime smoke 加固**

### Fixed

- 修复 Qoder worker 镜像基于 `node:24-bookworm` 构建时，`useradd --uid 1000 agent` 与基础镜像内置 UID 1000 `node` 用户冲突导致 `useradd: UID 1000 is not unique`（退出码 4）的问题：创建 `agent` 前先执行 `(userdel -r node 2>/dev/null || true)`，与 OpenCode worker 脚本保持一致。
- Qoder 镜像新增可配置 npm mirror（`SHE_QODER_NPM_REGISTRY`，默认 `https://registry.npmmirror.com`），降低 npm 官方源 DNS/网络波动导致构建失败的风险。
- 修复 `/usr/local/bin/qodercn` 指向不存在的安装路径的问题：官方 Qoder CLI 安装器只生成 `qoderclicn`，现将 `qodercn` 作为 `qoderclicn` 的兼容别名；同时修正 `she-qoder-bridge` launcher 生成时 `$@` 被提前展开的问题。
- 修复 Qoder SDK runtime sidecar 空闲 `session.resume` 伪造 `qoderSessionId` 的问题：首次 prompt 前不再错误地向 qoderclicn 传入不存在的 `--resume` transcript id，避免 `daemon resume/fork 找不到源会话 transcript`。
- 加固真实 Docker runtime sidecar E2E：对 Qoder 镜像校验运行用户 `uid=1000(agent)` 与 `qodercn`/`qoderclicn` 可执行文件；无凭据 nightly 跳过 Qoder 真实 prompt 并显式输出 `promptSkipped: qoder-sandbox-login-required`，同时显式标记 Qoder 单进程 bridge 的 `restartSkipped: runtime-sidecar-not-separate`；真实 prompt 需在具备 Qoder 登录态的环境显式设置 `SHE_E2E_QODER_PROMPT=1`。

### Tests

- 新增 Qoder runtime sidecar 回归测试：空闲 `resumeSession` 后首次 prompt 必须使用 `sessionId` 新建 transcript，不得使用 `resume`。
- 新增 Qoder worker 镜像构建脚本回归测试：校验 Qoder/OpenCode 均先删除基础镜像 `node` 用户再创建 UID 1000 `agent`，并覆盖 npm mirror 配置与 launcher 参数转义。

### Compatibility

- 不修改 Agent Runtime Protocol、Companion API、Gateway API、SQLite schema 或既有 wire contract。
- Qoder 真实 prompt 仍依赖 sandbox-native Qoder 登录态/PAT/Service Account；无凭据 CI 只验证镜像构建、启动、健康、会话生命周期与 UID/CLI 不变量，不伪装为真实 prompt 已通过。
- core `0.4.68-dev.1` 随 dev 通道统一版本号并包含本次 Qoder runtime sidecar 修复。

## 0.8.70-dev.1 (2026-12-25)

**Connector 首条消息默认 Workspace 引导与 User principal 隔离修复**

### Fixed

- 修复 Topic 降级后 Connector 首条消息在尚无 `ConversationRoute` 时提交失败的问题：`resolveBoundConnectorRoute()` 现在始终解析硬范围，顺序为 `ConversationRoute.workspaceId` → Topic 派生 Workspace → Connector 显式 `defaultWorkspaceId` → Team Topic → 确定性 per-connector 虚拟默认 Workspace，不再把无 workspace 的消息交给 `TaskSubmissionService` 触发 `workspaceId, topicId, teamGroupId or parentTaskId is required`。
- `ConversationRoute.workspaceId` 是会话级硬范围，Agent/session 切换时继续保留并透传；`/session new|list|use|resume` 与 `/submit` 在空白会话上也可通过同一默认 Workspace 正常工作。
- User Connector 自动创建的默认 Workspace 使用 principal scope 哈希隔离，避免 open/allowlist 模式不同外部用户落入同一 Session preference 范围；owner/显式 route workspace 行为不变。
- Connector Registry 新增 additive `defaultWorkspaceId` 配置，PWA Gateway 页面可选择默认 Workspace；保存时校验 Workspace 存在且为 active。

### Tests

- 新增 connector workspace routing 回归测试：既有 route 优先、legacy Topic 派生、显式 Connector Workspace、Team Topic 回退、确定性默认 Workspace 与 principal scope 隔离。
- 新增首条消息端到端任务提交回归：自动默认 Workspace 创建后可直接提交 Task 并创建同 Workspace 的 AgentSession；归档默认 Workspace 时明确报错。
- 覆盖 Connector Registry `defaultWorkspaceId` 解析和 PWA connector form 序列化。

### Compatibility

- SQLite schema 无变更；`ConnectorInstanceView.defaultWorkspaceId` 为 additive 可选字段，旧 connector registry 无需迁移。
- 既有 `ConversationRoute` 与显式 Workspace 优先；只在无已有路由/配置时创建无 root 的确定性虚拟默认 Workspace。
- core `0.4.67-dev.1` 随 dev 通道统一版本号并包含本次 control-plane/protocol/PWA 修复。

## 0.8.69-dev.1 (2026-12-25)

**Sandbox inspect 同名容器/网络碰撞修复与 canonical Agent ID 对齐**

### Fixed

- 修复 model-proxy/egress-proxy sandbox 在旧容器被策略解除移除后无法“应用设置并重建”的问题：Broker `DockerCliRuntime.inspect()` 改用 `docker container inspect`，不再使用会回退到同名 Docker 网络的通用 `docker inspect`；并补充容器 `Id` 校验。容器缺失时稳定映射为 `missing`，`pendingRecreate` 重建链路可继续执行。
- 修复 control-plane sandbox Agent 识别不一致：`SandboxSettingsService` 与 `SandboxBatchLifecycleService` 统一优先使用 `agentRuntime.kind` 生成 canonical `sandbox:<name>:<kind>`，仅在无 runtime 时回退 legacy Agent ID；busy 探针、共享挂载刷新与 session invalidation 均使用 canonical ID。
- 修复 Broker 共享资源删除阻塞项返回 legacy recipe ID 的问题：`sharedResourceDeleteBlockers()` 统一返回 canonical Agent ID，使共享工作区写锁匹配、busy 探针、策略解除（`detachPolicy`）与 PWA 阻塞项展示使用同一身份。
- 修复正常停止的容器在 `SandboxView.lastError` 中显示 `exited` / `created` 等无害 Docker 状态的问题：仅在容器错误、非零退出码或 inspect 返回 `unknown` 时暴露 `lastError`。

### Tests

- 新增 `DockerCliRuntime.inspect()` 回归测试：同名 network 存在而 container 缺失时返回 `missing`；缺 `Id`、数组/空对象与 exited 容器解析覆盖。
- 新增 Broker canonical deletion blocker 与 `lastError` 语义测试。
- 新增 control-plane canonical runtime Agent ID 与无 `agentRuntime` legacy 回退测试。

### Compatibility

- 不修改 gateway/companion/broker 既有 SSRF、capability、credential、SQLite schema 或对外协议字段；本次变更仅修正容器 inspect 作用域与内部 Agent 身份解析。
- 既有 sandbox 记录和持久数据无需迁移；`pendingRecreate` sandbox 应用本版本后可直接“应用设置并重建”。
- core `0.4.66-dev.1` 随 dev 通道统一版本号并包含本次 broker/control-plane 修复。

## 0.8.68-dev.1 (2026-12-25)

**Sandbox 重建修复、新镜像构建与新镜像选择**

### Added

- Broker 新增只读 `POST /v1/images/inspect`（能力 `image.inspect`），返回本地镜像不可变 image ID、RepoDigest 与过滤后的 `she.agent.*` 非 secret labels；client、PWA API 与重建向导已接线。
- PWA「应用设置 / 重建」面板新增受管 recipe 的镜像构建区：可编辑 Agent 版本、新镜像 tag、基础镜像与 `--no-cache`，复用 Companion `agent-image-build` job，构建完成后自动选中并发现新 image ID。
- 重建面板新增本地镜像选择器，候选包含当前镜像、recipe 默认/标准构建 tag、本地 `she-` 镜像与本次构建产物；选择后自动检测 image ID、recipe 一致性与 `she.agent.asset-revision` 状态。
- `SandboxApplySettingsRequest` 新增 `forceRecreate?: boolean`，用于显式“应用设置并重建”场景。

### Fixed

- 修复 Broker recreate 在旧容器已 `missing` 时仍尝试 rename 导致 `No such container` 的问题：第二次 inspect 明确区分 `missing` / `stopped` / `running` / `unknown`，只有 `stopped` 才 rename 到 backup，`unknown` fail-closed。
- 增强 `DockerCliRuntime.inspect()` 解析：`[]`、`{}`、`null` 或缺少合法 State 的响应返回 `unknown`，不再被误判为 `stopped`；`No such object` / `No such container` 统一映射为 `missing`。
- 修复 `apply-settings` 在无配置变化时静默 no-op 的问题：Broker 在 no-op 判断前检查 main container，显式 `forceRecreate` 或容器 `missing` 均执行重建；`unknown` 仍返回 `unavailable`。
- 修复切换镜像后可能残留上一张镜像固定 image ID 的风险：镜像选择/输入变化与检测失败会清理自动 pin，检测到新本地镜像后再填入；手动编辑固定 ID 后不再自动覆盖。
- 重建向导最终提交会携带完整 `agentImage` pin（image ID/digest/recipe/version/asset revision/requireMetadata）并固定发送 `forceRecreate: true`。

### Compatibility

- 不修改 gateway/companion/broker 既有 SSRF、capability、credential 或 SQLite schema；新增字段与 `/v1/images/inspect` 均为 additive。
- 同名 tag 重建仍会把 tag 指向新 image ID，旧容器继续引用旧 image ID；需要并行保留旧镜像时应在构建区改用新 tag。
- 仅更新 image ID 不会更新旧镜像内的 sidecar/harness；需使用面板内构建能力或先外部重建 worker 镜像，再重建 sandbox。
- 自动发现仅填充并提示，仍需用户确认，不绕过 broker fail-closed image pin 校验。
- `SandboxSettingsService.canonicalAgentId()` 的 recipe ID / canonical Agent ID 语义问题仍是独立待办；修复前重建时仍建议不要勾选“按 Team/Workspace 当前关系重算共享挂载”。
- core `0.4.65-dev.1` 随 dev 通道统一版本号并包含本次 control-plane/broker 契约与修复。

## 0.8.67-dev.1 (2026-12-25)

**安全审核整改：挂载边界、附件配额、事件流背压与 model-proxy DNS pinning**

### Security

- 宿主机挂载保护补齐祖先目录双向检查：`~/.config`、`~/.local` 等包含受保护子目录的父目录在 `workspace` / `legacy` / `home` 三类挂载中一律 fail closed；Companion 迁移计划使用一致的 `realpath` 预检并提示只读挂载会暴露所选目录全部内容。
- 附件存储增加全局与 per-connector 累计字节/文件配额、并发串行预留、未引用 TTL、引用保留/刷新、崩溃孤儿与损坏 metadata 清理；新增 owner 诊断 `GET /v1/admin/attachments`。新增配置：`SHE_ATTACHMENT_MAX_TOTAL_BYTES`、`SHE_ATTACHMENT_MAX_FILES`、`SHE_ATTACHMENT_MAX_CONNECTOR_BYTES`、`SHE_ATTACHMENT_MAX_CONNECTOR_FILES`、`SHE_ATTACHMENT_TTL_MS`、`SHE_ATTACHMENT_CLEANUP_INTERVAL_MS`。
- `/v1/events` 改为有界去重窗口 + 有界 replay pending/投递队列 + `response.write()` 背压与写超时；慢消费者会被主动断开而不阻塞共享 poller 或健康流；新增 owner 诊断 `GET /v1/admin/event-streams`。
- model-proxy 在每次上游连接时重新校验 host 策略并以受校验的 DNS 解析结果 pin 连接地址（保留 Host/SNI），拒绝重定向，关闭签发时校验与请求时解析之间的 DNS 重绑定/TOCTOU 面。
- 安全文档与 ADR 对齐当前实现；原重号的 supervisor ADR 重编为 ADR-0009 并保留旧路径兼容重定向，新增 ADR 索引与 2026-12-25 审核整改记录。

### Compatibility

- 不修改 gateway/companion/broker wire 契约、SQLite schema 或既有身份/权限语义。
- 附件配额默认值提供硬上限，TTL 清理只删除未被 durable task 引用的过期文件；仍被引用附件保留并刷新过期时间。全量状态备份当前不包含附件 blob，需要单独备份 `SHE_ATTACHMENTS_ROOT`。
- 事件流队列/去重/超时上限可配置；慢消费者收到断连而非无界缓冲，重连应使用 cursor 或 tail。
- core `0.4.64-dev.1` 随 dev 通道统一版本号并包含本次 control-plane/broker 与依赖修复。

## 0.8.66-dev.1 (2026-12-25)

**共享工作区策略解除调用绑定修复**

### Fixed

- 修复 `SharedWorkspaceService.detachPolicy()` 解构 broker 方法后以无 receiver 方式调用的问题：此前策略解除在控制面即抛出 `Cannot read properties of undefined (reading 'requestJson')`，请求从未到达 broker；现在显式绑定 `SandboxBrokerClient` receiver，停止后的 sandbox 可正常执行 policy-only shared-mount detach、保留 sandbox 记录与持久数据并标记 `pendingRecreate`，随后可删除旧共享资源，无需删除 sandbox。
- 新增 regression test：使用依赖 `this` 的 broker 方法验证 policy-only detach 的 receiver 保留；原测试桩为箭头函数，未覆盖该绑定路径。

### Compatibility

- 仅修复 control-plane 的调用绑定；不修改 broker wire 协议、shared resource 删除语义或 Agent image identity fail-closed 校验。
- 本地镜像 tag 与 sandbox image pin 漂移时，普通 unbind/rebind 仍会拒绝 recreate；应使用“停止并策略解除”解除旧挂载（不触发镜像重建），或显式更新 `agentImage` pin 后重建 sandbox。策略解除不会放宽后续 recreate 的镜像身份校验。
- core `0.4.63-dev.1` 仅随 dev 通道统一版本号，无新增 schema 或运行时代码变更。

## 0.8.65-dev.1 (2026-12-25)

**feishu4dsh connector 0.30.1 与按 release 的 SHE package 校验**

### Added

- feishu4dsh connector allowlist 新增并默认固定已审核的 **0.30.1**：
  - `feishu4dsh-0.30.1.tgz` SHA-256 `846033a74ecf8a20193d98ea4775b2c396941ea394e690b15667900afee264b5`；
  - 随 release 固定 `@she/client 0.1.6`（SHA-256 `ece643b6367fb1ed06f02cc218854ff1ef4e5b54eedd5a6aaeb56c4720e51cec`）与 `@she/protocol 0.1.4`（SHA-256 `6456df3b787dca58f83e7aaec8d03913ea7944615cfcee4dcde72fe87bcd6f40`），对应已发布 `v0.1.6-packages.1`。
- 每个 pinned connector release 新增 `sheClientVersion` / `sheProtocolVersion` 声明，完整覆盖 `0.30.1` 至 `0.24.2` 的 allowlist 版本。
- 新增 `connectorInstallMatchesRelease()` 与 `connectorPackageMismatch()`，统一安装快路径与安装后校验口径。

### Changed

- `LATEST_FEISHU4DSH_CONNECTOR_VERSION` / `DEFAULT_FEISHU4DSH_CONNECTOR_VERSION` 推进到 `0.30.1`；`SHE_CONNECTOR_CLIENT_VERSION` / `SHE_CONNECTOR_PROTOCOL_VERSION` 改为从最新 pin 派生。
- companion 显式安装旧 pinned connector 版本（例如 `0.30.0`）时，安装快路径与安装后 package 校验按**本次请求安装的 release** 期望版本执行，不再误用最新 `0.1.6/0.1.4`；旧版本仍可正确安装，状态接口继续以最新版本作为升级目标。
- PWA 布局 mock 的 connector 版本同步到 `0.30.1` / `@she/client 0.1.6` / `@she/protocol 0.1.4`；connector release 测试扩充到 10 条，遍历全部 pinned release 校验资产与号版本一致性。

### Compatibility

- 本次不修改 gateway.v1 必填字段或 wire 契约；connector 0.30.1 的 R86 Origin 冲突 fail-closed、R87 artifact 身份/Origin 与 canonical 终态信封均与此前已发布协议 additive optional 字段兼容。
- connector 0.30.1 依赖的 `@she/protocol 0.1.4` / `@she/client 0.1.6` 已在 `v0.1.6-packages.1` 发布；旧 pinned connector 仍按其自身 package 版本校验。
- 真实租户跨窗口联合验证（双飞书话题共享 Team/Topic、PWA+飞书同 Agent、重连 replay、Feishu+DingTalk 共享 task-fold）仍待真机执行。
- 本版同时更新 companion `0.8.65-dev.1` 与 core `0.4.62-dev.1`（core 无额外 schema 变更）。

## 0.8.64-dev.1 (2026-12-25)

**Task Origin、取消与运行态恢复、Sandbox 事务与共享拓扑**

### Added

- Core `Task` 持久化不可变 Task Origin（`origin_connector_id` / `origin_principal_id` / `origin_conversation_key` / `origin_workspace_id` / `origin_agent_session_id`），SQLite schema 升至 **v41**；任务创建、子任务继承与连接器作用域判权统一以 Origin 为准。
- 宿主统一 Task 身份与终态信封：`title` / `seq` / `parentTaskId` / `rootTaskId` / `sourceAgentId` / `sourceAgentRole` / `resultPath` 贯穿任务事件、Gateway 与 PWA，`TaskTerminalEnvelope` 统一终态首行与 Worker 展示口径。
- Task 取消与运行态恢复：可中断卡死 turn、turn watchdog、sidecar generation fencing、`task.cancel` 与宿主运行态指标；新增 `team_wait_for_task` 复用 DurableWait 的阻塞等待。
- 宿主工具调用遥测：按 `toolCallId` 聚合并暴露运行态活动；任务详情可查看活跃 turn、等待/取消入口。
- 共享工作区与拓扑：Agent 个人共享目录、Team 星型共享空间（`ensureTeamSharedSpace`）、跨 Team Coordinator 只读共享、SharedTopology 只读投影、草稿 Save & Apply 引擎、协作强度布局图谱画布与成员聚合端点。
- Sandbox 事务能力：单条与批量 `apply-settings`、同网络模式族事务迁移与回滚、policy-only shared mount detach / `pendingRecreate`、shared resource CRUD 与 outbox 文件 transfer/export；DSH required writable overlay、批量停止与 worker image asset revision。
- Model Proxy：默认无限配额、0/null 配额规范化与旧 cap 修复、本地/上游 429 区分、同网络模式族 Route 编辑与迁移。
- Gateway 与 PWA F2：`GatewayMessageResult.conversationKey`；审批与任务事件按 Task Origin 路由，唯一匹配否则 fail-closed；Origin-less 任务不再合成窗口键；artifact 事件补全任务身份、硬范围与 Origin；ETag/If-None-Match 304；Events 虚拟滚动与完整分页；Teams/审计/Task 分页竞态修复；Dashboard 统一 operational-health 轮询。

### Changed

- Gateway artifact / task / approval 事件携带完整身份与 Task Origin 元数据；`task.terminalEnvelope` 为 additive optional 字段，不改变 gateway.v1 既有必填项。
- feishu4dsh connector allowlist 新增并默认固定已审核的 **0.30.0**（含 A2/E1/E2 目标路由与终态信封），旧 pinned 版本仍可安装；connector 0.30.0 自身仍 pin `@she/client 0.1.5` / `@she/protocol 0.1.3`。
- 同批发布 SHE public packages `v0.1.6-packages.1`：`@she/protocol 0.1.4`、`@she/client 0.1.6`、`@she/gateway-sdk 0.1.4`，供后续 connector 版本升级 pin。

### Compatibility

- SQLite v41 为纯加列迁移，已有任务行 `origin_*` 为 `NULL` 时按 Origin-less 兼容路径处理，不破坏旧数据。
- 新 Gateway / protocol 字段均为 additive optional；旧 connector 可继续使用旧 packages 与结构兼容层。
- 无 Origin 的 PWA/后台/历史任务不再被注入猜测的 Feishu 窗口 `conversationKey`，由 connector 缓冲并输出诊断。
- 本版同时更新 companion `0.8.64-dev.1` 与 core `0.4.61-dev.1`。

## 0.8.63-dev.1 (2026-12-24)

**A2A 消息指针化、Task 报告前缀与 Team 星型共享空间**

### Added

- Core `Task` 新增可选 `title` / `resultPath`，SQLite schema 升至 **v40**（`tasks.title`、`tasks.result_path`）；TaskService、TaskSubmissionService、TeamToolService 与 Gateway 快照全链路持久化/透传标题与结果路径。
- `team_delegate_task` 改为指针优先：支持 `title`、`briefPath`、`inputPaths`、`resultPath`，`request` 降为可选短备注；`team_send_message` 支持 `taskId`、`title`、`paths` 结构化指针。`/shared/...` 指针会拒绝目录穿越、控制字符和越界路径。
- 新增 `AgentSharedFolderService.ensureTeamSharedSpace`、`POST /v1/shared-workspaces/team-shared-space`、`@she/client.ensureTeamSharedSpace` 与 PWA「一键创建 / 同步 Team 共享空间」入口。

### Changed

- `task.report` 统一加 `[task <id> · <title>]` 头；委托任务完成报告压缩为状态 + `result.md` 路径，不再回传 Worker 原文或 Coordinator 原始请求。
- `task.report` 邮件投递默认使用全新 runtime session（单轮结束即 dispose），不再 resume Coordinator 的交互 session；后台报告处理不再加载整段聊天历史。
- Team 共享区由全员 mesh 改为 Coordinator 中心星型：每个 Agent 本人 rw；Coordinator 对每个 Worker folder ro；每个 Worker 仅挂 Coordinator folder ro；Worker 之间默认不互挂。Worker 恒定 2 个 shared mount，Coordinator 超过 16 个时仅 Coordinator 项 `mount_limit_exceeded` fail-closed。
- Team 成员变更与 Coordinator 切换自动重算星型绑定；PWA 一键入口同步星型权限说明。
- Coordinator 模型可见 Team 工具面由 **21 精简到 16**，Worker 由 **9 精简到 6**：移出 `team_reply_message`、`team_get_message`、`team_get_task`、`team_backup_list` 模型面，`team_escalate_to_coordinator` 不计入 Coordinator 面；`team_backup_status(jobId?)` 合并列表能力。旧工具名仅保留内部兼容 dispatch，不出现在 `tools/list`。
- Worker、Coordinator 的 Team prompt 与工具描述明确：完成结果由自动 `task.report` 回传；仅在缺文件、阻塞或需要决策时才联系 Coordinator，不粘贴 session 历史、文件正文、日志或 base64。

### Compatibility

- SQLite v40 为纯加列迁移，已有任务行保留且 `title/resultPath` 为 `NULL` 时可正常回退；不破坏旧数据。
- A2A 指针字段均为可选，旧式 `request` / `team_send_message.text` 仍可用；被移出模型面的旧工具名继续保留内部兼容 dispatch。
- 星型共享空间会移除 Worker 之间旧的自动 mesh 挂载；已有共享目录与文件本身不删除、不重建。显式跨 Team 个人目录 ro 分享仍会保留。
- 本版同时更新 companion `0.8.63-dev.1` 与 core `0.4.60-dev.1`。

## 0.8.62-dev.1 (2026-12-23)

**共享文件夹真实挂载解析、PWA 多选授权与 Sandbox-Agent 工作区权限对齐**

### Fixed

- Team context 不再用 `agentId` 哈希猜测共享目录路径：从 broker 权威 shared-workspace 视图解析 Agent 实际挂载的 `/shared/<resourceId>`，任务目录随实际挂载路径生成；现有共享文件夹无需重建或迁移数据。
- Team context 会识别并提示 Agent 自身共享目录的挂载模式；实际绑定为 ro 时不再误报为 `(read-write)`。
- DSH 内部 `workspace-write` 文件沙箱（Landlock/bwrap）放行 `/shared`：ACP overlay 的 `additionalWritableRoots` 现包含 `/outbox` 与 `/shared`，DSH worker 镜像预建 `/shared`，headless command runtime 通过 `--add-dir` 仅放行实际 rw 共享挂载。
- OpenCode session 权限规则在 `external_directory` 全局 deny 后显式放行 `/shared`、`/outbox`、`/inbox` 文件工具访问，其他外部路径继续拒绝。
- Claude Code、Codex、Kimi、Qwen、MCode 的 ACP Session 创建/恢复会把 sandbox 内存在的 `/shared`、`/outbox`、`/inbox` 作为 `additionalDirectories` 下发，避免被各 harness 判为未授权外部目录。

### Changed

- PWA 共享工作区绑定支持 Agent 多选：普通共享区 ro 可多选、rw 限制单 Agent；personal folder share2x 可一次共享给多个目标 Agent，并展示部分失败原因。
- PWA Team 个人共享区同步入口文案明确为一键准备/复用全部 Agent 个人共享区：本人 rw、Team 其他成员（含当前 Coordinator）ro；重复执行不删除/不重建目录和文件。
- `docs/SANDBOX-BROKER.md` 与 `docs/OPENCODE-ADAPTER.md` 补充 Sandbox-Agent 内部权限约定与 Docker ro/rw 最终边界说明。

### Compatibility

- Docker 挂载仍是最终安全边界：ro 共享目录在容器内核层保持只读，Agent harness 放行不扩大宿主权限。
- 不新增 SQLite schema 或协议破坏性变更；已有共享文件夹、挂载记录和文件保持不变。
- 本版同时更新 companion `0.8.62-dev.1` 与 core `0.4.59-dev.1`。

## 0.8.61-dev.2 (2026-12-23)

**修复 PWA Schedule 筛选栏超长 Team 名称导致的横向溢出（dev.1 发布门禁修复）**

### Fixed

- PWA Schedules 页面 Workspace / Team 筛选栏的 `<label>` 作为 flex item 默认使用内容最小宽度，超长 Team 名称会把原生 `<select>` 撑到 3000px+，导致 1440/1024/768/390/320 视口出现横向溢出并触发 CI PWA layout smoke 失败。
- 为 schedule 表单与筛选栏补充 `min-width: 0`、`max-width: 100%`、可收缩 `flex` 与 `width: 100%` 的 select/input 约束，保持超长选项在桌面和移动端均不扩张页面宽度。

### Compatibility

- 继承 `0.8.61-dev.1` / core `0.4.58-dev.1` 的全部 Topic 降级、Workspace、TaskQueue 与 SQLite v39 变更，不新增额外协议或存储变更。
- 本版同时更新 companion `0.8.61-dev.2` 与 core `0.4.58-dev.2`。

## 0.8.61-dev.1 (2026-12-23)

**Topic 降级为可选标签、Workspace/TaskQueue 硬范围迁移与 SQLite Contract 收口**

### Added

- 新增 Workspace 实体、`/v1/workspaces` API、Client/CLI 与启动回填 shadow；Task/AgentSession/Schedule/TaskProposal/WorkTask/TaskExecutionGrant/ConversationRoute 双写 `workspaceId`。
- 新增 `AgentSessionPreference(agentId, workspaceId)` 与 SQLite `agent_session_preferences`，Session 复用优先按 Workspace + Agent，旧 Topic preference 保留 fallback。
- 新增 scope-based `TaskQueue`：同一 AgentSession 硬串行（含 waiting）、同 Workspace 活跃写任务互斥（read-only / personal-shared-folder 不占写锁）、per-Agent 并发与槽位预留。
- 新增 Topic 迁移 dry-run 与诊断、PWA Chat Workspace 主入口、独立 Proposals 页面、Gateway `/tag` 软标签命令。
- SharedFolder 线：per-agent shared folder、Team 只读同步、share2x、批量重启/重建 API 与 PWA 面板。

### Changed

- Topic 降级为可选归类标签：不再承担执行、队列、权限、Team/A2A、审批或文件可见性；未选标签持久化为 `NULL`。
- ConversationRoute 成为 owner/user 会话路由权威；用户连接器使用 principal-scoped route，Session 查询与命令授权按 Workspace/Session 硬范围。
- Transcript/事件授权改为 Principal/Connector/Session/TaskTree/Team/Workspace 硬范围；Schedule/Proposal/WorkTask/Grant 绑定 Workspace/Team/TaskTree。
- PWA Chat 以 Workspace 为主入口，Topic 仅作可选标签；CLI `task submit` 要求 Workspace 或显式 Topic。

### Removed

- 删除 legacy `TopicQueue`、`TaskRunner` legacy 分支、worker per-Topic claim loop 与 `SHE_QUEUE_MODE=legacy`；`TaskQueue` 成为唯一队列。
- 删除 `Topic.conversationKey`、`TopicRepository.findActiveByConversation/listByConversation`、`unfiled-topic.ts` 与全部 `ensureUnfiledTopicId` 残留。
- 关闭 `conversationKey`-only 与首个空白 Gateway `/submit` 自动建 Topic；`POST /v1/topics` 不再隐式创建 ConversationBinding。

### Fixed

- deferred communication worker 按 Task Workspace/Team 与 Session metadata 硬范围绑定延迟消息，无硬范围时不再盲选 `listByAgent`。
- TaskRunner Team-only 无 Workspace 任务复用 Session 时只匹配同 Team metadata。
- TaskSubmissionService 复用旧 Topic-only Session 时回填 `workspaceId`；用户并发配额按解析后的 Workspace/Agent 统计，且配额检查移到范围解析后。
- `/list`、bare `/status`、`/stop` 与用户任务访问检查不再用 Topic conversationKey 兜底；external user 路由不能通过共享 Topic 标签看到或停止其他 Workspace 的同 Agent 任务。
- HTTP 校验补齐 `workspaceId`；Session `conversationKey` 查询改经 ConversationRoute 解析。

### Compatibility

- SQLite schema 升至 **v39**：v36 可空 `topic_id`、v37 可空 `leases.topic_id`、v38 删除 Topic 旧执行列、v39 删除 `topics.conversation_key`；升级保留存量行、索引与触发器。
- 仅发送 `conversationKey` 的任务提交现在返回 `invalid_request`；请改传 `workspaceId`（推荐）、`topicId`、`teamGroupId` 或 `parentTaskId`。
- `SHE_QUEUE_MODE` 已无效；部署脚本可删除。
- v39 为 DDL Contract 删列，回滚需恢复升级前 `VACUUM INTO` 备份。
- 本版同时更新 companion `0.8.61-dev.1` 与 core `0.4.58-dev.1`。

## 0.8.60-dev.1 (2026-12-22)

**Kimi Code Bash 审批归一化、ACP ToolCallUpdate 合并与 Codex/Qwen 权限识别修正**

### Fixed

- 修复 Kimi Code Bash 审批 risk 误判为 high：ACP `session/request_permission` 的 `toolCall` 按规范作为 `ToolCallUpdate` 与此前 `session/update` 合并；Kimi 仅通过展示 `content` 提供命令时也能恢复实际 command，未知命令为 `ask` medium，危险命令继续 `deny` high/critical。
- 修复 Codex 过度归一化：MCP 识别不再因 shell 命令标题包含 `mcp` 而覆盖 shell 判定；支持 Codex 请求级 `_meta.is_mcp_tool_approval` 与关联 MCP 审批的 server/tool 透传；`DENIED_TOOLS` 不再误伤 shell action。
- 修复 DSH/Codex MCP 等只发送部分 `ToolCallUpdate` 字段的权限请求丢失 tool kind/rawInput/command 的问题；共享 ACP backend 按 `toolCallId` 合并并限制缓存数量。
- 修复 Qwen 权限归一化信任模型可控 `rawInput.name` 的问题，并同步修正 MCP/shell 判定顺序、请求级 `_meta` 与展示 `content` 命令回退。
- 新增 Kimi、Codex、DSH/ACP partial update、Qwen 与 policy 回归测试；不修改 SQLite schema、gateway.v1 协议或 ApprovalGrant `maxRisk` 限制。

### Compatibility

- 不修改 SQLite schema、gateway.v1 既有必填字段、ApprovalGrant 风险上限或既有审批 wire schema。
- ACP 权限事件仍输出既有 `permission-request` 结构；`inferGenericAcpPermissionAction` 新增可选请求级 `_meta` 参数，Qwen raw tool call 新增可选 `content` 字段，均为向后兼容增量。
- 本版同时更新 companion `0.8.60-dev.1` 与 core `0.4.57-dev.1`。

## 0.8.59-dev.1 (2026-12-22)

**Team 共享工作区、一写多读挂载、publish-first 文件交接与 PWA 管理面板**

### Added

- Broker 管理的共享工作区：`/shared/<resourceId>` 固定容器挂载，支持 `sandbox.shared-mount`。
  - 新增 `GET/POST /v1/shared-resources`、`GET/DELETE /v1/shared-resources/:id`、`POST /v1/shared-resources/:id/files` 与 `POST /v1/sandboxes/:name/outbox-publish`。
  - `SandboxSpec.sharedMounts` 支持创建时绑定；`SandboxRecreateRequest.sharedMounts` 支持停止后重建容器时切换挂载、传空数组卸载。
  - 单资源最多一个 rw 挂载；设置 `ownerAgentId` 时仅 owner Agent 可 rw；路径 realpath 必须是 broker shared root 下的直接子目录。
  - 共享文件写入使用安全相对路径、父目录 realpath 校验与临时文件原子 rename；拒绝 symlink 逃逸。
  - 共享资源支持可选 `expiresAt` TTL；broker 每 60 秒清理已到期且无 sandbox 挂载的资源。
- Control-plane 共享工作区 API：`/v1/shared-workspaces` 创建/查询/删除、`/bindings/:agentId` 绑定/解绑、`/files` 上传。
  - 运行中 sandbox 默认拒绝挂载变更；`rebind=true` 时先检查无 active turn、busy/starting session、queued/running/waiting task，再执行 `stop → broker.recreate({ sharedMounts }) → start`。
  - recreate 失败会尝试重新启动原容器；同一 sandbox 的共享挂载操作串行化；二次 rw 绑定在停止目标前 fail closed。
- Team MCP 工具 `team_shared_workspace`：Coordinator 可列出团队相关共享区、向同 Team 成员 grant/revoke，默认 ro；非 Coordinator 不可变更授权，且不能在自己的活动 turn 中重绑自身 sandbox。
- Team 消息/任务资源引用：`team_delegate_task` 与 `team_send_message` 支持可选 `sharedWorkspaces`；校验目标已挂载后自动在任务/消息中追加 `[SHE shared workspaces]` 与 `/shared/<id>` 路径。
- `team_send_file` publish-first：新增可选 `sharedWorkspaceId`，请求方需具备 rw 绑定；broker 只发布一次到共享区 `published/team-files/...`，接收方直接读取，未指定时保留 `/inbox` 复制 fallback。
- PWA Workspaces 页面新增共享工作区管理面板：创建/删除、owner/TTL、绑定/解绑、ro/rw、空闲自动重建、文件上传与到期时间展示。

### Changed

- `docker exec` 允许 cwd 增加 `/shared`；broker 默认 capabilities 增加 `sandbox.shared-mount`。
- Coordinator Team 工具面扩展为 22 个工具，Worker 仍为 10 个；`team_send_file` 描述强调共享区 publish-first 与 `/inbox` fallback。
- Team prompt 与 `docs/WORKSPACES.md` 更新为优先使用 `/shared/<id>` 直读，复用共享工具与输入，减少重复复制/解压。
- 新增设计/实施记录 `docs/20261222-设计-Team共享工作区与文件交接.md`。

### Fixed

- 修复共享区权限边界：只读发送方不能经 broker `outbox-publish` 向共享资源写文件；二次 rw 绑定在目标停止前拒绝。
- 修复 Team 工具对 ownerless 资源共享范围：未绑定本 Team 成员的 ownerless 资源不会出现在 Coordinator 列表，也不能被 Team 工具 grant。
- 修复 PWA 上传共享文件时的 local-action header 要求，并新增架构静态检查覆盖。

### Compatibility

- 不修改 SQLite schema、gateway.v1 既有必填字段、model-proxy capability/token 持久化格式或既有 sandbox 默认挂载。
- `SandboxSpec.sharedMounts`、`SandboxRecreateRequest.sharedMounts`、Team 消息/任务 `sharedWorkspaces`、`team_send_file.sharedWorkspaceId` 均为可选增量；旧 `/inbox` 文件复制路径继续保留。
- 共享资源依赖 broker shared root（默认 `SHE_HOME/shared`，可用 `SHE_SHARED_ROOT` 覆盖）；companion `0.8.59-dev.1` 与 core `0.4.56-dev.1` 同步更新。
- 跨 Team Agent 级授权当前由操作者通过 `/v1/shared-workspaces/:id/bindings/:agentId` 显式绑定；多 Worker worktree 编排、Task 完成自动解绑与文件浏览 UI 不在本版范围。

## 0.8.58-dev.1 (2026-12-22)

**Team 协作审批、等待队列、Session 串行化与通信治理（M11.1–M11.8）**

### Added

- `she_team` MCP 权限自动放行与可信身份透传：ACP/Qwen 权限事件读取 `name`、`_meta.toolName`、`_meta.is_mcp_tool_approval` 与工具名前缀，仅对可信 `she_team` MCP 返回 `allow`（`permission.allow.team-mcp`）；外部/未知 MCP 继续 `ask`；模型可控 `rawInput.serverName` 不能冒充可信 server。
- 权限审批 Grant 路由：`ApprovalRouting`（`policy | coordinator | owner` + reason/coordinator/grant/detail）持久化到 approval request/view；仅当任务由当前 Coordinator 委派且存在覆盖风险的 `ApprovalGrant` 时路由 Coordinator；无 Grant、超 maxRisk、scope 不匹配、非 Coordinator 委派或自批直接路由 Owner 并写明原因。
- PWA Approvals/Authorizations 展示路由、原因、Grant 与一键跳转；Team 有 Worker 但 Coordinator 缺 `ApprovalGrant` 时显示非阻塞提示；Gateway 新增 `/approvals`、`/approve <id>`、`/reject <id>` 文字命令兜底（Owner/本机）。
- SQLite schema v30：新增持久化 `task_waits` 等待登记表。Task 状态机新增 `ready` 与 `waiting_reply / waiting_approval / waiting_resource / waiting_job`。
- 等待态执行控制：审批等待先持久化等待、切换 `waiting_approval` 并释放 per-Agent turn 执行槽，同时保留 per-AgentSession 锁与 Session 占用；审批 resolve/cancel/expire 通过 ApprovalService control observer 在回送 runtime 前唤醒任务并重新取得 Agent 槽。
- 回复等待与恢复：`team_send_message`/`team_send_file` 的 `replyExpected` 请求登记 reply wait；agent turn 结束仍在等待时进入 `waiting_reply`；correlation response 命中等待时以 `deliveryClass=control` 落库，任务升为 `ready` 并由 TopicQueue 优先 claim，在原 AgentSession 使用回复上下文恢复；普通 mailbox 不再二次唤醒。
- 每 Agent queued 任务默认上限 `5`（`SHE_AGENT_MAX_QUEUED_TASKS`，0=不限），超限返回 `agent_queue_full` 与 `retryAfterMs=1000`；`AgentWorkView` 增加 `waiting`、`activeWaits`、`maxQueuedTasks`、`queueFull`。
- `team_list_members` 拆分 `online`、`hasActiveSession`、`hasTeamTopicSession`、`busy`；`team_send_message` 对无 Team Session 的 Worker 不再静默产生 deferred，直接返回 `no_active_team_session` skipped 并提示先 `team_delegate_task`。
- 通信治理：mailbox 同 recipient/session 批处理（最多 20 条/批、25ms 合并窗口）、wake/reply/batchable 语义、passive notice、`task.report` 单一权威与重复协调消息抑制、线程消息/字节预算与 agent-agent 回路保护、`team_list_messages` after/unreadOnly 游标、精简 mailbox Team context。
- 观测：`GET /v1/communications/delivery/status`、`GET /v1/communications/metrics`（任务/线程/Agent 消息量与 token、批处理/passive/dup/control 计数、等待统计与全局 model-proxy token/估算费用）；PWA Teams/Agents 与 CLI `communications metrics|delivery`。

### Fixed

- 普通 Bash/未知 shell 归一化为 `shell`（medium）而非误判 `unknown-tool` high；真正 high/critical 与危险命令继续 fail-closed；shell command 缺失时返回 `permission.ask.shell-command-unavailable`。
- 审批过期/取消会回送 reject/cancel 到 runtime 并累计 `repliesFailed`，释放 Worker 的 active prompt；取消等待与 mailbox Session 占用时不会并发 prompt。
- 同一 AgentSession 的 Task turn 与 mailbox turn 统一经 per-AgentSession 锁串行；等待中的 Session 会令 mailbox claim 释放而不消耗重试次数；TopicQueue 优先调度 `ready` 恢复任务。
- `TaskService` 状态迁移前重新读取最新持久化 Task，避免等待/控制路径更新被 TaskRunner 旧快照覆盖。

### Compatibility

- SQLite schema 升至 v30（新增 `task_waits`，不破坏既有表）；需重启 control-plane 自动迁移。
- 旧 dormant/legacy `team_send_message` deferred 行为在 Team 工具路径改为明确 skipped；`CoordinationService` 兼容选项 `deferNoSession` 仍保留给联邦/内部路径。
- `ApprovalService.onSettled`、`AgentWorkView` 扩展字段与 `TeamToolMemberView` 新字段均为向后兼容增量。
- 本版同时更新 companion `0.8.58-dev.1` 与 core `0.4.55-dev.1`。
- M11.9 Sandbox 多 API Key 聚合 Route（Codex / Claude Code）不在本版范围。

## 0.8.57-dev.1 (2026-12-21)

**Team MCP 工具按角色加载，User Connector 支持独立 Session 管理**

### Added

- 新增 `GET`-side 角色工具面：宿主按 Agent 当前启用的 Team 成员关系与实时 Coordinator 身份计算 Team MCP 工具面，Worker 暴露 10 个工具，Coordinator 暴露全部 21 个，无团队 Agent 仅保留 `task_publish_artifact`。
- Runtime 协议与会话创建/恢复链路支持 `allowedTeamTools`：TaskRunner 与 mailbox delivery 每轮将最新工具面注入 runtime session；ACP sidecar 将工具面绑定到会话 token，`tools/list` 按 token 过滤，调用被过滤工具返回明确引导错误，宿主侧 `TeamToolService` 权限校验保持不变。
- 新增 `GatewaySessionCommandService`，将 `/session`、`/session new`、`/session use`、`/session resume` 从 `main.ts` 抽离并统一处理 principal-scoped User Connector 会话。
- 新增 `agent_session.command` 审计事件，记录 action、Session、Topic、Agent、connector、principal、accessKind 与 scoped conversationKey。

### Changed

- User Connector 会话命令使用 principal-scoped `conversationKey` 查找 Topic，并将当前会话写入 `TopicAgentSessionPreference`，不再写入共享的 `ConversationRoute`；Owner 路径保持原 `ConversationRoute` 行为。
- `/session` 列表对 User Connector 使用首选会话标记；`/session use`、`/session resume` 校验目标 session 的 Topic 与 Agent 归属，防止跨用户枚举 Session。
- Team 工具名清单统一到 `@she/protocol` 的 `SHE_TEAM_TOOL_NAMES`，Qoder 清单与标准 21 个工具一致，并补齐 `team_list_pending_approvals`、`team_decide_permission`。
- 新建 AgentSession 初始状态改为 `idle`；未物化 runtime session 的遗留 `starting` 会话可恢复/关闭，Coordinator 切换只将 `busy` 会话视为活跃。
- 命令提示中的 “Secretary Agent” 角色措辞改为中性 “Agent”。

### Fixed

- 修复 User Connector 绑定 Direct Worker Agent 时 `/session new` 等命令因使用原始 `conversation.id` 查找 Topic 而必然失败的问题。
- 修复 `starting` 状态的未使用 Session 无法 `/session resume`、无法关闭并阻塞 Coordinator 切换的问题。
- 修复 Team 工具对不同角色全量暴露导致的额外 schema Token 与误调用问题。

### Compatibility

- 不修改 SQLite schema、gateway.v1 既有必填字段、model-proxy capability/token 持久化格式或 feishu4dsh connector `0.29.0` pin；
- 新增协议字段均为可选：未传 `allowedTeamTools` 时保持全量 Team 工具面，兼容新旧宿主/sidecar 混用；
- 旧 worker 镜像不会自动获得按角色过滤能力，需重建对应 sandbox/worker 镜像后生效；
- 本版同时更新 companion `0.8.57-dev.1` 与 core `0.4.54-dev.1`。

## 0.8.56-dev.1 (2026-12-21)

**修复非 ASCII artifact 文件名下载误报，并完善 ACP 权限请求事件**

### Fixed

- 修复 Agent→用户文件出站中，中文等非 ASCII 文件名导致 artifact 下载返回 `artifact file is missing` 的问题：
  - control-plane 下载响应不再把原始非 ASCII 文件名直接写入 `Content-Disposition`（Node.js HTTP header 会抛 `ERR_INVALID_CHAR`）；
  - 改为 ASCII fallback `filename` + RFC 5987 `filename*=UTF-8''...` 编码；
  - 将 `writeHead` 移出 `readFile` 的 `try/catch`，只有真正读取文件失败时才返回 `artifact file is missing`；
  - 新增非 ASCII 文件名下载与真实缺文件回归测试。
- 修复 ACP `session/request_permission` 在 Claude/Codex/DSH/Kimi/MCode 等通用 ACP harness 上退化为 `interaction-request` 的问题：
  - 统一从 ACP tool call 推断 shell/network/file-write/file-read/mcp-tool action 与权限选项语义；
  - 输出结构化 `permission-request` 事件，使 control-plane 产生 `approval.requested` 审批卡并正确回传 selected option。

### Compatibility

- 不修改 SQLite schema、gateway.v1 既有必填字段、model-proxy capability/token 持久化格式或 feishu4dsh connector `0.29.0` pin；
- artifact 下载保留 ASCII `filename` 并新增 RFC 5987 `filename*` 参数，兼容既有客户端；
- ACP 权限请求事件升级需重启对应 sandbox worker/sidecar 后生效；
- 本版同时更新 companion `0.8.56-dev.1` 与 core `0.4.53-dev.1`。

## 0.8.55-dev.1 (2026-12-21)

**新增 Agent→用户文件出站链路与 connector-scoped artifact 下载**

### Added

- 新增宿主工具 `task_publish_artifact`：sandbox Agent 将文件写入 `/outbox` 后，可按相对 `/outbox` 路径发布为当前 task 的用户可见产物；不支持也不接受 userId、chatId、connectorId 或平台 target，接收人由 task/conversation 路由隐式决定。
- 新增 broker 可信 outbox 导出：`POST /v1/sandboxes/:name/outbox-exports` 与 `SandboxBrokerClient.exportOutboxFile()`，复用路径逃逸、realpath/symlink、regular file、大小与 SHA-256 校验并写 audit。
- 新增 `TaskArtifactService`：把 sandbox `/outbox` 文件保存到 `$SHE_HOME/state/artifacts`（`SHE_ARTIFACT_FILES_ROOT`），创建 `kind=output` Artifact，并追加带 `sha256`/`mediaType` 的 `artifact.created` 事件；支持 `auto | inline | on-demand` 交付策略。
- Gateway artifact 列表/下载支持 connector scoped token，但必须按 `artifact → task → topic → eventTopicAuthorization` 做 per-artifact 授权；owner/PWA 下载语义不变。
- artifact 下载按文件名推断 `content-type`，不再固定返回 Markdown。
- 同步更新 ACP sidecar 工具定义、OpenCode/Qoder 工具映射与 sandbox prompt context，并新增 `docs/20261221-实现-Agent用户文件出站.md`。

### Compatibility

- 不修改 SQLite schema、gateway.v1 既有必填字段、model-proxy capability/token 持久化格式或 feishu4dsh connector `0.29.0` pin；
- `team_send_file` 继续用于 Agent↔Agent 文件交接，不受本次改动影响；
- workere→Coordinator→用户 的频道回写闭环仍为后续项；
- 新增 `task_publish_artifact` 需要重建/重启对应 sandbox worker 镜像或 sidecar 后才会暴露；
- 本版同时更新 companion `0.8.55-dev.1` 与 core `0.4.52-dev.1`。

## 0.8.54-dev.1 (2026-12-21)

**修复 DSH `/outbox` 写入与团队文件交付，并改进 PWA 任务失败提示**

### Added

- 新增 broker 可信 outbox→inbox 文件传输：`POST /v1/sandboxes/:name/outbox-transfers` 与 `SandboxBrokerClient.transferOutboxFile()`，由 broker 在宿主侧直接复制字节并校验 sandbox、相对路径、realpath/symlink 逃逸、大小与 SHA-256，写入 audit。
- 新增 Team MCP 工具 `team_send_file`：
  - 支持 worker→coordinator 与 coordinator→workers，一次最多 32 个文件；
  - 文件从发送方 `/outbox` 复制到收件人只读 `/inbox/team-files/<transferId>/<relative-path>`；
  - 仅发送包含 inbox 路径、字节数和 SHA-256 的精简协调消息，不再需要 base64 编码或分片文本搬运；
  - 同步更新协议类型、agent-runtime/Qoder 工具定义、MCP sidecar 构建产物与 Team prompt context。
- 新增待开发文档：`docs/20261221-待开发-同Session并发Prompt冲突.md` 与 `docs/20261221-需求-model-proxy配额运行中调整.md`，并在 `docs/TASKS.md` 登记 MX3.3、T8.16。

### Fixed

- 修复 DSH worker 在 `workspace-write` 沙箱中无法写 `/outbox` 的问题：
  - 新增 `acp-outbox.cordis.patch.yml`，把 `/outbox` 加入 `@deepseek-ai/dsh-sandbox-policy` 的 `additionalWritableRoots`；
  - `dsh-acp` / `dsh-acp-minimal` launcher 默认加载该 overlay，镜像构建同步打包；
  - headless command runtime 追加 `--add-dir /outbox`。
- 修复 `team_backup_preview` 对 Team 托管 sandbox 返回空范围的问题：按 `agent.sandboxName` 关联 `SandboxView` 与注册 Agent，兼容 `SandboxView.agentId` 保存 recipe id 的情况。
- 修复 PWA Chat 任务失败提示固定显示 OpenCode 文案的问题：按当前 Agent 的 runtime、kind 与 `classification.authMode` 区分 host OpenCode、managed model-proxy sandbox 和 sandbox-native account 的排查指引。

### Compatibility

- 不修改 SQLite schema、gateway.v1 既有必填字段、model-proxy capability/token 持久化格式或 feishu4dsh connector `0.29.0` pin；
- `team_send_file` 的方向权限沿用 Team 现有规则：worker 只能发给当前 Coordinator，Coordinator 可发给成员；
- DSH ACP worker 镜像需重新构建并重启 sandbox 后才会带上 `/outbox` overlay 与更新后的 Team MCP 工具；
- 本版同时更新 companion `0.8.54-dev.1` 与 core `0.4.51-dev.1`。

## 0.8.53-dev.1 (2026-12-21)

**修复入站附件 connector 归属校验误判与 legacy connector token 迁移遗漏**

### Fixed

- 修复 feishu4dsh 0.29.0 上传入站附件后，SHE 在 message / `/submit` 提交阶段误报
  `attachment ... does not belong to this connector`：
  - gateway 认证上下文 `ControlPlaneAuthContext` 透传到 message / command 提交回调；
  - 附件归属只按 connector scoped token 的认证 `connectorId` 校验，不再使用客户端自报的
    `message.connectorId` 作为所有权依据；
  - owner 认证（含无 token 本地安装与仍使用 full owner token 的 legacy connector）上传的附件可正常提交；
  - connector scoped token 的跨 connector 附件引用继续保持 `forbidden` 隔离。
- 加固 companion legacy connector token 迁移：
  - 按 token 文件内容与实际路径判断是否仍在使用 owner token，覆盖不同路径、复制文件与符号链接；
  - 支持 `export` / 引号 env 写法，并在缺失 `SHE_TOKEN_FILE` 时识别继承/默认 owner token；
  - 更新 env 时只替换 token 引用，保留其他 connector 配置。
- 新增 `docs/20261221-修复-入站附件连接器归属校验.md` 与对应回归测试。

### Compatibility

- 不修改 `@she/protocol`、`@she/client`、SQLite schema、gateway.v1 既有必填字段或 connector `0.29.0` pin；
- 已配置 connector scoped token 的隔离语义不变；owner / tokenless 本地安装恢复入站附件闭环；
- 本版同时更新 companion `0.8.53-dev.1` 与 core `0.4.50-dev.1`。

## 0.8.52-dev.1 (2026-12-21)

**记录 MCode 模型代理 400 排查结论，维持已验证的 MCode 基线**

### Added

- 新增 `docs/20261221-讨论-MCode模型代理400排查记录.md`：
  - 记录 MCode 0.8.8 经 SHE model-proxy 调用 `minimax/minimax-m4` 时上游返回 400 的复现与排查结果；
  - 确认 `0.8.49-dev.1` / `0.8.50-dev.1` / `0.8.51-dev.1` 已包含此前记录的 DashScope / OpenAI-compatible 归一化修复；
  - 明确 `qwen4-max` 可通过同一 `she-proxy` 路由，而经 aliyun-qwen 转发的 MiniMax 调用仍未闭环；列出 `stream_options`、模型 ID 映射、旧 sandbox `compat` 缺失等待验证怀疑点与恢复后的验证步骤。

### Compatibility

- 本版无功能性代码变更，产品代码与 `0.8.51-dev.1` / core `0.4.48-dev.1` 保持一致；
- 不修改 SQLite schema、gateway.v1/agent.v1/sandbox.v1 契约、model-proxy capability 持久化格式或 feishu4dsh connector `0.29.0` pin；
- MCode 相关维护与开发暂停，未合入未经验证的兼容性代码修改；MiniMax-M4 经 aliyun-qwen 转发仍属已知限制；
- 本版同时更新 companion `0.8.52-dev.1` 与 core `0.4.49-dev.1`。

## 0.8.51-dev.1 (2026-12-21)

**完成入站附件发布收口、Core 重启存活修复与 Codex BYOK 模型目录修复**

### Added

- 发布 SHE public packages `v0.1.5-packages.1`：
  - `@she/client 0.1.5` 提供 `uploadAttachment()`（`POST /v1/attachments`）及 Broker inbox staging 等最新管理 API；
  - `@she/protocol 0.1.3` 重新打包，包含 `AgentInstanceView.alias`、附件上传结果与最新备份/模型目录契约；
  - `@she/gateway-sdk 0.1.3` 支持普通 `message` 事件（含附件）转发与事件泵游标持久化；
  - 三个 tarball 的 SHA-256 已写入发布文档，connector `0.29.0` 与 companion pin 使用同一 immutable 资产。
- companion 新增 feishu4dsh connector `0.29.0` immutable pin（connector + `@she/client 0.1.5` + `@she/protocol 0.1.3`）；
  connector 0.29.0 支持飞书/钉钉入站文件与图片下载、限额校验、上传 SHE 和 DSH inbox 落盘。
- Agent registry / PWA Agent 列表展示 owner 管理的短别名；`/agent alias` 列表仅显示当前 connector 可见 TeamGroup 成员，
  防止未加入 TeamGroup 的 Agent 别名泄漏。

### Fixed

- 修复 App Shell 更新重启 companion 导致 Core 停止的问题：
  - Core stdout/stderr 改写入持久日志文件（默认 `$SHE_STATE_HOME/core/core.log`，可用 `SHE_CORE_LOG_FILE` 覆盖）；
  - POSIX 下 Core 以独立进程组启动，companion 退出不再关闭 Core 管道；
  - companion 启动时若已安装 Core 但 control/broker 不可达，会自动拉起 Core 并等待健康检查，再恢复 companion-managed connector；
  - Core 更新健康检查失败回滚前，把持久日志尾部追加到 update job 诊断。
- 修复入站附件在 SHE 内的投递断点：
  - `@she/gateway-sdk` bridge 不再把普通 `message` 判为 unsupported，可将带 `attachments` 的事件透传到 `SheClient.message()`；
  - `/submit` 命令的附件引用不再在 fallback TaskService 路径丢失；
  - broker 为 `/v1/sandboxes/:name/inbox-files` 单独计算足以容纳 base64 膨胀的请求体预算，并与 `SHE_ATTACHMENT_MAX_BYTES`（默认 10 MiB、上限 64 MiB）对齐；
  - 新增 connector scoped token 上传附件 + 引用到 `/v1/messages` 的回归测试。
- 修复 Codex ACP 在 OpenCode Zen BYOK 等托管 Route 下模型不可用的问题：
  - Codex bridge 在 `health` / `listModels` / `createSession` / `resumeSession` / `prompt` 前检测
    `config.toml` 与 `she-model-catalog.json` 内容指纹，变化且无活跃 prompt 时自动重启以重读模型目录；
  - ACP 模型选择增加原始 choice value 精确匹配兜底；
  - Model Access 的 OpenCode Zen 预设补充 `openai-responses`，Codex 可直接创建 Responses BYOK Route；
  - host model-proxy 转发测试确认真实上游 URL 与 API Key 只保留在宿主，sandbox 只拿到代理 endpoint 与占位 key。

### Compatibility

- 不修改 SQLite schema、gateway.v1 既有必填字段或 model-proxy capability 持久化格式；
- `@she/protocol` 版本仍为 `0.1.3`，但本 release tarball 为新构建，必须按 `v0.1.5-packages.1` SHA-256 校验；
- 本版同时更新 companion `0.8.51-dev.1` 与 core `0.4.48-dev.1`；
- 钉钉入站附件的真实租户回调字段形状、机器人文件下载权限/下载域名与飞书/钉钉真机 `/inbox/attachments/` 验收仍待在具备真实租户凭据的环境完成。

## 0.8.50-dev.1 (2026-12-21)

**修复 MCode 纯文本 content 兼容问题，并统一托管 Sandbox 模型目录**

### Fixed

- 修复 MCode 0.8.8 ACP 经 SHE model-proxy 调用阿里云百炼等第三方 OpenAI-compatible 网关仍返回 HTTP 400 的问题：
  - MCode 会把用户输入编码为 `content: [{"type":"text","text":"..."}]`，而纯文本模型要求 `content` 必须是字符串；工具调用后的 assistant 无文本时还会发送 `content: null`；
  - 宿主 model-proxy 新增窄范围 OpenAI Chat 归一化：纯文本 content block 合并为字符串，`null`/空 content 归一化为 `""`，并保留 `reasoning_content`、`tool_calls` 与带图片/缓存元数据的 block；
  - 对阿里云/DashScope 系列上游额外移除 `store`、把 `max_completion_tokens` 改写为 `max_tokens`、把 `developer` 角色改写为 `system`、移除工具定义中的 `strict`；
  - 归一化在宿主转发层执行，已存在的 MCode sandbox 升级 core 后无需重建即可生效；writer 的 MCode `compat` 配置继续保留。
- 托管 Sandbox 模型列表统一收敛到 SHE Provider Route：
  - 当 sandbox 存在有限 `modelProxy.routes` 模型目录时，diagnostics / PWA / Chat / Teams / Gateway `/model` 只暴露 Route `allowedModels` 内可调用的模型，并归一化为 `she-proxy` 或 `she-proxy-<route-id>`；
  - 隐藏 harness 自带的官方默认模型（例如 MCode 的 `minimax/*`、Codex 内置 GPT 模型），避免 sandbox 内没有 API Key 时误选后失败；
  - 保留 harness 上报的 `name` / `variants` / `efforts`，合并重复模型，并在 diagnostics 中报告隐藏数量与 `modelCatalog: "managed-routes"`；
  - PWA 模型选择器明确提示当前列表仅包含 SHE Provider Route allowlist 模型；已保存但被隐藏的模型会在 `configured_model` 检查中告警。

### Compatibility

- 不修改 `@she/protocol` / `@she/client`、SQLite schema、model-proxy capability/token 持久化格式；
- 没有有限 Route 模型目录或未启用 model-proxy 的 sandbox-native 场景保持原模型发现行为；
- 第一方 OpenAI / Azure OpenAI 路由的顶层参数语义不变；
- 本版同时更新 companion `0.8.50-dev.1` 与 core `0.4.47-dev.1`。

## 0.8.49-dev.1 (2026-12-21)

**修复 MCode 在第三方 OpenAI 兼容模型代理下的请求兼容参数**

### Fixed

- 修复 MCode sandbox 经 SHE model-proxy 调用第三方 OpenAI-compatible 网关（例如阿里云 DashScope compatible-mode）时返回 HTTP 400 的问题：
  - MCode 只能看到 sandbox 内的 model-proxy URL，无法按真实上游域名推断兼容差异，因此会发送 `store: false`、`max_completion_tokens`、developer role 和工具 schema `strict: false` 等字段；
  - broker writer 输入增加 `upstreamBaseUrl`，并在 sandbox 创建、egress→model-proxy 转换和 model-proxy Route 重新分配时传入真实上游 Base URL；
  - `model-proxy-writers/mcode.ts` 对第三方 OpenAI-compatible 上游的每个托管模型写入 MCode 0.8.8 支持的 `compat`（`supportsStore: false`、`supportsDeveloperRole: false`、`supportsReasoningEffort: false`、`supportsStrictMode: false`、`maxTokensField: max_tokens`）；
  - 第一方 `api.openai.com` / Azure OpenAI 上游不写该 `compat`，保持 MCode 默认行为。

### Compatibility

- 不修改 `@she/protocol` / `@she/client`、SQLite schema、model-proxy 持久化格式与 capability/token 协议；
- 已存在的 MCode sandbox 不会自动重写 `~/.minimax/config.yaml`；升级后需要重建 sandbox，或在 Model Access 中重新保存/分配 Route 触发 writer 重写；
- 本版同时更新 companion `0.8.49-dev.1` 与 core `0.4.46-dev.1`。

## 0.8.48-dev.1 (2026-12-20)

**修复删除入口 Agent 后的会话恢复，并修复 Sandbox Kimi Code 模型目录**

### Fixed

- 修复删除当前 `/connect` 选中的 Agent 后，Feishu/钉钉端所有命令（包括 `/connect`、`/help`）都因 `conversation entry Agent is unavailable` 失败而无法恢复的问题：
  - 命令路由解析允许当前入口 Agent 已不可用，从而 `/connect` 等恢复命令仍可执行；
  - owner 会话消息在已选 Agent 被删除时，自动回退到 connector 默认且可用的入口 Agent；若默认 Agent 也不可用，则返回明确包含 `/connect <agent-id>` 指引的错误；
  - 默认 Agent 回退会校验 enabled、entry/coordinator 能力以及是否被外部 user 独占绑定；
- 修复 Sandbox Kimi Code 在 model-proxy 下 `/model select` 显示“没有可用模型”的问题：
  - Kimi Code 2.10.1 要求每个 `[models.<alias>]` 声明正整数 `max_context_size`；broker 的 Kimi writer 之前遗漏该字段，真实 `kimi acp` 在 `session/new` 阶段解析模型失败并返回认证错误；
  - 恢复为每个托管模型写入 `max_context_size = 128000`，覆盖单路由、多路由和模型合并场景；
- 修复 Model Access 页面已保存 API Key 卡片多列并排导致模型目录行被挤压的问题：
  - 卡片网格改为单列 `minmax(0, 1fr)`，卡片增加 `min-width: 0`。

### Compatibility

- SQLite schema 与 `@she/protocol` / `@she/client` 既有字段保持兼容；
- 已存在的旧 sandbox 的 Kimi `config.toml` 不会因升级自动重写；若仍缺少 `max_context_size`，需要重建 sandbox 或重新触发 model-proxy 配置写入；
- 本版同时更新 companion `0.8.48-dev.1` 与 core `0.4.45-dev.1`。

## 0.8.47-dev.1 (2026-12-20)

**修复 Connector 入站附件链路并增加 Agent Mailbox 查看命令**

### Added

- SHE 新增入站附件接收链路：`POST /v1/attachments` 接收 connector 上传的原始字节，`AttachmentStore` 以 0700/0600 权限保存到 `$SHE_HOME/state/attachments/`，默认单文件上限 10 MiB（`SHE_ATTACHMENT_MAX_BYTES` 可调）；
- `@she/client` 新增 `uploadAttachment({ fileName, mediaType, bytes })`，返回服务端签发的 `AttachmentRef`；
- `SubmitTaskRequest`、`Task`、`GatewayTaskSnapshot`、`CommunicationMessageView` 支持附件引用；`TaskSubmissionService` 将附件写入任务和 `task.assignment` 通信；
- `TaskRunner` 在 prompt 前物化附件：sandbox Agent 通过 broker 写入只读 `/inbox/attachments/<taskId>/<file>`，host workspace Agent 写入 `.she/attachments/<taskId>/<file>`，并将 Agent 可见路径注入 `[SHE task attachments]` prompt 块和 `agent.prompt.attachments`；
- Broker 新增 `POST /v1/sandboxes/:name/inbox-files`，只接受控制面传入的受控附件字节、校验 SHA-256 并拒绝路径逃逸；
- `team_delegate_task` 自动继承父任务附件并在 Worker 沙箱重新物化；任务重试保留附件；
- Gateway 新增 owner-only Mailbox 查看命令：`/mailbox [inbox|sent|all] [limit]`、`/mailbox show <message-id>`；`/connect` 选中 Coordinator 或 Worker 后可查看该 Agent 的持久信箱、任务汇报、协作消息和附件引用。

### Fixed

- 修复 connector 文件消息只把 `<file key="...">` / `![image](...)` 等平台占位符当作文本传给 Agent、文件字节既未进入 SHE 也未进入任何沙箱的问题；
- 旧 connector 未上传附件字节时，SHE 现在明确拒绝并提示升级，不再让 Agent 反复检查沙箱或寻找不存在的下载通道；
- 补齐 communication repository 的 `senderAgentId` 过滤，支持 mailbox 发件箱与收发件查询。

### Compatibility

- SQLite schema 与既有 `tasks.attachments_json` / `communication_messages.attachment_refs_json` 字段兼容，无破坏性迁移；
- 不修改既有任务、Agent、Connector 路由与 model-proxy 契约；新增附件上传端点仅对已授权 connector token 与本地 owner 开放；
- connector `0.27.3` 仍可正常收发文本，但入站文件需要 connector 升级到会下载平台 resource 并调用 `/v1/attachments` 的版本后才能端到端送达；
- 本版同时更新 companion `0.8.47-dev.1` 与 core `0.4.44-dev.1`。

## 0.8.46-dev.1 (2026-12-20)

**补齐更新状态诊断、manifest 缓存失效与 broker 残留进程回收**

### Fixed

- 修复 `isAllowedCoreProcess` 不识别 core bundle 的 `broker.mjs` / `she-broker` 的问题：旧 Core 的 control-plane 与 broker 子进程在更新期间残留时，现在都可被安全识别并回收，不会出现 `core sockets remained reachable after stopping core`；
- 修复 GitHub Pages manifest `cache-control: max-age=600` 可能让更新检查读到旧 manifest，导致“App Shell 无需更新”的假象：Companion 与 launcher 拉取远程 manifest 时附带缓存破坏参数，file:// 与本地预览 URL 保持不变；
- 修复 `SHE_BUILD_ID` 存在时 buildId 比较可能掩盖更高 semver 版本的问题：现在以 semver 为第一优先级，buildId 仅用于同版本重建判断；
- 持久化最近一次 `she-update` job 摘要到 `state/last-she-update.json`：Companion 因 App Shell 自更新重启后，`/update status` 仍能显示上一次 job 的状态、退出码与失败详情，不再丢失诊断信息。

### Compatibility

- 不修改 `@she/protocol` / `@she/client`、SQLite schema、Broker 或 model-proxy 持久化格式；
- 本版同时更新 companion `0.8.46-dev.1` 与 core `0.4.43-dev.1`；旧版 Core 仍按既有 manifest/install 合约升级；
- 普通 user 仍不能执行 `/update`。

## 0.8.45-dev.1 (2026-12-20)

**修复 Core 自更新 socket 竞态与显式更新通道选择**

### Fixed

- 修复 `/update core dev` 与 `/update dev` 在旧 Core 仍在运行时失败的问题：
  - `run-core.mjs` 之前用 `child.killed` 判断是否已退出，而该字段在发送 SIGTERM 后即为 true，导致未真正 SIGKILL 慢退出子进程；现改为按 exit 状态判断并等待退出；
  - `companion stopCore()` 在核心 wrapper 退出后继续等待 control/broker Unix socket 真正关闭，超时后清理残留 socket owner，再启动新 Core；
  - Core 子进程 exit/error 回调增加当前子进程身份校验，避免旧进程迟到回调清空新 Core 引用；
  - 启动新 Core 时若仍检测到外部 Core 占用，立即走明确错误与回滚，不再误报 `core process exited before health check`。
- 修复显式 `/update dev` / `/update stable` 被相反通道的 `SHE_*_MANIFEST_URL` 环境变量钉住：显式通道现在使用该通道内置 manifest；`file://`、loopback 与自定义预览地址仍保留。
- App Shell 更新 job 增加下载/安装阶段事件，避免下载期间 `/update status` 只显示更新计划而被误认为卡死。

### Compatibility

- 不修改 `@she/protocol` / `@she/client`、SQLite schema、Broker 或 model-proxy 持久化格式；
- 从旧 dev 版本（companion `0.8.43-dev.1` 及更早）升级时，请先执行 `/update app dev` 安装修复后的 Companion，再执行 `/update core dev` 或 `/update dev`。

## 0.8.44-dev.1 (2026-12-20)

**Gateway 模型可用性预检与 Coordinator 成员别名可见性**

### Added

- Coordinator 成员可见性补齐 Agent alias：
  - 注入 Coordinator 的 Team prompt context 在同组成员列表中只读展示 `alias`；
  - `team_list_members` 返回可选 `alias?: string`，`team_context.self` 返回自身 alias；
  - `team_delegate_task.workerAgentId` 与 `team_send_message.recipient.agentId` 支持同组成员 alias 解析；规范 Agent ID 优先，alias 仍必须通过 Team 成员资格、enabled 与权限校验；
  - Worker 的上下文与成员可见范围保持不变，仍看不到其他成员 alias。
- 任务入队前模型可用性预检：
  - 根据 runtime 诊断判断是否有可用模型，以及已配置模型是否仍在当前模型目录中；
  - 无可用模型时在创建 Topic/Session/Task 之前快速失败，不产生空排队任务；
  - Owner 收到 `/model select` / Agents 页面设置模型与 Provider Route 的指引；普通 user 收到联系 owner 配置模型的提示；
  - 未设置 SHE 每 Agent 模型覆盖、但 runtime 有原生或 model-proxy 默认模型时不会被误拦截；
  - model readiness 结果带 10 秒缓存，模型/启用状态更新与健康刷新会立即失效缓存。

### Compatibility

- `@she/protocol` 仅新增可选 `alias` 字段，不修改 SQLite schema、Broker 或 model-proxy 持久化格式；
- `/model`、`/submit`、`/connect`、Team 工具和既有 Agent ID 调用保持兼容；
- 普通消息与 `TeamCoordinator` 的职责边界不变：`/connect` 仍只切会话入口，不修改 Team Coordinator。

## 0.8.43-dev.1 (2026-12-20)

**Gateway Agent 别名、当前 Agent 模型目录与 Provider Route 显示归一化**

### Added

- Owner-only Agent 别名：
  - 新增 `/agent alias` 列出 Agent ID、显示名与别名；`/agent alias <agent-id|alias> <new-alias>` 设置/修改别名；`/agent alias remove <agent-id|alias>` 删除别名；
  - 别名保存在 Agent registration metadata（`agentAlias`）中并跨重启保留，不修改 SQLite schema；
  - `/model <alias>`、`/model <alias> <provider/model>`、`/connect <alias>`、`/agent <alias>`、`/agent new <alias>` 自动解析为规范 Agent ID；
  - `/agent`、`/model list`、`/connect` 与 `/model` 当前 Agent 卡片均展示别名；
  - 命令层与 control-plane 桥接层双重校验 owner/本机权限，普通 user、agent actor、外部未解析 owner 与保留命令关键字均被拒绝。
- `/status` 无参数时输出当前会话任务数、最近任务状态摘要与 `/status <task-id>` 用法提示，不再无输出或落入 unknown command。
- `/help <分类>` 与 `/xx help` 统一为同一份分类帮助卡片（如 `/help model` 与 `/model help`、`/help status` 与 `/status help`），同时保留 `/submit <request>` 的自由文本语义。

### Fixed

- `/model` 改为解析当前会话 active Agent（优先 ConversationRoute，再回退 Connector 默认入口）及其 active AgentSession，修复 Coordinator 与 Worker 关联不同 Provider Route/API key 时 `/model` 展示 Coordinator 目录的问题；
- Model-proxy / egress-proxy sandbox 的模型 Provider 显示归一化：
  - 单条 Provider Route 显示 `she-proxy/<model>`；
  - 同一 Agent 多条 Provider Route 显示 `she-proxy-<route-id>/<model>`，按 `allowedModels`/模型元数据唯一匹配 route；
  - 不再把 Codex 等 ACP harness 上报的上游 provider（如 `openai`）直接显示为 SHE 模型 provider；
  - 保留真实 ACP choice value，切换模型时按唯一 model id 映射回 harness 接受值；诊断中的当前模型与旧持久化模型也按当前目录归一化显示；
  - 修复 `configuredModel()` 读取 registration metadata 时丢失 `modelRouteId` 的问题；`/model effort` 基于归一化后的 route 模型提交。
- `/update status [stable|dev]` 明确输出“本机版本”与所选通道“线上最新版本”及比较结论，并说明 `stable`（稳定版）/`dev`（开发预发布版）与省略通道时使用 `SHE_UPDATE_CHANNEL` 的语义；`/update dev` 继续以 dev 通道线上最新 manifest 与本机版本比较，仅在线上更新时应用，不强制降级；
- Companion `/api/updates/status` 在线上 manifest 检查失败时仍返回本机 App Shell/Core 版本，不再把 Core 本地版本丢成 `null`；
- `/connect` 选择入口 Agent 时，如已有 active Topic，会同步更新当前 ConversationRoute，使随后 `/model`、`/session` 立即跟随新 Agent；
- 审计修复：限制 Agent alias 为安全字符集以防 Markdown/命令注入；避免 `/submit ... help` 被误判为帮助；保留 `/agent alias help` 到 Agents 帮助卡片。

### Tests

- `apps/control-plane/tests/command-service.spec.ts`：`/help xx` 与 `/xx help` 一致性、裸 `/status`、`/submit help` 自由文本、别名设置/列表/删除/权限/保留字/不安全字符、别名在 `/model`/`/connect`/`/agent new` 的解析、旧 provider 归一化显示与 effort；
- `apps/control-plane/tests/agent-runtime-manager.spec.ts`：alias metadata 持久化与冲突拒绝、单/多 Provider Route 的 `she-proxy` / `she-proxy-<route>` 归一化、`modelRouteId` 往返恢复；
- `packages/agent-runtime/tests/acp-session-backend.spec.ts`：归一化 `she-proxy-*` 模型选择映射回唯一原始 ACP choice；
- `apps/companion/tests/updates-apply.spec.ts`：manifest 检查失败时仍返回本机 Core 版本；
- 文档同步更新 `docs/GATEWAY.md`。

### Compatibility

- 不修改 `@she/protocol` / `@she/client` 版本、SQLite schema、Broker 或 model-proxy capability 持久化格式；
- Agent alias 仅写现有 registration metadata；未设置别名的 Agent ID 与命令行为保持兼容；
- `/she <command>`、旧 `/model agent <agent-id> [...]`、`/status <task-id>` 继续兼容；
- Codex ACP 仍受单顶层 `model_provider` 限制，recipe 保持单 route；dsh/OpenCode/Kimi/MCode/Pi 等多 route Agent 可直接显示 `she-proxy-<route-id>/<model>`。

## 0.8.42-dev.3 (2026-12-20)

**飞书 `/model select` 卡片兼容修复与 Connector 升级后自动重启**

### Fixed

- 修复飞书 `/model select` 显示“该消息不支持预览”：
  - 飞书 connector 0.27.x 的 `FormRenderIntent` 渲染会把 `div` 直接放进卡片 JSON 1.0 的 `form` 容器；该嵌套不符合飞书表单容器规则，客户端无法渲染；
  - `/model select` 与 `/model` 状态卡片按钮现在优先使用 `card.outbound` 的两阶段交互卡片按钮（先选 Agent，再选模型）；
  - 卡片翻页/返回复用同一 actor-bound pending token，只有最终选定模型才消费，并继续执行 owner/Team 权限校验；
  - 仅声明 `form.outbound` 的通道继续保留原表单兼容路径；纯文本通道返回文字命令降级指引。
- 修复升级后必须手动重启 Connector 才能重新连接：
  - Companion 启动后等待 control-plane socket 可达，再自动启动 Registry 中 `enabled=true` 且 `companion-managed` 的 Connector；
  - 若上一次 companion 遗留的同 Connector 进程仍占用状态端口，会回收旧 PID 后启动新进程；
  - Core 升级通过健康检查后、feishu4dsh Connector 安装/升级完成后，自动重启当前运行中的 Connector 进程；
  - Companion 正常退出或 App Shell 更新重启前先停止托管的 Connector 子进程，下次启动自动拉起；
  - 增加 Connector 自动启动集成测试与 `startEnabled` / `restartRunning` 单元测试。

### Compatibility

- 不修改 `@she/protocol` / `@she/client`、SQLite schema、Broker 或模型代理持久化格式；
- `/model` 状态卡片、`/model select`、旧 `/model agent <agent-id> [...]` 保持兼容；
- 未运行的 Connector 不会因 Core/Connector 升级被强制启动；Companion 启动时按 Registry `enabled` 自动启动。

## 0.8.42-dev.2 (2026-12-20)

**Gateway 更新/模型交互安全加固与 0.8.42-dev.1 发布复核**

### Security

- 修复 `/update` 外部 Connector 权限绕过：当命令携带 `connectorId` 但无法解析为 Connector owner（例如缺失或空 actor、路由未能解析 access）时，不再落入本机 owner 路径；本机 PWA/CLI 仍可在无 `connectorId` 时执行；
- `/v1/commands` 与 `/v1/interactions` 增加 envelope 校验：`kind`、`requestId`、`actor.id`、`conversation.id`、`rawCommand`、`interactionId` 与 `values` 缺失或格式错误时返回 `protocol_mismatch` 400，避免畸形请求进入命令服务或触发未捕获异常；
- control plane 在调用 companion `GET /api/updates/status` / `POST /api/updates/apply` 前再次按 Connector Registry 校验 actor 为 Connector owner，形成命令层与更新桥双保险；
- `/model` 状态卡片按钮同时携带一次性 `interactionId` 与 `value` token；connector 回传任一字段都能解析同一 pending 交互，仍保持 actor 绑定、10 分钟 TTL 与 512 条上限。

### Fixed

- `/api/updates/status` 返回的最近 `she-update` job `detail` 改为最后一个可读日志事件，修复任务完成事件（`done`）没有 `text` 导致 `/update status` 丢失成功/失败摘要的问题；
- 修正 `SHE_WORKER_ENABLED` 关闭时的日志与 health detail 文案为 `SHE_WORKER_ENABLED=0`，与默认开启的新语义一致；
- 修正 `docs/GATEWAY.md` 中 Connector 本地 HTTP `/status` 与 SHE 聊天命令 `/status <task-id>` 的混淆说明。

### Tests

- `apps/control-plane/tests/command-service.spec.ts`：新增外部 Connector `/update` 缺少 owner access 的拒绝用例、owner 访问成功用例，以及卡片按钮回传 `interactionId` 的模型选择兼容用例；
- `apps/control-plane/tests/server.spec.ts`：新增畸形 command / interaction envelope 的 `protocol_mismatch` 拒绝用例；
- `apps/companion/tests/updates-apply.spec.ts`：新增 `/api/updates/status` 中 job `detail` 的成功与 manifest 检查失败摘要断言。

### Compatibility

- 不修改 `@she/protocol`、`@she/client`、SQLite schema、Broker、model-proxy 与历史 Provider Route 数据；
- 合法 Gateway command / interaction / message 请求保持既有行为；`/she <command>`、旧 `/model agent <agent-id> [...]` 继续兼容；
- 0.8.42-dev.1 的功能与配置保持兼容，仅收紧了畸形/越权请求路径。

## 0.8.42-dev.1 (2026-12-20)

**Gateway 交互式模型选择、分层帮助、SHE 更新命令与 sandbox-first 默认路径**

### Added

- Gateway Owner 更新命令：飞书和钉钉直连 connector 均可直接发送 `/update`、`/update status`、`/update core`、`/update app`，支持 `[stable|dev]` 可选通道；命令仅允许 owner 或本机调用，启动 companion `she-update` 后台 job，先 Core 后 App Shell，复用 SHA-256、健康检查、失败回滚和 supervisor 重启路径；不接受任意 manifest URL。
- Gateway `/model` 简化：支持 `/model <provider/model>` 切当前 Agent、`/model <agent-id>` 查看目标 Agent 模型目录、`/model <agent-id> <provider/model>` 由 owner 设置 Team Agent 默认模型、`/model list`、`/model effort <level>`；
- 飞书交互式模型选择：`/model select` 或 `/model` 卡片上的“选择 Team Agent 模型”按钮打开两阶段原生表单（先选 Agent，再选模型）；pending token 绑定 Connector/actor、TTL 10 分钟并限流，提交时继续执行 owner 与 Team 成员权限校验；纯文本通道返回可用 Agent 列表与文字命令降级指引；
- `/help` 分层：`/help` 按分类显示一级命令（Tasks/Agents/Models/Sessions/Agent mode/Owner routing/System updates/Team backup/General），`/help <分类>` 展开参数与说明，`/help all` 展开全部；兼容 `/help /model` 等别名；
- 宿主 OpenCode 从默认路径降级为可选 legacy：移除 preflight `OpenCode agent health` 警告、任务提交 host fallback 和默认 Agent 选择；Agents 页面不再把未安装宿主 OpenCode 显示为阻断错误；sandbox Agent 排在宿主 OpenCode 前；
- core 任务 worker 默认开启（仅显式 `SHE_WORKER_ENABLED=0` 或 Settings 关闭时停用），sandbox Agent、Team Coordinator 与可选 host OpenCode 共用任务循环；Settings 中 OpenCode URL/凭据/模型收进可选折叠区；
- Sandbox 引擎/任务路径改为 pure-sandbox 优先：本机不安装 AI Agent 时，sandbox Agent 与 Chat/Team 任务可直接运行。

### Fixed

- `she-update` 后台任务对被请求组件的 manifest 检查改为 fail-closed：检查失败时 job 直接失败，不再把错误当作“无需更新”或继续部分更新；
- 移除任务提交对 `host:opencode-default` 的隐式回落，要求 Topic 默认 Agent 或显式 `agentId`；
- 修正独立 `feishu4dsh-gateway` / `dingtalk4dsh-gateway` 的命令前缀说明：任意 `/` 开头文本直接透传为 `GatewayCommandInvocation`，不再需要 `/she`；`/she <command>` 仅保留解析层兼容并不再显示于帮助；
- 修正 PWA Gateway 示例命令、Help 页面、`docs/GATEWAY.md`、`docs/PWA.md`、`docs/CONTROL-PLANE-SERVER.md` 和历史集成文档中的 `/she` 必需前缀误导；
- 修复 PWA worker 状态/宿主 OpenCode 失败文案与当前 sandbox-first 架构不一致的问题。

### Tests

- `apps/control-plane/tests/command-service.spec.ts`：分层 help、模型直接语法、`/model select` 两阶段交互与 actor 隔离、`/model` 卡片按钮、`/update` owner/权限与通道解析；
- `apps/companion/tests/updates-apply.spec.ts`：`/api/updates/status`、`/api/updates/apply` 后台 `she-update` job 正常空跑与 manifest 检查失败 fail-closed；
- `apps/control-plane/tests/task-submission-service.spec.ts`：无显式 Agent 且 Topic 无默认 Agent 时不再回落宿主 OpenCode；
- `apps/control-plane/tests/agent-runtime-manager.spec.ts`：sandbox Agent 排序优先、宿主 OpenCode 作为可选运行时。

### Compatibility

- 不修改 `@she/protocol`、`@she/client`、SQLite schema、Broker、model-proxy 与现有命令/模型数据契约；
- `/she <command>` 继续作为兼容别名解析；旧 `/model agent <agent-id> [...]` 继续兼容；
- 已有 `worker.json` 中显式写入的 `"enabled": false` 不会被静默覆盖，需要在 Settings 重新启用；
- OpenCode/Feishu/DingTalk 既有 Connector 版本与配置保持兼容；钉钉原生表单/按钮需要后续 connector 侧交互卡片支持。

## 0.8.41-dev.1 (2026-12-20)

**千问AI平台 Anthropic 预设与 Sandbox 名称自动刷新修复**

### Added

- Model Access 新增千问AI平台 Anthropic Messages 内置预设 `qianwen-anthropic`：Base URL `https://maas.qianwenaiapi.com/apps/anthropic`，协议 `anthropic-messages`，默认认证模式 `x-api-key`；
- Provider 自动匹配新增 `qianwen`、`qianwen-ai`、`qianwenai`、`qianwenaiapi`、`qianwen-anthropic` 别名；Model Access 的 Provider 下拉建议同步补充；
- Model Access 与 Help 补充说明：千问AI平台 `/apps/anthropic` 仅提供 `/v1/messages`，不提供 `/v1/models`，上游模型发现返回 404 时需手动添加模型 ID。

### Fixed

- 修复连续创建 Sandbox 时名称 `sbx-xxxxxxxx` 的随机后缀不自动更新、必须刷新整个页面才会变化的问题；
- Sandbox 创建成功后立即生成新的稳定名称；打开新建表单或刷新 sandbox 列表时，若当前草稿名称已与现有 sandbox 冲突，也会自动重新生成；
- 新增 `createSandboxName()` 纯函数与回归测试，确保生成名称满足 `sbx-[a-z0-9-]` 约束且每次不同。

### Tests

- `apps/pwa/tests/model-proxy-presets.spec.ts`：覆盖千问AI平台 Anthropic 预设、URL/Provider 自动匹配与 404 手动添加模型提示；
- `apps/pwa/tests/sandbox-model-proxy.spec.ts`：覆盖 `qianwen` Provider 到 `qianwen-anthropic` 预设的映射；
- `apps/pwa/tests/sandbox-command.spec.ts`：覆盖 `createSandboxName()` 的格式与唯一性。

### Compatibility

- 不修改 `@she/protocol`、credential-store、broker、model-proxy、control-plane 数据契约；
- 不修改 Provider Route 持久化字段与历史 Sandbox 配置；
- 既有 Anthropic/OpenAI/GLM/Z.AI/OpenCode Go 预设保持不变。

## 0.8.40-dev.1 (2026-12-19)

**安全审计修复、Model Proxy 加固与 PWA 可读性优化**

### Security

- Core 更新增加 release manifest / bundle URL 白名单：仅允许 SHE Pages 通道、SHE GitHub Release 与 loopback 预览；浏览器传入的 `file://` 被拒绝，仅显式配置的 `SHE_CORE_MANIFEST_URL` 按 trusted 来源处理；companion 更新与 launcher 复用发布资产 URL 校验；
- Model Proxy 修复 IPv4-mapped IPv6 绕过私网/回环/云元数据策略的问题：补全 IPv6 hextet 解析，覆盖 `::ffff:127.0.0.1`、`::ffff:169.254.169.254`、fc00::/7、fe80::/10、ff00::/8 等地址；
- 修复 `update secret` / `setCredential` 未传 `modelRoute` 时清空 Provider Route 元数据与 label 的数据丢失问题；Secret 轮换现在保留 Base URL、协议、认证模式与模型目录；
- companion/core 安装脚本校验 bundle `VERSION` 合法字符并使用安全 `printf` 写入 state.json，避免未转义 heredoc 的 Shell 展开与路径穿越风险；
- PWA 配对令牌支持 `#pairingToken=<token>` 片段写入（不进入 HTTP 访问日志），读取后立即从地址栏移除，同时兼容旧 query 形式。

### Fixed

- 修复 `TasksPage.vue` 的 `<style scoped>` 被错误嵌套在 `<template>` 内的问题；
- 修复 Chat “Ctrl/Cmd + Enter”提示与实现不一致：补齐 macOS Cmd+Enter 监听；
- Model Access：删除按钮不再在存在分配时永久禁用，由后端运行状态校验决定先解绑或阻止；sandbox 计数改为按唯一 sandbox 计算；本地 Route 校验失败时不再继续刷新模型；
- Sandboxes：移除重复的“查看容器日志”按钮；操作错误不再一律显示为 broker 离线；创建按钮不再被长 pull 状态撑开；修正 runtime-worker 文案与按钮中英文混用；
- Schedule：修复未定义的 error/success 样式，补齐运行详情网格与标题布局，统一按钮与表头文案；
- Settings 阻止重复 Credential ID 静默覆盖已有 Provider Route；移除 Settings 外层重复卡片嵌套；Packages 安装 Core 改为遵循 selected stable/dev 通道；
- 全局补齐 `.warn-text`、`.pill.ok/.fail/.pill-muted`、`.wide-label`、`.readiness-check`、`.job-log`、`.gateway-form` 等共享样式；支持表格最小宽度、表头不换行与窄屏横向滚动，Model Access 模型目录行改为可换行网格；
- Help 页面 PWA 版本改为动态读取，修正 Companion 自更新、Sandbox Agent recipe、Chat/Worker 等过时说明，并补充 Model Access、配对令牌与模型刷新排障说明。

### Tests

- 新增 Model Proxy IPv4-mapped IPv6 私网/元数据拦截测试；
- 新增 companion credential secret 轮换保留 Provider Route/label 测试；
- 新增 core manifest URL / release asset URL 白名单测试；
- 新增 PWA SFC 结构、共享可读性样式与 Ctrl/Cmd+Enter 静态守卫测试。

### Compatibility

- 不修改协议与持久化数据字段；历史 Provider Route、capability、credential 与 Sandbox 配置保持兼容；
- Core 更新 manifest 来源改为 fail-closed：非受支持 Release 来源需通过 `SHE_CORE_MANIFEST_URL` 显式配置；
- PWA 配对令牌旧 `?pairingToken=` 链接仍兼容，但推荐使用 `#pairingToken=` 片段。

### Verification

```text
pnpm typecheck                        ✓
pnpm test                             ✓ 207 files / 1059 tests
pnpm --filter @she/pwa build          ✓
pnpm launcher:build                   ✓
pnpm notices:check                    ✓
pnpm security:check                   ✓
pnpm release:check-versions           ✓
build-dev-release.sh artifacts/dev    ✓
```

## 0.8.39-dev.1 (2026-12-19)

**Model Access Base URL 提示、自定义预设与 Sandbox 镜像源默认值优化**

### Changed

- PWA Model Access 新增 API Key 与已有 Provider Route 编辑面板的 Base URL 提示改为随接口类型联动：OpenAI Chat / OpenAI Responses 提示 OpenCode Go 的 `.../openai/v1`，Anthropic Messages 提示 `.../go/anthropic`，并说明 Claude Code 会再追加 `/v1/messages`；
- Model Access 新增 OpenCode Go 的 Anthropic Messages 预设（`https://opencode.ai/inference/go/anthropic`，默认 `x-api-key`），并让 OpenCode Go 预设同时声明 `openai-chat` 与 `openai-responses`；OpenAI Chat 与 Responses 可共用 Base URL，区别在 `/chat/completions` 与 `/responses` 协议路径；
- 手动填写的 Base URL 可点“保存为预设”写入浏览器 `localStorage`，刷新后仍可在对应接口类型下选择；自定义预设旁新增 `×` 删除按钮，内置预设保持只读；
- Credential ID 标注为唯一凭据 / Provider Route 主键，PWA 创建时拒绝重复 ID；Provider 标注为可重复的来源标签，不决定上游协议；
- Sandbox 镜像源顺序调整为 DaoCloud → 1ms → 1Panel → Docker Hub 官方源，官方源移到末尾；
- 新建 Sandbox 与新安装默认镜像源改为 `daocloud`，未知镜像源回退也改为 `daocloud`；已有配置中显式选择 `official` 的用户仍保留其选择；
- 同步调整 Packages 页与 Agent Migration 面板的镜像源兜底列表顺序。

### Tests

- 扩充 `apps/pwa/tests/model-proxy-presets.spec.ts`：覆盖接口类型 Base URL 提示、OpenCode Go Chat/Responses/Anthropic 预设、自定义预设本地持久化与删除、接口切换保留兼容自定义预设；
- 更新 `apps/companion/tests/sandbox-preferences.spec.ts`：覆盖官方源末尾顺序、`daocloud` 默认值、未知来源回退与显式 `official` 保留。

### Compatibility

- 不修改 `@she/protocol`、credential-store、broker、model-proxy 或 control-plane 数据契约；
- 自定义 Base URL 预设只存非 secret 的 URL / 协议 / 认证模式于当前浏览器 origin 的 `localStorage`，不存 API key；
- 删除自定义预设不影响已有 Provider Route 中保存的 Base URL、协议与模型目录；
- 已有 Sandbox 镜像源偏好文件不做强制迁移。

### Verification

```text
pnpm build                            ✓
pnpm typecheck                        ✓
pnpm test                             ✓ 207 files / 1054 tests
pnpm --filter @she/pwa build          ✓
pnpm notices:check                    ✓
pnpm security:check                   ✓
pnpm release:check-versions           ✓
build-dev-release.sh artifacts/dev    ✓
```

## 0.8.38-dev.1 (2026-12-18)

**Model Access 接口类型优先交互优化**

### Changed

- PWA Model Access 新增 API Key 与已有 Provider Route 编辑面板将“接口类型”前置到 Base URL 预设之前，提供 `OpenAI-compatible（Chat Completions）`、`OpenAI Responses（Codex）`、`Anthropic Messages（Claude Code）` 三类入口，并对应默认协议与认证方式；
- Base URL 预设按当前接口类型过滤，仍保留“自定义”和当前已选预设；选择预设自动同步 Base URL、接口协议、接口类型与认证头模式；
- Provider 保持自由文本 + datalist；Base URL 为空时，填写已知 Provider 会自动匹配对应预设；已填写 Base URL 时不会覆盖用户输入；
- 切换接口类型或手动修改协议导致当前预设不兼容时，自动切到自定义并清理与旧预设一致的 URL，避免残留错配端点；
- 打开历史无 `apiProtocols` / `authMode` 的 Provider Route 时，从 Base URL / Provider 匹配的预设补齐缺失协议与认证模式；显式保存过的值保持优先；
- Provider Route 编辑面板新增模型刷新策略提示：Anthropic Messages 请求 `<baseUrl>/v1/models` 并携带 `anthropic-version`；OpenAI 请求 `<baseUrl>/models`；同时包含 OpenAI 与 Anthropic 协议时明确提示当前按 OpenAI 方式探测并建议拆分为独立 Route；
- 更新 Sandboxes 页 egress-proxy 文案，说明上游认证头由宿主按 Provider Route 认证模式注入 `Authorization: Bearer` 或 `x-api-key`。

### Tests

- 新增 `apps/pwa/tests/model-proxy-presets.spec.ts`：覆盖接口类型与默认认证映射、预设过滤、当前选中项保留、接口切换/协议手选联动、历史 Route 元数据补齐、显式值优先与模型刷新提示。

### Compatibility

- 不修改 `@she/protocol`、credential-store、broker、model-proxy 或 control-plane 数据契约；
- 历史无 `apiProtocols` / `authMode` 的 Route、credential 与 capability 继续按旧行为运行；
- 不新增未经验证的 OpenCode Anthropic 预设。

### Verification

```text
pnpm build                            ✓
pnpm typecheck                        ✓
pnpm test                             ✓ 207 files / 1050 tests
pnpm --filter @she/pwa build          ✓
pnpm notices:check                    ✓
pnpm security:check                   ✓
pnpm e2e:model-proxy                  ✓
```

## 0.8.37-dev.1 (2026-12-18)

**Model Access 路由协议/认证建模，以及 Claude Code / Codex 接入边界加固**

### Added

- Provider Route 与宿主 model-proxy capability 增加 optional 的 `apiProtocols`（`openai-chat` / `openai-responses` / `anthropic-messages`）与 `authMode`（`bearer` / `x-api-key`），credential-store、companion、broker、control-plane capability view 与 assignment/rebind 全链路透传；
- 新增集中兼容性规则：`claude-code-acp` 要求 `anthropic-messages` 且最多 1 条 Route，`codex-acp` 要求 `openai-responses` 且最多 1 条 Route，OpenAI-compatible harness 使用 `openai-chat`；历史未声明协议的 Route 继续按旧行为运行；
- 宿主 model-proxy 支持 `x-api-key` 认证注入：按 capability 的 `authMode` 注入 `x-api-key` 或 `Authorization: Bearer`，并移除 sandbox 传出的同名占位头，真实 secret 始终留在宿主；
- PWA Model Access 新增 Anthropic 官方 `https://api.anthropic.com` 预设（`anthropic-messages` + `x-api-key`），保留 GLM/Z.AI Anthropic 预设，OpenAI 预设同时标记 Chat 与 Responses；新增 API Key 和已有 Key 编辑均可选择协议与认证模式，选择预设自动带出 Base URL、协议和认证方式；
- 模型刷新按协议请求 `/models` 或 `/v1/models`，Anthropic 路由携带 `anthropic-version: 2023-06-01`，解析兼容 `id` / `name` / `display_name`；上游不支持模型列表时提示手动填写模型 ID 且不破坏已有目录。

### Fixed

- PWA 创建与转换 sandbox 前校验 Agent recipe 的协议和 Route 数约束；Team 快捷创建过滤不兼容 Provider Route；Broker `assertModelProxySpec` 对显式协议 fail-closed；Claude Code / Codex writer 对显式协议不匹配返回 `failed` 且不写错误配置；
- 修复 Model Access 编辑并保存 Provider Route 后，`authMode` / `apiProtocols` 未同步到已分配 capability 的链路缺口；
- 修正 model-proxy Docker E2E 中遗留的无 route-prefix 断言以匹配多 Route sidecar endpoint。

### Verification

```text
pnpm build                            ✓
pnpm typecheck                        ✓
pnpm test                             ✓ 206 files / 1038 tests
pnpm --filter @she/pwa build          ✓
pnpm notices:check                    ✓
pnpm security:check                   ✓
pnpm e2e:model-proxy                  ✓
```

## 0.8.36-dev.1 (2026-12-18)

**修复 Sandbox Agent 创建缺失 local action 头，并加固 PWA 本地动作请求**

### Fixed

- 修复 Sandboxes 创建页在镜像构建成功后调用 `POST /broker/v1/sandboxes` 被 companion 以 `400 missing local action header` 拒绝的问题：`apps/pwa/src/api/broker.ts` 的 `createSandbox`、`pullSandboxImage`、`execSandbox` 统一改用 `localActionHeaders()`；
- `apps/pwa/src/api/jobs.ts` 的 `startJob` 统一改用 `localActionHeaders()`，从非 loopback PWA 来源触发镜像构建/任务时也会携带 pairing token；
- 同一修复覆盖 `codex-acp`、`claude-code-acp` 及所有通过 Sandboxes 创建页构建并创建容器的 runtime-worker recipe；检查 Claude Code 相关创建、镜像构建、镜像校验与 exec 路径后，未发现其它独立的请求头遗漏；
- 新增 `apps/pwa/tests/local-action-headers.spec.ts` 行为回归测试，并在 `apps/pwa/tests/architecture.spec.ts` 增加 PWA mutation `fetch` 必须携带本地动作头的静态检查。

### Verification

```text
pnpm build                            ✓
pnpm typecheck                        ✓
pnpm test                             ✓ 206 files / 1026 tests
pnpm notices:check                    ✓
pnpm security:check                   ✓
build-dev-release.sh                  ✓ core smoke + companion bundle + PWA build + hygiene
```

## 0.8.35-dev.1 (2026-12-18)

**OpenAI Codex ACP 接入、Claude Code / Codex 多模型列表与 SHE 模型切换**

### Added

- 新增 `@she/agent-codex` ACP adapter 包：`CODEX_ACP_PROFILE`、`CodexAcpBackend`、`CodexRuntimeSidecar` 与独立 `codex-acp-sidecar.mjs` entrypoint，锁定 `@agentclientprotocol/codex-acp@2.16.1` 桥接 Codex App Server；
- 新增 `codex-acp` runtime-worker recipe、`she-codex-acp-worker:0.1.0` 镜像、`she-codex-sidecar-start` launcher、端口 `4107`、builder/asset 脚本与 runtime-worker registry 接入；
- control-plane 新增 `CodexSandboxDriver` 并注册到 driver registry / host-mediated Team MCP kinds；PWA Team 快捷创建加入 `codex-acp`；
- Codex model-proxy writer：写入 `~/.codex/config.toml` 的 `model_provider/model/review_model/model_catalog_json` 与 `[model_providers.she-proxy]`（`wire_api="responses"`、`env_key="SHE_MODEL_PROXY_API_KEY"`），并生成 `she-model-catalog.json` 暴露全部 allowedModels；catalog 复用官方 Codex base instructions 模板并携带 route 名称/effort；
- Claude Code model-proxy writer 升级：`~/.claude/settings.json` 顶层写入 `model` + `availableModels` 暴露全部 allowedModels，`ANTHROPIC_BASE_URL` 归一化末尾 `/v1`，清理旧 `ANTHROPIC_MODEL` / `ANTHROPIC_DEFAULT_*_MODEL` / `ANTHROPIC_API_KEY`；
- Claude Code ACP profile 过滤 synthetic `default`，SHE Agent 模型选择器只显示真实 Route 模型；Claude/Codex sidecar `configOptions.model` 均可列出并通过 `session/set_config_option(model)` 切换；
- E2E mock provider 增加 Anthropic 模型校验非流式响应与 Claude/Codex 多模型配置；E2E 增加 `/v1/models` 列表断言和 prompt 指定第二模型的上游 model 断言。

### Changed

- Claude Code / Codex 继续使用 sandbox 外宿主 model-proxy 配置的 `baseUrl + apiKey`，不依赖各自 token plan；真实 key 仅存宿主，sandbox 只有非 secret 占位；
- Codex `review_model` 指向 Route 首个模型，使默认 `agent` 模式的自动审批 guardian 使用外接模型，而不是内置 `gpt-5.6-luna`；
- 保持 Claude Code / Codex 单 Provider Route 限制（多路由 fail-closed `preserved`）与上游协议要求：Claude Code 需 Anthropic Messages，Codex 需 OpenAI Responses；
- 未改动 OpenCode / dsh / Kimi / MCode / Qwen 既有模型行为；同步更新 recipe、runtime/sandbox 文档、PWA 文案与 `THIRD_PARTY_NOTICES.md`。

### Verification

```text
pnpm build                            ✓
pnpm typecheck                        ✓
pnpm test                             ✓ 205 files / 1023 tests
pnpm notices:check                    ✓
pnpm security:check                   ✓
real writer + real adapter probe      ✓ Claude & Codex model list + switch
Docker E2E 9-runtime matrix           ✓ opencode/qwen-code-0/dsh/dsh-acp-minimal/kimi/mcode/mcode-no-subagent/claude-code/codex
Claude/Codex Docker model switch      ✓ modelSwitch.models=acp/mock-model,acp/mock-model-2; switchedTo=mock-model-2
```

## 0.8.34-dev.1 (2026-12-17)

**Claude Code ACP 接入、GLM Anthropic Messages 支持与 Agent displayName 展示收口**

### Added

- 新增 `@she/agent-claude-code` ACP adapter 与 `claude-code-acp` recipe：锁定 `@agentclientprotocol/claude-agent-acp@0.118.1`，复用共享 `AcpSessionBackend` / `AcpRuntimeSidecar` / `SessionTeamMcpHost`，支持 `session/resume`、`session/close`、`session/set_config_option(model)`、cancel、permission 与 HTTP Team MCP；
- 新增 `she-claude-code-acp-worker:0.1.0` runtime-worker 镜像、`she-claude-code-sidecar-start` launcher、端口 4106、runtime asset/builder 脚本与 runtime-worker registry 单点接入；control-plane 新增 `ClaudeCodeSandboxDriver`；
- 共享 `AcpRuntimeBackendOptions` 新增 `acpSessionMeta`，向 ACP `session/new` / `session/resume` 透传 `_meta`，用于 Claude Code 官方 `disallowedTools` 等 adapter 配置面；
- 新增 Claude Code model-proxy writer：向 `~/.claude/settings.json` 单路由写入 `ANTHROPIC_BASE_URL` / 非 secret `ANTHROPIC_AUTH_TOKEN` 占位 / `ANTHROPIC_DEFAULT_*_MODEL` / `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`，移除遗留 `ANTHROPIC_API_KEY`，多路由显式 preserved；
- PWA Model Access 新增智谱 GLM / Z.AI 的 Anthropic Messages upstream preset；
- E2E mock provider 支持 Anthropic Messages SSE、`ToolSearch` 发现 MCP 工具与 Claude Code 自动审批选项；完整 Docker E2E 矩阵纳入 `claude-code`；
- 新增共享 PWA `agent-identity` 展示 helper，统一输出 `displayName (agentId)`。

### Changed

- UI 文案：Kimi/MCode recipe 从“无委派 worker”改为 `no-subagent` / `standard`；Team 能力策略改为 `Team worker` / `Team coordinator-capable`，明确 `no-subagent` 只禁用 harness 内置 subagent，不影响 SHE Team MCP 协作；
- Agent 身份展示：Agents 页改为 displayName 主位 + Agent ID 次位；Sandboxes 创建页把原 `Agent ID` 改名为 `Agent Recipe ID（模板元数据）` 并增加可路由 ID 预览；Sandbox 卡片区分 `recipe` 与 `Agent ID`；Teams/Gateway/Schedule/Chat/Route/Authorization 等选择器统一显示 `displayName (agentId)`；
- 不新增 slug/handle 字段，不修改既有 `sandbox:<name>:<kind>` Agent ID 格式和协议；
- `claude-code-acp` 标准 recipe 保留官方工具面（含 `Agent`）；`SHE_CLAUDE_CODE_DISALLOWED_TOOLS` 透传已验证，no-subagent recipe 暂不暴露。

### Fixed

- 修复 E2E 自动审批盲取第一项的问题：Claude adapter permission options 以 reject 在前，现改为优先匹配 allow/approve；
- 修复 Agent 选择器仅显示可重复 displayName 导致选错对象的风险；稳定 Agent ID 在选择项与卡片中明确可见；
- 确认 GLM Coding Plan 官方支持 Claude Code 的 Anthropic Messages 端点与 env 配置，并记录真实 GLM 账号与多路由全链路尚未验收边界。

### Verification

```text
pnpm typecheck               ✓
pnpm test                    ✓ 203 files / 1010 tests
pnpm notices:check           ✓
pnpm security:check          ✓
pnpm release:check-versions  ✓ companion=0.8.34-dev.1 core=0.4.31-dev.1
Docker E2E kimi/mcode/mcode-no-subagent/qwen-code-0/dsh/claude-code ✓
```

## 0.8.33-dev.1 (2026-12-17)

**Team 托管 Sandbox Agent 快捷创建、显式 Coordinator 权限与单 Team 归属收敛**

### Added

- Teams 页新增受控 **快速创建 Sandbox Agent** 面板：仅暴露 `dsh-acp`、`dsh-acp-minimal`、`kimi-acp-no-subagent`、`mcode-acp`、`mcode-acp-no-subagent`、`qwen-code-0`、`opencode`；支持名称、Model Access Provider Route、Coordinator-capable / Worker-only 能力上限与首 Agent 默认 Coordinator；
- 新增控制面编排服务 `TeamAgentProvisioningService` 与 `POST /v1/agent-groups/:groupId/agents`：创建带 `she.team.groupId` / `she.team.managed` label 的 sandbox、刷新探测健康、加入 Team、可选设置 Coordinator，失败时回滚成员与 sandbox；
- 新增 `TeamMutationLock`，按 TeamGroup 串行化 Coordinator 切换/清除/自动分配/清理与 `TeamToolService.delegateTask`，收紧同进程内切换与委派竞态；
- 首次 Coordinator 分配会物化显式默认 `TeamLeadGrant`（全权限、depth=1、fanout=3）；首次显式 scoped grant 创建可替换默认 grant，非默认 grant 仍禁止静默覆盖；
- 新增 `AddAgentGroupMemberRequest.makeCoordinator`、`CreateTeamAgentRequest`、`TeamAgentCreateResultView` 协议契约；
- Agents 页显示 Agent 所属 Team 及 Coordinator / Worker 角色；Sandboxes 页显示 team-managed 归属；
- 新增 Team Agent 编排、TeamMutationLock、受控 recipe/镜像计划/沙箱 spec 与 Coordinator fail-closed 回归测试；测试总数 1000。

### Changed

- Team 首个 Coordinator-capable Agent 默认成为 active Coordinator；`reconcileCoordinator` 清理失效 Coordinator 后不再静默晋升，后续添加也不会绕过显式选择；
- TeamGroup 成员加入强制一个 Agent 最多属于一个 TeamGroup；仍允许同时属于一个 WorkerGroup 调度池，阻断跨 Team 工具上下文 confused-deputy；
- Team-scope `TeamLeadGrantService.create()` 与 `revoke()` 统一复用 Coordinator 变更/清理路径，确保活跃任务检查、epoch 递增、旧 grant 撤销与会话轮换不可绕过；
- 无 `capabilityProfile` 的 legacy Agent 仅在显式 `agentRole='secretary'` 时保留 Coordinator 资格；无 `teamToolsPolicy` 的 legacy sandbox 默认收敛为 worker-scoped Team 工具；
- PWA 删除 team-managed sandbox 后自动尝试移除 Team 成员关系；若存在活跃委派任务导致清理失败则保留告警并继续 fail-closed；
- Teams 页无 Coordinator / Coordinator 不可用 / 能力失效时显示阻塞提示与创建/指定 CTA。

### Fixed

- 修复 sandbox 已创建但 sidecar 尚未健康时直接 `addMember` 失败的问题，由后端编排统一等待健康并失败回滚；
- 修复显式清除 Coordinator 后再次添加成员被静默重新晋升的问题；
- 修复同一 Agent 可同时作为多个 TeamGroup 成员并跨 Team 调用 Team 工具的风险；
- 修复无角色/无 profile 的 legacy Agent 被默认视为 coordinator-capable 的 fail-open 问题；
- 修复 team-managed sandbox 删除后 Team 成员关系残留的问题。

### Verification

```text
pnpm typecheck               ✓
pnpm test                    ✓ 200 files / 1000 tests
pnpm pwa:build               ✓
pnpm notices:check           ✓
pnpm security:check          ✓
pnpm release:check-versions  ✓ companion=0.8.33-dev.1 core=0.4.30-dev.1
```

## 0.8.32-dev.1 (2026-12-17)

**Kimi/MCode ACP 收口：MCode no-subagent、共享配置策略与 Qwen close 实测**

### Added

- 新增 MCode worker recipe `mcode-acp-no-subagent`（锁定 `@minimax-ai/code@0.8.8`）：独立镜像 `she-mcode-acp-no-subagent-worker:0.1.0`、launcher `she-mcode-no-subagent-sidecar-start`、builder 脚本与 runtime-worker registry 入口；
- sidecar 启动时按 `SHE_MCODE_WORKER_POLICY=no-subagent` 幂等合并 `agents.default.features.delegation: false` 到 `${MINIMAX_DATA_DIR:-~/.minimax}/config.yaml`，保留用户 provider/defaultModel/注释，非法 YAML fail-closed；
- 新增内部共享包 `@she/agent-config`：统一安全配置读写（symlink 拒绝、大小限制、0700/0600 原子替换）、Kimi `[tools]` TOML 合并与 MCode delegation YAML 合并，adapter sidecar 与 broker writer 不再重复实现；
- 真实 Docker E2E 增加 Kimi/MCode native tool schema 断言：MCode no-subagent 下 `task` / `task_append` 消失，`run_code` / `tool_search` / `skill` 保留；MCode standard 与 Kimi 策略保持不变。

### Changed

- Kimi/MCode/Qwen ACP sidecar 包装类直接继承共享 `AcpRuntimeSidecar<TBackend>`，删除重复的 `backend/start/close` 转发；
- MCode driver 诊断改为报告已验证的 `disabled (agents.default.features.delegation)` 或官方 `standard`；
- E2E mock provider 的 probe 判定改为仅解析当前 user prompt，避免 Qwen 后台 memory/suggestion/security-classifier 子请求继承 probe 标记；post-restart 新会话增加 warmup turn 以避开 Qwen ACP MCP 异步发现竞态；
- E2E 失败诊断纳入 sidecar exec 日志；共享配置 writer 使用随机临时文件名，避免同毫秒并发写入冲突；
- 更新第三方 notices：YAML 依赖归属新增 `@she/agent-mcode` 与 `@she/agent-config`。

### Fixed

- 修复 MCode 仅有 official standard、缺少已验证 no-subagent recipe/镜像/启动策略的缺口；
- 修复 MCode YAML 配置中空 `agents:` / `agents.default:` mapping header 无法安全收敛的问题（非 mapping 仍 fail-closed）；
- 实测确认 Qwen Code 0.29.5 stdio ACP 不支持 `session/close`（-32601 Method not found），保持 `closeOnDispose` / `closeCatalogSession=false` 并新增回归测试；
- 修复 Qwen Docker E2E 在 `session/new` 后立即探测 Team MCP 的偶发失败：根因是 Qwen 0.29.5 异步连接 MCP server，且旧 mock probe 被后台子请求继承。

### Verification

```text
pnpm typecheck               ✓
pnpm test                    ✓ 197 files / 985 tests
pnpm notices:check           ✓
pnpm security:check          ✓
pnpm release:check-versions  ✓ companion=0.8.32-dev.1 core=0.4.29-dev.1
Docker E2E kimi/mcode/mcode-no-subagent/qwen-code-0/dsh ✓
```

## 0.8.31-dev.1 (2026-12-17)

**Kimi Code / MiniMax Code ACP sidecar 接入、共享 ACP 底座与运行时模块化**

### Added

- 新增 `@she/agent-kimi` 与 `@she/agent-mcode` ACP adapter：支持 `kimi acp` / `mcode acp` 长驻会话、prompt stream、cancel、permission、model catalog/override、重启 resume 与 session-scoped HTTP Team MCP；
- 新增 Kimi worker 默认 recipe `kimi-acp-no-subagent`：仅通过官方 `config.toml [tools] disabled = ["Agent", "AgentSwarm"]` 禁委派，保留官方 prompt、其它工具、compaction、modes 与 Team MCP；删除首版 SHE 自造 Kimi minimal profile 与 `kimi-acp-minimal`；
- 新增 MCode ACP recipe（官方 standard，`@minimax-ai/code@0.8.8`）与 `custom_provider` model-proxy writer，支持 `${SHE_MODEL_PROXY_API_KEY}` 占位、多路由和用户配置保留；
- 新增共享 `AcpSessionBackend` / `AcpHarnessProfile` / `AcpModelCatalog`，dsh、Qwen、Kimi、MCode 四个 ACP backend 收敛到同一状态机；
- 新增共享 `AcpRuntimeSidecar` + `SessionTeamMcpHost`：统一 session token 绑定/轮换/撤销、Team MCP 路由与 ACP 默认禁用 query token；
- 新增 `SidecarSandboxDriver` + driver registry 与 `sidecar-runtime.ts`，control-plane 不再维护端口/kind 魔法数白名单；新增 Kimi/MCode driver 真实能力诊断；
- 新增 `runtime-worker-registry.mjs` 作为镜像、launcher、ENV、manifest、E2E 与 runtime asset 构建的单一事实源；新增 Kimi/MCode runtime asset 与 worker image 构建脚本；
- 拆分 broker model-proxy writers 到 `model-proxy-writers/*`，支持多路由写入、保留用户 provider/注释，并修复 Kimi `[tools]` 幂等合并、MCode YAML 配置合并及模型元数据硬编码；
- 新增共享 ACP 测试夹具 `FakeAcpProcess`、ACP transport 契约测试与 Kimi/MCode driver 回归测试。

### Fixed

- 修复 ACP 子进程退出后对已死 transport 写入 pending permission 的清理路径（SH-1）；
- 修复 ACP 子进程退出时并发槽释放语义，避免排队 prompt 越限并发（SH-2）；
- 修复 ACP JSON-RPC 错误码全部折叠为 `unavailable`，补充 `-32000`/`-32602`/`-32601` 映射与关闭 SIGKILL 兜底（SH-3）；
- 修复 ACP 诊断只脱敏 Team token、未覆盖 `SHE_MODEL_PROXY_API_KEY` 的问题（SH-4）；
- 修复未支持的调用方 `agentPreset` 被写入 Session view 的虚假状态（KM-1）；
- 修复 Kimi `[tools]` 合并可能覆盖用户配置或产生重复 TOML 表的问题（KM-7）；
- 修复 `scripts/e2e-runtime-sidecars.mjs` 重启探针等待竞态、MCode mock 配置 `${ENV}` 转义错误与 PTC `run_code` Team MCP mock 缺失；
- 修复 Qwen daemon-http 静态 token 泄漏到 ACP 路径的问题，ACP sidecar 默认关闭 query token。

### Changed

- Qwen ACP 与 dsh ACP sidecar 迁移到共享 ACP backend/sidecar/driver 底座；`daemon-http` 继续冻结为兼容逃生口，不再扩展功能；
- Kimi/MCode driver 诊断改为报告真实官方 ACP modes/configOptions 与 worker subagent policy，不再展示虚假 `standard,minimal`；
- Kimi worker 镜像默认固化 `SHE_KIMI_WORKER_POLICY=no-subagent`，MCode worker 镜像固化 4105 sidecar 端口与 `--allow-scripts=@minimax-ai/code,better-sqlite3`；
- 推荐 runtime 顺序追加 `kimi-acp-no-subagent` 与 `mcode-acp`；ZCode 仍保持暂停；
- 第三方 notices 更新 Kimi 至 `2.10.1` 并新增 `@minimax-ai/code@0.8.8`。

### Verification

```text
pnpm typecheck               ✓
pnpm test                    ✓ 195 files / 975 tests
pnpm notices:check           ✓
pnpm security:check          ✓
Docker E2E kimi/mcode/qwen/dsh ✓ (prompt, Team MCP, cancel, restart-resume, concurrency, dsh modes)
pnpm release:check-versions  ✓
```

## 0.8.30-dev.1 (2026-12-17)

**2026-12-16 全项目审计修复：多 Agent 闭环、越权收口、并发一致性、事件流与发布安全**

### Added

- Team MCP 上下文强制注入：`TaskRunner` 始终向 runtime 合并 `taskId/topicId/agentSessionId`，并新增 TaskWorker → Runtime → host-mediated Team MCP → 子任务树 → `task.report` 集成测试；
- Connector scoped gateway token：Companion 为每个 Connector 生成独立 token 文件与哈希注册表，并自动迁移旧 env 文件；
- 安装级配对令牌：Companion 启动自动生成 0600 `pairing-token`，非 loopback Origin 的变更请求强制校验 `x-she-pairing-token`；PWA 支持本机自动获取、Settings 手工配对和 `?pairingToken=`；
- 事件流新增 `tail=latest`、Connector/Principal 动态 Topic 鉴权、事件作用域字段、单事件轮询器、时间+条数保留策略；
- Gateway SDK 新增 `FileGatewayEventCursorStore` 与 `cursorFile`，支持断线重连与 cursor 持久化；
- 新增 `QueryCoordinator` PWA 查询缓存与 mutation barrier；旧 GET 可中止并在 mutation 后重试；
- 凭据存储支持 AES-256-GCM 加密落盘（`SHE_CREDENTIAL_ENCRYPTION_KEY`）；
- Approval SQLite payload 支持 AES-256-GCM 加密落盘（`SHE_APPROVAL_ENCRYPTION_KEY`）；
- 新增 Windows/macOS Platform Smoke workflow、Nightly Docker E2E workflow 与 `docs/RELEASE-PROMOTION-CHECKLIST.md`；
- 新增完整本地状态备份 bundle（主库、approvals、group-backups、配置、workspace registry 与凭据目录）及启动恢复；
- 新增 WorkerGroup/WorkerGrant/UserAgentGrant 并发与排队配额执行；新增 Group/Agent/Task 专用 Repository 查询与 schema v27/v28 复合索引。

### Fixed

- 修复用户命令越权：`/status`、`/cancel` 校验 Topic conversationKey 归属，`/backup` 禁止普通 user；
- 修复 `/v1/events` 与 `/v1/snapshot` 跨 Connector 泄漏：按 Connector/Principal/Topic 过滤，非 principal 绑定流脱敏用户消息正文；
- 修复 `ApprovalKernel` 并发 approve/reject 竞争：按 approvalId 串行化并支持存储层 CAS 与原子创建；
- 修复审批失败仍扣减 Grant 次数；TaskExecutionGrant 消费改为互斥 + 重读 + CAS；
- 修复并发提案审批重复创建；并发提交配额改为写事务内二次校验；
- 修复 CommunicationDeliveryWorker 长 prompt 缺少 claim lease heartbeat、prompt 前过早标记 delivered；
- 修复 TaskWorker/CommunicationDeliveryWorker 被宿主 OpenCode 凭据硬门控；
- 修复 sidecar capabilities 未与能力矩阵取交集导致 Coordinator 假绿；
- 修复 HTTP 错误映射缺失导致 400/413/409 落 500；
- 修复 `listByAggregate` 只取最早 N 条、事件聚合查询无 cursor、缺复合索引；
- 修复 Worker shutdown 顺序、总超时、Mailbox 取消信号与 `PromptConcurrencyLimiter.releaseAll` 超发；
- 修复 AgentRuntimeManager 读路径写库、TaskSubmission/TopicQueue 事务内网络探测、Worker Topic 饥饿；
- 修复 Broker home mount 缺少敏感目录 denylist；
- 修复 Model Proxy 任意上游 SSRF 风险（DNS 解析后私网/loopback/metadata 拦截）；
- 修复 task-class 消息无消费者、DeferredCommunicationWorker 固定 200 条截断、旧文件迁移非事务、Sidecar tool-request 竞态；
- 修复 PWA 去重只清 map 不取消旧 GET、`notices` 生成日期抖动、PWA layout smoke 无浏览器仍成功。

### Changed

- SQLite schema 升至 v28（自动迁移）；新增事件/任务索引；
- Companion 非 loopback 浏览器变更请求开始要求安装配对令牌；升级后请在本地 Settings 配对或使用 `?pairingToken=`；
- 审批/凭据加密为 opt-in：未配置对应环境变量时保持兼容明文格式，配置后新写入自动加密；
- 拆分 `main.ts`、`command-service.ts`、`broker/service.ts`、`SandboxesPage.vue`、`GatewayPanel.vue` 中的配置、备份、事件鉴权、命令格式、host-mount、模型代理表单与 Connector 表单逻辑。

### Verification

```text
pnpm typecheck               ✓
pnpm test                    ✓ 189 files / 943 tests
pnpm pwa:build               ✓
pnpm security:check          ✓
pnpm notices:check           ✓
pnpm release:check-versions  ✓
```

## 0.8.29-dev.1 (2026-12-16)

**Coordinator 切换刷新、协作会话轮换与服务器安装文档**

### Changed

- Coordinator 切换/清除时递增 `AgentGroup.coordinatorEpoch`（SQLite v26），并记录审计事件；
- 切换前同时检查活跃 Team 任务、活跃 Agent turn 与 busy AgentSession，存在则拒绝；
- 旧 Team 协作会话不再被复用：切换时标记 stale，下一次任务或 mailbox 投递自动创建新 AgentSession；
- 旧会话 transcript 保留用于历史和审计，不删除、不重建 Sandbox；
- `team_send_message` 支持 `recipient: { kind: 'coordinator' }`，服务端实时解析当前 Coordinator；
- 旧 Coordinator 消息线程回复 fail-closed，返回明确的 Coordinator changed 错误；
- Task 与 mailbox prompt 统一注入当前 Team 角色、当前 Coordinator 与动态联系提示；
- 更新 Teams/Help 文案说明切换 Coordinator 后的会话轮换与活跃 turn 阻断；
- 整理服务器安装文档：`README` / `DOCKER-INSTALL` 增加服务器 LAN 部署与 SSH PWA 指南入口。

### Added

- 新增 `docs/20261216-任务-Coordinator切换与会话轮换.md`；
- 新增 `docs/SERVER-LAN-DEPLOYMENT.md`：专用普通用户、Node.js、rootless Docker、systemd 常驻、SSH 隧道与排查；
- `buildTaskTeamPromptContext()` 支持 mailbox 无 task 场景，并提示 Worker 使用 `recipient: {"kind":"coordinator"}`；
- 新增 coordinator epoch / session rotation / mailbox rotation / coordinator recipient 回归测试。

### Fixed

- 修复 Coordinator 切换后 Worker 仍向旧 Coordinator ID 发送消息的问题；
- 修复旧 Coordinator 线程回复、旧工作会话继续沿用历史角色上下文的问题；
- 修复 mailbox 投递不会在 stale session 上自动建立新 SHE/runtime session 的问题；
- 修复 Coordinator 切换仅检查委派子任务、未检查活跃 turn/session 的竞态。

### Verification

```text
pnpm typecheck               ✓
pnpm test                    ✓ 183 files / 907 tests
pnpm pwa:build               ✓
pnpm security:check          ✓
pnpm release:check-versions  ✓
```

## 0.8.28-dev.1 (2026-12-16)

**AgentRole 收敛与 Team Coordinator 权限统一（第一阶段）**

### Changed

- Agent 静态 `agentRole` 不再参与权限判定；新建 Sandbox 旧字段仅保留协议兼容；
- `teamToolsPolicy` 收敛为唯一 Team 能力配置；新 Sandbox 未显式配置时 broker 默认固化为 `worker`；
- `hasEffectiveCoordinatorCapability()` 收紧为 `canCoordinate && teamTools === 'full'`；
- Team Coordinator 身份统一为 `AgentGroup.coordinatorAgentId`（SQLite v25），替换原先由 team-scoped `TeamLeadGrant` 隐式承担身份的做法；
- `CoordinationService`、`TeamToolService`、`FederationService`、Group Backup、Gateway 命令视图、入口路由与 Task prompt context 统一使用同一 Coordinator 解析结果；
- Task 根任务不再默认把执行者写入 `coordinatorAgentId`；Task 级 coordinator 仅作审计，不再授权；
- TeamLeadGrant 的 `permissions`、`maxDelegationDepth`、`maxFanout` 进入实际执行路径；授权过期时动作 fail-closed；
- PWA Sandboxes 移除 `agentRole` 表单与展示；Teams 页改为读取/切换 `coordinatorAgentId`；Gateway 页只读展示当前 Coordinator。

### Added

- 新增 `AgentGroup.coordinatorAgentId`、`AgentGroupView.coordinatorAgentId`、`TeamCoordinatorView`、`SetAgentGroupCoordinatorRequest`；
- 新增 `PUT/DELETE /v1/agent-groups/:groupId/coordinator`；
- 首个 coordinator-capable 成员加入 Team 后自动成为 Coordinator；存在活跃委派子任务时阻止切换/清除；
- 新增 `buildTaskTeamPromptContext()`：Worker 只注入自身、当前 Coordinator 与当前任务，完整成员列表仅给 Coordinator；
- `team_context` 对 Worker 隐藏成员数量与 Federation peers；
- 新增任务单 `docs/20261216-任务-AgentRole收敛与Team协调权限统一.md` 与后续路线 `docs/20261216-规划-人机小团队后续阶段与发布边界.md`；
- 新增 M10 后续阶段任务表与审核 4.2/4.4 处理记录。

### Fixed

- 修复 `agentRole=worker` + `teamToolsPolicy=coordinator` 组合在 Teams、Coordination、TeamTool 之间角色不一致；
- 修复 Owner 直派 Worker 任务被 task-scoped coordinator 规则误授予协调权；
- 修复 Worker prompt 上下文泄露完整成员名单与模型配置；
- 修复 group backup / Federation / Gateway 命令视图仍按旧 `agentRole=secretary` 查找 leader；
- 修复 TeamLeadGrant 深度、fanout 与 permission 仅持久化不执行的问题。

### Verification

```text
pnpm typecheck               ✓
pnpm test                    ✓ 182 files / 897 tests
pnpm pwa:build               ✓
pnpm security:check          ✓
pnpm release:check-versions  ✓
```

## 0.8.27-dev.1 (2026-12-15)

**dsh 0.3.0-rc.2 升级、dsh-web 下线与 acp-minimal 模式**

### Changed

- `@deepseek-ai/dsh` recipe 默认版本从 `0.2.2-rc.5` 升级到 `0.3.0-rc.2`（`dsh-acp`、`dsh` headless）；
- dsh recipe 要求 Node.js `^24.22.3 || >=26.13.1`，安装时启用 npm `engine-strict`；
- ACP runtime-worker 镜像注入 `SHE_DSH_VERSION`；
- fallback sandbox 镜像 Node 版本由 `v24.11.1` 升级到 `v24.22.3`；
- dsh ACP sidecar 支持 `SHE_DSH_PROFILE` / `SHE_DSH_PATCH_FILES`，不再硬编码 `--profile acp`；`SHE_DSH_PROFILE=acp-minimal` 作为 launcher 别名映射到 `acp` + SHE minimal overlay（dsh 自定义 profile 不会自动继承 acp 模板）；
- 修正 `e2e-runtime-sidecars.mjs` 的 dsh ACP worker 镜像名、启动命令和 sidecar 路径；
- 修正 `e2e-dsh-model-proxy.mjs` 对当前 model-proxy route endpoint 的断言；
- 第三方声明生成器跳过 `.tmp*` / `artifacts` 等本地目录，只统计 SHE workspace 直接依赖，并更新 dsh sandbox 组件版本。

### Removed

- 下线 `dsh-web` / `dsh-web-service` sandbox recipe；
- 移除 `dsh-web-service`、pnpm 辅助安装和 `dshPlugins` / `auxiliaryPackages` recipe 生成逻辑；
- 移除 `DshWebClient` / `DshWebAgentAdapter` 和 control-plane dsh HTTP runtime 分支；
- 移除 PWA、当前文档和第三方声明中的 dsh-web 入口，历史文档增加废弃说明。

### Added

- `docs/20261215-任务-dsh-0.3.0升级与dsh-web下线.md`；
- `docs/20261215-协同检查-feishu4dsh-dsh-0.3.0升级.md`；
- dsh ACP `acp-minimal` overlay（`packages/adapters/agent-dsh/dsh-profile/acp-minimal.cordis.patch.yml`）：最小模型面（持久 shell + 宿主自动压缩 + SHE persona），worker 镜像内置，`SHE_DSH_PROFILE=acp-minimal` 启用；
- PWA/Companion 新增 `dsh-acp-minimal` agent recipe 与 `scripts/build-dsh-acp-minimal-worker-image.sh`：独立 minimal worker 镜像与 `she-dsh-acp-minimal-start` launcher，推荐顺序 opencode → dsh-acp → dsh-acp-minimal → qwen-code-0；
- dsh ACP sidecar 支持同一进程内 standard/minimal 双后端路由：`agentPreset` 随 Session 创建传递并在重启后按 session store 恢复；新增 `session.agent-preset` runtime capability；
- SHE 协议/control-plane 新增 `agentPreset`：`AgentInstanceView` / `UpdateAgentRegistrationRequest` / `AgentSessionSpec` / runtime session，PWA Agents 诊断面板可设置 dsh Agent 的默认模式（仅影响新建会话）；
- 新增逐会话与 Connector 级 dsh 模式入口：`SubmitTaskRequest.agentPreset` / `CreateAgentSessionRequest.agentPreset` 在新建 SHE AgentSession 时固定模式并写入 metadata，`TaskRunner` 首次创建 runtime session 时优先使用该值；复用/恢复已有 Session 不覆盖；
- 新增 `ConnectorInstanceView.agentPreset` 默认模式（Gateway 面板可编辑，仅允许绑定 long-lived dsh ACP Agent 的 Connector），普通消息与 `/session new` 在新建 Session 时按 `Session 显式 > Connector 默认 > Agent 默认 > Runtime 默认` 生效；
- Gateway 新增 `/mode` 命令：查看当前 Session / Connector / Agent 模式，owner 可用 `/mode standard|minimal|default` 设置或清除当前 Connector 的新会话默认模式；
- PWA Chat 新建 Session 时显示 dsh 模式选择（跟随 Agent 默认 / standard / minimal），Session 选择器展示已固定模式；
- `scripts/e2e-runtime-sidecars.mjs` 增加 sidecar 重启后的 mixed-mode 恢复探针，验证 minimal/standard 会话在重启后仍按原模式恢复并保持各自工具面；
- dsh ACP 诊断新增 `agent-preset` 检查与 `info.agentPresets`，旧侧车未宣告 `session.agent-preset` 时明确 warn，避免模式设置被静默忽略；
- 两个 dsh ACP worker 镜像均固化 `SHE_DSH_DEFAULT_MODE` 与 `SHE_DSH_MINIMAL_PATCH_PATH`（`dsh-acp` 默认 standard，`dsh-acp-minimal` 默认 minimal）；
- `docs/20261216-设计-acp-minimal-profile.md`。

### Verification

```text
pnpm build                                                   ✓
pnpm typecheck                                               ✓
vitest                                                        ✓ 181 files / 889 tests
pnpm notices:check                                           ✓
pnpm security:check                                          ✓
dsh 0.3.0-rc.2 image build + smoke                           ✓ (Node 24.23.0)
pnpm e2e:dsh-model-proxy                                     ✓
dsh-acp worker build + real-Docker runtime-sidecars E2E      ✓
  (prompt / Team MCP bridge / cancel / restart resume / mixed-mode restart recovery)
```

## 0.8.26-dev.1 (2026-12-15)

**复核 User Connector 与 Coordinator 能力判断**

### Changed

- 将 `hasEffectiveCoordinatorCapability()` 提升到 `@she/protocol`，control-plane 与 PWA 共用；
- Workspace 内剩余 `canCoordinate` / `teamToolsPolicy` 校验统一改为有效能力判断；
- Conversation Entry Route 的 `team-coordinator` 模式与 owner entry route 运行时复验同步收敛；
- Teams / Conversation Route / TeamAuthorization 的 Coordinator 候选统一使用有效能力；
- Gateway User Connector 下拉显示 effective team tools 与 direct/coordinator 判定；
- Sandbox 卡片将原始 `teamToolsPolicy` 明确标记为策略字段，避免误读为有效 Team 能力；
- 修正残留的 Owner/Coordinator、User Worker Team 工具文案；
- 增加 legacy Agent worker 角色校验，保持 PWA 与后端一致。

### Verification

```text
pnpm typecheck                    ✓
pnpm test                         ✓ 179 files / 865 tests
notices:check                     ✓
release hygiene                   ✓
```

## 0.8.25-dev.1 (2026-12-15)

**修复 User Connector 将 dsh-web 误判为 Coordinator**

### Fixed

- User Connector / external user 绑定能力校验改为使用有效能力
  `canCoordinate || teamTools=full`，不再把 `teamToolsPolicy=coordinator`
  单独当成协调能力；
- 修复旧 dsh-web Sandbox 因无显式 Team 策略、兼容回退为
  `teamToolsPolicy=coordinator` 后无法保存为 User Connector Direct Worker 的问题；
- Connector Registry、GatewayPrincipalResolver、UserAgentGrantService 与 PWA
  保存校验统一使用同一有效能力判断；
- 新增 `hasEffectiveCoordinatorCapability()` 与 dsh-web 回归测试；
- 新增修复记录 `docs/20261215-修复-UserConnector能力校验误判.md`。

### Verification

```text
pnpm typecheck                    ✓
pnpm test                         ✓ 179 files / 865 tests
notices:check                     ✓
release hygiene                   ✓
```

## 0.8.24-dev.1 (2026-12-15)

**Connector 入口与 Team Coordinator 职责拆分**

### Changed

- Team Coordinator 收敛为 TeamGroup 级唯一权威：`TeamLeadGrant` 创建时要求 `canCoordinate=true` 且 `teamTools=full`，并拒绝同一 Team 的第二个 active Coordinator；
- Teams 成员页只允许具备协调能力的成员被设为 Coordinator，页面文案明确它不是 Connector 的消息入口；
- Gateway owner connector 的 Agent 选择改为 **Entry Agent（入口 Agent）**，只要求 `canBeEntry`，不再强制 `canCoordinate`；
- Gateway 只读展示 Connector 所绑定 Team 的当前 Coordinator，编辑入口保留在 Teams；
- `team-coordinator` Conversation Entry Route 必须指向当前 Team Coordinator，否则后端拒绝；
- `/connect` 成为 owner 切换当前会话入口 Agent 的标准命令；`/agent <id>` 保留兼容别名但不再直接修改另一套路由，`/agent new <id>` 作为新建 AgentSession 的高级路径；
- 旧版 owner/user 混合 Connector 仅保留已有配置兼容，PWA 不再允许新建；
- Owner Connector 保存时排除被 user 独占绑定的 Agent，并校验 `canBeEntry`；
- 新增任务记录 `docs/20261215-修复-Connector入口与Team-Coordinator职责拆分.md`。

### Verification

```text
pnpm typecheck                    ✓
pnpm test                         ✓ 179 files / 863 tests
notices:check                     ✓
release hygiene                   ✓
```

## 0.8.23-dev.1 (2026-12-15)

**修复旧 Worker Agent 的 Team 工具兼容策略**

### Fixed

- 无显式 `teamToolsPolicy` 的旧 Sandbox 现在按 `agentRole` 兼容推导：
  - `worker` → `teamToolsPolicy=worker`（`teamTools=readonly`，`canCoordinate=false`）；
  - `secretary` / `custom` → `teamToolsPolicy=coordinator`（保持旧行为）；
- 修复已有 Worker Agent 在 User Connector 的 Agent 下拉中仍被当成 Coordinator 而不可选的问题；
- 新增 AgentRuntimeManager 回归测试，覆盖旧 worker sandbox 无策略字段的升级场景。

### Verification

```text
pnpm typecheck                    ✓
pnpm test                         ✓ 179 files / 860 tests
notices:check                     ✓
release hygiene                   ✓
```

## 0.8.22-dev.1 (2026-12-15)

**Team 工具分级与 Worker→Coordinator 协作**

### Changed

- Sandbox/Agent 新增 `teamToolsPolicy: none | worker | coordinator`；
- `teamToolsPolicy` 与 `canCoordinate` 解耦：
  - worker：可回复 Coordinator、读取自己的消息和任务，不能协调或委派；
  - coordinator：完整 Team MCP；
  - none：不注入 `team_*`；
- User Connector 允许绑定 `teamToolsPolicy=worker` 的 Direct Worker Agent；
- PWA Sandbox 创建表单增加 Team 工具策略，Agent 能力矩阵与 Sandbox 卡片显示策略；
- Broker 持久化并校验 Team 工具策略，control-plane 按策略决定是否注入 hostTools/teamTools；
- 新增 `team_escalate_to_coordinator` 与 `user.escalation` 消息，用于 User-origin 请求升级到 Coordinator；
- Worker 仍然禁止 Worker→Worker、群发、委派、取消、联邦消息和审批决定；
- 限制 `team_list_members` 仅 Coordinator 可用，避免 User Worker 泄露完整团队名单；
- 新增任务单 `docs/20261215-任务-Team工具分级与Worker-Coordinator协作.md`。

### Verification

```text
pnpm typecheck                    ✓
pnpm test                         ✓ 179 files / 859 tests
notices:check                     ✓
release hygiene                   ✓
```

## 0.8.21-dev.1 (2026-12-14)

**Connector 访问模型简化、Owner/User 分层与术语统一**

### Changed

- Connector 增加 `accessRole` / `accessMode` / `allowedPlatformUserIds`：
  - Owner Connector：`owner-only`，固定绑定 Coordinator Agent；
  - User Connector：`allowlist` 或显式 `open`，固定绑定无 Team 工具的 Direct Worker Agent；
  - 旧版 `ownerPlatformUserId + allowUserAccess` 保留 `legacy-grant` 兼容路径。
- PWA Gateway 普通界面移除 UserAgentGrant 创建入口，改为 Connector 类型、访问名单和默认 Agent 配置；
- Conversation Entry Route 降级为“高级：会话入口路由（可选）”，普通场景不再要求填写 conversationId；
- user 会话 Topic/Session key 加入 `connector + platform user + conversation`，避免多个 user 共用同一平台会话时上下文串台；
- 用户可见术语统一为 Team / Owner / User / Coordinator Agent / Worker Agent；
- 移除“全局只能有一个 Connector 声明 ownerPlatformUserId”的限制，允许同一 owner 使用多个项目 Bot；
- 新增任务单 `docs/20261214-任务-Connector访问模型简化与术语统一.md`。

### Verification

```text
pnpm typecheck                    ✓
pnpm test                         ✓ 179 files / 855 tests
notices:check                     ✓
release hygiene                   ✓
```

## 0.8.20-dev.1 (2026-12-13)

**全功能 dev 基线整合：能力矩阵、Entry Route、UserAgentGrant、Group 备份与 ACP runtime**

### Added

- 合入 Approval/Task 线的 Agent 能力矩阵、Conversation Entry Route、Owner/User Gateway、UserAgentGrant 与 Authorizations 工作台；
- 合入 Group Backup 线：百度网盘 PCS/OAuth、客户端加密、catalog、上传/下载、远端恢复、backup hold 与用户批准 restore；
- 合入 ACP runtime 线：dsh/Qwen 并发 session、共享 Agent transport、Team MCP server 与 Work Scheduler；
- 合入 PWA 路由级动态加载、Teams 组件拆分与布局压力门禁；
- feishu4dsh 固定到已验证 `0.27.3`，`@she/client` 目标版本提升到 `0.1.4`。

### Fixed

- 修复不同集成线重复使用 SQLite schema version 22/23 导致旧数据库升级后缺少 `user_agent_grants`、`conversation_routes` 结构不兼容的问题；新增条件修复迁移 v24；
- 本地 companion/run-core 为 PWA 审批动作显式注入 `SHE_APPROVAL_PRINCIPAL_ID=pwa:local-user`；connector 签名 actor 断言仍优先且无效断言继续 fail-closed；
- 移除 Teams 成员卡中与“能力”tab 重复的紧凑能力矩阵；成员页只保留成员关系与 Coordinator 操作；
- PWA 内 Conversation Entry Routes / UserAgentGrant 读写与新协议类型对齐。

## 0.8.18-dev.5 (2026-12-11)

**共享 Agent transport、PWA 版式压力门禁与构建模板统一**

- 提取共享 Team MCP server，统一 dsh / Qwen / OpenCode 的 JSON-RPC、鉴权、tool call 和 `_meta` 处理；
- 提取共享 ACP transport、event queue、concurrency limiter、permission 与 session-update 映射；
- PWA 页面改为路由级动态加载，`TeamsPage` 和 `ChatPage` 拆出消息渲染组件；
- PWA 全局轮询与页面刷新增加 in-flight GET 去重，避免重复 API 请求；
- layout smoke 默认使用 mock API 大文本/长 ID 数据，并增加 renderer exception 检查；
- 修复 Teams 长错误、Workspace 授权卡、长 sandbox pill 在窄屏下的页面级横向溢出；
- 统一 dsh/Qwen runtime-worker 独立构建脚本与 Companion canonical Dockerfile；
- CI 上传 PWA layout screenshots artifact；
- Qwen `daemon-http` 标记为兼容路径并输出 deprecated warning；
- 新增多轮审核记录与 Qwen daemon-http 维护策略文档；
- 本地门禁：tsc ✓，vitest 170 files / 824 tests ✓，vue-tsc ✓，PWA mock layout 120/120 ✓，release hygiene ✓。

## 0.8.18-dev.4 (2026-12-11)

**全项目审核、诊断去敏与发布卫生门禁**

- 新增共享 `redactSensitiveText`，对诊断中的 Bearer、token、password、secret、URL userinfo 与已知 Session token 脱敏；
- dsh ACP、Qwen ACP 和 Qwen HTTP backend 的进程 stderr / 错误消息在进入诊断前统一脱敏；
- 新增 `scripts/check-release-hygiene.mjs`，扫描 tracked source、core/companion 解包目录和 dev manifests；
- CI 增加 `pnpm security:check`，dev release 构建在打包后、上传前 fail closed；
- 清理文档示例 provider key 与开发者绝对路径；
- 重新生成 `THIRD_PARTY_NOTICES.md`（11 direct / 84 transitive / 9 sandbox components）；
- 新增全项目审核记录 `docs/CODE-AUDIT-2026-12-11-FULL-PROJECT.md`；
- 本地门禁：tsc ✓，vitest 163 files / 798 tests ✓，vue-tsc ✓，release hygiene ✓，notices check ✓。

## 0.8.18-dev.3 (2026-12-11)

**Qwen Code 0 ACP 多 Session 并行**

- Qwen Code 0 生产 sidecar 切换为长驻 `qwen --acp`，保留 `SHE_QWEN_CODE0_BACKEND=daemon-http` 兼容路径；
- 每个 ACP Session 生成独立 Team MCP token，并注入 `session/new` / `session/load` 的 `mcpServers.headers`；
- Team MCP server 按 token 路由到绑定 Session 的 active prompt，非法/未绑定 token fail closed；
- 移除 ACP sidecar 跨 Session 全局串行，改为 `SHE_QWEN_CODE0_MAX_CONCURRENT_PROMPTS`（默认 2，设 1 回退串行）；
- 同一 Session 继续只允许一个 active prompt；resume 轮换 token，dispose/close/进程退出撤销 token；
- control-plane 增加 Qwen `prompt-concurrency` 诊断；
- 新增真实 Docker E2E：Team MCP bridge、cancel、restart resume 与双 Session 并发；
- 本地门禁：tsc ✓，vitest 162 files / 796 tests ✓，vue-tsc ✓，qwen sidecar asset build/check ✓。

## 0.8.18-dev.2 (2026-12-11)

**dsh ACP 多 Session 并行与 session-scoped Team MCP**

- 每个 dsh ACP Session 使用独立随机 Bearer token，并在 `session/new` / `session/resume` 的 `mcpServers` 中注入；
- Team MCP server 按 token 路由到绑定的 Session active prompt，初始化阶段支持 pending token；
- 移除全局 dsh ACP prompt 串行锁，改为 `SHE_DSH_MAX_CONCURRENT_PROMPTS` 并发槽（默认 2，设 1 回退串行）；
- 同一 Session 仍保持一次仅一个 active prompt；
- 声明 `prompt.concurrent`，control-plane 新增 `prompt-concurrency` 诊断；
- 新增并发 Session、token 路由、resume token 轮换与串行回退回归测试；
- 本地门禁：tsc ✓，vitest 161 files / 790 tests ✓，vue-tsc ✓，dsh-acp sidecar asset build/check ✓。

## 0.8.18-dev.1 (2026-12-11)

**dsh ACP 优先、Team 命令与 Gateway Session 接口**

- `/help` 改为按功能分类，并为每条命令生成独立文本块，修复钉钉文本降级吞换行；
- 新增 `/agent` / `/model agent` 无参数 TeamGroup 成员与模型列表，同时保留原有 Agent 切换和跨 Agent 模型设置语义；
- 新增 `/session`、`/session new`、`/new`、`/session use`、`/session resume`，通过 ConversationRouteService 更新当前会话 active session；
- `/submit` 接入共享 TaskSubmissionService，与普通消息统一复用 session；
- TaskRunner 支持只读 TeamGroup prompt context，不污染用户消息与 transcript；
- dsh-web runtime 诊断显式标记 host-mediated Team MCP 不可用；
- 新增 dsh ACP sidecar PWA recipe，推荐顺序调整为 OpenCode → dsh ACP → Qwen Code 0；
- dsh model-proxy 配置增加 `acp` profile，真实 provider key 留在宿主；
- 新增 dsh-acp runtime-worker sidecar 资产构建与 launcher；
- 本地门禁：tsc ✓，vitest 161 files / 789 tests ✓，vue-tsc ✓。

## 0.8.17-dev.6 (2026-12-11)

**ApprovalGrant shell 网络范围加固**

- `shellUsesNetwork` 从只看首 token 改为扫描整个命令的 token；
- 覆盖 `env nc`、显式路径工具等绕过首 token 判断的形式；
- 增加 shell 网络范围回归断言；
- connector 0.27.3 pin 与 client/protocol 双版本校验保持；
- 本地门禁：tsc ✓，vitest 161 files / 784 tests ✓，vue-tsc ✓，vite build ✓。

## 0.8.17-dev.5 (2026-12-11)

**feishu4dsh connector 0.27.3 接入**

- 确认 `connector-v0.27.3` 发布物包含 `lib/`，gateway 入口可运行；
- pin connector 0.27.3，SHA-256 `34060ccd...`；
- pin `@she/client 0.1.4`、`@she/protocol 0.1.3`；
- companion 同时校验 client/protocol 实际解析版本，并清理 connector 内旧的 nested client/protocol；
- PWA Gateway 面板展示 @she/client 与 @she/protocol 实际版本/目标版本；
- 完成 clean prefix npm 安装验证：两个 gateway 均输出 0.27.3；
- 本地门禁：tsc ✓，vitest 161 files / 784 tests ✓，vue-tsc ✓，vite build ✓。

## 0.8.17-dev.4 (2026-12-11)

**继续全项目审核收口**

- Group Restore signed actor 能力补齐到 `@she/client`，approve/reject 可发送 HMAC actor headers；
- Leader ApprovalGrant 增加 shell 网络命令的 allowNetwork 检查，避免 curl/wget/ssh/git fetch 绕过网络范围；
- Backup snapshot 校验改为流式 SHA-256，避免大对象读入内存；
- Connector envFile 绝对路径和包含关系改为跨平台 `path.isAbsolute`/`relative`，读取时拒绝 symlink；
- 增加 signed restore actor、shell network scope 回归测试；
- feishu4dsh connector 0.27.2 复核记录保持：当前 tarball 缺少 `lib/`，暂不 pin；
- 本地门禁：tsc ✓，vitest 161 files / 782 tests ✓，vue-tsc ✓，vite build ✓。

## 0.8.17-dev.3 (2026-12-11)

**集中测试风险收口**

- 新增 WorkTask 执行幂等服务：并发首次执行共享幂等键，`needs_attention` 重跑使用独立重试键，活跃 Agent Task 存在时拒绝重复提交；
- 修复 Group Restore approve/reject 的本地 header 身份信任问题，统一复用 approval principal resolver 和 signed actor HMAC，未配置或非 user principal 时 fail closed；
- 增加 WorkTask 幂等/活跃执行负例和 Group Restore 路由身份负例测试；
- 复核 feishu4dsh connector 0.27.2 release：发现 tarball 缺少 `lib/` 入口且 checksum 文件引用临时绝对路径，暂不纳入 pinned allowlist；
- 本地门禁：tsc ✓，vitest 161 files / 780 tests ✓，vue-tsc ✓，vite build ✓。

## 0.8.17-dev.2 (2026-12-11)

**全项目审核修复与集中测试基线**

- 修复 ApprovalGrant 多 Grant 场景下只尝试第一个候选、导致有效 Grant 被忽略的问题；
- 修复并发审批可能突破 ApprovalGrant `maxUses` 的竞态；
- 审批解析失败时按 approvalId 幂等释放预留的 Grant 使用次数；
- AgentRun `outputMessageIds` 改为写入 EventStore 的真实持久事件 ID；
- 增加 ApprovalGrant 并发/失败回滚/Grant 选择和 AgentRun 审计 ID 回归测试；
- 本地门禁：tsc ✓，vitest 159 files / 773 tests ✓，vue-tsc ✓，vite build ✓。

## 0.8.17-dev.1 (2026-12-11)

**审批/任务线 + Group 备份线全功能整合**

- 将 `integration/approval-task-phase1` 全部功能合并到最新 dev 基线；
- 保留最新 dev 的 Agent model、conversation route、TeamLeadGrant、agent work scheduler 等能力；
- 合并 Approval/Task 与 Group Backup 的 protocol、client、control-plane、PWA、CLI、Team tools 和 SQLite migrations；
- SQLite migrations 统一为连续 v20-v23；
- 本地门禁：tsc ✓，vitest 159 files / 770 tests ✓，vue-tsc ✓，vite build ✓；
- core bundle smoke / companion bundle verify ✓。

## 0.8.16-dev.1 (2026-12-10)

**Group 工作区备份（百度网盘）Phase 1 收尾**

- 合入独立 Group backup 线到最新 dev 基线；
- 新增 Baidu PCS/OAuth、客户端加密、catalog、manifest、上传/下载和远端恢复；
- 新增 control-plane API、CLI、PWA、Gateway 命令和 Leader Team tools；
- 新增 WorkerDataLease backupHold 与用户批准 restore；
- 修复下载大小校验、restore pathPrefix、SQLite reopen、restore actor 权限等问题；
- 本地门禁：tsc ✓，vitest 111 files / 570 tests ✓，vue-tsc ✓，vite build ✓。

# Changelog

All notable changes to SHE are documented here.

## [Unreleased]

### Added

- Qwen Code 0 sidecar is available from the PWA sandbox Runtime list on the 0.8.14 dev line; the latest runtime image manifest points at the rootless-home-compatible worker image.

- Added ConversationRoute as the SHE-owned conversation-to-Agent/session routing layer, including SQLite v20 persistence, route audit events, Gateway `/agent <id>` and `/agent new <id>` commands, `/submit` route write-back, client/CLI APIs, and Connector Group/default-Agent ownership (`groupId`, `defaultAgentId`, `ownerActorId`) with legacy `agentId` compatibility.
- Added dynamic Flat Team coordination: task-tree `rootTaskId`/`coordinatorAgentId`, scoped `TeamLeadGrant` authorization and revocation, task coordinator inheritance, Team MCP authorization by task/lead grant, generic AgentGroup membership, and Federation coordinator resolution without permanent global Secretary/Worker roles.
- Added per-Agent work scheduling with configurable concurrency, reservation before claim, queued-task visibility, `agent.work.*` events, SQLite active-task counts for cross-process limits, `/v1/agents/:id/work` and `/v1/agents/:id/tasks`, plus PWA workload and concurrency controls.
- Added unified model control for Agent defaults, AgentSession overrides, and AgentGroup batch updates through shared catalog-validated APIs, Gateway `/model agent`, CLI `agent models`/`session model`, and PWA Agents/Chat/Teams controls.
- Added legacy Flat Team migration for TeamGroup Secretaries to initial TeamLeadGrants and compatibility fallbacks for historical tasks and Connectors.

- Exposed Qwen Code 0 sidecar as a first-class PWA sandbox recipe (`qwen-code-0`) after the validated OpenCode/dsh recipes, with runtime-worker image build support, `/v1/health` endpoint discovery, model discovery, session resume, and Streamable HTTP Team MCP tools.
- Added a companion runtime-worker image builder that packages the reviewed Qwen Code 0 daemon launcher and SHE runtime sidecar into `she-agent-qwen-code-0:<version>` with verifiable `she.agent.*` provenance labels.
- Routed `qwen-code-0` through the reviewed Qwen 0.x model-proxy provider config writer and treated egress-proxy as a managed host-credential boundary.

### Fixed

- Fixed the PWA update center so “检查全部更新” also populates the App Shell/Core install actions, and so an unsupervised Companion shows an explicit explanation instead of silently hiding the update action.
- Released the update-detection repair as a new minor dev line (`0.8.15-dev.1` / `0.4.12-dev.1`) so older same-line dev clients whose `0.8.14-dev.N` comparator ignored prerelease suffixes can still see the numeric minor bump and upgrade.
- Fixed same-line dev version upgrades: semver comparison now honors prerelease identifiers, so `0.8.13-dev.1 → 0.8.13-dev.2` and `0.4.11-dev.1 → 0.4.11-dev.2` are detected even when the running process has no `SHE_BUILD_ID`.
- Fixed Qwen Code 0 prompt responses being dropped: real `qwen serve` nests ACP updates under `data.update`, while the sidecar only read `data`, so task turns completed with no text or report. The parser now accepts both the real nested envelope and the legacy direct shape, and Docker E2E asserts non-empty `text-delta` events.
- Fixed runtime P0 findings found by real-Docker E2E: long prompt streams no longer inherit the 60-second control-request timeout; OpenCode Unix-socket transport streams NDJSON instead of buffering Team MCP round-trips; Qwen advertises host-mediated tools only after MCP registration succeeds; runtime model overrides are applied before each prompt turn; dsh persists non-secret session metadata and resumes after ACP/sidecar restarts; local Team MCP endpoints require per-sidecar bearer tokens.
- Fixed runtime-worker sandboxes on rootless Docker: the Qwen Code 0 worker image no longer switches to UID 1000, because the broker's persistent `/home/agent` bind mount is visible as root-owned inside the container. The previous image exited after the Qwen daemon could not read `~/.qwen/settings.json`, which surfaced as `Qwen Code 0 sidecar is unavailable: fetch failed`.
- Fixed the Agent diagnostics model selector falsely instructing every runtime to configure OpenCode provider/auth when model discovery is unavailable; the hint now reflects the runtime diagnosis.
- Fixed OpenCode Team MCP visibility by registering the sidecar Team MCP server before session creation with `codemode:false`, and fixed Qwen daemon MCP registration by supplying the ACP client id, using Streamable HTTP `httpUrl`, and answering MCP prompt/resource capability probes.
- Fixed companion-managed connector restart loops on `EADDRINUSE` in companion 0.8.10: before spawning, companion now probes the connector status endpoint, reclaims a stale same-connector process holding the loopback port, and fails closed with a clear conflict when another connector or process owns the port. This prevents repeated 2-second restarts when an orphaned DingTalk gateway still listens on `127.0.0.1:9190`.

- Pinned feishu4dsh connector upgraded to 0.26.3 with DingTalk durable inbound spool/ACK ordering, per-conversation FIFO, TTL-bounded sessionWebhook targets, send retries/long-text splitting, enterprise-robot file delivery with Markdown→DOCX conversion, and Node HTTPS + curl fallback for text replies with expanded network cause diagnostics. Companion 0.8.9 embeds the new connector.

### Added

- Added the unified SHE Agent Runtime WebService foundation (`@she/agent-runtime`): negotiated `she-agent-runtime.v1` sessions, NDJSON prompt streams, host-mediated tool request/reply, interaction routing, runtime sidecars, and conformance coverage.
- Completed production runtime sidecar integration for OpenCode, Qwen Code 0, dsh, and Qoder: unified drivers, worker entrypoints, prebuilt worker images, Docker build scripts, and runtime image manifests. OpenCode registers Flat Team MCP as a remote server before session creation; Qwen registers Streamable HTTP MCP and supports its deferred `tool_search`/`tool_call` bridge; dsh uses the ACP backend; Qoder keeps the legacy bridge as a migration fallback.
- Added Flat Team MCP tool definitions shared by Qoder, OpenCode, Qwen, and dsh, covering team context, member/message operations, task delegation, child-result lookup, and cancellation with host-mediated actor/session scoping.
- Added real-Docker runtime E2E coverage for prompt, Team MCP round-trip, cancel, sidecar restart + resume, and Team MCP after restart across OpenCode, Qwen Code 0, and dsh. Qoder is skipped when its image is absent.
- Added AgentGroup and public worker grant foundations: secretary/worker groups, role-checked membership, single scheduling group per worker, shared public worker pools, explicit worker grants, SQLite v11 persistence, control-plane management APIs, and audit events. Task routing and public-pool execution remain follow-up slices.
- Added private WorkerGroup task routing: explicit Agent/WorkerGroup task targets, required capability matching, deterministic least-queue/last-assigned worker selection with member weights, persisted targetGroupId routing audit, and `task.worker_selected` events.
- Added mixed-role TeamGroups and same-group Secretary/Worker coordination: TeamGroup membership for Secretary and Worker roles, durable `coordination.request/response/notice` delivery with direct-agent and group fanout, per-recipient idempotency/delivery state, Worker→Worker rejection, recipient group audit references, and a `/v1/coordinations` API. Public worker pools remain deferred.
- Added the PWA Teams workspace: TeamGroup creation, Secretary/Worker member management, group/direct coordination sending, recipient-group communication filtering, and a recent TeamGroup message timeline. Public worker pools remain deferred.
- Added TeamGroup lifecycle and management audit: reversible archive/restore with actor and reason, SQLite v16 archive metadata, `GET /v1/agent-groups/:id/audit`, actor-aware create/member/archive events, PWA archive/restore controls and an audit timeline, plus a coordination-to-mailbox delivery integration test.
- Added coordination message inspection and recovery: full `GET /v1/communications/:id` detail, delivery diagnostics in list views, bounded manual requeue for dead-letter/failed messages via `POST /v1/communications/:id/requeue`, plus PWA state filtering, expandable message details, error/attempt display, and retry controls.
- Added TeamGroup → Topic association: SQLite v17 `topic_id`, validated active-Topic linking for team groups only, create/update API support, Topic-scoped coordination session resolution with explicit mismatch rejection, and PWA Topic selection/editing for TeamGroups.
- Added Qoder Team MCP tools for the small-team communication MVP: six host-mediated `she_team` tools (`team_context`, member/message list/get, send, reply), coordination reply threads with `parentMessageId`, actor-scoped TeamToolService policy and audit events, a Qoder bridge `tool-request` NDJSON/reply protocol, Qoder adapter/control-plane wiring, and end-to-end MCP→Coordination→Communication tests.
- Completed the small-team MCP communication MVP hardening slice: per-agent message-rate, text-size and worker-fanout limits; Team MCP tool events integrated into Group audit; PWA Teams timeline grouped by coordination thread with parent/reply context and tool-audit details.
- Added Team Task Delegation MVP-1: `team_delegate_task`, `team_get_task`, `team_read_result` and `team_cancel_child_task` MCP tools; child Task `teamGroupId`/`delegationDepth` SQLite v18 fields; host-bound creator/session ownership; depth-1 enforcement; Secretary-scoped reads/cancellation; PWA TeamGroup task list; and task-id audit linkage.
- Added Secretary↔Secretary Team federation MVP-2: auditable directional federation links, SQLite v19 link and sender-group persistence, federation link/message APIs, Secretary-only cross-team messaging with allowed-kind and target-session checks, MCP `team_send_federated_message` plus automatic federated replies, and PWA federation link management.
- Hardened the Team MVP invariants and tests: one Secretary and at most three Workers per TeamGroup, federation links require a unique Secretary on both sides, PWA thread grouping extracted into a tested pure helper, and additional federation/topic/session validation.
- Added Phase 4 deferred communication delivery: `deferred` inbox state, `DeferredCommunicationWorker` session binding, `CommunicationService.activateDeferred()`, deferred fallback for TeamToolService and federated messages, new deferred/activated audit events, and PWA deferred-state filtering.
- Added Phase 5 deferred-delivery operations: 24-hour deferred TTL with expiry audit, worker activation/expiry counters and status API, and a PWA deferred-delivery status panel.
- Added Provider Route model catalogs to Model Access: each host API key can store a base URL, non-secret headers, discovered/manual model catalog, allowed subset, and per-model effort levels; refresh-model and metadata-only update APIs keep the provider secret host-only.
- Added multi-route model-proxy sandboxes: one sidecar multiplexes up to 16 credential routes by route-prefixed paths, with one capability per route; DSH and OpenCode config writers generate one provider per route with explicit model lists.
- Added SHE-controlled `/model`, `/model <provider>/<model>`, and `/model effort <level>` command semantics; DSH web sessions use live model switching where supported, while other runtimes persist the next-session default and report that limitation.
- Added route-aware Agent model diagnostics and PWA model selection, including routeId/effort metadata for cross-provider switching.
- Fixed egress-proxy sandboxes to participate in the same just-in-time model-proxy capability renewal path as model-proxy sandboxes.
- Fixed the sandbox Agent ID field being editable while an Agent recipe silently overrode it; recipe-derived IDs are now read-only and the effective routable ID is shown.
- Upgraded the pinned feishu4dsh connector to `0.26.0`, including SHE task progress folding for Feishu/DingTalk, persisted TaskFold state, DingTalk compact progress output, and `@she/protocol` 0.1.2; added `FEISHU4DSH_TASK_STATE_DIR` / `DINGTALK4DSH_TASK_STATE_DIR` to companion-managed env files.
- Companion release bundles now embed the latest verified feishu4dsh connector tarballs; installs prefer bundled assets, then the Pages mirror, then GitHub Release. This removes the large connector download from the user-facing install path.
- Added a read-only feishu4dsh upstream latest-release check in the Gateway installer. The PWA now distinguishes `up_to_date`, `newer_verified`, and `newer_unverified`; unverified upstream versions are surfaced but never auto-installed.
- Removed the legacy SecretaryRoute editor from the Gateway page; Connector-bound Secretary Agent routing is now the only maintained configuration path in PWA, while the old backend route remains read-only compatibility for existing installations.
- Added explicit feishu4dsh connector release policy: `latest` means latest SHE-verified pinned release (`0.26.0`), with immutable tarball/SHA-256 entries and no runtime tracking of mutable upstream tags.
- Sped up feishu4dsh connector installs with same-version fast path, persistent tarball and npm caches, parallel asset downloads, and `npm --prefer-offline`.
- Added first-phase DingTalk connector support to the existing connector/Secretary-Agent integration: PWA can create Feishu or DingTalk connectors, companion writes/channels DingTalk 0600 env files and validates both `feishu4dsh-gateway` and `dingtalk4dsh-gateway`, DingTalk uses the dedicated connector→Secretary-Agent route, and the Gateway page exposes DingTalk transport/status; text/Markdown only pending real-device validation.
- Added the gateway.v1 task-progress folding contract for feishu4dsh: frozen progress stage names, explicit `task.failed.outcome`/`terminal` semantics, artifact `kind/caption/final` metadata with real `topicId`, and all-task-event golden fixtures; `@she/protocol` is now `0.1.2`.
- Added per-session and per-topic Chat history clearing via transcript clear boundaries (`historyClearedAt`), preserving immutable Task/Event/Artifact audit history; Chat now opens at the latest message, follows live updates while near the bottom, and offers a jump-to-latest control when the user scrolls up to read history.
- Added topic-centric multi-AgentSession Chat: color-coded session switcher, isolated server-side session transcripts, per-session concurrency guidance, durable `task.user_message` events, unread routing for background sessions, Tasks/Events merged into a History workspace, and OpenCode interactive question/form forwarding with `interaction.requested` events plus reply API. Also fixed stale reused-session outcomes that prematurely completed OpenCode turns before the new prompt or question appeared.
- Added Unix socket path-budget hardening and deterministic short-path fallbacks for Agent HTTP tunnels and control/broker/model-proxy runtime sockets, with real-Docker long-dataRoot verification; hardened model-proxy path-prefix matching so `/v1` cannot authorize `/v1evil`. Global audit recorded in `docs/CODE-AUDIT-2026-12-02.md`.
- Added dsh headless model-proxy support: comment-preserving YAML merge of `llm-pi-ai.providers.she-proxy` and a managed default model without replacing user providers, dsh diagnostics for the profile patch, a real-Docker `dsh --profile headless` smoke through the sidecar, and main-container `/tmp` exec support required by dsh's native-addon loader.
- Added prebuilt Agent image identity pinning: content-addressed `expectedImageId`, optional repository `expectedImageDigest`, recipe/version label validation, broker `agentImage.compatible/issues` results, sandbox-level image version binding in `SandboxView`, and PWA creation/recreate pinning windows.
- Added sandbox diagnostics and safe repair APIs: container/image/home/network/sidecar/capability/token drift checks, one-click repair for stopped containers, missing sidecars and missing capability tokens, plus a PWA diagnostics panel.
- Added explicit sandbox container-log diagnostics through broker `GET /v1/sandboxes/:name/logs`, client/PWA APIs, and a Sandbox card log panel; logs are displayed locally only and are not persisted to events/artifacts/audit.
- The agent-image builder now verifies the built image with a no-network throwaway container and logs the image ID; the Sandboxes form also exposes a direct “check current image Agent” diagnostic.
- The Sandboxes create flow now auto-builds the local preinstalled-Agent image when the user checks “preinstalled Agent” but the selected image is still the recipe base, then re-runs the broker binary check before creation.
- Added companion `agent-image-build` action for both egress and model-proxy recipe sandboxes, allowing bootstrap-independent local preinstalled-Agent images.
- Added companion `agent-image-build` job and a Sandboxes UI action that builds a local preinstalled-Agent image from the selected recipe/base image, with streamed build logs and automatic switch to preinstalled-Agent mode.
- Derived agent registry now deletes persisted sandbox agent registrations once the corresponding sandbox disappears from a successful broker listing, while retaining them when the broker is unavailable; Agents page refreshes the registry every 30 seconds.
- Added preflight agent-binary checks for model-proxy preinstalled-Agent images, preventing auto-stop from missing executables, and surfaced container `lastError` on sandbox cards.
- Added model-proxy detach/reattach and safe API-key deletion: stopped sandboxes can be unassigned before key removal, while running sandboxes block deletion.
- Fixed OpenCode Go preset to the OpenAI Chat Completions base path `https://opencode.ai/inference/go/openai/v1`.
- Added project-wide engineering roadmap and operational readiness dashboard covering companion, control plane, broker, model proxy, credentials, capabilities, sandboxes, agents, and tasks with actionable deep links.
- Added OpenCode Go Base URL preset with safe upstream request headers (`x-opencode-session`), generic capability `upstreamHeaders`, PWA header editor, and real-Docker verification.
- Added model-proxy start self-repair: a missing sidecar token file is re-created by rotating the existing capability, with sidecar rollback if sandbox start fails.
- Added image-cache and lifecycle records clarifying that Docker images are reused globally across sandboxes.
- Added provider Base URL presets (OpenCode Zen, DeepSeek, Aliyun DashScope, Zhipu GLM, Kimi/Moonshot, OpenAI) with manual override, plus path-aware sidecar endpoints so provider path prefixes such as `/compatible-mode/v1` and `/api/paas/v4` are preserved end-to-end.
- Added on-demand model-proxy sidecar image builds from a locally available Node-capable base image, avoiding Docker Hub pulls of local-only sidecar tags in restricted mirror setups.
- Added model-proxy support in the Agent recipe creation path with explicit preinstalled-agent mode, provider Base URL guidance, `maxRequests = 0` unlimited semantics, and clearer credential/key reuse instructions.
- Hidden the sandbox “Install Agent” action once the sandbox already has a verified agent installation.
- Added centralized model-proxy activity feed: broker `GET /v1/model-proxy/audit`, client `modelProxyAuditAll()`, and a PWA Model Access activity table across all current model-proxy sandboxes, plus real-Docker E2E coverage.
- Added model-proxy lifecycle audit history and UI: broker `GET /v1/sandboxes/:name/model-proxy/audit`, safe metadata-only created/rotated/rotate-failed/credential-assigned records, PWA audit panel, automatic 30s sidecar health refresh, and real-Docker E2E assertions.
- Added comment-preserving JSONC merging for OpenCode provider configuration: line/block comments and trailing commas are parsed safely, only `providers.she-proxy` and SHE-managed default model are edited, unknown fields and user comments are preserved, and unsafe duplicates/malformed files remain untouched.
- Added model proxy estimated-cost accounting: provider/model price table via `SHE_MODEL_PROXY_PRICES`, per-capability `maxEstimatedCostUsd` soft budgets, persisted `estimatedCostUsd`/`lastCostUsd`, admin/PWA cost display, CLI `--max-estimated-cost-usd`, and real-Docker E2E assertions.
- Added structured SandboxSpec.workspaceGrant references for auditable Workspace Grant → Sandbox usage.
- Added OpenCode effort→variant fallback so selected thinking intensity is applied to new sessions.
- Added PWA sandbox lifecycle/destroy controls with preserve-data confirmation, workspace grant usage visibility, and per-agent model/variant/effort configuration.
- Added savepoint-backed nested transactions, backup retention/offline restore, event inspector, task lease/lane visualization, agent/event deep links, and further PWA API/page modularization.
- Extended UnitOfWork through worker/TopicQueue/TaskLifecycle/TaskRunner, added v6 aggregate relationship triggers, slow transaction stats, VACUUM INTO backups, v5→v6 migration tests, artifact/admin/gateway routes, and PWA jobs/updates/Packages modules.
- Implemented SqliteDatabaseExecutor and UnitOfWork with transaction-aware repository access, nested transaction support, rollback tests, and application-service integration.
- Added SQLite integrity diagnostics, `GET /v1/admin/store-integrity`, CLI `she store integrity`, ADR-0003 unit-of-work design, and PWA broker API domain split.
- Split control-plane HTTP routes into topics/tasks/agents/schedules modules, reducing server.ts to ~679 lines and adding route-boundary architecture tests.
- Added credential-operations policy and incident record after a temporary GitHub deploy key was created without prior approval; the key was removed and all repository deploy keys verified empty.
- Added global optimization Wave 3 foundation: aggregate SQLite repository modules, SQL-level task/schedule pagination, topic count aggregations, PWA API http/core domains, and additional architecture boundary tests.
- Added global optimization Wave 2 foundation: PWA page modules for Dashboard/Topics/Tasks/Agents, shared route/format helpers, architecture import-boundary tests, and control-plane HTTP validation/error/response modules.
- Added global optimization Wave 1: topic status guards, schedule auto-pause, agent capability checks, schedule run task-status aggregation, grouped PWA navigation with hash deep links, page-aware polling, unsaved-form protection, bounded task/schedule lists, and Topic list N+1 removal.
- Added WP6 Schedule → Task: SQLite v5 schedules/schedule_runs/scheduler_leases, once/interval/cron triggers with IANA timezones, missedRunPolicy, scheduler leader lease, occurrence idempotency, run history, standard Task dispatch with `scheduleId`, PWA Schedules page, and CLI `she schedule ...` commands.

### Fixed

- Fixed model-proxy sidecar upgrades: broker diagnostics detect a sidecar container left on the old image and start/restart/health/repair recreate it with the current image and capability mounts, so running sandboxes no longer keep the pre-0.3.0 bridge after a Core upgrade.
- Fixed `502 host model proxy is unavailable` after Core/control-plane restarts: the broker now records the host model-proxy socket inode in a sidecar label, detects the dead bind mount when the Unix socket is replaced, and a background supervisor recreates affected sidecars for running sandboxes.
- Hardened host model-proxy socket identity detection to include socket `ctime` as well as device/inode, so rapid Core restarts cannot miss drift when the filesystem immediately reuses the old inode number.
- Fixed Provider Route edits not reaching already-assigned sandboxes: saving or refreshing a Model Access route now rebinds single-route capabilities with the new Base URL, headers, and allowed models, and explicit clears remove stale `upstreamHeaders`/`allowedModels` rather than silently reusing the old capability.
- Fixed OpenCode Go requests missing `x-opencode-session`: legacy route metadata is repaired with a stable route-scoped session ID, and broker validation now rejects OpenCode Go routes that omit the required header.
- Added a host model-proxy forwarding fallback for OpenCode Go: existing capabilities that predate route repair now receive a stable capability-scoped `x-opencode-session` header even before the Provider Route is saved again.
- Fixed single-route sandboxes being mistaken for multi-route assignments in Model Access because sandbox views always include a route list; assignment and route-save synchronization now apply to exactly one route.
- Fixed the companion credential API's duplicate Provider Route normalizer: legacy OpenCode Go credentials now get a stable `x-opencode-session` on read and save, so sandbox creation no longer receives stale route headers.
- Removed the broker's hard rejection of legacy OpenCode Go routes without the header; the host proxy now backfills it, allowing existing sandboxes and credentials to recover without re-adding API keys.
- Clarified the Model Access request-header editor so users set name=`x-opencode-session` and value=session ID/UUID instead of accidentally reversing the two fields.
- OpenCode Go session headers are now rendered as SHE-managed read-only values in Model Access, with an explicit regenerate action instead of asking users to fill the non-secret session ID by hand.
- Automatically regenerates an OpenCode Go `x-opencode-session` value that was accidentally set to the literal header name, both when storing route metadata and when forwarding legacy capabilities.
- Improved Connector readiness diagnostics to distinguish transport reconnect state and to stop showing a stale historical SHE error once the connector is ready again.
- Fixed connector install status treating a matching gateway version as up to date while the connector still resolved an older `@she/client`; status now checks the connector-local dependency first and the PWA shows a reinstall requirement.
- Fixed connector installation status to resolve `@she/client` from both POSIX (`lib/node_modules`) and Windows (`node_modules`) npm global layouts, keeping the 0.1.3 event-stream client check accurate across platforms.
- Fixed multi-route model lifecycle gaps: route model names/efforts now propagate into DSH `reasoningEfforts` and agent diagnostics; sandbox destroy revokes every route capability; multi-route rotate/fix updates all tokens and routes files atomically.
- Fixed DingTalk agent-message timeouts: connector-bound ingress now resolves only the bound Secretary Agent instead of listing and health-checking every sandbox, and `@she/client` 0.1.3 keeps long-lived NDJSON event streams alive rather than aborting them on the 30-second request timeout. This removes the `SHE error: aborted` reconnect loop and prevents normal agent messages from failing when agent discovery is slow.
- Fixed the Gateway connector updater incorrectly reporting “已是最新已验证版本” when the installed gateways were still on an older version; install state now compares both installed gateway versions against the verified target before skipping an update.
- Fixed Core `0.3.53`/`0.3.54` update failure: bundled CJS `yaml` produced `Dynamic require of "process" is not supported` in the ESM broker bundle. Core ESM bundles now install a `createRequire` banner, and `build:core` runs a real control-plane + broker Unix-socket health smoke before producing release manifests.
- Fixed long-running Chat/Task failures with `invalid or expired proxy capability`: model-proxy capabilities now default to a 30-day TTL, rotation renews the lifetime, expired/near-expiry grants are automatically reissued at sandbox start/health/repair and Agent resolution, the sidecar token is atomically replaced, old grants are revoked, and `SandboxView.modelProxy.expiresAt` is surfaced in the PWA.
- Fixed companion 0.7.47 upgrade failure: the release bundle omitted `apps/companion/credentials.mjs`, so the new process crashed on startup and the stable supervisor rolled back to 0.7.44. The bundle now copies every runtime module and runs a recursive import-resolution verifier before publishing; companion bumped to 0.7.48.
- Introduced the unified `SHE_HOME` app layout (app/core/config/state/run/bin/workspaces), with legacy-layout detection and a safe copy migration API/CLI.
- Start scripts now use an installed launcher immediately and only bootstrap from the network on first install or explicit launcher repair.
- New installs use `SHE_HOME/bin` and write both `she` and `she-companion` commands; legacy installs keep their old command location.
- Core update channel is Pages-first with GitHub Release fallback, and Pages hosts the matching core bundle.
- Marked the built-in Feishu gateway as legacy; new deployments should use feishu4dsh standalone gateway.
- Added unified App/Core update status and PWA Settings controls for version checks and SHE_HOME migration.

- Companion page updates now honor the manifest's absolute `bundle.url` instead of resolving it against the GitHub Pages channel directory, which previously downloaded an HTML 404 page.
- `start.sh` / `start.ps1` now fall back from curl to Node fetch, then to a Pages-hosted launcher mirror, and finally to an already installed launcher when GitHub release downloads fail.
- PWA builds now emit `she-launcher.mjs` beside the Pages channel manifest so first installs have a second bootstrap host.
- Companion 0.7.9 and core 0.3.2 releases include the gateway.v1 `POST /v1/messages` direct-message endpoint; companion bundle/launcher also have checksum-verified GitHub Pages fallback mirrors for unreliable release downloads.

### Added

- Added Sandbox creation form and detailed Agent Migration mount/network/runtime guidance.
- Added headless persistence checks (systemd --user, linger, companion autostart, OpenCode/Feishu health) to environment preflight.
- Expanded Docker rootless steps 12–17 with systemd --user, Docker context, rootless verification, linger, and headless deployment guidance.
- Fixed Docker install guide API to include mirror alternatives, enabling the Packages install-source dropdown.
- Fixed service worker caching live /api responses; companion shutdown now shows offline and environment/package data refreshes correctly.
- Added Docker install-source dropdown, direct environment recheck/result refresh, and clearer Core action wait states.
- Added Packages sandbox image presets/default resources, local image detection, Agent Migration defaults, equal-height scrollable package cards, and explicit single-worker Chat notice.
- Added Linux /proc socket-owner fallback to terminate orphaned cores that predate /v1/admin/shutdown.
- Added China Docker CE apt mirror alternatives (Aliyun/TUNA/USTC) with official signing-key fingerprint verification.
- Docker rootless guide now uses Docker's official apt packages (`docker-ce-rootless-extras` + uidmap/slirp4netns/fuse-overlayfs) instead of requiring the rootless curl script.
- Clarified subordinate UID/GID: Ubuntu users often already have ranges; only add them when the explicit check is empty.
- Fixed core startup SQLite parent-directory creation and DB file permissions; companion now pre-creates the default DB directory before launching core.
- Fixed core updates to force-reinstall an existing target version and roll back on installer failure.
- Added authenticated control-plane admin shutdown so companion can recover external/orphaned core processes.
- Docker installation guidance is now rootless-first and provides per-command explanations; do not add the user to the root docker group by default.
- Added separate PWA build / companion API version display and a one-click local service-worker/cache reset for version-mismatch diagnosis.
- Added task report artifacts: successful tasks persist Markdown reports, emit artifact events, and expose list/download APIs with Chat download links.
- Audit fixes: reset supervisor restart budget after stable uptime, launch supervisor from Windows installer, and quote Windows/XDG autostart paths.
- Gateway page with loopback-only feishu4dsh health probing and explicit external secret boundary.
- Added Gateway configuration/status page with loopback-only feishu4dsh health probing and explicit external secret boundary.
- Added user-level companion login autostart, installed-bundle source-job guards, and distro-specific Docker installation commands.
- Companion 0.3.1 binds Agent Migration workspace mounts to explicit authorization IDs and publishes the new release tag.
- Agent Migration now binds reused/legacy workspace mounts to explicit Workspaces authorization IDs; read-only authorizations can only be legacy read-only mounts.
- Added supervisor-managed companion restart/shutdown/update from the PWA, with version display, SHA-256 verification, and startup-failure rollback.
- Companion 0.2.1 adds no-cache headers for start scripts/manifest and network-first service worker updates, plus reliable launcher version checks and stale-process detection.
- Companion release tag moved to `v0.2.0-companion.2` to avoid stale GitHub release manifest CDN content; release assets are treated as immutable.
- Fixed launcher update detection (`-x` check on non-executable server.mjs) and added explicit stale-companion process detection to avoid silent EADDRINUSE failures.
- Companion version is now decoupled from the root/core package version; new companion release `v0.2.0-companion.1` fixes stale launcher update detection.
- Added a workspace authorization registry and PWA Workspaces page with leaf-directory validation, read-only/read-write intent, realpath checks, and 0600 persistence.
- Added `/api/platform` and an Install & Doctor platform support matrix with explicit verified / implemented-unverified / design-only / unsupported statuses.
- Added read-only Agents page and `GET /v1/agents` with OpenCode health, worker configuration, credential-file path only, and workspace authorization details.
- Added explicit first-run Core install actions and moved source-only dependency/build/test actions into a clearly labelled developer-tools section.
- Expanded Packages into a dependency catalog with requirement/usage metadata, platform-specific install commands, copy buttons, official docs links, and entries for git/bash/curl/tar/SHA-256/OpenCode alongside Docker/Node/pnpm/companion/core.
- Improved preflight diagnostics: required vs optional/sandbox capabilities, Docker ENOENT/permission/daemon guidance, remediation text, and explicit `succeeded-with-warnings` messaging in Install & Doctor.
- Local AI agent discovery and containerization migration assistant: process/port/cwd scan, dry-run plans, explicit credential-directory read-only mounts, broker-validated host mounts, one-click sandbox migration jobs, rollback on partial failure, and PWA Agent Migration page.
- Core SHE protocol v1 for gateway, agent, and sandbox boundaries.
- Task/Topic state machines, event cursor model, serial topic queue, leases, and recovery.
- SQLite persistence with schema migrations and ephemeral request spool.
- TaskRunner and OpenCode agent adapter.
- Control-plane gateway.v1 Unix-socket server.
- Sandbox broker with fixed path template, Docker runtime abstraction, inbox/outbox routing, registry, and audit log.
- Public `@she/protocol` / `@she/client` packaging and gateway golden fixtures.
- Reference gateway bridge and feishu4dsh integration/migration docs.
- CI workflow and public repository hygiene files.
- Vue 3/Vite PWA shell, local loopback host, control-plane/broker API proxy, manifest, service worker, read-only Dashboard/Tasks/Sandboxes pages, onboarding/companion connection, PNG install icons, and GitHub Pages deployment.
- PWA Install & Doctor page with allowlisted local jobs, environment checks, dependency/build/test actions, and live NDJSON logs.
- Public package release `v0.1.0-packages.1` with protocol/client/gateway-sdk tarballs and pnpm override consumption guidance.
- ADR-0001 defining a stable companion layer, replaceable core bundles, `companion-api.v1`, and a stable `run-core` entrypoint with staged updates and rollback.
- Extracted `apps/companion`, added companion v1 status/capability APIs, `run-core` supervisor entrypoints, and a deterministic release manifest generator.
- Added mandatory environment preflight before dependency installation, live check results in PWA, and `/api/preflight`.
- Added ADR-0002: SHE never executes or requests root; preflight checks non-root UID and warns when Docker access is root-equivalent rather than rootless.
- Added user-level bootstrap scripts and a companion `bootstrap` job for installing pnpm without sudo; PWA reruns preflight after bootstrap.
- Added esbuild core bundles, stable `run-core` entrypoint resolution, user-level versioned core installation, and SHA-256 release manifest generation.
- Added companion core supervisor and two-phase update flow with staged download, SHA verification, stop/switch/start, health checks, automatic rollback, and PWA update UI.
- Published core bundle `v0.1.0-core.1` with release manifest and SHA-256-verifiable bundle.
- Added checksum-verified companion bundle/installer, PWA download links, and an explicit no-online-self-update boundary for companion.
- Added assignment-assistant-style one-click launchers (`start.bat`, `start.ps1`, `start.command`, `start.sh`) that download, verify, install, start companion, and open the PWA without root.
- Added companion package inventory API and PWA Packages page for companion/core/runtime status, launcher downloads, core updates, and user-level pnpm bootstrap.
- Added control-plane OpenCode worker, persisted agent events, gateway agent.delta mapping, and PWA Chat for task submission and live agent output.
- Added PWA settings for worker/OpenCode/workspace/model configuration with a 0600 companion config file and core restart application.
