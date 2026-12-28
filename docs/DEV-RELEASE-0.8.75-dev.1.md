# SHE dev release 0.8.75-dev.1 / core 0.4.72-dev.1

> Channel: `dev`
> Companion: `0.8.75-dev.1`
> Core: `0.4.72-dev.1`
> 主题：Sandbox Agent 注入 Prompt 精简、委派边界纠正与角色隔离
> 状态：已发布并完成 GitHub Release `dev` 资产、Pages dev 在线 manifest/bundle/launcher 与 actions 复核。

## 发布内容

### 1. Coordinator Team context 前置委派边界

- 在 Coordinator task Team context 最前部注入明确边界：
  - 委派只用于需要其他 Agent 独立执行、或用户明确要求对指定 Worker/Team 运行测试的任务；
  - 问候、状态询问、连通性检查（如 `ping`、是否在线）以及当前 Agent 能直接完成的工作不委派；
  - 模糊的 `test` 不解释为测试 Worker/Team；`test this change` 按本地代码测试处理；
  - 明确测试时只使用用户指定的 Worker，每个一个有界任务；禁止因为请求短或模糊而向全部 Worker fan out。
- 委派边界位于成员目录与委派流程之前，且同时在 `team_delegate_task` 工具描述中保留精简版本。

### 2. 修复 Worker 被注入 Coordinator 专用指令

- 原 `team-prompt-context.ts` 的公共尾句会同时注入 Coordinator 与 Worker，Worker 虽然工具面没有 `team_delegate_task`，仍会看到“standard first path to activate a Worker”等指令。
- 现按角色生成：Worker task/mailbox context 不再包含 `team_delegate_task` 或 `team_list_members` 指引，只保留身份、精确 `resultPath`、Coordinator 联系方式与协作规则。
- Mailbox context 分别生成 Coordinator / Worker 分支，`team_context` 与 `team_list_members` 的提示与真实工具能力一致。

### 3. Prompt 精简与去重

- Coordinator 成员目录移除逐成员 shared 路径，压缩为 `displayName | agentId | alias? | role | enabled`；在线/会话/忙碌状态按需调用 `team_list_members`。
- 文件投递 context 只保留 `/outbox` + `task_publish_artifact` 与 recipient 约束，不再重复 Team 交接、消息卫生和 `Current task`。
- 合并/删除重复的共享目录、消息指针、`task.report` 与宿主遥测说明；字段级合同集中到工具描述/schema。
- 以 1 Coordinator + 3 Worker、含 task/workspace 的固定样例实测：
  - Coordinator Team context：3,246 → 1,885 字符；合并文件投递后 3,903 → 2,200；
  - Worker Team context：2,855 → 1,027 字符；合并文件投递后 3,512 → 1,342；
  - 文件投递 context：655 → 313 字符；
  - Coordinator / Worker mailbox context：944 / 933 → 772 / 713 字符。

### 4. Team 工具描述统一

- 在 `@she/protocol` 集中定义 `TEAM_DELEGATION_BOUNDARY` 与 `team_context` / `team_send_message` / `team_delegate_task` 描述常量。
- 删除 `team_delegate_task` 的“standard first-activation path”和 `team_send_message` 的“先调用 `team_delegate_task`”无条件引导。
- Canonical Team MCP 定义与 Qoder 内嵌 SDK 工具复用同一描述；runtime sidecar assets 已重新生成。

## 审核结论

| 项目 | 状态 | 位置 |
| --- | --- | --- |
| 委派边界前置与语义完整 | 已实现 | `packages/protocol/src/team-tools.ts`、`apps/control-plane/src/team-prompt-context.ts` |
| Worker 不再收到委派指令 | 已实现 | `apps/control-plane/src/team-prompt-context.ts` |
| 成员表压缩与 shared 路径去重 | 已实现 | `apps/control-plane/src/team-prompt-context.ts` |
| 文件投递 context 与 Team context 解耦 | 已实现 | `apps/control-plane/src/team-prompt-context.ts` |
| Canonical / Qoder 工具描述同步 | 已实现 | `packages/agent-runtime/src/team-tool-definitions.ts`、`packages/adapters/agent-qoder/src/team-tools.ts` |
| 关键词硬拦截 | 未引入 | 宿主仍仅按显式 `team_delegate_task` 调用创建子任务 |
| fanout/depth 权限上限 | 未改变 | 默认值仍为 `maxFanout=3` / `maxDelegationDepth=1` |

