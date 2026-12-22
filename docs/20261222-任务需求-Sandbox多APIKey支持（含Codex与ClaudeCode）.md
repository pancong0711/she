# 任务需求：Sandbox Agent 多 API Key 支持（含 Codex 与 Claude Code）

> 日期：2026-12-22
> 状态：**待开发任务**（已确认需覆盖 Codex/Claude Code；方案评审后进入实现；当前不含代码实现）
> 范围：一个 Sandbox Agent 绑定多个宿主 API Key / Provider Route，并在运行中按模型切换；重点补齐 Codex ACP 与 Claude Code ACP
> 关联：
> - `docs/20261204-实现-模型ProviderRoute与Session模型切换.md`
> - `docs/UNIFIED-MODEL-CONTROL.md`
> - `docs/MODEL-CREDENTIAL-PROXY.md`
> - `docs/ADR-0006-model-credential-boundary.md`
> - `docs/20261221-评估-SHE-Token消耗与提示词注入.md`

## 0. 已确认决策

- 一个 Sandbox Agent 应能关联多个 API Key / Provider Route，方便在不同模型/不同供应商之间切换。
- **必须覆盖 Codex 和 Claude Code**，不能只覆盖当前已支持多 Route 的 OpenCode / DSH / Kimi / MCode / Qwen / Pi。
- 真实 API Key 仍只保存在宿主；Sandbox 只拿到短生命周期、可撤销的 capability 和本地 sidecar endpoint。
- 每个 Route 继续保留独立的模型 allowlist、协议、认证方式、预算和审计。

## 1. 现状与可行性

### 1.1 已具备的基础

- 协议与 Broker 已支持一个 Sandbox 绑定 1–16 条 `modelProxy.routes[]`，每条 Route 独立 `credentialId`、provider、`upstreamBaseUrl`、`apiProtocols`、`authMode`、`allowedModels` 和预算（`packages/protocol/src/sandbox.ts:96-153`、`apps/broker/src/sandbox-model-proxy.ts:238-261`）。
- Broker 为每条 Route 签发独立 capability，sidecar 通过 `/__she/routes/<routeId>/...` 路由，HostModelProxy 按 route capability 替换真实 provider key。
- PWA 创建/转换 Sandbox 已支持多选 API Key 构造多 Route（`apps/pwa/src/sandbox-model-proxy.ts:57-95`）。
- OpenCode、DSH、Kimi、MCode、Qwen、Pi 的配置 writer 已能写入多条 `she-proxy-<routeId>` provider；控制面模型目录能把模型归一化回 `routeId`（`apps/control-plane/src/agent-runtime-manager.ts:75-153`）。

### 1.2 当前阻塞 Codex / Claude Code 的原因

- **Codex**：`model_provider` 是单值，`model_providers.she-proxy` 是单个 base URL；当前 writer 明确拒绝 `routes.length !== 1`（`apps/broker/src/model-proxy-writers/codex.ts:198-204`），recipe 也标了 `maxRoutes: 1`（`apps/companion/sandbox-agent-recipes.mjs:478`）。另外 Codex 会话/线程绑定创建时的 provider，跨 provider 切换不可靠。
- **Claude Code**：只有单个 `ANTHROPIC_BASE_URL`，当前 writer 同样拒绝多 Route（`apps/broker/src/model-proxy-writers/claude-code.ts:44-50`），recipe `maxRoutes: 1`（`apps/companion/sandbox-agent-recipes.mjs:440`）。
- **多 Route 的后管理能力不完整**：PWA 对多 Route Sandbox 禁用了 Model Access 直接绑定/同步（`apps/pwa/src/pages/ModelAccessPage.vue:412-420`）；Broker `assignModelProxyCredential` 在已有 capability 时只重绑第一条 Route（`apps/broker/src/service.ts:2080-2225`），不支持已有 Sandbox 增删单个 Route。
- **同名模型歧义**：若两个 API Key 都提供同一个 `modelId`，当前部分 runtime/配置 writer 只按模型名区分（如 Qwen writer `apps/broker/src/model-proxy-writers/qwen.ts:8-14`），无法表达“用哪把 key 跑这个模型”。

## 2. 方案评估

### 方案 A（推荐）：宿主聚合 Route + 唯一模型别名

```text
Sandbox (Codex / Claude Code)
  └─ 单一本地 provider base URL + 单一 capability placeholder
        │  model = "alias-for-<routeId>-<model>"
        ▼
SHE model-proxy 聚合入口
  ├─ alias -> (routeId, credentialId, upstreamBaseUrl, upstreamModelId, authMode, headers)
  ├─ 校验该 route 的模型 allowlist / 预算
  ├─ 注入对应宿主真实 key
  └─ 将请求 body 中的 model 从 alias 改写为上游真实 modelId
```

优点：

