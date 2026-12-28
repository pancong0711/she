# SHE dev release 0.8.82-dev.1 / core 0.4.79-dev.1

> Channel: `dev`
> Companion: `0.8.82-dev.1`
> Core: `0.4.79-dev.1`
> 主题：Topic 标签管理、Model Access 目录筛选与 feishu4dsh 0.31.1 协同接入
> 状态：已发布并完成 GitHub Release `dev` 资产与 Pages dev 在线 manifest/bundle/launcher/connector 镜像复核；CI、Pages、Platform Smoke（Windows + macOS）均 success。

## 发布内容

本版本建立在已发布的 `0.8.81-dev.1` 之上，完成 SHE 三项能力中 SHE 侧可落地部分，并将 feishu4dsh connector pin 推进到已验证的 `0.31.1`。

### 1. Topic 标签管理（Gateway / CLI / PWA）

- `PutConversationRouteRequest.topicId` 支持 `null` 显式清空，省略仍保留；HTTP 校验接受 `null`。
- `ConversationRouteService.switch()` 修正 Topic 变更/清空时的 Session 保留逻辑：有 Workspace 硬范围且 Agent 不变时，不因 Topic 标签变化丢失 `activeAgentSessionId`；无 Workspace 的 legacy 路由保留旧 Topic 相等兜底。
- Gateway `/tag` 能力补齐：
  - `/tag list [关键字]`：按 ID、标题、状态、`Topic.tags` 过滤，展示 `topic.tags`，超过 100 条提示继续过滤；
  - `/tag use|set <topic-id|标题>` 与兼容裸 `/tag <ref>`：精确 ID 优先，其次大小写不敏感标题精确匹配，重名返回候选 ID；
  - `/tag new <标题> [--tags a,b]`、`/tag rename`、`/tag archive`、`/tag restore`：owner 能力，普通 user 被拒绝；
  - `/tag clear` 继续写 NULL，不改变 Workspace/Agent/Session；
  - `/help tags` 文案同步修正。
- CLI 新增 `she tag list|current|use|clear|new|rename`；`tag use/clear` 先读取 route 再完整保留 `activeAgentId/workspaceId/agentSessionId`；`topic update` 新增 `--tag-add`、`--tag-remove`、`--tag-clear`，`--tags ""` 可显式清空 `Topic.tags`；`topic list` 增加 TAGS 列。
- PWA：
  - Topics 页标签改为 chips 增删/清空，列表新增“标签”列与标题/ID/标签搜索；
  - 统一“Topic 是可选归类标签、Workspace 才是项目/文件硬范围”的文案；
  - Chat 页增加 Topic 内联新建、长列表过滤与 `title · id · status · #tags` 展示。

### 2. Model Access 模型目录筛选（PWA）

- 模型目录支持按 ID/name 多关键字搜索（NFKC + 小写 + AND）、全部/已选/未选筛选、模型 ID 前缀筛选、结果计数、无结果空态与清除筛选；
- 支持仅对当前筛选结果批量勾选/取消，不误删筛选范围外的 allowlist；
- 模型数超过 200 时前端分页，打开编辑器时重置筛选，刷新后失效前缀回到全部；
- 文案明确“清空选择（不启用 allowlist）”；`allowedModels=[]` 保持“不启用 allowlist”语义；
- `apps/companion/credentials.mjs::mergeAllowedModelsAfterRefresh` 修复空数组被 `every()` 空真误判为“曾全选”的问题，刷新后不再扩成全部模型。

### 3. feishu4dsh 0.31.1 协同接入

- `apps/companion/feishu4dsh-connector-release.mjs` 新增 `0.31.1` pinned release，`LATEST_FEISHU4DSH_CONNECTOR_VERSION = '0.31.1'`，保留 `0.30.2` 及更早版本：
  - `connector-v0.31.1` / `feishu4dsh-0.31.1.tgz`：785,710 bytes，SHA-256 `19ff159ce3425f26ee9a1766ff0e9823fbbd38d16c9bb3b14d5f8e02bcc293ca`；
  - SHE packages 保持 `v0.1.6-packages.1`（`@she/client 0.1.6` / `@she/protocol 0.1.4`）；
  - 保留 `dingtalk-stream 2.1.6-beta.1` 可选依赖声明。
- feishu4dsh 0.31.1 修复钉钉通用 `card.outbound` 能力广告误报：在通用 `CardRenderIntent` 与 `TOPIC_CARD` 回调实现前不声明该能力，避免 SHE 在钉钉启用不可点击的交互式 `/model` 选择器；任务进度 AI Card 继续通过 `canUpdateTaskProgress` 与 `extensions.dingtalk.card='ai-card'` 工作。
- 同步更新 connector release 测试与 `scripts/pwa-layout-mock-api.mjs`；SHE 事件源与 `GatewayMessageResult` 协议未改。

### 4. 未改变的部分

- Topic 仍只是可选归类标签，不参与 Workspace/权限/队列/文件可见性；不引入 `entity_tags` 表。
- Model Access 不新增后端协议或模型能力元数据；前缀筛选为纯前端字符串启发式。
- 不改 dsh 插件默认飞书路径与公共契约；钉钉实时执行过程修复在 feishu4dsh connector 侧完成。

## 兼容性与部署

- `PutConversationRouteRequest.topicId: null` 为向后兼容的加法协议变更；旧客户端省略/空串语义保持。
- `topic update --tags ""` 显式产生空数组，由服务端归一化清空 `Topic.tags`。
- CLI `--tag-add/--tag-remove` 采用读改写，暂不新增原子 tag API。
- feishu4dsh 0.31.1 与 0.30.2 使用相同 SHE packages 版本，connecter 升级无需同步升级 SHE 协议包。
- Dev 渠道：Companion `0.8.82-dev.1` / Core `0.4.79-dev.1`。

