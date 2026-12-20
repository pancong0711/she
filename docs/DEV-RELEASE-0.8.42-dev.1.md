# SHE dev release 0.8.42-dev.1 / core 0.4.39-dev.1

> Channel: `dev`
> Companion: `0.8.42-dev.1`
> Core: `0.4.39-dev.1`
> 主题：Gateway 交互式模型选择、分层帮助、更新命令与 sandbox-first 默认路径
> 状态：已发布到 GitHub Release `dev`；Pages dev 通道已更新并完成线上 manifest SHA-256 与 Release asset digest 复核。

## 发布内容

本版聚焦 Gateway 交互可用性与 sandbox-first 默认部署：新增 `/update` 更新命令、`/model` 直接模型设置语法与飞书原生表单选择器、分层 `/help`，并移除了本机 OpenCode 的默认/必需假设。不修改公开协议 schema、SQLite schema、Broker 或模型代理持久化格式。

### 1. Gateway Owner 更新 SHE

- 新增 owner/本机专用命令：

```text
/update [stable|dev]
/update status [stable|dev]
/update core [stable|dev]
/update app [stable|dev]
```

- 独立 `feishu4dsh-gateway` / `dingtalk4dsh-gateway` 直连 SHE 时，`/` 开头文本原文透传，不需要 `/she` 前缀；
- control plane 通过 companion 注入的 `SHE_COMPANION_API_URL` 调用 `/api/updates/status` 与 `/api/updates/apply`；
- companion 启动后台 `she-update` job：先更新 Core（复用 SHA-256、健康检查与失败回滚），再更新 App Shell（复用 supervisor 校验安装与重启）；
- 只接受 `stable|dev` 与配置的受信任 manifest 来源，不接受任意 URL；普通 User Connector 与 agent actor 被拒绝；
- `/update status` 同时显示当前/可用版本与最近一次 `she-update` job 状态。

### 2. `/model` 简化与飞书表单选择

- 直接模型命令：

```text
/model
/model <provider/model>
/model <agent-id>
/model <agent-id> <provider/model>
/model list
/model select
/model effort <level>
```

- `/model <agent-id> <provider/model>` 由 owner 设置 Team Agent 默认模型，仍校验 Connector owner、TeamGroup 成员资格与 enabled 状态；
- 飞书支持原生两阶段表单：
  - `/model select` 或 `/model` 卡片上的“选择 Team Agent 模型”按钮；
  - 第一步下拉选择 enabled Team Agent；第二步下拉选择该 Agent 的模型；
  - 表单 pending token 保存在 control-plane 内存中，TTL 10 分钟、上限 512，绑定 Connector、owner actor 与步骤；提交继续执行服务端 owner/Team 权限校验；
- 钉钉当前仍是纯文本 connector，`/model select` 会返回可操作文字列表与 `/model <agent-id> <provider/model>` 降级提示；
- 旧 `/model agent <agent-id> [...]` 继续兼容，但帮助中只展示新语法。

### 3. `/help` 分层与命令前缀纠正

- `/help` 按分类显示分类名、分类 id 与一级命令，不再展开所有参数；
- `/help <分类>` 展开该分类下的完整命令与说明，`/help all` 展开全部；
- 分类固定为：tasks / agents / models / sessions / modes / routing / updates / backup / general；
- 支持 `/help /model` 等命令名别名；
- 修正文档与帮助中的旧前缀说明：独立 connector 直连 SHE 时普通消息直接进入 SHE，任意 `/` 开头输入作为 `GatewayCommandInvocation` 原文透传；`/she <command>` 仅作为解析层兼容别名保留，不再显示于帮助。

### 4. Sandbox-first 默认路径

- 宿主 OpenCode 降级为可选 legacy：
  - 移除 Install & Doctor 的 `OpenCode agent health` preflight 警告；
  - 任务提交不再隐式回落到 `host:opencode-default`；无显式 Agent 且 Topic 无默认 Agent 时 fail-closed；
  - Agent 发现仅在宿主 OpenCode 健康时加入，并将 sandbox Agent 排在前面；
  - Agents 页面把宿主 OpenCode 显示为可选运行时，未检测到不再阻断；Settings 将 OpenCode URL/凭据/模型移入可选折叠区；
- core 任务 worker 默认开启，只有显式 `SHE_WORKER_ENABLED=0` 或 Settings 关闭时才停用；sandbox Agent、Team Coordinator 和可选 host OpenCode 共用同一任务循环。

### 5. 审计修复

- `she-update` 后台任务在修改任何组件前检查请求组件的 manifest；任一被请求组件检查失败时 job 直接失败，不再把错误当作“已是最新”或继续部分更新；
- 新增 `apps/companion/tests/updates-apply.spec.ts` 覆盖正常空跑与 manifest 检查失败 fail-closed；
- `/model` 模型列表在旧/测试目录缺少 `efforts`/`variants` 时做安全回退。

