# SHE dev release 0.8.81-dev.1 / core 0.4.78-dev.1

> Channel: `dev`
> Companion: `0.8.81-dev.1`
> Core: `0.4.78-dev.1`
> 主题：Team 任务 Prompt 恢复 Coordinator/Worker 共享区协作闭环
> 状态：已发布并完成 GitHub Release `dev` 资产与 Pages dev 在线 manifest/bundle/launcher 复核；CI、Pages、Platform Smoke（Windows + macOS）均 success。

## 发布内容

本版本建立在已发布的 `0.8.80-dev.1` 之上，修复 Team prompt 精简后 Coordinator/Worker 协作闭环提示不够明确的问题。

### 1. 恢复四步协作闭环

`apps/control-plane/src/team-prompt-context.ts` 的 `buildTaskTeamPromptContext` 在不扩大预算的前提下，重新明确以下流程：

1. **Coordinator 写需求到自己的共享区 task dir**：
   `- Shared folder: yours is ...; task dir <rel>/ (write brief.md + inputs there).`
2. **通过 `team_delegate_task` 委派并激活 Worker**：
   `- Flow: team_delegate_task(workerAgentId, title, briefPath/inputPaths; omit resultPath) -> team_wait_for_task (bounded) before ending; never finish while children run.`
   委派不是发消息；`team_delegate_task` 创建子任务并启动 Worker Team session。
3. **Worker 在自己的共享区 task dir 产出**：
   `- Shared folder: ...; task dir: <rel>/ (read brief/inputs; write result.md + result/; Coordinator read-only).`
   显式 `resultPath` 分支同样补回 `read brief/inputs`。
4. **宿主自动 `task.report` 回执到 Coordinator mailbox**：
   Coordinator context 增加 `SHE sends task.report to your mailbox automatically.`；Worker rules 增加 `SHE sends task.report automatically; no completion mail.`。Worker 完成时不需要也不应再通过 `team_send_message` 发完成消息；`TaskRunner.recordTaskReport` 自动生成 `kind: 'task.report'` 并投递。

### 2. 消息与委派边界保持不变

- `team_delegate_task` 是唯一创建子任务并激活 Worker 的路径；`team_send_message` 仅用于短指针、缺文件或决策，不用于新建委派或完成回执。
- `never duplicate via team_send_message` 规则继续保留，避免 Coordinator 重复转发自动 `task.report`。
- Worker 侧仍不含 `team_delegate_task`、`team_wait_for_task` 或委派边界文本，不改变角色隔离。

### 3. 预算与文案

- 4 成员 fixture（含 workspace/task）：
  - Coordinator Team context：**1,243 chars**（预算 ≤ 1,250）；
  - Worker Team context：**649 chars**（预算 ≤ 650）；
  - Worker combined（Team context + file delivery）：**817 chars**（预算 ≤ 850）。
- 同步更新 `docs/20261228-设计-SHE提示词精简与Codex模型适配修复方案.md` §11，记录本次恢复的闭环文案与机制边界。

### 4. 未改变的部分

- 不修改 Team MCP schema、角色工具面或权限判断；
- 不修改 `task.report` 生成与 mailbox 投递机制；
- 不修改 Task/Gateway/Companion API、SQLite schema、模型路由或 Codex Compact v2 模板；
- 不改变 DSH/OpenCode/Kimi/Claude Code/Codex 的 harness prompt。

## 审核结论

| 项目 | 状态 | 位置 |
| --- | --- | --- |
| Coordinator 四步闭环与 wait 规则 | 已实现 | `apps/control-plane/src/team-prompt-context.ts` |
| Worker 读取 brief/inputs、共享区产出、无完成 mail | 已实现 | `apps/control-plane/src/team-prompt-context.ts` |
| 委派与 mail 边界、角色隔离 | 保持 | 现有 Team tool surface 与 prompt 分支 |
| 四步闭环回归测试与预算断言 | 已实现 | `apps/control-plane/tests/team-prompt-context.spec.ts` |
| 设计与实现说明 | 已更新 | `docs/20261228-设计-SHE提示词精简与Codex模型适配修复方案.md` §11 |

## 兼容性与部署

- 仅调整宿主注入的 Team context 文案；随 Companion/Core 更新生效，无需重建已有 sandbox。
- 不新增环境变量、API 字段或持久化 schema。
- 现有 `team_delegate_task`、`team_wait_for_task`、`team_send_message` 与自动 `task.report` 行为不变。

