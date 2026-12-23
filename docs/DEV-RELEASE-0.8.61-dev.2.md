# SHE dev release 0.8.61-dev.2 / core 0.4.58-dev.2

> Channel: `dev`
> Companion: `0.8.61-dev.2`
> Core: `0.4.58-dev.2`
> 主题：Topic 降级为可选标签、Workspace/TaskQueue 硬范围迁移、SQLite Contract 收口与 PWA 布局门禁修复
> 状态：已发布到 GitHub Release `dev`；Pages dev 通道、Release asset digest 与产物 SHA-256 已复核，CI / Platform Smoke / Pages workflow 均通过。

## 发布内容

### 1. Topic 降级为可选标签

- Topic 不再承担执行、队列、权限、Team/A2A、审批或文件可见性；`Task/Session/Schedule/Proposal/WorkTask/Grant/Route` 的 `topicId` 全部可选，未选标签写 `NULL`。
- 删除 `Topic.conversationKey`、`TopicRepository.findActiveByConversation/listByConversation`、`unfiled-topic.ts` 与 `ensureUnfiledTopicId` 残留。
- 关闭 `conversationKey`-only 与首个空白 Gateway `/submit` 自动建 Topic；`POST /v1/topics` 不再隐式创建 ConversationBinding。
- 旧 `topic-system-unfiled` 数据继续隐藏/只读，但不再有新写入路径。

### 2. Workspace 与 ConversationRoute 硬范围

- 新增 Workspace 实体、`/v1/workspaces` API、Client/CLI 与启动回填 shadow；7 类执行/规划记录双写 `workspaceId`。
- ConversationRoute 成为 owner/user 路由权威；用户连接器使用 principal-scoped route；Session 查询、命令授权与事件授权按 Workspace/Session/TaskTree/Team/Principal 硬范围。
- 新增 `AgentSessionPreference(agentId, workspaceId)`；Session 复用优先 Workspace + Agent，旧 Topic preference 保留兼容 fallback。

### 3. TaskQueue 收口与 legacy 移除

- scope-based `TaskQueue` 成为唯一队列：同 AgentSession 硬串行（含 waiting）、同 Workspace 活跃写任务互斥（read-only / personal-shared-folder 不占写锁）、per-Agent 并发与槽位预留。
- 删除 `TopicQueue`、`TaskRunner` legacy 分支、worker per-Topic claim loop 与 `SHE_QUEUE_MODE=legacy`。
- `SHE_QUEUE_WORKSPACE_LOCK=0` 保留，用于关闭 Workspace 写锁。

### 4. SQLite v31–v39 Contract 迁移

- v31 Workspace 与 additive `workspaceId` 回填；v32 `agent_session_preferences`；v33 Schedule Team 范围；v35 Transcript 索引。
- v36 Task/Session/Schedule/Proposal/WorkTask/Grant/Route `topic_id` 可空；v37 `leases.topic_id` 可空；v38 删除 Topic 旧执行/队列字段；v39 删除 `topics.conversation_key` 与 `idx_topics_conversation`。
- 升级保留存量行、索引与触发器；v35→v39 与备份恢复演练通过。

### 5. 范围迁移与审核修复

- Schedule/Proposal/WorkTask/TaskExecutionGrant 绑定 Workspace/Team/TaskTree；Topic pause/archive 不再级联 Schedule。
- PWA Chat 切到 Workspace 主入口并新增 `/tag` 软标签与独立 Proposals 页面；CLI `task submit` 要求 Workspace 或显式 Topic。
- SharedFolder 线同步进入：per-agent shared folder、Team ro 同步、share2x、批量重启/重建 API 与 PWA 面板。
- 审核修复：deferred worker 跨 Workspace/Team 选 Session、TaskRunner Team-only Session 复用、复用旧 Session 回填 workspaceId、配额检查顺序、HTTP `workspaceId` 校验、user 路由不得因共享 Topic 扩张任务可见范围。
- 修复 `0.8.61-dev.1` CI 门禁失败：Schedules 页面筛选栏在超长 Team 名称下被内容撑宽，现通过可收缩 flex 与 `min-width: 0` / `max-width: 100%` 约束保证所有视口不横向溢出。

## 验证

