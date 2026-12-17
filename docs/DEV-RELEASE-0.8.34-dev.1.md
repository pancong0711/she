# SHE dev release 0.8.34-dev.1 / core 0.4.31-dev.1

> Channel: `dev`
> Companion: `0.8.34-dev.1`
> Core: `0.4.31-dev.1`
> 主题：Claude Code ACP 接入、GLM Anthropic Messages 支持与 Agent displayName 展示收口
> 状态：已构建并通过发布卫生扫描；GitHub Release / Pages 发布记录见文末

## 发布内容

本版在 0.8.33-dev.1 基础上接入 Claude Code ACP runtime 与 GLM Anthropic Messages
model-proxy 配置，并完成 Agent displayName / Agent ID 展示收口与 no-subagent 文案澄清。

### Claude Code ACP（`claude-code-acp`）

- 新增 `@she/agent-claude-code` ACP adapter，复用共享 `AcpSessionBackend` /
  `AcpRuntimeSidecar` / `SessionTeamMcpHost`；
- 锁定 `@agentclientprotocol/claude-agent-acp@0.118.1`（Apache-2.0，基于 Anthropic 官方
  Claude Agent SDK / 内置 native Claude CLI；非 Anthropic 官方 ACP 入口）；
- 新增 `claude-code-acp` recipe、`she-claude-code-acp-worker:0.1.0` 镜像、
  `she-claude-code-sidecar-start` launcher、端口 4106 与 runtime-worker registry/builder/asset 接入；
- 支持 `session/new`、`session/resume`、`session/close`、`session/set_config_option(model)`、
  cancel、permission 与重启 resume；
- HTTP Team MCP 注入通过 ACP adapter 的 `mcpServers` 完成；Claude Code 通过 `ToolSearch`
  发现 `mcp__she_team__team_context` 后调用；
- 共享 backend 新增 `acpSessionMeta`，向 `session/new` / `session/resume` 透传 ACP `_meta`，
  为 Claude Code `disallowedTools` 等官方 adapter 配置面提供入口；
- 新增 `ClaudeCodeSandboxDriver` 并注册到 driver registry / host-mediated Team MCP kinds；
- GLM Coding Plan 官方支持 Claude Code：可通过
  `ANTHROPIC_BASE_URL=https://open.bigmodel.cn/api/anthropic`（国内）或
  `https://api.z.ai/api/anthropic`（国际）接入；
- model-proxy writer 写入 `~/.claude/settings.json` 的 `env`：
  - `ANTHROPIC_BASE_URL` 指向 SHE route endpoint；
  - `ANTHROPIC_AUTH_TOKEN` 使用非 secret 占位（sidecar 替换 Authorization）；
  - `ANTHROPIC_DEFAULT_HAIKU/SONNET/OPUS/FABLE_MODEL` 指向 managed route 首个模型；
  - `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`；
  - 移除遗留 `ANTHROPIC_API_KEY`，真实 provider key 留在宿主；
  - 多路由因 Claude settings 只支持一个 base URL 而显式 `preserved`，不静默截断；
- PWA Model Access 增加智谱 GLM / Z.AI 的 Anthropic Messages upstream preset。

### Agent 命名与 UI 收口

- Kimi/MCode recipe 文案从“无委派 worker”改为
  `Kimi Code ACP sidecar（no-subagent）`、`MiniMax Code ACP sidecar（standard）`、
  `MiniMax Code ACP sidecar（no-subagent）`；
- Team 能力策略文案明确为 `Team worker` / `Team coordinator-capable`，避免与
  harness 内置 subagent 策略混淆；
- 不新增 slug / handle：保留不可变 `agentId` + 可变 `displayName` 两个概念；
- 新增 PWA 共享 helper `agent-identity`，选择器统一展示 `displayName (agentId)`，
  避免同名 Agent 选错；
- Sandboxes 创建页把原 `Agent ID` 改名为 `Agent Recipe ID（模板元数据）`，并增加只读
  `可路由 Agent ID：sandbox:<name>:<kind>` 预览；Sandbox 卡片区分 `recipe` 与 `Agent ID`；
- Agents 页改为 displayName 主位 + Agent ID 次位；Teams 成员卡片与
  Gateway/Schedule/Chat/Route/Authorization 选择器明确显示稳定 Agent ID；
- Teams 快捷创建字段改为 `displayName（用户给 worker agent 起的名字）`，说明其可修改且不改变 Agent ID。

### 测试与 E2E

- E2E mock provider 增加 Anthropic Messages SSE 协议、`ToolSearch` MCP 发现流程与
  `mcp__she_team__team_context` 调用；
- 修复自动审批助手盲取第一项的问题：Claude adapter permission options 为 reject 在前，
  现优先匹配 allow/approve；
- 真实 Docker E2E 完整矩阵纳入 `claude-code`，与 Kimi / MCode / Qwen / dsh 一起验证。

## 预期结果

升级 Companion + Core 并重启后：