## 验证

```text
pnpm release:check-versions              ✓ companion=0.8.81-dev.1 core=0.4.78-dev.1
pnpm notices:check                       ✓
pnpm security:check                      ✓ release hygiene ok: 1464 files scanned
pnpm typecheck                           ✓
pnpm test                                ✓ 255 files / 1595 tests
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ 0.4.78-dev.1 (control=ok, broker=ok)
companion bundle verify                  ✓ 0.8.81-dev.1
runtime image manifest                   ✓ 10/10 present
release hygiene (tracked + generated)    ✓ 1608 files scanned
```

生成物内容核对：

- core bundle 内已包含本次 prompt 文案：`write brief.md + inputs there`、`SHE sends task.report to your mailbox automatically`、`read brief/inputs; write result.md + result/`、`no completion mail`；
- companion bundle `VERSION` 为 `0.8.81-dev.1`，PWA 构建资源包含 `COMPANION_RELEASE_VERSION=0.8.81-dev.1`。

新增/更新回归覆盖：

- `apps/control-plane/tests/team-prompt-context.spec.ts`：
  - Coordinator context 断言写 brief/inputs、`team_delegate_task` 参数、Worker 共享区产出、自动 `task.report` mailbox 回执；
  - Worker context 断言读取 brief/inputs、写 `result.md`/`result/`、不发送完成 mail，且不出现 `team_delegate_task`；
  - 显式 `resultPath`、workspace 路径与长度预算断言保持通过。

## 产物校验值

```text
sha256 core:                    cec355ab4fa8c25f1cc73f173bbe5c429549de803107d9583f48f8f8d67dfbe4
bytes core:                     555530

sha256 companion:               042ada9a05c5ed2c794eafcaa17a3dd4fb44829b4e83946bc085813b7551a6b0
bytes companion:                4522165

sha256 launcher:                7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997
bytes launcher:                 37987

sha256 companion manifest:      d5baae27c1da74524d483a5f62f8bba5c2eb9ec97a4abb903f9b8d5ca09e42b0
bytes companion manifest:       1201

sha256 core manifest:           a6e2eee97b55dfe6f72e7981a0e7bc27cc8227393481cbd116e6e26ada9a5285
bytes core manifest:            773

sha256 runtime images:          a5be0af41c879f5cbe3f4074e7dda7463a113f6e84998f23c980d2b9bc819b5a
bytes runtime images:           9115

sha256 install-companion.sh:    0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
bytes install-companion.sh:     3455

sha256 install-companion.ps1:   e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75
bytes install-companion.ps1:    2776

buildId:            20261228205230
source commit:      226066d11c4859b48d55c92e4b26b9a30f0a8f25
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

- 本地构建与门禁通过：版本一致性、tracked release hygiene（1464 files）、第三方 notices、typecheck、完整测试（255 files / 1595 tests）、PWA build、dev release bundle、core bundle smoke、companion bundle verify、runtime image manifest（10/10）与生成产物 release hygiene（1608 files）均通过；
- GitHub fixed Release `dev` 已更新为 `SHE dev 0.8.81-dev.1`（prerelease，target `main`），上传 core/companion bundle、launcher、dev manifests、`runtime-image-manifest.json`、installers、`DEV-RELEASE-0.8.81-dev.1.md` 与 `DEV-RELEASE.md` 共 10 个资产；Release asset size 与 SHA-256 digest 和本地 staging 逐一一致；
- Pages dev 在线复核通过：`/dev/core-release-manifest.json` 与 `/dev/companion-release-manifest.json` 返回 `0.4.78-dev.1` / `0.8.81-dev.1`（buildId `20261228205230`，source commit `226066d1`），在线 core/companion bundle 与 launcher 的 SHA-256/bytes 均与 manifest 一致；在线解压 core bundle 已确认包含本次 prompt 文案；
- GitHub Actions：发布 manifests 提交 `b79d33a3` 的 CI run `52299288191` success（Node 22/24）、Pages run `52299288178` success、Platform Smoke run `52299288286` success（Windows + macOS）；
- 发布前已完成去敏检查：tracked + generated release hygiene、提交 diff 与发布说明未发现真实凭据、租户 ID、附件 ID、内部工单或开发者本地路径。
