# 设计：Claude Code / Codex 模型列表、模型切换与多模型接入

> 日期：2026-12-18 ｜ 状态：已实施并通过单测、真实 harness 与真实 Docker E2E
> 范围：仅强化 Claude Code 与 Codex 的模型发现、使用与 SHE 侧切换；不改 OpenCode / dsh / Kimi / MCode / Qwen 既有模型行为
> 关联：
> - `docs/AGENT-RUNTIME-RECIPES.md`
> - `docs/SANDBOX-AGENT-CONFIG.md`
> - `docs/20261218-实施-Codex-ACP-Sidecar与Bridge.md`
> - `docs/20261217-实施-ClaudeCode-ACP与GLM接入.md`

## 1. 背景与目标

SHE 的 Model Access 已经支持：

- 宿主保存 provider secret（只保存在宿主 credential store）；
- 为每条 API Key 配置一个 Provider Route：`baseUrl`、非 secret 请求头、模型目录和 `allowedModels`；
- model-proxy 在 sandbox 外把 opaque capability 换成真实 provider key，并按 `allowedModels` 做硬 allowlist；
- Agents 页与 Chat 页通过 `AgentModelSelector` 读取 runtime 模型目录，由 SHE 保存非 secret 的
  `provider/model/variant/effort` 选择，并在 prompt 时传给 runtime。

但 Claude Code 与 Codex 目前只把 Provider Route 的**首个 allowedModel**写入 harness 配置：

- Claude Code：`~/.claude/settings.json` 把所有 `ANTHROPIC_DEFAULT_*_MODEL` 都设成首个模型；
  ACP adapter 的 `configOptions.model` 只暴露 `default/opus/fable/sonnet/haiku` 角色别名，SHE 看不到
  Provider Route 中的真实模型列表，也无法在多个模型间切换。
- Codex：`~/.codex/config.toml` 只设置顶层 `model = 首个模型`；没有生成模型目录，
  Codex ACP 的 `configOptions.model` 只看到当前模型和内置 GPT 模型，看不到 Route 中的其它模型。
- 两者 model-proxy 模式下都存在用户切换模型困难、`allowedModels` 多模型无法被正常选择的缺口。

目标：

1. Claude Code / Codex 的 sidecar `/v1/models` 返回 Provider Route 中所有 allowedModels；
2. PWA Agent/Chat 模型选择器可以直接列出并选择这些模型；
3. 用户通过 SHE 选择模型后，后续 prompt 由 sidecar 调用 ACP `session/set_config_option(model)` 切换；
4. 模型代理 allowlist 仍是硬边界：不在 Route `allowedModels` 中的模型不能调用；
5. 不依赖各 harness 官方 token plan，继续使用宿主配置的外部 provider `baseUrl + apiKey`；
6. 保持官方 harness 行为和现有配置保留策略，不写真实 secret 进入 sandbox。

## 2. 方案

### 2.1 Claude Code

使用 Claude Agent SDK / Claude Code 官方配置能力，而不是自造角色映射：

- `~/.claude/settings.json` 顶层写入：
  - `model = 首个 allowedModel`（新会话默认模型）；
  - `availableModels = [...allowedModels]`（允许用户在 Claude Code / SHE 中切换的完整模型列表）；
- `env` 中写入：
  - `ANTHROPIC_BASE_URL = route endpoint`（对末尾 `/v1` 做归一化，避免 Claude SDK 追加
    `/v1/messages` 时形成 `/v1/v1/messages`）；
  - `ANTHROPIC_AUTH_TOKEN = "she-sidecar-managed"`（非 secret 占位，由 model-proxy 替换为宿主 key）；
  - `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1"`；
- 删除受管 env 中旧值：`ANTHROPIC_API_KEY`、`ANTHROPIC_MODEL`、`ANTHROPIC_DEFAULT_*_MODEL`，避免覆盖
  `settings.model` / `availableModels`；
- 保留用户其它 settings 字段（permissions、其它 env、项目配置等）。

Claude Code ACP sidecar 侧：

- `session/new` 返回的 `configOptions.model.options` 将包含 `availableModels` 中的真实模型 ID；
- 共享 `AcpSessionBackend` 原有 `models.prompt-override` 能力直接复用；
- `session/set_config_option(model)` 调用 Claude Code 官方 `setModel`，已真实探针验证：
  - 可把任意 Route 模型 ID（包括 `glm-5.4` / `deepseek-v3`）暴露给客户端；
  - 切换后请求体中的 `model` 精确为所选模型 ID；
  - `call model-b` / `glm-5.4` 等切换均在真实 ACP 上验证通过。