- Sandbox 创建页可选择 `claude-code-acp` recipe 与 `she-claude-code-acp-worker:0.1.0`；
- 使用 GLM Coding Plan 的 Anthropic Messages 端点时，model-proxy 模式可生成
  `~/.claude/settings.json` 的非 secret env 配置，真实 key 不进入 sandbox；
- Claude Code Team Agent 可通过 `ToolSearch` 发现并调用 SHE Team MCP；
- PWA 中 Agent 选择器显示 `displayName (agentId)`，Agents 页 displayName 主位、
  Agent ID 次位；Sandboxes 页不再把 recipe id 显示为可路由 Agent ID；
- Bundle 中 `claude-code-acp` 标准工具面保留官方 `Agent` 等工具，SHE 不改写其 prompt/tools。

## 验证

```text
pnpm typecheck               ✓
pnpm test                    ✓ 203 files / 1010 tests
pnpm notices:check           ✓
pnpm security:check          ✓
pnpm release:check-versions  ✓ companion=0.8.34-dev.1 core=0.4.31-dev.1
build-dev-release.sh         ✓ core smoke + companion bundle + PWA build + hygiene
Docker E2E full matrix       ✓ kimi / mcode / mcode-no-subagent / qwen-code-0 / dsh / claude-code
```

Claude Code E2E 验证项：

- health / session create / prompt / cancel / restart-resume；
- `ToolSearch` → `mcp__she_team__team_context` → host tool-request 往返；
- 重启后 Team MCP 再次可用；
- 跨 session 并发 ratio `1.00`；
- native tool schema 含 `Agent`、`Bash`、`Edit`、`Read`、`Write`、`ToolSearch` 等。

## 产物校验值

```text
sha256 core:      cf4c009edf4909eea8fd5079485474bfd6691b032316ef6b9562ebec7a549361
bytes core:       382012

sha256 companion: 003cff636b33128a0c6a05f94bf0b7a2429f377bf0e5ed1dc62baa742a163b26
bytes companion:  1883964

sha256 launcher:  ce8f843be06cc54919ef03b1794254a29243203a83e8d89c50307da8e3b286ef
bytes launcher:   36006

buildId:          20261217224629
source commit:    e0f560e6a2e52a82400eba9b8487e7b7c121e750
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

## 兼容性

- 不修改 `she-agent-runtime.v1` HTTP/UDS 契约、错误码枚举与 Session 事件格式；
- 不修改既有 Agent ID 格式 `sandbox:<sandboxName>:<runtimeKind>`，不新增 slug/handle 字段；
- `claude-code-acp` 为标准 recipe，保留官方工具面；`SHE_CLAUDE_CODE_DISALLOWED_TOOLS`
  作为 adapter `_meta` 透传入口保留，暂不暴露 no-subagent recipe；
- 既有 Kimi/MCode/Qwen/dsh recipe 与 runtime 行为保持兼容。

## 已知限制

- 真实 GLM Coding Plan 账号尚未在本环境实测；当前 E2E 使用 mock Anthropic Messages 服务；
- Claude Code model-proxy 尚未在真实 Docker model-proxy sidecar + 真实 GLM 上游下端到端验收；
- Claude Code 一个 settings 只支持一个 `ANTHROPIC_BASE_URL`，多路由保持 `preserved`；
- `claude-code-acp-no-subagent` 尚未暴露：已探针确认 `_meta.claudeCode.options.disallowedTools`
  可移除 `Agent`，但 `Workflow` 等派生能力范围仍需策略确认；
- Claude Code ACP adapter 为第三方 Apache-2.0 包，底层 Claude Agent SDK / native Claude CLI
  适用 Anthropic 条款；native CLI 约 313MB，镜像体积较大；
- ZCode 继续暂停，等待官方 runtime 分发与供应链 gate；
- Docker E2E 使用本地构建 worker 镜像，未推公共 registry。

## 发布状态

- GitHub fixed Release `dev` assets 已上传并覆盖最新 manifests、core/companion bundle、
  launcher、`runtime-image-manifest.json`、`DEV-RELEASE-0.8.34-dev.1.md` 与
  `DEV-RELEASE.md`；Release 标题与正文已更新为 `SHE dev 0.8.34-dev.1`；
- Pages dev 通道部署成功（workflow run `50080674817`，publish commit `e4805bf`）；
- CI workflow run `50080674764`（success，Node 22 / Node 24）；
- Platform Smoke workflow run `50080674755`：`windows-latest` success；
  `macos-latest` 因 GitHub-hosted runner 长时间排队超时取消，已触发 rerun；
- 已在线复核 Pages dev 的 manifests、core/companion bundle 与 launcher，以及 GitHub
  Release assets 的 size/SHA-256 digest，均与本地构建产物一致：
  - `https://pancong0711.github.io/she/dev/companion-release-manifest.json`
  - `https://pancong0711.github.io/she/dev/core-release-manifest.json`
  - `https://github.com/pancong0711/she/releases/download/dev/core-release-manifest.json`
  - `https://github.com/pancong0711/she/releases/download/dev/companion-release-manifest.json`
- 远端 `main`、`feat/connector-access-simplification` 与 `dev` tag 指向最终发布验证 commit。
