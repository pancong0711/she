# SHE dev release 0.8.11-dev.1 / core 0.4.8-dev.1

> Channel: `dev`（固定 GitHub Release tag：`dev`）
> Date: 2026-12-13
> Companion: `0.8.11-dev.1`
> Core: `0.4.8-dev.1`
> 状态：已发布到 GitHub Release `dev`；Pages dev 通道已更新并完成下载 SHA-256 复核

## 本机实测修复

本版不是仅跑单测；已在当前机器使用真实 runtime 容器执行：

```bash
SHE_E2E_PROMPT=1 SHE_E2E_RESTART=1 node scripts/e2e-runtime-sidecars.mjs
```

结果：

```text
OpenCode  prompt ✓  Team MCP ✓  cancel ✓  restart+resume ✓  Team MCP after restart ✓
Qwen 0    prompt ✓  Team MCP ✓  cancel ✓  restart+resume ✓  Team MCP after restart ✓
dsh       prompt ✓  Team MCP ✓  cancel ✓  restart+resume ✓  Team MCP after restart ✓
Qoder     skipped（本地无镜像）
```

E2E 使用容器内 mock OpenAI provider，验证 SHE 的真实 sidecar、模型请求、MCP、取消和恢复链路，不依赖外部 provider 凭据。

## 实机发现并修复

- **OpenCode Team MCP 不可见**
  - 原 client-MCP 在 session 创建后才连接，OpenCode 已快照 session 工具表；
  - 且 client-MCP 默认走 Code Mode，Team tools 不直接出现在模型 tools 列表；
  - 改为 sidecar 启动本地 Team MCP HTTP server，并在 session 创建前通过 OpenCode remote-MCP API 注册，设置 `codemode:false`；
  - remote MCP 调用包含 `_meta["ai.opencode/sessionID"]`，sidecar 按 session 精确路由。
- **Qwen runtime MCP 注册失败**
  - 增加 warm ACP session 获取 `clientId`；
  - 使用 `X-Qwen-Client-Id` 和 Streamable HTTP `httpUrl` 注册；
  - 注册成功后关闭 warm session，让下一个真实 session 使用含 MCP overlay 的新 ACP child；
  - MCP token 通过不可猜 URL 查询参数传递（Qwen 会剥离 headers）。
- **Qwen MCP 客户端探测 prompts/resources**
  - 本地 MCP server 补齐 `prompts/list`、`resources/list`、`resources/templates/list` 空响应；
  - 修复 Qwen MCP 连接超时、Team tools 静默丢失。
- **Qwen deferred MCP 工具桥**
  - Qwen 0.29 将 runtime 新增 MCP tools 放入 deferred 工具集；
  - 验证并支持 `tool_search -> tool_call -> team_context` 路径。
- **Qwen cancel 后 dispose 竞争**
  - daemon 返回 `being archived or unarchived` 时重试 delete，避免收尾误报。
- **E2E 脚本增强**
  - 真实 prompt；
  - Team MCP host round-trip；
  - cancel probe；
  - sidecar restart + resume；
  - restart 后新 session 的 Team MCP。

## Runtime images

| Image | Image ID |
|---|---|
| `she-opencode-worker:0.1.0` | `sha256:7e9ef16c3f9bf9a60f1603400441cbedbba9360737b993dd345728a75e45ce1a` |
| `she-qwen-code0-worker:0.1.0` | `sha256:c99b771b32d7a7e0a6a7ff8ec2f99142a59dcb4465b351c52bb4635b2d30b86e` |
| `she-dsh-worker:0.1.0` | `sha256:5cb8e507be286b5d5b6981e97cfe29a48f152246d05ca61dfae9b858c3837334` |
| `she-qoder-worker:0.1.0` | pending（本环境未构建） |

## 兼容性与行为变化

- OpenCode 生产 sidecar 默认使用 remote MCP，保留 client-MCP 兼容模式；
- Qwen Team MCP 需要 daemon 支持 runtime MCP mutation 和 client id；
- Qwen Team tools 通过 `tool_search` + `tool_call` 延迟发现，模型需先搜索再调用；
- dsh/Qwen 仍保持同一 sidecar 内 prompt 串行；
- Qwen session dispose 对归档竞争做短重试。

## 验证

```text
pnpm typecheck                         ✓
pnpm test                              ✓ 84 files / 414 tests
core bundle install smoke              ✓
companion bundle verify                ✓
Docker prompt                          ✓ OpenCode / Qwen 0 / dsh
Docker Team MCP host round-trip        ✓ OpenCode / Qwen 0 / dsh
Docker cancel                          ✓ OpenCode / Qwen 0 / dsh
Docker sidecar restart + resume        ✓ OpenCode / Qwen 0 / dsh
Docker Team MCP after restart          ✓ OpenCode / Qwen 0 / dsh
```

## Bundle

```text
she-core-0.4.8-dev.1.tar.gz
sha256:6b71c6a684dcfaba86b1972209e4978322ce462a2d925bc1eb1255da30ebba7f
bytes:213739

she-companion-0.8.11-dev.1.tar.gz
sha256:cd1d8c2f9672d856acd15fd5bf31fa4dcf2735ec78e55b839244ed226990f61e
bytes:814535

she-launcher.mjs
sha256:c870fcbd60945308cab801314289253b2f717b0bbeebabd5409e18e95dc20b00
bytes:33777
```

## 安装

Dev manifests：

```text
https://github.com/pancong0711/she/releases/download/dev/core-release-manifest.json
https://github.com/pancong0711/she/releases/download/dev/companion-release-manifest.json
```

Release tag `dev` 已指向发布代码提交 `22d577fa58b5f96d05e3cff9ffb2403bae9f89db`。
Release URL：

```text
https://github.com/pancong0711/she/releases/tag/dev
```

## Known limits

- Qoder runtime image 仍未构建；
- 真实外部 provider 账号、真实模型质量和 model-proxy UDS 长任务仍需在部署环境验证；
- Qwen Team MCP 依赖 `tool_search`/`tool_call` bridge，提示词需要允许 Agent 使用工具发现；
- dsh/Qwen 同 sidecar 仍串行 prompt；
- mailbox 扫描窗口、多控制面 reconciliation lease、跨 team federation 仍是后续工作。