- Claude profile 的 `models.parseValue` 过滤 ACP 约定的伪选项 `default`，避免 SHE 模型列表出现
  无实际模型语义的 `acp/default`；真实模型全部保留。

限制：

- Claude Code settings 只有一个 `ANTHROPIC_BASE_URL`，因此仍只支持单 Provider Route；
  多 Route 继续 fail-closed `preserved`，不静默丢弃；
- 上游必须兼容 Anthropic Messages；认证头当前为 Bearer（GLM/Z.AI Anthropic 路线适用）。

### 2.2 Codex

使用 Codex 官方 `model_catalog_json` 配置能力，在 sandbox 内生成受管模型目录：

- broker writer 写入 `~/.codex/she-model-catalog.json`（固定容器路径
  `/home/agent/.codex/she-model-catalog.json`），`models` 数组由 Provider Route 的 allowedModels
  生成：
  - `slug = model id`；
  - `display_name = route model name 或 model id`；
  - `supported_reasoning_levels` / `default_reasoning_level` 来自 route model metadata 的
    `efforts`（若提供）；
  - `visibility = "list"`、`supported_in_api = true`、`priority` 按 allowedModels 顺序；
  - `base_instructions` 使用 `@openai/codex@0.178.0` 官方 bundled model catalog 的默认模板，
    保持 Codex 官方系统提示与工具行为；只替换模型 identity / 能力字段，`model_messages = null`
    （与 codex-acp 对未知 gateway model 的做法一致）。
- `~/.codex/config.toml` 在受管 provider 生效时写入：
  - `model_provider = "she-proxy"`
  - `model = 首个 allowedModel`
  - `model_catalog_json = "/home/agent/.codex/she-model-catalog.json"`
  - `review_model = 首个 allowedModel`（Codex 默认 `agent` 模式自动审批/Guardian 使用外部模型，
    避免访问 host provider 不存在的内置 `gpt-5.6-luna`）；
  - `[model_providers.she-proxy]` 保持 `base_url` / `env_key = "SHE_MODEL_PROXY_API_KEY"` /
    `wire_api = "responses"`。
- 保留用户已有非 SHE provider / 其它设置；若用户显式选择了非 SHE provider，则保持其
  `model_provider/model/model_catalog_json/review_model` 不变。
- 幂等：重跑 writer 只更新受管 catalog 与顶层字段，不重复 provider 表；不写真实 secret。

Codex ACP sidecar 侧：

- `session/new` 的 `configOptions.model.options` 完全来自受管 catalog；真实 Docker/probe 验证
  当前值和 options 为 Route 模型；
- `session/set_config_option(model)` 直接切换，下一次 Responses 请求的 `model` 精确为所选模型；
- 与 Claude/其它 ACP harness 一致，SHE Agent 默认模型由 `TaskRunner` 在 prompt 时传入，
  `AcpSessionBackend.prompt` 在模型变化时调用 `session/set_config_option`。

限制：

- Codex 只有单一顶层 `model_provider`，多 Route 继续 `preserved`；
- 上游必须支持 OpenAI Responses API（`/responses`）；
- Codex 后台线程标题生成仍可能使用内置 `gpt-5.6-luna` 发起一次辅助请求；失败不影响主 prompt
  完成（已实测 provider 返回 404 时 prompt 正常），后续如上游需要可在 model-proxy 层评估专门处理。

### 2.3 PWA / SHE 模型控制

无需新增 API 字段，使用既有链路：

- Model Access：用户为 Provider Route 勾选多个 allowedModels；这就是 Claude/Codex sidecar 可见的模型集合。
- Agents 页 / Chat 页：`AgentModelSelector` 从 sidecar diagnostics `/v1/models` 读取真实模型列表；
  保存 Agent 默认模型或 session 模型时仍只保存非 secret 的 `provider/model/variant/effort`。
- TaskRunner：把 SHE 配置的模型随 prompt 传给 runtime；ACP sidecar 对变化调用
  `session/set_config_option(model)`。
- 硬边界：model-proxy 继续按 capability 的 `allowedModels` 检查请求体 `model`，不在列表内返回 403。

需要同步调整：

- Claude/Codex recipe 的 `modelProxySupport` 说明和 notes：明确多模型目录、SHE 切换、单 Route 限制、
  上游协议要求；
- Sandboxes 页自动配置文案由“OpenCode/Qwen”改为受管 Agent 通用描述；
- 文档更新 Agent runtime、Sandbox config、Codex 实施记录与 TASKS。

