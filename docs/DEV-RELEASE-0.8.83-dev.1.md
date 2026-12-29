# SHE dev release 0.8.83-dev.1 / core 0.4.80-dev.1

> Channel: `dev`
> Companion: `0.8.83-dev.1`
> Core: `0.4.80-dev.1`
> 主题：修复 `/tag` 改标签触发旧 Session 校验误报，并统一 Topic 引用容错与文案
> 状态：已发布并完成 GitHub Release `dev` 资产与 Pages dev 在线 manifest/bundle/launcher 复核；CI、Pages 均 success，Platform Smoke Windows success、macOS runner 排队取消后已触发重跑。

## 发布内容

本版本建立在已发布的 `0.8.82-dev.1` 之上，修复 Gateway `/tag` 切换 Topic 标签时因 SQLite 触发器仍比较软标签 `topic_id` 而误报 Session 无效的问题，并补齐引用格式容错与文案一致性。

### 1. 修复 `/tag` 改标签误报旧 Session 无效

- 根因：`conversation_routes` 更新 `topic_id` 时仍保留原 `active_agent_session_id`，而 schema v36 重建的 `trg_conversation_routes_session_insert/update` 仍要求 `s.topic_id = NEW.topic_id`。旧 Session 的 `agent_sessions.topic_id` 是创建时快照，改标签后必然不相等，SQLite 抛出的
  `conversation_routes.active_agent_session_id references invalid agent session` 被 gateway-sdk 包装为 `SHE is unavailable: ...`。
- 新增 SQLite **schema v42** 迁移：重建 route/session 触发器，只校验 Session 存在、Agent 相同，以及双方 Workspace 已知时 Workspace 一致；不再比较 `topic_id`，UPDATE 触发列也移除 `topic_id`。
- `SqliteStore.integrityReport()` 的 `conversation_routes.session` 检查同步移除 `s.topic_id = r.topic_id`，避免 `she doctor` 把合法改标签误报为损坏。
- Gateway `/tag` 更新路由前校验旧 `activeAgentSessionId`：存在、同 Agent 且 Workspace 兼容时继续保留；缺失、跨 Agent 或跨 Workspace 时丢弃失效指针并自愈。
- 跨 Workspace、跨 Agent 的 Session 绑定仍被触发器拒绝，Workspace/Agent 硬边界不变。

### 2. Topic 引用容错与文案统一

- Gateway `resolveTopicForTag` 与 CLI `resolveCliTopic` 统一剥离一层成对的外层反引号、单双引号及中英文弯引号；未成对引号不剥离。用户可直接复制 `/tag list` 中的 `` `topic-id` `` 使用。
- 保持精确 ID 优先、标题大小写不敏感精确匹配、标题重名返回 `conflict` 的语义；`/tag list <关键字>` 仍是子串过滤。
- 无标签文案统一为“无（未设置 Topic 标签）”；`/tag clear` 与 PWA Chat 下拉文案明确“不改变 Workspace/Session/权限”或“不归类”，移除旧版“未归类占位”表述。
- `docs/STORE-SQLITE.md` 同步 schema version 42 与 v40/v41/v42 说明。

### 3. 未改变的部分

- Topic 仍是可选软标签，不参与 Workspace、权限、队列、TaskQueue 或文件可见性；不引入 `entity_tags` 表。
- 不重写历史 `AgentSession.topicId` 与历史 Task 的 `topicId`；`/tag` 改标签不要求新建 Session，需要新上下文时仍显式使用 `/session new`。
- 不修改 Gateway API、Companion API、CLI 退出码或模型路由协议；引用容错为兼容增强。

## 兼容性与部署

- 旧库打开时自动应用 schema v42 迁移；只 drop/rebuild 两个触发器，不重建表、不迁移或回写数据、不改列集合与索引。
- 新库创建路径依次应用 v20/v36/v42，最终触发器语义与旧库升级一致。
- `/tag <topic-id|标题>` 与 CLI `tag use` 的同 Agent/同 Workspace 改标签保留原 Session；跨硬范围切换仍拒绝。
- Dev 渠道：Companion `0.8.83-dev.1` / Core `0.4.80-dev.1`；feishu4dsh connector 保持已审核的 `0.31.1`。

## 验证

