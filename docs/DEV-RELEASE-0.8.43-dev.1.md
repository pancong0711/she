# SHE dev release 0.8.43-dev.1 / core 0.4.40-dev.1

> Channel: `dev`
> Companion: `0.8.43-dev.1`
> Core: `0.4.40-dev.1`
> 主题：Gateway Agent 别名、当前 Agent 模型目录与 Provider Route 显示归一化
> 状态：已发布到 GitHub Release `dev`；Pages dev 通道、Release asset digest 与产物 SHA-256 已复核，CI / Platform Smoke / Pages workflow 均通过。

## 发布内容

本版聚焦 Feishu/Gateway owner 日常操作体验与模型 Provider 可读性，并修复 `/model` 当前 Agent 解析问题。不修改 `@she/protocol` / `@she/client` 版本、SQLite schema、Broker 或 model-proxy capability 持久化格式。

### 1. Owner-only Agent 别名

长 Agent ID（例如 `sandbox:<name>:<kind>`）在手机端输入成本高，本版新增：

```text
/agent alias                                  # 列出 Agent ID、显示名与别名
/agent alias <agent-id|alias> <new-alias>     # 设置或修改别名
/agent alias remove <agent-id|alias>          # 删除别名
```

- 别名保存在现有 Agent registration metadata（`agentAlias`）中，跨重启保留，无数据库 schema 变更；
- `/model <alias>`、`/model <alias> <provider/model>`、`/connect <alias>`、`/agent <alias>`、`/agent new <alias>` 均自动解析为规范 Agent ID；
- `/agent`、`/model list`、`/connect` 与 `/model` 当前 Agent 卡片展示 alias；
- 命令层与 control-plane 桥接层双重校验 owner/本机权限，普通 user、agent actor 与外部未解析 owner 均被拒绝；
- 别名必须是 1–40 个安全字符，禁止空白、`/`、`|`、`:`、引号与 Markdown 控制字符；保留命令关键字（如 `list`、`select`、`effort`）不可作为别名；
- `/agent alias help` 返回 Agents 分类帮助。

### 2. `/model` 始终展示当前 active Agent 的模型目录

修复原因：此前 `/model` 只按 Connector 默认入口 Agent 解析模型目录，`/agent new` 等切到 Worker 后，仍可能返回 Coordinator 的模型列表。

修复内容：

- `/model` 优先解析当前会话 ConversationRoute 的 `activeAgentId` 与对应 active AgentSession，再回退 Connector 默认入口；
- `/model` 卡片明确显示 `Current Agent`（显示名、Agent ID、alias）与当前模型；
- `/connect` 选择入口 Agent 时，如已有 active Topic，会同步更新当前 ConversationRoute，使随后 `/model`、`/session` 立即跟随新 Agent；
- 不同 Agent 关联不同 Provider Route / API key 时，各自看到自己的模型目录。

### 3. Provider Route 模型显示归一化

根因：Codex 等 ACP harness 会把上游 provider（例如 `openai`）写进模型目录；但实际请求通过 SHE host model proxy 与已配置的 Provider Route API key 发送。直接展示上游 provider 会误导用户并混淆多 API key 场景。

修复：

- 单条 Provider Route：显示 `she-proxy/<model>`；
- 同一 Agent 多条 Provider Route：按对应 route 显示 `she-proxy-<route-id>/<model>`，其中 `<route-id>` 为 Model Access 中该 API key / Provider Route 的 credential id；
- route 匹配优先使用 `allowedModels` / route 模型元数据，其次在无显式 allowlist 时使用 provider 名称，避免把 sandbox 内同名原生 provider 误判为 SHE managed route；
- 用户输入与展示使用归一化后的 provider，实际切换模型时按唯一 model id 映射回 ACP harness 接受的原始 choice value；
- 诊断中的当前模型、旧持久化模型与 `/model effort` 也按当前目录归一化显示/提交；
- 修复 `configuredModel()` 读取 registration metadata 时丢失 `modelRouteId` 的问题。

注意：Codex 当前 `config.toml` 只有单一顶层 `model_provider`，codex-acp 的 model 配置项不支持按模型切换 provider，因此 Codex recipe 仍限制单 Route。dsh、OpenCode、Kimi、MCode、Pi 等多 Route Agent 可使用 `she-proxy-<route-id>/<model>` 显示与选择。

### 4. `/update status`、`/status` 与 `/help` 一致性

- `/update status [stable|dev]` 明确输出：
  - `本机：App Shell ...；Core ...`
  - `线上最新（所选通道）：App Shell ...；Core ...`
  - `线上有更新可用 / 本机已是最新 / 本机版本不低于线上最新`
  - `stable`（稳定发布通道）与 `dev`（开发预发布通道）说明，以及省略通道时使用 companion `SHE_UPDATE_CHANNEL` 的语义；
- `/update dev` 继续读取 dev 通道线上最新 manifest 与本机版本比较，仅在线上版本更新（或 buildId 更新）时应用，不为了切通道而强制降级；
- 修复 companion `/api/updates/status` 在线上 manifest 检查失败时丢失本机 Core 版本的问题，现在始终返回本机版本与检查错误；
- 裸 `/status` 现在返回当前会话任务总数、最近任务状态摘要与 `/status <task-id>` 用法提示，不再无输出或落入 unknown command；
- `/help <分类>` 与 `/xx help` 渲染同一份分类帮助卡片（如 `/help model` 与 `/model help`、`/help status` 与 `/status help`）；
- 保留 `/submit <request>` 的自由文本语义，`/submit help` 仍作为任务请求，不会被帮助逻辑截获。

