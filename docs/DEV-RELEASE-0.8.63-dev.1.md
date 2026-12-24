# SHE dev release 0.8.63-dev.1 / core 0.4.60-dev.1

> Channel: `dev`
> Companion: `0.8.63-dev.1`
> Core: `0.4.60-dev.1`
> 主题：A2A 消息指针化、Task 报告前缀与 Team 星型共享空间
> 状态：已发布到 GitHub Release `dev`；Pages dev 通道、Release asset digest 与产物 SHA-256 已复核，CI / Platform Smoke（Windows + macOS）/ Pages workflow 均通过。

## 发布内容

### 1. Task 标题、报告前缀与 compact 完成回传

- Core `Task` 新增可选 `title` / `resultPath`，SQLite schema 升至 **v40**，新增 `tasks.title`、`tasks.result_path`；已有任务行保留。
- `TaskRunner` 统一给 `task.report` 加头：`[task <taskId> · <title>]`；无标题时至少显示 `[task <taskId>]`。
- 委托任务完成时，报告压缩为状态与 `result.md` 路径，不再回传 Worker 原文或 Coordinator 原请求：
  ```text
  [task task-123 · 迁移脚本]
  status: completed
  result: /shared/<workerSharedId>/projects/<workspaceId>/tasks/task-123/result.md
  ```
- 后台 `task.report` 使用新的 runtime session 处理，结束后立即 dispose；不 resume Coordinator 交互 session，不把整段聊天历史带入后台报告 turn。
- 如果模型输出的首个文本 delta 没有 `[task ...]` 头，宿主会补上前缀，避免 App 对话框出现匿名回复。

### 2. A2A 消息与任务委派指针化

- `team_delegate_task` 支持 `title`、`briefPath`、`inputPaths`、`resultPath` 与可选短 `request`；`request` 在指针模式下限制 300 字，详细需求写入共享区 `brief.md`。
- `team_send_message` 支持结构化 `taskId`、`title`、`paths`，`text` 变为可选短备注。
- 所有共享区指针必须是 `/shared/...` 下的安全绝对路径，拒绝 `..`、控制字符和越界路径。
- Worker/Coordinator prompt 明确：进度、确认和完成不需要回聊；只在缺少所需文件、阻塞或需要决策时联系 Coordinator；文件只通过共享区路径传递，不粘贴正文、日志或 base64。

### 3. 一键 Team 星型共享空间

- `AgentSharedFolderService` 从全员互挂 mesh 改为 Coordinator 中心星型：
  - 每个 Agent 自己的 personal folder：本人 `rw`；
  - 每个 Worker folder：Coordinator `ro`；
  - Coordinator folder：所有 Worker `ro`；
  - Worker 之间默认不互挂。
- 每个 Worker 恒定只有 2 个 shared mount（own rw + Coordinator ro）；Coordinator 为 own + N Workers，超过 16 时仅 Coordinator 项返回 `mount_limit_exceeded`。
- 新增 `POST /v1/shared-workspaces/team-shared-space`（兼容保留 `/team-sync`）、`@she/client.ensureTeamSharedSpace` 与 PWA「一键创建 / 同步 Team 共享空间」按钮。
- Team 成员变更与 Coordinator 切换会自动重算绑定；忙碌 sandbox 继续 skip 并写 `agent_group.shared_folders_pending_rebind` 审计事件。

### 4. Coordinator 工具面精简

- Coordinator 模型可见 Team 工具面：**21 → 16**；Worker：**9 → 6**。
- 移出模型面的重叠工具：`team_reply_message`、`team_get_message`、`team_get_task`、`team_backup_list`。
- `team_backup_status(jobId?)` 合并查询与列表：省略 `jobId` 即列出 Team 备份任务。
- `team_escalate_to_coordinator` 为 Worker 专用，不计入 Coordinator 工具面。
- 旧工具名保留为内部兼容 dispatch，不再出现在 `SHE_TEAM_TOOL_NAMES` / `tools/list`。

### 5. 文档

- 新增 `docs/20261223-优化-A2A消息与Team共享空间.md`。
- 更新 `docs/WORKSPACES.md`、`docs/SANDBOX-BROKER.md` 与 `docs/TASKS.md` 的星型共享空间和工具面口径。