审核确认：不修改 Team MCP input schema、Gateway API、Companion API、SQLite schema 或 Agent Runtime Protocol。

## 兼容性与边界

- Prompt 优化只能降低模型误判概率，不能证明某次历史事件由 Prompt 单独导致；真实模型行为仍建议通过独立评测矩阵按需验证。
- 未按 `test` / `ping` 等关键词做控制面拦截或改写，用户请求原文仍透传至任务事件和模型 prompt。
- Coordinator 紧凑成员目录不包含 shared 路径；需要更多成员状态时使用 `team_list_members`，Worker 结果路径由 `team_delegate_task` 返回及 `task.report` 提供。
- 若后续调整委派文案，需保持 `TEAM_DELEGATION_BOUNDARY` 与工具描述常量同步，并重新生成 runtime assets。

## 验证

```text
pnpm release:check-versions              ✓ companion=0.8.75-dev.1 core=0.4.72-dev.1
pnpm security:check                      ✓ release hygiene ok: 1454 files scanned
pnpm notices:check                       ✓
pnpm typecheck                           ✓
pnpm test                                ✓ 254 files / 1572 tests
pnpm pwa:build                           ✓
git diff --check                         ✓
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ 0.4.72-dev.1 (control=ok, broker=ok)
companion bundle verify                  ✓ 0.8.75-dev.1
runtime image manifest                   ✓ 10/10 present
release hygiene (tracked + generated)    ✓ 1594 files scanned
```

新增/更新回归覆盖：

- Coordinator 委派边界位于委派流程和成员目录之前；
- Worker task/mailbox context 不包含 `team_delegate_task` / `team_list_members`；
- 文件投递 context 不再包含 Team 共享目录、`team_send_message` 或 `Current task`；
- Coordinator / Worker 合并 prompt 与 mailbox 长度预算；
- Canonical 与 Qoder 工具描述一致性，且不含旧的无条件委派文案；
- `TaskRunner` 对 `ping` / `测试` / `测试一下这个改动` 原文透传，不自动创建子任务。

## 产物校验值

```text
sha256 core:                   851abe54c66e0d4dab50515459fe6cb396a19ce587ef47ce819b6bf30f33806d
bytes core:                    551905

sha256 companion:              69308965adc081b74dd07ef56da8a5788dbc435842698f8b06e9eb3bd331307b
bytes companion:               3636296

sha256 launcher:               7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997
bytes launcher:                37987

sha256 companion manifest:     e4b673cc8862024fcb1d93ed6810ed56298568f2aeb269d201421f3b48bbdf09
bytes companion manifest:      1201

sha256 core manifest:          0f4bb02cd65405062c72a861306c32b4487c9a0ca147eff08731bc56b7c919d6
bytes core manifest:           773

sha256 runtime images:         4835b6ceac9f8e346dd3c59420d7e3b2abaad9396b1dc3880d46d57160105105
bytes runtime images:          9115

sha256 install-companion.sh:   0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
sha256 install-companion.ps1:  e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75

buildId:           20261228075410
source commit:     af518699664b565a58e590ede1b2054357fcdd8a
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

- 本地构建与门禁通过：版本一致性、tracked release hygiene（1454 files）、第三方 notices、typecheck、完整测试（254 files / 1572 tests）、PWA build、dev release bundle、core bundle smoke、companion bundle verify、runtime image manifest（10/10）与生成产物 release hygiene（1594 files）均通过；
- GitHub fixed Release `dev` 已更新为 `SHE dev 0.8.75-dev.1`（prerelease），上传 core/companion bundle、launcher、dev manifests、`runtime-image-manifest.json`、installers、`DEV-RELEASE-0.8.75-dev.1.md` 与 `DEV-RELEASE.md` 共 10 个资产；Release asset size 与 SHA-256 digest 和本地 staging 逐一一致；
- Pages dev 在线复核通过：`/dev/core-release-manifest.json` 与 `/dev/companion-release-manifest.json` 返回 `0.4.72-dev.1` / `0.8.75-dev.1`（buildId `20261228075410`，source commit `af518699`）；在线 core/companion bundle 与 launcher 的 SHA-256/bytes 均与 manifest 一致；
- GitHub Actions：CI run `52191217812` success；Pages run `52191217783` success；Platform Smoke run `52191217765` success（Windows 与 macOS 均通过）；
- 发布前已完成去敏检查：tracked + generated release hygiene、提交 diff 与发布说明未发现真实凭据、租户 ID、附件 ID、内部工单或开发者本地路径。