## 3. 测试与验收

1. broker writer 单测：
   - Claude：`model`、`availableModels`、`ANTHROPIC_BASE_URL` 归一化 `/v1`、清理旧
     `ANTHROPIC_API_KEY/ANTHROPIC_MODEL/ANTHROPIC_DEFAULT_*`、保留用户 settings、幂等、多路由 preserve；
   - Codex：`config.toml` 的 `model/model_catalog_json/review_model`、受管 catalog 的 slug/name/efforts、
     官方 base_instructions、幂等、保留用户设置、无 secret、多路由 preserve；
2. adapter 单测：
   - Claude profile 过滤 `default`，列表返回真实模型；`createSession` / prompt 模型切换触发
     `session/set_config_option`；Codex 多模型目录同样可列出/切换；
3. 真实 harness 本地探针：
   - 实际 `@agentclientprotocol/claude-agent-acp@0.118.1` + mock Anthropic：列表、切换、请求 model 精确；
   - 实际 `@agentclientprotocol/codex-acp@2.16.1` + mock Responses：列表、切换、请求 model 精确、
     review_model 生效；
4. 真实 Docker E2E：
   - Claude/Codex worker 镜像内使用多模型配置，检查 `/v1/models` 和 prompt 指定第二模型后上游收到的
     model id；
   - 回归其它 runtime 矩阵（Kimi/MCode/Qwen/dsh/OpenCode 不变）；
5. `pnpm build`、`pnpm typecheck`、`pnpm test`、`pnpm notices:check`、`pnpm security:check`。

## 4. 发布与记录

- 实施完成后写入实施/验收记录，审核 diff 无 secret、无本地绝对路径、无无关 harness 改动；
- 提交 commit；
- 使用 `scripts/build-dev-release.sh` 构建下一 dev 版本，执行 release hygiene，去敏后发布
  GitHub `dev` Release 与 Pages dev manifest，记录 SHA-256、bytes、buildId、commit 与在线校验结果。

## 5. 实施结果（2026-12-18）

已按本方案完成并验证：

- `apps/broker/src/model-proxy-writers/claude-code.ts`：
  - 写入 `model` + `availableModels`；
  - `ANTHROPIC_BASE_URL` 归一化；
  - 清理旧 `ANTHROPIC_MODEL` / `ANTHROPIC_DEFAULT_*_MODEL` / `ANTHROPIC_API_KEY`；
  - 保留用户其它 settings/env，多路由 `preserved`；
- `packages/adapters/agent-claude-code/src/acp-profile.ts`：
  - 过滤 `default` 伪选项；真实模型列表与 `session/set_config_option(model)` 切换保留；
- `apps/broker/src/model-proxy-writers/codex.ts` + `codex-model-template.ts`：
  - 生成 `she-model-catalog.json`，包含全部 allowedModels、route 名称/effort 与官方
    Codex base instructions 模板；
  - `config.toml` 写入 `model_provider/model/model_catalog_json/review_model` 与 provider 表；
  - 保留用户其它设置；多路由 `preserved`；
- `scripts/e2e-runtime-sidecars.mjs`：
  - Anthropic mock 支持 Claude 模型校验非流式请求；
  - Claude/Codex 多模型配置、`/v1/models` 列表断言和 prompt 指定第二模型的上游 model 断言；
- 真实 writer + 真实 adapter + 实际 sidecar 探针：
  - Claude：models=`acp/claude-model-a, acp/claude-model-b`（无 `default`），
    create model-b → 切 model-a，上游 stream 请求 model 分别为 B/A；
  - Codex：models=`acp/codex-model-a, acp/codex-model-b`，create model-b → 切 model-a，
    上游 Responses model 分别为 B/A；base instructions 保持官方 `You are Codex...`；
- 真实 Docker E2E：
  - `SHE_E2E_RUNTIME=claude-code,codex SHE_E2E_PROMPT=1 SHE_E2E_RESTART=1 SHE_E2E_CONCURRENCY=1`
    结果 `ok=true`，二者 `modelSwitch.switchedTo=mock-model-2`，prompt/Team MCP/cancel/
    restart-resume/并发全部通过；
- 全量 Vitest、typecheck/build、notices/security 检查均通过；其它 harness 行为未改。

已知限制保持：Claude Code / Codex 单 Provider Route；Claude 需 Anthropic Messages 上游，
Codex 需 OpenAI Responses 上游；Codex 后台标题生成可能尝试内置 `gpt-5.6-luna`，失败不影响主
prompt；官方 Anthropic `x-api-key` 仍待路由级认证头扩展。