## 验证

```text
pnpm release:check-versions              ✓ companion=0.8.63-dev.1 core=0.4.60-dev.1
pnpm security:check                      ✓ release hygiene ok: 1382 files scanned
pnpm notices:check                       ✓
pnpm typecheck                           ✓
pnpm test                                ✓ 234 个测试文件 / 1359 个测试
pnpm pwa:build                           ✓
git diff --check                         ✓
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ 0.4.60-dev.1 (control=ok, broker=ok)
verify-companion-bundle                  ✓ 0.8.63-dev.1
release hygiene (tracked + generated)    ✓ 1516 files scanned
```

## 产物校验值

```text
sha256 core:      d9bbc9f172595c8eb314ec00d0ecef9bd9d7404b72b622867fdaec3e031e1672
bytes core:       487192

sha256 companion: 87011d22707070be60ed5ea9773b3862bd00abb003ff8fa384d6706018f8baf4
bytes companion:  1879288

sha256 launcher:  7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997
bytes launcher:   37987

sha256 companion manifest: 9b6e3db6da3d949c4aa0be2ea0b0a5ce77085f371f1eeaf11a1b17b4ce8ef439
bytes companion manifest:  1201

sha256 core manifest:      4527a26b63cd9d30e562bbb3f9e3a3892f7a2157e747ec5aeff342d6a49ad299
bytes core manifest:       773

sha256 runtime images:     4b81f84cec6409e4125c3c2663210a640b8b8059736f6ebd8be210e1f0fd38e1
bytes runtime images:      8585

sha256 install-companion.sh:   0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
sha256 install-companion.ps1:  e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75

buildId:           20261224091407
source commit:     479c9639374ccdf5a3d04e801491e68926266fcb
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

- 本地构建与校验完成：core/companion bundle smoke、companion bundle verify、PWA build、`pnpm typecheck`、`pnpm test`（234 files / 1359 tests）、notices、security 与 release hygiene（1516 files）通过；
- GitHub fixed Release `dev` 已更新为 `SHE dev 0.8.63-dev.1`（prerelease），上传 core/companion bundle、launcher、dev manifests、`runtime-image-manifest.json`、installers、`DEV-RELEASE-0.8.63-dev.1.md` 与 `DEV-RELEASE.md`；Release asset digest 与本地 staging 一致；
- Pages dev 在线复核通过：`/dev/core-release-manifest.json` 与 `/dev/companion-release-manifest.json` 返回 `0.4.60-dev.1` / `0.8.63-dev.1`（buildId `20261224091407`，source commit `479c963`），在线 core/companion bundle 与 launcher SHA-256 及 bytes 均与下方校验值一致；
- GitHub Release fallback URL 已复核 core/companion manifest、bundle 与 launcher 的 SHA-256/bytes，并与 Pages dev 在线产物逐字节一致；
- GitHub Actions：发布提交 `0cfd3e6` 的 CI run `51480734786` 与 Pages run `51480734827` success；Platform Smoke run `51480734887`（`windows-latest` + `macos-latest`）首轮 `macos-latest` 排队后被取消，重跑失败 job 后成功；
- 本次发布已完成去敏检查：tracked + generated release hygiene（1516 files）通过；发布说明与两个解压 bundle 文本未发现真实凭据、租户 ID、附件 ID、内部工单或开发者本地路径。

## 兼容性与已知限制

- SQLite v40 为纯加列迁移；已有任务行 `title/resultPath` 为 `NULL` 时按旧行为展示。
- A2A 指针字段均为可选，旧式 `request` 与 `team_send_message.text` 仍可继续使用。
- 星型拓扑会移除 Worker 之间旧的自动 mesh 挂载，但不会删除或重建已有共享目录与文件；显式跨 Team ro 分享仍保留。
- Coordinator 仍保留一次委派规划 turn 与一次轻量报告确认 turn；本次已去除报告处理中的交互 session 历史重放和 Worker 原文重复回传。
- 已有 sandbox 需要执行一次星型同步/重绑后才会应用新的共享挂载权限；忙碌 sandbox 会在空闲后重试。
