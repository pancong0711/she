# SHE dev release 0.8.73-dev.1 / core 0.4.70-dev.1

> Channel: `dev`
> Companion: `0.8.73-dev.1`
> Core: `0.4.70-dev.1`
> 主题：Codex slash 模型发现修复与 dsh ACP 模型路由默认值修复
> 状态：已发布并完成 Pages/Release 产物复核；GitHub Release `dev` 资产 digest、Pages dev 通道与产物 SHA-256/bytes 一致，CI / Pages / Platform Smoke 均 success。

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
runtime image manifest                   ✓ 10/10 present
release hygiene (tracked + generated)    ✓ 1592 files scanned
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
sha256 core:      93a652baee19e9e6f336ce5975df60f049301d130cd6f98ce3b373ae819f45ea
bytes core:       551852

sha256 companion: 98f9a57aa982ab792a231e3a4a7d097583d428a4850d2088ce6031bcda720e2c
bytes companion:  3632994

sha256 launcher:  7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997
bytes launcher:   37987

sha256 companion manifest: 23b70bb6e7f2c81220e13b42a50ea647e03fc2212a755d1bb5308abb378ad6d1
bytes companion manifest:  1201

sha256 core manifest:      689ac0d1d95814367b7886d5cddf3a76095b1d1017921cfd2dadfce7d0755de8
bytes core manifest:       773

sha256 runtime images:     f74d756d28280775f2b7a7cfdcdd16c5186c7fdd435931575223b748440b20d0
bytes runtime images:      9115

sha256 install-companion.sh:   0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
sha256 install-companion.ps1:  e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75

buildId:           20261227172052
source commit:     3ad8216f46f7744efde378dbcebdd12f1f02cf54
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

- 本地构建与门禁通过：`pnpm release:check-versions`、`pnpm security:check`（1451 tracked files）、`pnpm notices:check`、`pnpm typecheck`、`pnpm test`（254 files / 1565 tests）、`pnpm pwa:build`、`build-dev-release.sh`、core bundle smoke、companion bundle verify、runtime image manifest（10/10 present）与 release hygiene（1592 files，含生成产物）均通过；
- 真实运行时抽查通过：`codex-acp` sidecar `/v1/models` 返回 `acp/MiniMax/minimax-m4`，`AgentRuntimeManager.diagnostics()` 对账后输出 `she-proxy/qwen4-max` 与 `she-proxy/MiniMax/minimax-m4`；真实 dsh 0.3.0 ACP 使用新 writer patch 后默认模型为 `she-proxy/qwen4-max`，请求发往 `/__she/routes/aliyun-main/compatible-mode/v1/chat/completions` 并完成；
- GitHub fixed Release `dev` 已更新为 `SHE dev 0.8.73-dev.1`（prerelease），上传 core/companion bundle、launcher、dev manifests、`runtime-image-manifest.json`、installers、`DEV-RELEASE-0.8.73-dev.1.md` 与 `DEV-RELEASE.md` 共 10 个资产；Release asset size 与 SHA-256 digest 和本地 staging 逐一一致；
- Pages dev 在线复核通过：`/dev/core-release-manifest.json` 与 `/dev/companion-release-manifest.json` 返回 `0.4.70-dev.1` / `0.8.73-dev.1`（buildId `20261227172052`，source commit `3ad8216f`），在线 core/companion bundle 与 launcher 的 SHA-256/bytes 和下方校验值一致；
- GitHub Actions：发布 manifests 提交 `827c91c5` 的 CI run `52087970612`、Pages run `52087970663`、Platform Smoke run `52087970756` 均 success；CI 的 Node 24 job 首轮 PWA layout smoke 出现已知 headless Chrome `ECONNREFUSED 127.0.0.1` 抖动，重跑失败 job 后通过；
- 发布产物由 `3ad8216f` 构建；后续 `827c91c5` 仅更新 dev 通道 manifest 的 buildId/commit/产物摘要，不改变 bundle 内容；
- 发布前去敏检查通过：tracked + generated release hygiene（1592 files）通过，提交 diff、发布说明与解压 bundle 文本未发现真实凭据、租户 ID、附件 ID、内部工单或开发者本地路径。

## 兼容性与已知限制

- Codex 解析修复位于 `codex-acp-sidecar.mjs`，打包在 Codex worker 镜像中；已有 Codex sandbox 需重建 worker 镜像并用新镜像重建 sandbox，普通 restart 不会替换镜像。
- dsh 修复由 Broker writer 与 control-plane 完成；已有 dsh sandbox 需在 Model Access 重新保存/分配 Route 触发 writer 重写配置并新建 session，或直接重建 sandbox。旧 session 可能已持久化旧模型选择。
- Sandbox 环境变量 fallback endpoint 的变更在创建/重建 main container 时生效。
- 仍只支持 `openai-responses -> openai-chat` 单向协议适配，不新增 Chat→Responses 或 Anthropic↔OpenAI 转换。
