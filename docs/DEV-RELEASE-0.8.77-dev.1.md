# SHE dev release 0.8.77-dev.1 / core 0.4.74-dev.1

> Channel: `dev`
> Companion: `0.8.77-dev.1`
> Core: `0.4.74-dev.1`
> 主题：Sandbox Agent 进度句早停修复与 Coordinator 委派等待兜底
> 状态：已发布并完成 GitHub Release `dev` 资产、Pages dev 在线 manifest/bundle/launcher 与 actions 复核。

## 发布内容

本版本建立在已发布的 `0.8.76-dev.1` 之上，修复 Sandbox Agent 在长链路任务中以进度/计划句提前结束 turn 并被宿主记为完成的问题，同时补齐 Coordinator 委派子任务未等待的宿主兜底。

### 1. Sandbox Agent 进度句早停检测与有界自动续跑

- `TaskRunner` 在 `turn-end=completed` 时检查本轮最终 assistant 文本：
  - 本轮已有工具调用且末条为“我来/我先/我再/接下来…”或英文 action-plan 句；
  - 或本轮零工具调用但末条为多步计划句（含“然后/接着/then”等连接词）。
- 命中后自动追加一条 `[SHE host auto-continuation]` prompt 继续同一任务；默认最多 1 次，可通过 `SHE_TASK_AUTO_CONTINUATION_MAX` 配置为 0–3（0 禁用）。
- 若自动续跑后仍以计划/进度句结束，任务不静默记为 `succeeded`，而是转为 `needs_attention`（错误码 `agent_progress_only_turn`）。
- 新增 `task.auto_continuation` 审计事件，记录 `attempt` 与 `continued` / `exhausted` 结果，便于统计此类静默中断。

### 2. Coordinator 委派子任务等待兜底

- Coordinator 结束 turn 时若仍有活跃子任务（`parentTaskId` 指向当前任务且处于非终态），`TaskRunner` 不再把父任务直接标记为 `succeeded`：
  - `TaskWaitService.beginDelegatedChildrenWait` 注册 durable reply wait（`refId: delegated-children:<parentTaskId>`）；
  - 父任务进入 `waiting_reply`，子任务 `task.report` 到达后按既有 `resolveReplyForTaskReport` 路径唤醒并恢复父任务。
- 新增 `TaskRepository.listActiveByParent`（内存与 SQLite 实现），用于在 turn 结束边界检查活跃子任务。
- 恢复 Coordinator prompt 的 `team_wait_for_task` 有界等待指引，并同步 `team_delegate_task` 工具描述；Coordinator/Worker Team context 明确不得以计划/进度消息结束 turn，同时仍满足既有注入长度预算。

### 3. 未改变的部分

- 不按 `test` / `ping` 等关键词拦截或改写用户请求；
- 不降低默认 `maxFanout` / `maxDelegationDepth`；
- 不修改 Team MCP input schema、Gateway API、Companion API 或 SQLite schema；
- 自动续跑仅对 sandbox Agent 启用；非 sandbox Agent 与配置为 0 时保持原行为。

## 审核结论

| 项目 | 状态 | 位置 |
| --- | --- | --- |
| 进度句检测与多语言保守判定 | 已实现 | `packages/control/src/turn-completion-guard.ts` |
| 有界自动续跑、耗尽转 `needs_attention` | 已实现 | `packages/control/src/task-runner.ts` |
| 续跑/耗尽审计事件 | 已实现 | `packages/core/src/events.ts`、`packages/control/src/task-runner.ts` |
| Coordinator 活跃子任务等待与恢复 | 已实现 | `apps/control-plane/src/task-wait-service.ts`、`apps/control-plane/src/main.ts`、`packages/control/src/task-runner.ts` |
| 活跃子任务查询（内存 + SQLite） | 已实现 | `packages/core/src/ports.ts`、`packages/control/src/in-memory.ts`、`packages/store-sqlite/src/repositories/task-repository.ts` |
| Prompt 等待指引与防进度句结束规则 | 已实现 | `apps/control-plane/src/team-prompt-context.ts`、`packages/protocol/src/team-tools.ts` |
| 配置开关 `SHE_TASK_AUTO_CONTINUATION_MAX` | 已实现 | `apps/control-plane/src/config.ts` |

## 兼容性与边界