- 对 Codex / Claude Code 保持单一 provider / 单一 base URL，不触发它们的 provider 绑定问题，可在同一 Sandbox 内切换模型。
- 多个 Key 的真实 secret 仍在宿主；sandbox 只看到本地 endpoint 和 opaque capability。
- 同模型多 Key 可通过不同 alias 明确区分；每个 alias 关联固定 route 与预算。
- 已有 OpenCode/DSH/Kimi/MCode/Qwen/Pi 可继续使用现有 `she-proxy-<routeId>` 多 provider 模式，不强制迁移。

代价：

- 需要扩展 model-proxy 的“路由解析/模型别名映射/请求 body 重写”能力；当前 capability 是 route 1:1、模型白名单校验后原样转发。
- 需要定义稳定的 alias 生成与展示规则，并确保切换 route 或更新模型目录后 Codex/Claude 重新读取配置。

### 方案 B（不推荐）：Codex/Claude 写多个 provider，切 provider 时重启 app-server

- Codex 的 ACP 线程与 provider 绑定，跨 provider 切换需要重启 app-server/新建线程，可能丢失会话上下文，体验差。
- Claude Code 只有单 `ANTHROPIC_BASE_URL`，无法直接写多个 Anthropic provider。
- 只能作为迫不得已的降级，不作为产品目标。

### 方案 C（保留为隔离场景）：一 Key 一 Sandbox

- 安全隔离最强，但不符合“一个 sandbox-agent 关联多个 API Key 方便切换”的体验目标。
- 对于强隔离/不同信任级别的 key 仍建议使用独立 Sandbox。


## 2.1 待开发任务拆分（Codex / Claude Code 覆盖为必做）

| ID | 工作项 | 状态 | 依赖 |
|---|---|---|---|
| MK-D1 | HostModelProxy 聚合 Route：alias → route/credential/upstream model 解析与请求体 `model` 改写 | [ ] 待开发 | MK-1 |
| MK-D2 | Codex ACP 多 Route writer + 模型 alias 目录（同一 provider 内切模型） | [ ] 待开发 | MK-D1 |
| MK-D3 | Claude Code ACP 多 Route writer + `availableModels` alias | [ ] 待开发 | MK-D1 |
| MK-D4 | 模型控制面/PWA 多 Key alias 展示、routeId 持久化与 `/model` 选择 | [ ] 待开发 | MK-D1 |
| MK-D5 | 已有 Sandbox 单 Route 增删改/重绑 API 与 PWA 管理入口 | [ ] 待开发 | MK-D1 |
| MK-D6 | 协议约束、安全/预算/审计与真实 Docker E2E（Codex+Claude 各双 Key 切换） | [ ] 待开发 | MK-D2/D3/D4 |

> 结论：Codex / Claude Code 多 API Key 覆盖已正式列为待开发任务；不得以“其他 runtime 已支持多 Route”视为本需求完成。

## 3. 需求清单

### MK-1 多 Route 数据与能力（P0）

- 一个 Sandbox 可绑定 1–16 条 Route；每条 Route 保留独立 `credentialId`、provider、base URL、协议、认证方式、模型 allowlist、headers、TTL 与预算。
- 同一 Sandbox 内禁止重复 routeId、重复 credentialId；真实 API Key 永不进入 sandbox、任务事件、日志、artifact 和 PWA localStorage。
- 现有单 Route Sandbox/Spec 向后兼容。
- capability 续期、撤销、sandbox recreate/destroy 必须覆盖全部 Route（当前 Broker 已按 routes 文件处理，需要回归测试确认）。

### MK-2 宿主聚合路由与模型 alias 映射（P0）

- 新增宿主侧聚合 Route（或等价能力）：Sandbox 可见一个稳定 endpoint 和 placeholder；HostModelProxy 接收请求后按模型 alias 解析到具体 `(routeId, credentialId, upstreamModelId)`。
- 支持至少两种请求体解析/改写：
  - OpenAI-compatible Chat Completions / Responses（Codex 使用 Responses）：`model` 字段；
  - Anthropic Messages（Claude Code）：`model` 字段。
- 请求转发前完成：
  - alias 存在性校验；
  - 目标 Route 的模型 allowlist 校验；
  - 目标 Route 的预算/限流校验；
  - 真实 provider auth header 注入（bearer 或 x-api-key）；
  - 请求体 `model` 改写为上游真实 modelId；
  - 响应流式透传不受影响。
- 审计记录必须包含 `sandboxName/routeId/credentialId/alias/upstreamModelId/status/usage`，不记录 secret 或完整 body。
- 未知 alias、协议不匹配、模型不在 allowlist、预算超限必须 fail-closed。

### MK-3 Codex / Claude Code 配置 writer（P0）

- **Codex**：
  - 允许一个 Sandbox 配置多条模型兼容的 Route（均需 `openai-responses` 协议才能进入同一聚合入口；不兼容 Route 在 PWA/控制面/Broker 预先拒绝）。
  - 写入单一 `model_provider = "she-proxy"` 与聚合 endpoint；`model_catalog_json` 包含所有 Route 的模型 alias；每个 alias 显示可读名称（如 `GPT-5.4 (OpenAI Main)`）并记录来源 route。
  - `review_model` 指向可用 alias；启动/刷新配置时不强求单 Route。
