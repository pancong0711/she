# SHE dev release 0.8.44-dev.1 / core 0.4.41-dev.1

> Channel: `dev`
> Companion: `0.8.44-dev.1`
> Core: `0.4.41-dev.1`
> 主题：Gateway 模型可用性预检与 Coordinator 成员别名可见性
> 状态：已发布到 GitHub Release `dev`；Pages dev 通道、Release asset digest 与产物 SHA-256 已复核，CI / Platform Smoke / Pages workflow 均通过。

## 发布内容

本版补齐 Gateway 入队前的模型可用性提示，并让 Team Coordinator 能在成员上下文和 Team MCP 工具中看到、使用同组成员 alias。不修改 `@she/client` 版本、SQLite schema、Broker 或 model-proxy 持久化格式；`@she/protocol` 仅新增可选 `alias` 字段。

### 1. 任务入队前的模型可用性预检

- `TaskSubmissionService` 新增可选 `modelReadiness` 探针，control plane 接到 `AgentRuntimeManager.modelReadiness()`；
- 入队前根据 runtime 诊断判断是否存在可用模型：
  - 已配置 SHE 每 Agent 模型但不在当前模型目录中：快速失败，不创建 Topic/Session/Task；
  - runtime 明确返回无模型、模型目录不可用或 model-proxy 未配置：快速失败；
  - 未设置 SHE 每 Agent 模型覆盖、但 runtime 有原生或 model-proxy 默认模型：正常放行，不误拦截；
  - runtime 不支持模型发现（legacy command runtime）：按原生默认模型放行；
- 错误提示按调用方身份区分：
  - Owner：提示通过 `/model select` 或 PWA Agents 页面设置模型，并确认 Model Access 中已有可用 Provider Route；
  - 普通 User（User Connector）：提示联系 owner 在 SHE 中配置模型后再试；
  - PWA/API/内部任务：提示先修复 Agent 模型配置；
- model readiness 结果缓存 10 秒；`AgentRuntimeManager.update()`（模型/启用状态变更）与 `refreshHealth()` 会立即失效缓存；
- 诊断探针本身异常时不阻断路由，交由执行阶段回传具体 runtime 错误。

### 2. Coordinator 成员 alias 可见性与工具解析

- 注入 Coordinator 的 Team prompt context 在同组成员列表中展示 owner 管理的 `alias`；
- `team_list_members` 的 `TeamToolMemberView` 新增可选 `alias?: string`；
- `team_context.self` 新增可选 `alias?: string`；
- `team_delegate_task.workerAgentId` 与 `team_send_message.recipient.agentId` 支持同组成员 alias 解析：
  - 规范 Agent ID 优先；
  - alias 必须命中当前 TeamGroup 的成员；
  - 后续仍执行原有成员资格、enabled、在线状态与 Coordinator 权限校验；
- Worker 的上下文和成员可见范围保持不变：Worker 仍不能列出成员，也看不到其他成员 alias；
- alias 修改权限仍为 owner-only，Coordinator 仅只读使用。

## 预期结果

升级 Companion + Core 并重启后：

- 向无可用模型的 Agent 发送普通消息或 `/submit` 时，不再创建空排队任务，而是立即收到可操作提示；owner 会看到 `/model select` / Agents 页面指引，普通 user 会看到联系 owner 的提示；
- 仅未设置 SHE 模型覆盖、但 sandbox/model-proxy 已有默认模型的 Agent 仍可正常对话；
- Team Coordinator 可通过 prompt context 与 `team_list_members` 看到同组成员 alias；
- Owner 对 Coordinator 说“让 coder 执行 X”时，Coordinator 可识别 `coder` 对应成员，并在 `team_delegate_task` / `team_send_message` 中直接使用 alias 或规范 Agent ID；
- Worker 仍无法枚举其他成员或读取其 alias。

## 验证

