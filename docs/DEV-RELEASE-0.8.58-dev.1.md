# SHE dev release 0.8.58-dev.1 / core 0.4.55-dev.1

> Channel: `dev`
> Companion: `0.8.58-dev.1`
> Core: `0.4.55-dev.1`
> 主题：Team 协作审批、等待队列、Session 串行化与通信治理（M11.1–M11.8）
> 状态：已发布到 GitHub Release `dev`；Pages dev 通道、Release asset digest 与产物 SHA-256 已复核，CI / Platform Smoke / Pages workflow 均通过。

## 发布内容

### 1. Team 审批可信边界与 Grant 路由

- `she_team` MCP 权限自动放行：ACP/Qwen 权限事件保留工具名、`_meta.toolName`、`_meta.is_mcp_tool_approval` 与 `mcpServer/mcpTool`；仅可信 `she_team` MCP 返回 `allow`（`permission.allow.team-mcp`），外部 MCP 继续 ask/deny。
- 修复 MCP 身份信任边界：工具名前缀与 harness `_meta` 为权威，模型可控 `rawInput.serverName` 不能冒充 `she_team`。
- Bash/action 归一化：`command` 优先识别 shell；shell 缺命令返回 `permission.ask.shell-command-unavailable`；普通未知 shell 为 ask medium，危险命令与 high/critical 继续 fail-closed。
- `ApprovalRouting` 持久化 `policy | coordinator | owner` 及 reason/coordinatorAgentId/grantId/detail；仅当前 Coordinator 委派且有覆盖风险 `ApprovalGrant` 时由 Coordinator 代批，自批/超风险/范围外/无 Grant 直接 Owner 并写明原因。
- PWA Approvals / Authorizations 展示路由、原因、Grant 与跳转；缺 Grant 时提示一键配置；Gateway 新增 `/approvals`、`/approve <id>`、`/reject <id>` 文字兜底（Owner/本机，未解析 principal 的 Connector 拒绝）。
- 审批过期/取消回送 reject/cancel 到 runtime，释放 Worker active prompt，`repliesFailed` 计数可见。

### 2. Session 串行、持久化等待与 5 任务队列

- SQLite schema v30 新增 `task_waits`；Task 状态新增 `ready` 与 `waiting_reply / waiting_approval / waiting_resource / waiting_job`。
- 同一 `AgentSession` 的 Task turn 与 mailbox turn 经统一 per-AgentSession 锁串行；等待中的 Session 会让 mailbox claim 释放而不消耗重试次数；TopicQueue 对同一 Session 与 lane 保持占用但不计入 Agent active 并发。
- 审批等待释放 per-Agent turn 执行槽（保留 Session 锁），审批 resolve/cancel/expire 通过 control observer 在回送 runtime 前重新取得 Agent 槽并唤醒原任务。
- `team_send_message`/`team_send_file` 的 replyExpected 请求登记 reply wait；agent turn 结束仍等待时进入 `waiting_reply`；correlation response 命中等待后以 `deliveryClass=control` 落库，任务升为 `ready` 并由 TopicQueue 优先 claim，在原 AgentSession 使用回复上下文恢复；普通 mailbox 不再二次唤醒。
- 每 Agent queued 上限默认 5（`SHE_AGENT_MAX_QUEUED_TASKS`，0=不限），超限返回 `agent_queue_full` 与 `retryAfterMs=1000`；`AgentWorkView` 展示 `waiting`、`activeWaits`、`maxQueuedTasks`、`queueFull`。

### 3. Worker 激活与通信治理

- `team_delegate_task` 作为 Worker 首次激活标准路径；`team_send_message` 目标无 Team Topic Session 时不再 deferred，直接返回 `no_active_team_session` skipped 并提示 `team_delegate_task`；`team_send_file` 先检查 Team Session。
- `team_list_members` 拆分 `online`、`hasActiveSession`、`hasTeamTopicSession`、`busy`。
- mailbox 同 recipient/session 批处理（最多 20 条/批、25ms 合并窗口、urgent/batchable=false 绕过）；wake/replyExpected/batchable 持久化；passive notice 不触发独立 LLM turn。
- `task.report` 单一权威与重复协调消息抑制；线程消息/字节预算与 agent-agent 连续往复保护；`team_list_messages` 支持 after/unreadOnly 游标；mailbox 只注入精简 Team context。
- 新增 `GET /v1/communications/delivery/status`、`GET /v1/communications/metrics`（任务/线程/Agent 消息量、task token、批处理/passive/dup/control 计数、等待统计、全局 model-proxy token/估算费用）；PWA Teams / Agents 与 CLI `communications metrics|delivery`。