- **Claude Code**：
  - 保持单一 `ANTHROPIC_BASE_URL` 指向聚合 endpoint；`availableModels` 列出所有 Route 的模型 alias；所有 Route 均需 `anthropic-messages` 协议。
  - `model` 默认值指向第一条 Route 的首个 alias；保留用户其它设置。
- 两条 runtime 的 model 切换必须能在同一 Sandbox、同一运行中会话中完成，不要求重建 Sandbox；若某 runtime 必须重启 bridge 才能刷新模型目录，应自动完成并可恢复会话。

### MK-4 模型控制面与 PWA（P0）

- `AgentModelRef` 继续携带 `routeId/providerId/modelId`；模型选项以 `(routeId, modelId)` 唯一标识，并展示 Route/Key 的可读标签。
- PWA Chat/Agents/Teams 的模型选择器、`/model` 命令、Agent 默认模型、Session override 均支持选择多 Key 下的模型。
- 同一 `modelId` 出现在不同 Key 下时，UI 必须清楚区分，不能只显示相同模型名。
- 模型目录刷新（Route models/allowedModels 更新）后，Codex/Claude 的 alias 目录与运行时可选模型需同步更新；失败时保持旧配置并告警。

### MK-5 多 Route 生命周期管理（P1）

- PWA/API 支持在已有 Sandbox 上增加/移除/重绑单条 Route，而不是只能重建或只重绑第一条。
- Broker `assign/rebind` 扩展为按 `routeId` 操作；保留 capability 语义和原子回滚。
- 删除正在被使用的 Route 前需明确影响：停止/转换/recreate 或阻止删除并提示。
- 每 Route 的预算可查看、可调整（可复用 `docs/20261221-需求-model-proxy配额运行中调整.md` 方向）。

### MK-6 安全与协议约束（P0）

- Codex 聚合入口只接受 `openai-responses` 上游 Route；Claude Code 只接受 `anthropic-messages`；混合或不兼容 Route 在创建/转换阶段直接拒绝。
- 不把真实 key 写入 Codex `config.toml`、Claude `settings.json` 或任何 sandbox 文件；只写本地 endpoint 和 placeholder。
- 多 Key 扩大单 Sandbox 泄露后的可用范围，因此每 Route 的 allowlist、TTL、maxRequests、maxTotalTokens、maxEstimatedCostUsd 必须保留并生效；强隔离场景仍应分 Sandbox。
- 不允许通过新增 Route 绕过已有模型/主机/路径 allowlist。

### MK-7 验收标准（P0）

1. 同一 Codex Sandbox 绑定 API Key A、API Key B（各含至少一个模型），可在不重建 Sandbox 的情况下从 A 的模型切换到 B 的模型；两次请求分别命中正确上游凭据，审计可区分 routeId/credentialId。
2. 同一 Claude Code Sandbox 完成同样的 A→B 模型切换。
3. 同一 `modelId` 同时出现在 A、B 下时，模型目录和选择器能区分两个 alias，并分别命中对应 key。
4. Sandbox 内外检查（配置文件、env、prompt、events、artifacts、日志、PWA 存储）均不能找到真实 provider key 或 capability 明文。
5. Codex 混合非 Responses Route、Claude 混合非 Anthropic Route 时创建/转换失败并给出原因。
6. 单 Route 旧配置和现有 OpenCode/DSH/Kimi/MCode/Qwen/Pi 多 Route 行为无回归。
7. capability 过期续期、Route 重绑失败回滚、Sandbox recreate 后多 Route 仍正确工作。

## 4. 非目标

- 不把原始 provider API Key 注入 sandbox；
- 不要求所有 runtime 统一用同一种多 Route 配置方式（Codex/Claude 用聚合 alias，其余可保留多 provider）；
- 首版不实现跨供应商协议自动转换（如把 Anthropic 请求转成 OpenAI Responses）；
- 不在本轮支持跨 Sandbox 共享同一 capability。

## 5. 待确认项

1. 聚合 Route 放在 **HostModelProxy** 还是 **sandbox model-proxy sidecar**？建议 key 选择与注入留在宿主 HostModelProxy，sidecar 只做固定转发，避免把 credential 选择逻辑放进 sandbox。
2. alias 命名规则：用 `routeId/model`、`model@routeId` 还是不可读稳定 id + 显示名？需要确认 Codex `model_catalog_json`、Claude `availableModels` 和上游 body 对字符集的限制。
3. 是否需要支持同一 Route 内同一模型的多 Key 负载均衡/故障转移？本轮只做显式选择，不做自动切换。
4. Route 增删改是否要求运行中热生效，还是可接受 Sandbox 重启/转换流程？
5. 多 Route 聚合后预算统计口径：按 Route 独立预算，还是再加一个 Sandbox 总预算？建议两者都保留，先实现 per-route。
6. Codex/Claude 是否还有其它硬编码 `maxRoutes: 1` 的断言需要一起移除（PWA 兼容检查、recipe、Broker writer、测试）。
