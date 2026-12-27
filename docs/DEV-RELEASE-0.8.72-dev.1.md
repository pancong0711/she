# SHE dev release 0.8.72-dev.1 / core 0.4.69-dev.1

> Channel: `dev`
> Companion: `0.8.72-dev.1`
> Core: `0.4.69-dev.1`
> 主题：Codex Responses→Chat 协议适配、模型刷新 allowlist 与 Provider Route 元数据同步
> 状态：已发布并完成 Pages/Release 产物复核；GitHub Release `dev` 资产 digest、Pages dev 通道与产物 SHA-256/bytes 一致，CI / Pages / Platform Smoke 均 success。

## 发布内容

### 1. 模块化宿主协议适配层

- 新增共享协议策略 `packages/protocol/src/model-proxy.ts`，统一声明当前支持的适配方向 `openai-responses -> openai-chat`，并提供 `modelProxyRouteSupportsClientProtocol` / `modelProxyRouteSupportsAnyClientProtocol`。
- 新增 `packages/model-proxy/src/protocols/`：
  - `types.ts` / `registry.ts`：按客户端请求路径推断协议并选择适配器；Route 原生支持客户端协议时继续字节级直通，历史无 `apiProtocols` 的 Route 保留原有 passthrough 行为。
  - `openai-responses-chat/request.ts`：将 Codex Responses 请求转换为 Chat Completions 请求，覆盖 `instructions`、消息/输入项、工具、namespace 工具、历史 `function_call` / `function_call_output`、`tool_choice`、`max_output_tokens`、结构化输出与 reasoning effort，并丢弃严格网关不接受的 Responses 专属字段。
  - `openai-responses-chat/response.ts`：将 Chat JSON/SSE 响应转换为 Responses JSON/SSE，覆盖文本增量、function call 参数增量、namespace 还原、完成/失败事件与 usage。
- 将原 Chat 兼容归一化逻辑拆至 `packages/model-proxy/src/openai-chat-normalizer.ts`，并补充 Aliyun/DashScope 严格模式移除 `reasoning_effort`。
- Usage 统计支持从 `response.completed.response.usage` 提取，并按 SSE 行增量解析，避免长流超过捕获窗口后丢失最终 usage。

### 2. Broker / PWA 协议兼容规则统一

- `apps/broker/src/model-proxy-protocol.ts` 复用共享协议策略；Codex 可接受由宿主代理适配的 Chat-only Route，无法适配的协议继续 fail-closed。
- Codex / Claude Code writer 改为调用统一 helper `agentModelProxyProtocolsAllow`；`apps/pwa/src/model-proxy-protocols.ts` 复用同一策略，避免控制面与界面规则漂移。
- 更新 Model Access、HelpPanel 与 sandbox recipe 文案，明确 Codex Responses 可由宿主代理适配到 Chat-only Route。
- 其他 sandbox-agent 审核：OpenCode / dsh / Qwen / Kimi / MCode / Pi 使用 `openai-chat`，常用预设已声明同类协议；Claude Code 使用 `anthropic-messages`，已有 Anthropic 系预设匹配。本次不为这些 agent 引入未经验证的跨协议转换。

### 3. 模型刷新 allowlist 与 Route 元数据同步

- `apps/companion/credentials.mjs` 新增 `mergeAllowedModelsAfterRefresh`：
  - 当旧 allowlist 覆盖此前全部已知模型时，视为“全选”，刷新后自动纳入新发现模型；
  - 当旧 allowlist 仅显式选择部分模型时，继续保持窄范围，只清理已下线的模型 ID。
- `SandboxModelProxyAssignmentRequest` 增加可选 `models` 元数据；PWA 分配请求透传 credential route 的模型目录，Broker 统一校验并在重新分配时合并或清空首条 Route 的 `models`。
- Model Access 刷新后提示仍有多少已发现模型未勾选；同步已分配 sandbox 时显式提示 writer 的 `failed` 错误与 `preserved` / `skipped` / `unsupported` 状态。

## 审核结论

| 项目 | 状态 | 位置 |
| --- | --- | --- |
| 共享协议兼容与适配方向策略 | 已实现 | `packages/protocol/src/model-proxy.ts` |
| Responses→Chat 请求、响应与 SSE 转换 | 已实现 | `packages/model-proxy/src/protocols/openai-responses-chat/` |
| 原生协议 Route 透明直通 | 已保持 | `packages/model-proxy/src/protocols/registry.ts` |
| Codex Chat-only Route 兼容检查 | 已修复 | `apps/broker/src/model-proxy-protocol.ts`、`apps/broker/src/model-proxy-writers/codex.ts` |
| 模型刷新 allowlist 自动纳新 | 已修复 | `apps/companion/credentials.mjs` |
| Route `models` 元数据透传与校验 | 已修复 | `packages/protocol/src/sandbox.ts`、`apps/broker/src/sandbox-model-proxy.ts`、`apps/broker/src/service.ts` |
| 同步 writer 状态可见性 | 已改进 | `apps/pwa/src/pages/ModelAccessPage.vue` |