```text
pnpm release:check-versions              ✓ companion=0.8.83-dev.1 core=0.4.80-dev.1
pnpm notices:check                       ✓
pnpm security:check                      ✓ release hygiene ok: 1473 files scanned
pnpm typecheck                           ✓
pnpm test                                ✓ 258 files / 1611 tests
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ 0.4.80-dev.1 (control=ok, broker=ok)
companion bundle verify                  ✓ 0.8.83-dev.1
runtime image manifest                   ✓ 10/10 present
release hygiene (tracked + generated)    ✓ 1622 files scanned
```

生成物内容核对：

- core bundle 内包含 schema v42 触发器和 `normalizeTopicTagRef` 引用归一化逻辑；
- companion bundle `VERSION` 为 `0.8.83-dev.1`，PWA 构建资源包含 `0.8.83-dev.1`；
- companion bundle 内嵌 `connector-assets/0.31.1/`（`feishu4dsh-0.31.1.tgz`、`she-client-0.1.6.tgz`、`she-protocol-0.1.4.tgz`）。

新增/更新回归覆盖：

- `packages/store-sqlite/tests/sqlite-store.spec.ts`：schema v42、同 Workspace 改标签保留旧 Session、跨 Workspace/跨 Agent 仍拒绝、`integrityReport()` 不误报；
- `apps/control-plane/tests/conversation-route-service.spec.ts`：Workspace 范围内改 Topic 保留 `activeAgentSessionId`；
- `apps/control-plane/tests/topic-tag-ref.spec.ts`：成对引号/反引号归一化与未成对引号保留；
- `apps/control-plane/tests/command-service.spec.ts` 与 `packages/cli/tests/cli.spec.ts`：文案断言与带反引号标题解析。

## 产物校验值

```text
sha256 core:                    a271ba6a69f4051d3f5abba32ede03483def6a1f7ff0429c3a41b930d1ec2726
bytes core:                     557998

sha256 companion:               4d18b78e71c4f1339323aff5c7629df39757154d38d02c63a684ee75d2e2d635
bytes companion:                5442490

sha256 launcher:                7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997
bytes launcher:                 37987

sha256 companion manifest:      3790a9c9cb43009baef80a604a06158ca327882f5b18b2d33446294f2a517f57
bytes companion manifest:       1201

sha256 core manifest:           92644e8358d6823b6d02fcf4dbd68ebba85065e18308bb9d98103c18ccf473d8
bytes core manifest:            773

sha256 runtime images:          018dd219649427516c8b5c4903479bcf546f9ccec3ffcfad2b3239d88124cd39
bytes runtime images:           9115

sha256 install-companion.sh:    0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
bytes install-companion.sh:     3455

sha256 install-companion.ps1:   e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75
bytes install-companion.ps1:    2776

buildId:            20261229145525
source commit:      e99c5ce690dc3d3634bbee86749d21812a1f6d64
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

- 本地构建与门禁通过：版本一致性、tracked release hygiene（1473 files）、第三方 notices、typecheck、完整测试（258 files / 1611 tests）、dev release bundle、core bundle smoke、companion bundle verify、runtime image manifest（10/10）与生成产物 release hygiene（1622 files）均通过；
- GitHub fixed Release `dev` 已更新为 `SHE dev 0.8.83-dev.1`（prerelease，target `main`），上传 core/companion bundle、launcher、dev manifests、`runtime-image-manifest.json`、installers、`DEV-RELEASE-0.8.83-dev.1.md` 与 `DEV-RELEASE.md` 共 10 个资产；Release asset size 与 SHA-256 digest 和本地 staging 逐一一致；
- Pages dev 在线复核通过：`/dev/core-release-manifest.json` 与 `/dev/companion-release-manifest.json` 返回 `0.4.80-dev.1` / `0.8.83-dev.1`（buildId `20261229145525`，source commit `e99c5ce6`），在线 core/companion bundle 与 launcher 的 SHA-256/bytes 均与 manifest 一致；在线解压 core bundle 已确认包含 schema v42 迁移与 `normalizeTopicTagRef`，companion bundle 已确认 `VERSION=0.8.83-dev.1`、PWA 构建版本与内嵌 `connector-assets/0.31.1/feishu4dsh-0.31.1.tgz`；
- GitHub Actions：发布 manifests 提交 `e4ea3549` 的 CI run `52468661577` success（Node 22/24）、Pages run `52468661576` success、Platform Smoke run `52468661631` 的 Windows job success；macOS job 因 GitHub-hosted runner 排队被取消（非代码失败），已触发失败 job 重跑；
- 发布前已完成去敏检查：tracked + generated release hygiene、提交 diff 与发布说明未发现真实凭据、租户 ID、附件 ID、内部工单或开发者本地路径。