- `task.auto_continuation` 为新增审计事件类型，不改变既有 Team/Agent/Gateway 协议字段；
- 自动续跑产生的新 prompt 使用独立 `promptId` / `idempotencyKey`（`<taskId>:auto-continue:<n>`），不会与首次 prompt 冲突；
- Coordinator 子任务等待使用既有 `reply` durable wait 机制，默认等待上限与任务 turn timeout 对齐（默认 30 分钟）；
- 文本检测采用保守规则：普通终答、`Let me know` 类收尾、单步未来句和问句不会触发续跑；已有工具调用的多步任务会结合未来动作句判断。

## 验证

```text
pnpm release:check-versions              ✓ companion=0.8.77-dev.1 core=0.4.74-dev.1
pnpm notices:check                       ✓
pnpm security:check                      ✓ release hygiene ok: 1456 files scanned
pnpm typecheck                           ✓
pnpm test                                ✓ 255 files / 1587 tests
git diff --check                         ✓
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ 0.4.74-dev.1 (control=ok, broker=ok)
companion bundle verify                  ✓ 0.8.77-dev.1
runtime image manifest                   ✓ 10/10 present
release hygiene (tracked + generated)    ✓ 1602 files scanned
```

新增/更新回归覆盖：

- `turn-completion-guard.spec.ts`：中英文进度句、正常终答、问答、单步/多步计划判定；
- `task-runner.spec.ts`：sandbox 自动续跑、续跑耗尽转 `needs_attention`、非 sandbox 不续跑、活跃子任务转 `waiting_reply`、`task.auto_continuation` 事件；
- `task-wait-service.spec.ts`：委派子任务等待注册与 `task.report` 恢复；
- `sqlite-store.spec.ts`：`listActiveByParent` 内存/SQLite 行为；
- prompt 与 Team MCP 测试：`team_wait_for_task` 指引、角色隔离与长度预算。

## 产物校验值

```text
sha256 core:                    fcd27d3c2528239e04443ec4a3c24562d11fab742d246daaf26664f3807d5cc0
bytes core:                    554667

sha256 companion:               a7c84b30bfcf3821a450c3a435d789db4f0f788305d6f8befff00d2206f5fe89
bytes companion:                4521489

sha256 launcher:                7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997
bytes launcher:                 37987

sha256 companion manifest:      410b11195b8ccdd1b3abcb11c7c24f271d0bbf1d786c84aa8921f4a71088f375
bytes companion manifest:       1201

sha256 core manifest:           a8d7a5f855042ba11d402785096e3ac7429cfc249e431a32f4138f8d27b57c46
bytes core manifest:            773

sha256 runtime images:          ccec36bf41c523ac4326b1ff5d59d36f351ea2ee95eac7d32a42ab6c45c1fc56
bytes runtime images:           9115

sha256 install-companion.sh:    0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
sha256 install-companion.ps1:   e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75

buildId:            20261228120442
source commit:      1770ac79709ad3bb7f95fbdcebc27140852e52c6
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

- 本地构建与门禁通过：版本一致性、tracked release hygiene（1459 files）、第三方 notices、typecheck、完整测试（255 files / 1587 tests）、PWA build、dev release bundle、core bundle smoke、companion bundle verify、runtime image manifest（10/10）与生成产物 release hygiene（1603 files）均通过；
- GitHub fixed Release `dev` 已更新为 `SHE dev 0.8.77-dev.1`（prerelease），上传 core/companion bundle、launcher、dev manifests、`runtime-image-manifest.json`、installers、`DEV-RELEASE-0.8.77-dev.1.md` 与 `DEV-RELEASE.md` 共 10 个资产；Release asset size 与 SHA-256 digest 和本地 staging 逐一一致；
- Pages dev 在线复核通过：`/dev/core-release-manifest.json` 与 `/dev/companion-release-manifest.json` 返回 `0.4.74-dev.1` / `0.8.77-dev.1`（buildId `20261228120442`，source commit `1770ac79`），在线 core/companion bundle 与 launcher 的 SHA-256/bytes 均与 manifest 一致；
- GitHub Actions：CI run `52221791703` 首次运行 Node 22 PWA layout smoke 出现启动端口 `ECONNREFUSED`（Node 24 同步骤通过），重跑后 success；Pages run `52221791722` success；Platform Smoke run `52221791701` success（macOS 与 Windows 均通过）；
- 发布前已完成去敏检查：tracked + generated release hygiene、提交 diff 与发布说明未发现真实凭据、租户 ID、附件 ID、内部工单或开发者本地路径。
