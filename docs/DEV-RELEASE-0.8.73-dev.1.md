# SHE dev release 0.8.73-dev.1 / core 0.4.70-dev.1

> Channel: `dev`
> Companion: `0.8.73-dev.1`
> Core: `0.4.70-dev.1`
> 主题：Codex slash 模型发现修复与 dsh ACP 模型路由默认值修复
> 状态：待发布。

## 发布内容

### 1. Codex / Claude Code ACP 裸模型 ID 解析

- 新增 `parseAcpPlainModelValue`，用于解析 ACP harness 直接暴露的裸 model ID。
- Codex ACP 的 `configOptions` 选项值是 `model.slug` 本身，例如 `MiniMax/minimax-m4`，不带 provider 前缀。此前共享解析器按第一个 `/` 拆分，得到 provider `MiniMax` 与 model `minimax-m4`，导致控制面按 Provider Route allowlist 精确对账时无法匹配并把该模型隐藏。
- Codex 与 Claude Code ACP profile 改用裸 ID 解析，完整保留带 `/`、`#` 的模型 ID；控制面继续把单 Route 模型归一化为 `she-proxy/<完整模型 ID>`。
- 其他 harness 保持原有格式：dsh 使用 JSON tuple、Kimi/MCode 使用 provider/model 前缀、Qwen 使用 `model(provider)`。

### 2. dsh ACP 默认模型与模型代理路由

- dsh ACP profile 自带的 `acp` 插件配置默认使用 `deepseek-official` / `deepseek-v4-flash`，且优先于 `agent-default-model`。当会话没有显式传入 SHE 模型时，dsh 会调用 sandbox 原生 DeepSeek provider，并使用指向 sidecar 根路径的环境变量，最终触发 `model proxy route is not configured`。
- Broker dsh writer 在 `acp` profile patch 中同步管理 `acp.config.provider/model`，指向 `she-proxy` 的首个允许模型；保留用户已有 ACP 设置与非 SHE provider，退出 model-proxy 时清理。
- `CommunicationDeliveryWorker` 将已解析的 Agent 模型透传到 mailbox 的 `createSession` 与 `prompt`，避免 mailbox 新会话忽略 Agent 模型选择。

### 3. Sandbox 环境变量 fallback endpoint

- 修复 model-proxy sandbox 通用环境变量仍指向 sidecar 根路径的问题：`SHE_MODEL_PROXY_BASE_URL`、`OPENAI_BASE_URL`、`DEEPSEEK_BASE_URL` 现指向首个 Route 的完整 `/__she/routes/<route-id><upstream-path>` endpoint。
- 该变更在创建或重建 main container 时注入；多 Route Agent 仍使用各自 provider 的完整 route endpoint。

## 审核结论

| 项目 | 状态 | 位置 |
| --- | --- | --- |
| Codex 裸 slash 模型 ID 保留 | 已修复 | `packages/agent-runtime/src/acp-model-catalog.ts`、`packages/adapters/agent-codex/src/acp-profile.ts` |
| Claude Code 裸 slash 模型 ID 保留 | 已修复 | `packages/adapters/agent-claude-code/src/acp-profile.ts` |
| dsh `acp` profile 默认模型指向 SHE Route | 已修复 | `apps/broker/src/model-proxy-writers/dsh.ts` |
| Mailbox 路径 Agent 模型透传 | 已修复 | `apps/control-plane/src/communication-delivery-worker.ts`、`apps/control-plane/src/main.ts` |
| Sandbox env fallback endpoint | 已修复 | `apps/broker/src/service.ts` |

审核确认：无 SQLite schema、Gateway API、Companion API 或 Agent Runtime Protocol 变更；真实 provider secret 始终保留在宿主侧。

## 验证

```text
pnpm release:check-versions              ✓ companion=0.8.73-dev.1 core=0.4.70-dev.1
pnpm security:check                      ✓
pnpm notices:check                       ✓
pnpm typecheck                           ✓
pnpm test                                ✓ 254 files / 1565 tests
pnpm pwa:build                           ✓
git diff --check                         ✓
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ 0.4.70-dev.1 (control=ok, broker=ok)
verify-companion-bundle                  ✓ 0.8.73-dev.1
runtime image manifest                   ✓ __RUNTIME_SUMMARY__
release hygiene (tracked + generated)    ✓ __HYGIENE_SUMMARY__
```

真实运行时抽查：

```text
codex-acp sidecar /v1/models             ✓ 返回 acp/MiniMax/minimax-m4
AgentRuntimeManager diagnostics          ✓ she-proxy/qwen4-max、she-proxy/MiniMax/minimax-m4
dsh 0.3.0 ACP session/new                ✓ 默认模型为 she-proxy/qwen4-max
dsh route request                        ✓ POST /__she/routes/aliyun-main/compatible-mode/v1/chat/completions
```

## 产物校验值

```text
sha256 core:      __CORE_SHA__
bytes core:       __CORE_BYTES__

sha256 companion: __COMPANION_SHA__
bytes companion:  __COMPANION_BYTES__

sha256 launcher:  __LAUNCHER_SHA__
bytes launcher:   __LAUNCHER_BYTES__

sha256 companion manifest: __COMPANION_MANIFEST_SHA__
bytes companion manifest:  __COMPANION_MANIFEST_BYTES__

sha256 core manifest:      __CORE_MANIFEST_SHA__
bytes core manifest:       __CORE_MANIFEST_BYTES__

sha256 runtime images:     __RUNTIME_MANIFEST_SHA__
bytes runtime images:      __RUNTIME_MANIFEST_BYTES__

sha256 install-companion.sh:   __INSTALL_SH_SHA__
sha256 install-companion.ps1:  __INSTALL_PS1_SHA__

buildId:           __BUILD_ID__
source commit:     __SOURCE_COMMIT__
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

- 待发布后复核。

## 兼容性与已知限制

- Codex 解析修复位于 `codex-acp-sidecar.mjs`，打包在 Codex worker 镜像中；已有 Codex sandbox 需重建 worker 镜像并用新镜像重建 sandbox，普通 restart 不会替换镜像。
- dsh 修复由 Broker writer 与 control-plane 完成；已有 dsh sandbox 需在 Model Access 重新保存/分配 Route 触发 writer 重写配置并新建 session，或直接重建 sandbox。旧 session 可能已持久化旧模型选择。
- Sandbox 环境变量 fallback endpoint 的变更在创建/重建 main container 时生效。
- 仍只支持 `openai-responses -> openai-chat` 单向协议适配，不新增 Chat→Responses 或 Anthropic↔OpenAI 转换。