## 验证

```text
pnpm typecheck                           ✓
pnpm test                                ✓ 220 个测试文件 / 1212 个测试
pnpm notices:check                       ✓
pnpm security:check                      ✓
pnpm release:check-versions              ✓ companion=0.8.58-dev.1 core=0.4.55-dev.1
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ 0.4.55-dev.1 (control=ok, broker=ok)
verify-companion-bundle                  ✓ 0.8.58-dev.1
release hygiene (tracked + generated)    ✓ 1451 files scanned
```

## 产物校验值

```text
sha256 core:      fbd8df29ee7fda67d3f533a48446e70961f7b6df908866c1ab75f4cd2694e1d6
bytes core:       447769

sha256 companion: cb7f3958a1322777129868ee89cf8dd8bf1c46c16241a11a721b81f6725c8843
bytes companion:  1851740

sha256 launcher:  7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997
bytes launcher:   37987

sha256 companion manifest: 809df18c8bae5fc3f8cb947f97bab820c055e0de873e8186ea38689088a59827
sha256 core manifest:      47b98fb67a2d2b8f6f91202c3f90fc60cf76c0ebb774c8928704bb990a1a014f
sha256 runtime images:     4b81f84cec6409e4125c3c2663210a640b8b8059736f6ebd8be210e1f0fd38e1

sha256 install-companion.sh:   0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
sha256 install-companion.ps1:  e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75

buildId:           20261222150520
source commit:     317158950f0a9e1b9fc3d296fb579f31896d74aa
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

- 本地构建与校验完成：core/companion bundle smoke、companion bundle verify、PWA build 与 release hygiene（1451 files）通过；
- GitHub fixed Release `dev` 已更新为 `SHE dev 0.8.58-dev.1`（prerelease），上传 core/companion bundle、launcher、dev manifests、`runtime-image-manifest.json`、installers、`DEV-RELEASE-0.8.58-dev.1.md` 与 `DEV-RELEASE.md`；Release asset digest 与本地 staging 一致；
- Pages dev 在线复核通过：`/dev/core-release-manifest.json` 与 `/dev/companion-release-manifest.json` 返回 `0.4.55-dev.1` / `0.8.58-dev.1`（buildId `20261222150520`，source commit `3171589`），在线 core/companion bundle 与 launcher SHA-256 均与下方校验值一致；
- GitHub Actions（发布提交 `fb8013f`）：CI run `50998123975` success（Node 22 headless Chrome 启动失败后重跑通过）、Platform Smoke run `50998124032` success、Pages run `50998123978` success；
- 本次发布已完成去敏检查：tracked + generated release hygiene 通过；提交 diff、发布说明与 bundle 解压文本未发现真实凭据、租户 ID、附件 ID 或开发者本地路径。

## 兼容性

- SQLite schema 升至 v30（新增 `task_waits` 表，不破坏既有表）；重启 control-plane 自动迁移；
- `ApprovalService.onSettled`、`AgentWorkView` 扩展字段、`TaskWaitRepository` 与 `TeamToolMemberView` 新字段均为向后兼容增量；
- Team 工具路径不再产生 deferred 消息；`CoordinationService.deferNoSession` 内部兼容选项仍保留；
- companion `0.8.58-dev.1`、core `0.4.55-dev.1`；
- M11.9 Sandbox 多 API Key（Codex / Claude Code）不在本版范围。

## 已知限制

- M11.9 Sandbox 多 API Key 聚合 Route（Codex / Claude Code）仍待开发；
- 外部 Connector 仓库对 `approval.routing` 的富卡片渲染未在本仓库验证；SHE 已提供协议字段与 `/approvals`、`/approve`、`/reject` 文字兜底；
- 等待态 release/reacquire 的跨进程/真实多 Worker 压力验证仍待补；
- model-proxy token/费用仍为全局汇总，尚未按 sandbox/agent/task 归因。