## 预期结果

升级 Companion + Core 并重启后：

- 飞书 owner 可直接发送 `/model select`，通过原生下拉依次选择 Agent 和模型；或点击 `/model` 卡片按钮；
- `/help` 首屏显示分类与一级命令，`/help models` 展开模型命令；
- owner 可在飞书/钉钉发送 `/update` 或 `/update status` 触发并观察 SHE 更新；
- 只运行 sandbox Agent 时，本机无需安装 OpenCode，core worker 默认启动并可执行 Team/Coordinator 任务；
- 旧 `worker.json` 中显式 `"enabled": false` 不会被静默覆盖；
- 现有 `/model`、Provider Route、Sandbox、Team、Connector 与历史数据保持兼容。

## 验证

```text
pnpm test                                ✓ 208 files / 1067 tests
pnpm typecheck                           ✓
pnpm notices:check                       ✓
pnpm security:check                      ✓ release hygiene ok: 1255 files scanned
pnpm release:check-versions              ✓
bash scripts/build-dev-release.sh artifacts/dev  ✓
release hygiene (tracked + generated bundles + dev manifests)  ✓ 1389 files scanned
```

## 产物校验值

```text
sha256 core:      898ff902d33d21a2378a5a8c1926ab84f94d70c971e3948ef86774c74871f59a
bytes core:        399862

sha256 companion: 33049c6104272eb62e8f8a7351b6dd1ab43bc36d03b3ab8e931959cec72e9853
bytes companion:   1928845

sha256 launcher:   03dc906563f40d2823699ac69e28d0df5457d48e063626e2142c1d4b488d5079
bytes launcher:    37662

sha256 companion manifest: 0c39439207ef097c3bb7929ba2867695b7e30b4bc58c275763c0ee11b6853bd8
sha256 core manifest:      3a176b4547f41e2c07297bb816a4d567c736dec4834a22ef8d26c98c2b723b3d
sha256 runtime images:     b045460057666e2709c3796116c878e6c03c2937958f6072dc018837b00237ee

buildId:           20261220120029
source commit:     a3c073bacdfcb0621dea3d7bee7d2c1ab4f3154d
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

- 本地产物已构建并完成 SHA-256/hygiene 校验；
- GitHub fixed Release `dev` 已于 2026-12-20 更新为 `SHE dev 0.8.42-dev.1`（prerelease），上传并覆盖了 manifests、core/companion bundle、launcher、`runtime-image-manifest.json`、installers 与 release notes；
- GitHub Release asset digest 已复核：companion bundle `33049c6104272eb62e8f8a7351b6dd1ab43bc36d03b3ab8e931959cec72e9853`（1928845 bytes）、core bundle `898ff902d33d21a2378a5a8c1926ab84f94d70c971e3948ef86774c74871f59a`（399862 bytes）、launcher `03dc906563f40d2823699ac69e28d0df5457d48e063626e2142c1d4b488d5079`（37662 bytes），均与下方产物校验值一致；
- Pages dev 在线 manifests 已复核：core manifest SHA-256 `3a176b4547f41e2c07297bb816a4d567c736dec4834a22ef8d26c98c2b723b3d`（773 bytes）、companion manifest SHA-256 `0c39439207ef097c3bb7929ba2867695b7e30b4bc58c275763c0ee11b6853bd8`（1201 bytes），与发布清单一致；
- `runtime-image-manifest.json` 在线摘要 `b045460057666e2709c3796116c878e6c03c2937958f6072dc018837b00237ee`（8585 bytes），与本地一致。

## 兼容性

- 不修改 `@she/protocol` / `@she/client` 版本、SQLite schema、Broker、model-proxy capability 与历史 Provider Route 数据；
- `/she <command>` 继续作为兼容别名解析；旧 `/model agent <agent-id> [...]` 继续兼容；
- 既有 Feishu/DingTalk connector 0.27.3 配置、Team/Coordinator、Sandbox 与 Worker 配置保持兼容；
- 旧 `driver` worker 配置中显式 `enabled:false` 保留，升级不会静默开启。

## 已知限制

- 飞书 `/model select` 的 pending token 仅存在当前 control-plane 进程内；Core 重启、多 control-plane 或超过 10 分钟后需重新发送 `/model select`；
- 钉钉 connector 0.27.3 是纯文本适配，不声明 `form.outbound`/`card.outbound`；钉钉内原生勾选/交互卡片需要 `feishu4dsh` 侧后续增加交互卡片渲染与回调；
- `/update` 先更新 Core 再更新 App Shell；若 App Shell 更新在 Core 成功后失败，Core 已升级，job 会报告失败；
- App Shell 自更新要求 companion 由 launcher/supervisor 启动；
- 实际飞书/钉钉端到端更新与模型表单交互仍需在真实服务器会话中验收。