## 验证

```text
pnpm release:check-versions              ✓ companion=0.8.82-dev.1 core=0.4.79-dev.1
pnpm notices:check                       ✓
pnpm security:check                      ✓ release hygiene ok: 1470 files scanned
pnpm typecheck                           ✓
pnpm test                                ✓ 257 files / 1607 tests
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ 0.4.79-dev.1 (control=ok, broker=ok)
companion bundle verify                  ✓ 0.8.82-dev.1
runtime image manifest                   ✓ 10/10 present
release hygiene (tracked + generated)    ✓ 1619 files scanned
```

生成物内容核对：

- core bundle 内包含本次 Gateway `/tag` 与 `Topic.tags`/模型筛选相关构建产物；
- companion bundle `VERSION` 为 `0.8.82-dev.1`，PWA 构建资源包含 `COMPANION_RELEASE_VERSION=0.8.82-dev.1`；
- companion bundle 内嵌 `connector-assets/0.31.1/feishu4dsh-0.31.1.tgz`、`she-client-0.1.6.tgz` 与 `she-protocol-0.1.4.tgz`，SHA-256 与 pin 一致。

新增/更新回归覆盖：

- `ConversationRouteService`：`topicId: null` 清空并保留 Workspace/Agent/Session；省略字段保留标签；
- `http-validation`：`topicId: null` 合法、非法类型拒绝；
- `command-service`：过滤 list、标题 resolve + use、new/rename/archive/restore、普通 user forbidden；
- `cli.spec`：`tag list --query`、`tag use`（标题解析并保留 route 字段）、`tag clear`（`topicId: null`）、`topic update --tag-add`、`--tags ""` 清空、`tag new --use`；
- PWA `model-catalog-filter` / `topic-labels`：查询归一化、前缀、选择状态、批量勾选/取消、分页夹紧、Topic tags 去重增删与搜索；
- `credentials`：空 allowlist 刷新保持为空；
- `feishu4dsh-connector-release`：0.31.1 资产 SHA、旧 pin 保留、latest 判定与 upstream 状态。

## 产物校验值

```text
sha256 core:                    69499d608c750e9c5d2e4f3eaac5b64a4a54e10a0c6d4e870510a0d2222570ef
bytes core:                     557502

sha256 companion:               c5409b216a7cc04feb2be54177781971ecaa0e508168c4eabbc129e5564abcb3
bytes companion:                5442977

sha256 launcher:                7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997
bytes launcher:                 37987

sha256 companion manifest:      7cc99aeac083b4e4265eced3423caa069c40d098fa2ba0eca1eaeeabdfd557ac
bytes companion manifest:       1201

sha256 core manifest:           870ffa6d6c333e58100cad9b5966d7bc255a07060179cef975f7221f3b6f4f21
bytes core manifest:            773

sha256 runtime images:          45c622efcfa68cfb28ce1923fd1099d64eaa26dae1614dd4586b435788a7d7e9
bytes runtime images:           9115

sha256 install-companion.sh:    0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
bytes install-companion.sh:     3455

sha256 install-companion.ps1:   e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75
bytes install-companion.ps1:    2776

buildId:            20261228222307
source commit:      c3bd4606a8e4909c9621bd676e034a74cbef9632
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

Connector 镜像：

```text
https://pancong0711.github.io/she/connectors/0.31.1/feishu4dsh-0.31.1.tgz
```

Release URL：

```text
https://github.com/pancong0711/she/releases/tag/dev
```

## 发布状态

- 本地构建与门禁通过：版本一致性、tracked release hygiene（1470 files）、第三方 notices、typecheck、完整测试（257 files / 1607 tests）、dev release bundle、core bundle smoke、companion bundle verify、runtime image manifest（10/10）与生成产物 release hygiene（1619 files）均通过；
- feishu4dsh `connector-v0.31.1` Release 资产已复核：`feishu4dsh-0.31.1.tgz` 785,710 bytes / SHA-256 `19ff159c…`，`SHA256SUMS-feishu4dsh-0.31.1.txt` 与 `compatibility-0.31.1.json` 均已上线；SHE Pages connector 镜像 `/connectors/0.31.1/feishu4dsh-0.31.1.tgz` 的 bytes 与 SHA-256 一致；
- GitHub fixed Release `dev` 已更新为 `SHE dev 0.8.82-dev.1`（prerelease，target `main`），上传 core/companion bundle、launcher、dev manifests、`runtime-image-manifest.json`、installers、`DEV-RELEASE-0.8.82-dev.1.md` 与 `DEV-RELEASE.md` 共 10 个资产；Release asset size 与 SHA-256 digest 和本地 staging 逐一一致；
- Pages dev 在线复核通过：`/dev/core-release-manifest.json` 与 `/dev/companion-release-manifest.json` 返回 `0.4.79-dev.1` / `0.8.82-dev.1`（buildId `20261228222307`，source commit `c3bd4606`），在线 core/companion bundle 与 launcher 的 SHA-256/bytes 均与 manifest 一致；在线解压 core bundle 已确认包含本次 `/tag`/Topic 标签实现，companion bundle 已确认 `VERSION=0.8.82-dev.1`、PWA 构建版本与内嵌 `connector-assets/0.31.1/feishu4dsh-0.31.1.tgz`；
- GitHub Actions：发布 manifests 提交 `b7709308` 的 CI run `52315962780` success（Node 22/24）、Pages run `52315962605` success、Platform Smoke run `52315962610` success（Windows + macOS）；
- 发布前已完成去敏检查：tracked + generated release hygiene、提交 diff 与发布说明未发现真实凭据、租户 ID、附件 ID、内部工单或开发者本地路径。