```text
pnpm typecheck                           ✓
pnpm test                                ✓ 209 个测试文件 / 1081 个测试
pnpm notices:check                       ✓
pnpm security:check                      ✓ release hygiene ok: 1261 tracked files
pnpm release:check-versions              ✓ companion=0.8.44-dev.1 core=0.4.41-dev.1
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ 0.4.41-dev.1 (control=ok, broker=ok)
verify-companion-bundle                  ✓ 0.8.44-dev.1
release hygiene (tracked + generated)    ✓ 1394 files scanned
```

## 产物校验值

```text
sha256 core:      8b7c352dc4148abc83c36dd39088633aa49d3577315817a4915e8a4355721f47
bytes core:        408518

sha256 companion:  3bc06ec7d84d5501dd013c938d2e4bcfe2c2b40036ca8aebaf14c6f505ff6fb3
bytes companion:   1931102

sha256 launcher:   03dc906563f40d2823699ac69e28d0df5457d48e063626e2142c1d4b488d5079
bytes launcher:    37662

sha256 companion manifest: 764e9b69320c194030c0151e7dc7a98413446c309c977dc50cc8a774ee946ecc
sha256 core manifest:      11acafb48f7c8ce35dea1844f663a6e6a2d1eb7d745d5c0d257b1a68788696c3
sha256 runtime images:     344d06320b25b6df5af6d83bb5ac568dfe1455dca91abf2b6b225dae6fadef36

sha256 install-companion.sh:   0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
sha256 install-companion.ps1:  e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75

buildId:           20261220193033
source commit:     0bf8e444d31ff2fd452cda90c45d5dae54e01ff8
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
- GitHub fixed Release `dev` 已更新为 `SHE dev 0.8.44-dev.1`（prerelease），上传并覆盖 manifests、core/companion bundle、launcher、`runtime-image-manifest.json`、installers 与 release notes；
- Release asset digest 已复核：companion bundle `3bc06ec7d84d5501dd013c938d2e4bcfe2c2b40036ca8aebaf14c6f505ff6fb3`（1931102 bytes）、core bundle `8b7c352dc4148abc83c36dd39088633aa49d3577315817a4915e8a4355721f47`（408518 bytes）、launcher `03dc906563f40d2823699ac69e28d0df5457d48e063626e2142c1d4b488d5079`（37662 bytes）、两个 manifest 与 runtime image manifest 均与本地 staging 一致；
- Pages dev 在线复核通过：`/dev/core-release-manifest.json` 与 `/dev/companion-release-manifest.json` 返回 `0.4.41-dev.1` / `0.8.44-dev.1`，在线下载的 core/companion bundle 与 launcher SHA-256 均与下方校验值一致；
- GitHub Actions：CI run `50619746796` success、Platform Smoke run `50619746773` success、Pages run `50619746714` success；
- 远端 `main`、`feat/connector-access-simplification` 与 `dev` tag 指向包含本次发布产物的 commit。

## 兼容性

- 不修改 `@she/client` 版本、SQLite schema、Broker、model-proxy capability 与历史 Provider Route 数据；
- `@she/protocol` 的 `alias` 变更均为可选字段，旧调用方与旧 Connector 无需升级即可继续工作；
- 未提供 `modelReadiness` 探针或 `agentAliasMap` 的旧调用方保持原有行为；
- `/model`、`/model select`、`/submit`、`/connect` 与 Team 工具既有 Agent ID 调用保持兼容；
- 普通 user 仍不能执行 owner 命令或修改模型/别名。

## 已知限制

- 模型可用性预检以 runtime 诊断结果为依据；诊断探针自身异常时不拦截路由，由执行阶段回传具体模型错误；
- 旧版命令型 runtime 若不提供模型发现，SHE 会按“使用 sandbox 原生默认模型”放行；
- alias 是 owner 全局映射，同一时间一个 Agent 只有一个 alias，不按 Connector 或平台用户隔离；
- Coordinator 仅在 Team 成员范围内看到 alias；仅关联 Gateway Connector 但不在同一 TeamGroup 的 Agent 不会出现在成员列表中。