审核确认：无 SQLite schema、Companion API、Gateway API 或 Agent Runtime Protocol 变更；真实 provider secret 始终保留在宿主侧。

## 验证

```text
pnpm release:check-versions              ✓ companion=0.8.72-dev.1 core=0.4.69-dev.1
pnpm security:check                      ✓
pnpm notices:check                       ✓
pnpm typecheck                           ✓
pnpm test                                ✓ 254 files / 1562 tests
pnpm pwa:build                           ✓
git diff --check                         ✓
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ 0.4.69-dev.1 (control=ok, broker=ok)
verify-companion-bundle                  ✓ 0.8.72-dev.1
runtime image manifest                   ✓ 10/10 present (qoder present)
release hygiene (tracked + generated)    ✓ 1599 files scanned
```

## 产物校验值

```text
sha256 core:      22812fe81c31078be84c3f3e0c7a170b142e2fee303366a6d128b943945e332f
bytes core:       551343

sha256 companion: f70aeac45e7f71e1c22bbacf144f07e78f7bd33c84fe1091c49ad8de7c7f8f33
bytes companion:  3633100

sha256 launcher:  7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997
bytes launcher:   37987

sha256 companion manifest: 13bc1ca539bbe56580d25812a357880660a3f14b018628ee08c61d58d5669720
bytes companion manifest:  1201

sha256 core manifest:      c7e11219151cd8fc3d71394c08f00e39d135c108bd26c6e4575ff4d79730a5a9
bytes core manifest:       773

sha256 runtime images:     83b84b278cd4975c2f81548ffb7a1391936a876dea8eb6832418f2fcb083fd3a
bytes runtime images:      9115

sha256 install-companion.sh:   0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
sha256 install-companion.ps1:  e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75

buildId:           20261227154717
source commit:     ffd18eef8a55c32e8670d417c773059d4fec1c57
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

- 本地构建与门禁通过：`pnpm release:check-versions`、`pnpm security:check`（1450 tracked files）、`pnpm notices:check`、`pnpm typecheck`、`pnpm test`（254 files / 1562 tests）、`pnpm pwa:build`、`build-dev-release.sh`、core bundle smoke、companion bundle verify、runtime image manifest（10/10 present）与 release hygiene（1599 files，含生成产物）均通过；
- GitHub fixed Release `dev` 已更新为 `SHE dev 0.8.72-dev.1`（prerelease），上传 core/companion bundle、launcher、dev manifests、`runtime-image-manifest.json`、installers、`DEV-RELEASE-0.8.72-dev.1.md` 与 `DEV-RELEASE.md` 共 10 个资产；Release asset size 与 SHA-256 digest 和本地 staging 逐一一致；
- Pages dev 在线复核通过：`/dev/core-release-manifest.json` 与 `/dev/companion-release-manifest.json` 返回 `0.4.69-dev.1` / `0.8.72-dev.1`（buildId `20261227154717`，source commit `ffd18eef`），在线 core/companion bundle 与 launcher 的 SHA-256/bytes 和下方校验值一致；
- Pages workflow 通过 GitHub Release fallback URL 下载并校验了本版本 bundle/launcher，Release 资产 digest 与 Pages 在线产物一致；
- GitHub Actions：发布 manifests 提交 `fc8e5289` 的 CI run `52077861031` 与 Pages run `52077861023` 均 success；CI 的 Node 22 job 首轮通过，Node 24 job 首轮 PWA layout smoke 出现已知 headless Chrome `ECONNREFUSED 127.0.0.1` 抖动，重跑失败 job 后通过；Platform Smoke run `52077861036`（macOS + Windows）success；
- 发布产物由 `ffd18eef` 构建；后续 `fc8e5289` 仅更新 dev 通道 manifest 的 buildId/commit/产物摘要，不改变 bundle 内容；
- 发布前去敏检查通过：tracked + generated release hygiene（1599 files）通过，提交 diff、发布说明与解压 bundle 文本未发现真实凭据、租户 ID、附件 ID、内部工单或开发者本地路径。

## 兼容性与已知限制

- 当前仅实现 `openai-responses -> openai-chat` 单向适配，不做 Chat→Responses 或 Anthropic↔OpenAI 转换。
- 历史无 `apiProtocols` 的旧 Route 继续按原有 passthrough 行为处理；在 Model Access 重新保存或刷新后写入预设协议元数据，才会启用协议适配。
- 未执行真实上游 API 与真实 Codex 客户端 E2E；需在具备真实凭据的环境验证 Aliyun DashScope 等 Chat-only 网关的 Responses 适配链路。
- Codex 与 Claude Code 仍为单 Route 托管配置；多 Route 沙箱由对应支持多 Route writer 的 agent 处理。