## 预期结果

升级 Companion + Core 并重启后：

- owner 可在飞书发送 `/agent alias` 查看/设置/删除 Agent 短别名，并可在 `/model`、`/connect`、`/agent new` 中直接使用别名；
- 输入 `/model` 时显示当前 active Agent 的模型目录与 alias；Coordinator 与 Worker 各自显示自己的 Provider Route 模型；
- model-proxy / egress-proxy 模型列表显示 `she-proxy`（单 route）或 `she-proxy-<route-id>`（多 route），不再把 Codex 上游 `openai` 误显示为 SHE provider；
- `/update status` / `/update status dev` 可直接判断本机 App Shell/Core 是否为对应通道线上最新版；
- `/status` 无参数有可见输出；`/help model` 与 `/model help` 输出一致；
- `/model`、`/model <agent-id> <provider/model>`、`/model list`、`/model select`、`/model effort` 与旧 `/model agent <agent-id> [...]` 保持兼容。

## 验证

```text
pnpm typecheck                           ✓
pnpm test                                ✓ 每个测试文件通过（见下方实测）
pnpm notices:check                       ✓
pnpm security:check                      ✓ release hygiene ok: 1259 tracked files
pnpm release:check-versions              ✓ companion=0.8.43-dev.1 core=0.4.40-dev.1
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ 0.4.40-dev.1 (control=ok, broker=ok)
verify-companion-bundle                  ✓ 0.8.43-dev.1
release hygiene (tracked + generated)    ✓ 1393 files scanned
```

全量 Vitest：209 个测试文件 / 1076 个测试全部通过。

## 产物校验值

```text
sha256 core:       e6a69e74ccaace0cc55a807196f20999396a0468f973d0efb0bfa0e9236588b0
bytes core:        407134

sha256 companion:  c0962820c56b5605cc26b3b41b17f897690834477bd88b983cc30afab48c1681
bytes companion:   1930846

sha256 launcher:   03dc906563f40d2823699ac69e28d0df5457d48e063626e2142c1d4b488d5079
bytes launcher:    37662

sha256 companion manifest: 85827e04fb1a2cc51317ede87e88e938e7f7fbee5e6507027f4e5d49d0402313
sha256 core manifest:      5dd2e0a0d79eedfaee12aee4f8f06353309eb3b82b530dbe0ced125fa763567a
sha256 runtime images:     5176032cfd659a4f3cacb4169fc90d0f98f0fb38865026c0ac89db21cc5ff6d2

sha256 install-companion.sh:   0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
sha256 install-companion.ps1:  e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75

buildId:           20261220151502
source commit:     d90c527a0b9020c9bc15291c982e2a465368df87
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
- GitHub fixed Release `dev` 已更新为 `SHE dev 0.8.43-dev.1`（prerelease），上传并覆盖 manifests、core/companion bundle、launcher、`runtime-image-manifest.json`、installers 与 release notes；
- Release asset digest 已复核：companion bundle `c0962820c56b5605cc26b3b41b17f897690834477bd88b983cc30afab48c1681`（1930846 bytes）、core bundle `e6a69e74ccaace0cc55a807196f20999396a0468f973d0efb0bfa0e9236588b0`（407134 bytes）、launcher `03dc906563f40d2823699ac69e28d0df5457d48e063626e2142c1d4b488d5079`（37662 bytes）、两个 manifest 与 runtime image manifest 均与本地 staging 一致；
- Pages dev 在线复核通过：`/dev/core-release-manifest.json` 与 `/dev/companion-release-manifest.json` 返回 `0.4.40-dev.1` / `0.8.43-dev.1`，在线下载的 core/companion bundle 与 launcher SHA-256 均与下方校验值一致；
- GitHub Actions：CI run `50595782736` success、Platform Smoke run `50595782779` success、Pages run `50595782834` success；
- 远端 `main`、`feat/connector-access-simplification` 与 `dev` tag 指向包含本次发布产物的 commit。

## 兼容性

- 不修改 `@she/protocol` / `@she/client` 版本、SQLite schema、Broker、model-proxy capability 与历史 Provider Route 数据；
- Agent alias 仅写现有 registration metadata；未设置别名的 Agent ID 与命令行为保持兼容；
- `/she <command>`、旧 `/model agent <agent-id> [...]`、`/status <task-id>` 继续兼容；
- 外部 Connector 权限边界保持 owner-only；普通 user 与 agent actor 无法管理别名或执行 `/update`；
- Codex recipe 仍为单 Provider Route，其余支持多 Route 的 Agent 展示 `she-proxy-<route-id>/<model>`。

## 已知限制

- Agent 别名是 owner 全局映射，不按 Connector 或平台用户隔离；同一时间一个 Agent 只有一个别名；
- `/agent alias` 列表当前为卡片文本 + 命令设置/删除，尚未提供飞书内逐项编辑按钮；
- Codex 受单一顶层 `model_provider` 限制，多 API key 需使用多个 Codex sandbox/agent，或等待 codex-acp 支持按模型切换 provider；
- `/update status` 的通道语义为“所选通道线上最新 vs 本机版本”，不会为了切通道执行降级安装；
- `/model select` pending token 仍保存在当前 control-plane 进程内存中，TTL 10 分钟、上限 512 条。