```text
pnpm release:check-versions              ✓ companion=0.8.61-dev.2 core=0.4.58-dev.2
pnpm security:check                      ✓ release hygiene ok: 1378 files scanned
pnpm notices:check                       ✓
pnpm typecheck                           ✓
pnpm test                                ✓ 233 个测试文件 / 1342 个测试
pnpm pwa:build                           ✓
git diff --check                         ✓
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ 0.4.58-dev.2 (control=ok, broker=ok)
verify-companion-bundle                  ✓ 0.8.61-dev.2
release hygiene (tracked + generated)    ✓ 1512 files scanned
```

## 产物校验值

```text
sha256 core:      b7d55f31c4fb808e40c1b252b71ad8357e170169d7276835cb8bff25c987efd5
bytes core:       482286

sha256 companion: 63975b3e467067a51021138c92a2b95f9669dead847b371813c37d983cd10a52
bytes companion:  1875790

sha256 launcher:  7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997
bytes launcher:   37987

sha256 companion manifest: 22564f9db75ea08c5685b674d6f6a3ba9e9d0b46bc9738947fcf0ee48ab5592c
bytes companion manifest:  1201

sha256 core manifest:      b145aecb62b432f6efef7a524b919bb673bd3a2d73594ca39c7712f88da4ba5a
bytes core manifest:       773

sha256 runtime images:     4b81f84cec6409e4125c3c2663210a640b8b8059736f6ebd8be210e1f0fd38e1
bytes runtime images:      8585

sha256 install-companion.sh:   0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
sha256 install-companion.ps1:  e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75

buildId:           20261223191605
source commit:     ab0bb995c845034a7ee9ef1d8bbb21a493ae5740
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

- 本地构建与校验完成：core/companion bundle smoke、companion bundle verify、PWA build、`pnpm typecheck`、`pnpm test`（233 files / 1342 tests）、notices、security 与 release hygiene（1512 files）通过；
- GitHub fixed Release `dev` 已更新为 `SHE dev 0.8.61-dev.2`（prerelease），上传 core/companion bundle、launcher、dev manifests、`runtime-image-manifest.json`、installers、`DEV-RELEASE-0.8.61-dev.2.md` 与 `DEV-RELEASE.md`；Release asset digest 与本地 staging 一致；
- Pages dev 在线复核通过：`/dev/core-release-manifest.json` 与 `/dev/companion-release-manifest.json` 返回 `0.4.58-dev.2` / `0.8.61-dev.2`（buildId `20261223191605`，source commit `ab0bb99`），在线 core/companion bundle 与 launcher SHA-256 及 bytes 均与下方校验值一致；
- GitHub Release fallback URL 已复核 core/companion manifest 与 bundle 的 SHA-256/bytes；
- GitHub Actions（发布提交 `69df30d`）：CI run `51320662359` success（Node 24 首次 headless Chrome 启动 `ECONNREFUSED`，重跑失败 job 后通过；Node 22 直接通过）、Pages run `51320662398` success、Platform Smoke run `51320662466` success；
- 本次发布已完成去敏检查：tracked + generated release hygiene（1512 files）通过；提交 diff、发布说明与两个解压 bundle 文本未发现真实凭据、租户 ID、附件 ID、内部工单或开发者本地路径。

## 兼容性

- SQLite 自动升级到 v39；旧二进制不能直接运行在 v39 数据库上，回滚需恢复升级前 `VACUUM INTO` 备份或反向补列。
- 仅发送 `conversationKey` 的任务提交现在返回 `invalid_request`；需改传 `workspaceId`（推荐）、`topicId`、`teamGroupId` 或 `parentTaskId`。
- `SHE_QUEUE_MODE` 已无效并被忽略；`TopicQueue` 已移除且不再存在 legacy 回退。
- `POST /v1/topics` 不再自动创建 ConversationBinding；需显式调用 `/v1/topics/:id/bindings`。
- 本版同时更新 companion `0.8.61-dev.2` 与 core `0.4.58-dev.2`。

## 已知限制

- Connector 首条消息若既无 ConversationRoute.workspaceId 也无显式 Workspace/Topic，会被拒绝；真实部署需确认 Workspace 预置或入口引导路径。
- Topic 多标签 `entity_tags`、TeamSessionBinding、Task 最终序号规则仍为后续设计项。
- 真实飞书/钉钉租户、协作共享目录与 Docker 多 runtime 冒烟需在具备凭据/镜像的环境复核。
