# SHE dev release 0.8.47-dev.1 / core 0.4.44-dev.1

> Channel: `dev`
> Companion: `0.8.47-dev.1`
> Core: `0.4.44-dev.1`
> 主题：Connector 入站附件链路与 Agent Mailbox 查看
> 状态：已发布到 GitHub Release `dev`；Pages dev 通道、Release asset digest 与产物 SHA-256 已复核，CI / Platform Smoke / Pages workflow 均通过。

## 发布内容

本版修复给 Connector 发送文件时，Coordinator 与 Worker 在沙箱中始终找不到附件的问题，并新增 owner 查看当前 Agent 持久信箱的命令接口。附件链路覆盖上传、存储、任务传递、沙箱物化和 Team 委派；不修改 SQLite schema 与既有 Provider Route / model-proxy 持久化格式。

### 1. Connector 入站附件链路

- 新增 `POST /v1/attachments?fileName=<name>&mediaType=<type>`，body 为文件原始字节；允许已授权的 connector token 与本地 owner 调用；上传记录绑定 `connectorId`，阻止跨 connector 引用；
- 新增 `AttachmentStore`：保存到 `$SHE_HOME/state/attachments/`，目录 0700、文件 0600，校验文件名、大小与 SHA-256；`SHE_ATTACHMENT_MAX_BYTES` 默认 10 MiB；
- `@she/client` 新增 `uploadAttachment({ fileName, mediaType, bytes })`，返回服务端签发的 `AttachmentRef`；
- `SubmitTaskRequest`、`Task`、`GatewayTaskSnapshot`、`CommunicationMessageView` 支持附件引用；`TaskSubmissionService` 将附件写入任务和 `task.assignment` 通信；
- `TaskRunner` 在 prompt 前物化附件：
  - sandbox Agent 通过 broker 新增的 `POST /v1/sandboxes/:name/inbox-files` 写入只读 `/inbox/attachments/<taskId>/<file>`；
  - host workspace Agent 写入 `<workspace>/.she/attachments/<taskId>/<file>`；
  - Agent 可见路径被写入 `[SHE task attachments]` prompt 块，并随 `agent.prompt.attachments` 传递；
- `team_delegate_task` 自动继承父任务附件并在 Worker 沙箱重新物化；任务重试保留附件；
- 旧 connector 只发送 `<file key="...">` / `![image](...)` 占位文本、没有上传附件字节时，SHE 明确返回错误并提示升级 connector，不再让 Agent 误以为文件已进入沙箱。

### 2. Agent Mailbox 查看命令

新增 owner-only Gateway 命令：

```text
/mailbox                         # 当前入口 Agent 收件箱，默认最近 10 条
/mailbox inbox [limit]
/mailbox sent [limit]            # 也支持 outbox 别名
/mailbox all [limit]
/mailbox show <message-id>
```

- 先用 `/connect <agent-id|alias>` 选中 Coordinator 或 Worker，再查看该 Agent 的持久 mailbox；
- 支持 direction `inbox | sent | all`，limit 1–50；
- 展示 kind、state、priority、sender/recipient、task/topic、payload 或 task report，以及附件引用；
- `/mailbox show` 只允许读取当前 Agent 作为 sender 或 recipient 的消息；
- 普通 user、Agent actor 与未解析 owner 均 fail-closed；
- Communication repository 增加 `senderAgentId` 过滤，支持发件箱与收发件查询。

## 验证

```text
pnpm typecheck                           ✓
pnpm test                                ✓ 211 个测试文件 / 1095 个测试
pnpm notices:check                       ✓
pnpm security:check                      ✓ release hygiene ok: 1269 tracked files
pnpm release:check-versions              ✓ companion=0.8.47-dev.1 core=0.4.44-dev.1
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ 0.4.44-dev.1 (control=ok, broker=ok)
verify-companion-bundle                  ✓ 0.8.47-dev.1
release hygiene (tracked + generated)    ✓ 1403 files scanned
```

## 产物校验值

```text
sha256 core:      8488b537c3775d79a6da74c33016c2ef588c948416a2046489d273a3e499c327
bytes core:        415671

sha256 companion: 57aa762fa030be073b8493f17f71c5013f1b9f49a0a1f0148b3c039bb8ea60ad
bytes companion:   1931998

sha256 launcher:  7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997
bytes launcher:    37987

sha256 companion manifest: fba484ace35ec766aeb5be69b341c95f996406cb65931ff568ce8f3f482e82e6
sha256 core manifest:      fc8e5299901690c430856e2beebdea85f6deb5cec242e7528612102b0d973384
sha256 runtime images:     2f6b3ae1a414aee80145691312cf6ace6489b46f0f4084a970e9b6a828917036

sha256 install-companion.sh:   0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
sha256 install-companion.ps1:  e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75

buildId:           20261220225450
source commit:     7cd56e336042b8d46db9d9a2d29443a788ec8ee5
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

- 本地产物已构建并完成 core bundle smoke、companion bundle 校验、PWA build 与 release hygiene 扫描；
- GitHub fixed Release `dev` 已更新为 `SHE dev 0.8.47-dev.1`（prerelease），上传并覆盖 manifests、core/companion bundle、launcher、`runtime-image-manifest.json`、installers 与 release notes；
- Release asset digest 已复核：companion bundle `57aa762fa030be073b8493f17f71c5013f1b9f49a0a1f0148b3c039bb8ea60ad`（1931998 bytes）、core bundle `8488b537c3775d79a6da74c33016c2ef588c948416a2046489d273a3e499c327`（415671 bytes）、launcher `7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997`（37987 bytes）、两个 manifest 与 runtime image manifest 均与本地 staging 一致；
- Pages dev 在线复核通过：`/dev/core-release-manifest.json` 与 `/dev/companion-release-manifest.json` 返回 `0.4.44-dev.1` / `0.8.47-dev.1`，在线下载的 core/companion bundle 与 launcher SHA-256 均与下方校验值一致；
- GitHub Actions：CI run `50640548306` success、Platform Smoke run `50640548287` success、Pages run `50640548254` success；
- 远端 `main`、`feat/connector-access-simplification` 与 `dev` tag 指向包含本次发布产物的 commit。

## 兼容性

- 不修改 SQLite schema；复用既有 `tasks.attachments_json` 与 `communication_messages.attachment_refs_json` 字段；
- 新增 protocol 字段均为可选，`@she/client` 的 `uploadAttachment` 为增量 API；既有文本消息、任务、Agent、Connector 路由与 model-proxy 契约保持兼容；
- connector 固定版本仍为 `0.27.3`；其文本链路继续可用，但 connector 侧仍需升级到会下载平台 resource 并调用 `/v1/attachments` 的版本后，用户发送的文件才会端到端进入 SHE 与 Agent 沙箱；
- 普通 user 仍不能查看 Agent mailbox，也不能执行 `/update`。

## 已知限制

- feishu4dsh connector 0.27.3 直连 SHE 时仍不会下载入站资源；本版发布后发送文件会收到明确的升级提示，而不是静默丢弃；
- `AttachmentStore` 尚未实现按 TTL 自动清理，附件字节当前随 `$SHE_HOME/state/attachments/` 保留；
- Mailbox 命令当前为只读查看；Coordinator 主动向 owner 推送简报/按需投递原件仍属于后续 OwnerNotice 能力。
