# 任务需求单：Model Access 接口类型优先交互优化

> 日期：2026-12-18 ｜ 状态：已实施并完成本地验证
> 范围：PWA Model Access 表单、Provider Route 预设筛选与默认值补齐、Sandboxes 文案
> 原则：仅调整 PWA 展示与表单交互；不改 broker / protocol / credential-store / model-proxy 数据契约；不猜测未验证的 OpenCode Anthropic 端点

## 1. 背景

用户提出：Model Access 中 Provider 填写名称是合理的，但在填写 Base URL 之前是否应该先选择
`openai / openai-compatible / anthropic` 类型；并确认此前版本（`0.8.36-dev.1` 及之前）没有协议/认证类型字段，
最初只验证过 OpenCode 的 OpenAI-compatible Base URL；OpenCode 也提供 Anthropic 类型 Base URL，但尚未实测。

代码检查结论：

1. `0.8.37-dev.1` 已在数据契约和模型刷新链路中支持 `apiProtocols`（`openai-chat` / `openai-responses` /
   `anthropic-messages`）与 `authMode`（`bearer` / `x-api-key`），但 PWA 表单顺序为
   `Provider → Base URL 预设 → Base URL → 认证头模式 → 接口协议`，用户需要先理解“预设、协议、认证方式”的关系；
2. Base URL 预设同时混合了“厂商端点”和“协议类型”，首次使用不够直观；
3. 新增 API Key 时修改 Provider 不会自动匹配已知预设；
4. 打开历史无 `apiProtocols` / `authMode` 的 Route 时，界面可能显示 Anthropic 预设但协议为空、认证回落到 `bearer`，
   随后点击“从上游刷新模型”会使用错误请求方式；
5. `SandboxesPage.vue` 的 egress-proxy 说明仍写死“当前注入方式为 Authorization: Bearer”，与 `authMode` 能力不一致；
6. 模型刷新对同时声明 OpenAI 与 Anthropic 协议的混合 Route 会优先走 OpenAI 探测，但 UI 未说明。

## 2. 目标与边界

### 目标

- 将“接口类型”放在 Base URL 预设之前，作为配置入口的第一步；
- 按接口类型过滤/推荐 Base URL 预设，并给出默认认证方式；
- Provider 继续保持自由文本 + datalist，不绑定为封闭枚举；
- 打开历史 Route 时从 URL / Provider 匹配预设补齐缺失的协议与认证元数据；
- 保留接口协议多选能力，支持 OpenAI 官方同时声明 Chat + Responses；
- 更新过时文案，说明模型刷新按协议选择 `/models` 或 `/v1/models`，以及混合协议的优先级。

### 非目标

- 不修改 `@she/protocol`、credential-store、broker、model-proxy、control-plane 的字段或兼容规则；
- 不改变 `apiProtocols` / `authMode` 持久化格式和旧 Route 兼容语义；
- 不新增 OpenCode Anthropic 预设：仓库尚无其精确 Base URL、认证头、session header 与 `/v1/models` 的实测结论，
  避免凭猜测硬编码；
- 不实现 Chat Completions ↔ Responses ↔ Anthropic Messages 协议转换；
- 不改变“同一 API Key 同时用于 OpenAI 与 Anthropic 端点需要两条 Provider Route”的 credential 主键模型。

## 3. 需求条目

### R1 接口类型前置选择

- 在新增 API Key 和已有 Provider Route 编辑面板中，于 Base URL 预设之前增加“接口类型”选择，提供三项：
  - `OpenAI-compatible（Chat Completions）` → `openai-chat`，默认认证 `bearer`；
  - `OpenAI Responses（Codex）` → `openai-responses`，默认认证 `bearer`；
  - `Anthropic Messages（Claude Code）` → `anthropic-messages`，默认认证 `x-api-key`（选择 GLM/Z.AI 等预设后自动改为 `bearer`）。
- 接口类型仅作为预设过滤和默认值辅助；实际保存到 Route 的仍是可多选 `apiProtocols`。

### R2 预设过滤与联动

- 新增 `upstreamPresetOptionsForInterface(type, selectedPresetId?)`：
  - OpenAI Chat：显示声明 `openai-chat` 的预设（含 OpenAI、OpenCode、DeepSeek、阿里云、智谱 OpenAI、Kimi）与自定义；
  - OpenAI Responses：显示声明 `openai-responses` 的预设（OpenAI）与自定义；
  - Anthropic Messages：显示声明 `anthropic-messages` 的预设（Anthropic 官方、智谱 Anthropic、Z.AI Anthropic）与自定义；
  - 当前已选预设即使不匹配也保留在选项中，避免已有 Route 渲染空下拉。
- 选择预设时同步 Base URL、接口协议、接口类型与认证头模式；
- 切换接口类型时：
  - 若当前预设支持新接口，保留预设与 URL，并采用预设默认认证；
  - 若当前预设不支持，切到 `custom`；若 Base URL 正好等于旧预设 URL，则清空该 URL，避免留下“Anthropic 协议 + OpenAI URL”的误导配置；
  - 手动改协议多选后，如与当前预设不再兼容，同样切换 `custom`。

### R3 Provider 自由文本与自动匹配

- Provider 保持自由文本输入 + datalist；
- 当 Base URL 为空时，填写已知 Provider（如 `anthropic`、`opencode-go`、`zhipu-anthropic`）会自动匹配预设；
- 已填写 Base URL 时不覆盖用户输入，仅由用户手动选择预设或编辑 URL。

### R4 历史 Route 元数据补齐

- 打开已有 Route 编辑器时：
  - 先按 Base URL 匹配预设，再按 Provider 匹配；
  - 若 Route 未保存 `apiProtocols`，从匹配预设带出协议（无匹配则保持空）；
  - 若 Route 未保存 `authMode`，从匹配预设带出认证模式（无匹配则回落 `bearer`）；
  - 显式保存过的协议和认证模式始终优先，不覆盖用户配置；
  - 无预设的旧 Route 保持旧运行时行为；
- 保存或刷新模型后写回显式元数据，后续刷新不再依赖启发式回退。

### R5 模型刷新提示

- 编辑面板按当前勾选协议动态提示：
  - Anthropic Messages：请求 `<baseUrl>/v1/models`，已以 `/v1` 结尾不重复拼接，并携带 `anthropic-version: 2023-06-01`；
  - OpenAI Chat / Responses：请求 `<baseUrl>/models`；
  - 同时包含 OpenAI 与 Anthropic 协议：明确说明当前按 OpenAI 方式探测，建议独立 Route。
- 提示逻辑与 companion `refreshCredentialModels` 的分支保持一致，避免 UI 与后端口径漂移。

### R6 文案与回归

- 更新 `SandboxesPage.vue` 的 egress-proxy 说明：上游认证头由宿主按 Provider Route 的认证模式注入
  `Authorization: Bearer` 或 `x-api-key`；
- 新增纯函数单测覆盖预设过滤、接口切换、协议联动、历史元数据补齐与刷新提示；
- 保持 `pnpm build`、`pnpm typecheck`、`pnpm test`、PWA build、notices/security 检查通过。

## 4. 实现记录

### `apps/pwa/src/model-proxy-presets.ts`

- 新增 `ModelProxyInterfaceType` / `MODEL_PROXY_INTERFACE_OPTIONS`，定义三类接口、对应协议与默认认证模式；
- 新增：
  - `modelProxyInterfaceOption()`
  - `interfaceTypeForProtocols()`
  - `upstreamPresetSupportsProtocol()`
  - `upstreamPresetOptionsForInterface()`
  - `resolveModelRouteProtocolMetadata()`
  - `resolveInterfaceTypeSelection()`
  - `resolveProtocolSelectionUpdate()`
- `MODEL_PROXY_UPSTREAM_OPTIONS` 与 `MODEL_PROXY_CREDENTIAL_PRESETS` 保持既有预设和别名不变，不新增未经实测的 OpenCode Anthropic 预设。

### `apps/pwa/src/model-proxy-protocols.ts`

- 新增 `modelCatalogRefreshStrategy()` 与 `modelCatalogRefreshHint()`，镜像 companion 的模型发现优先级：
  只要协议中包含 `openai-chat` 或 `openai-responses`，就按 OpenAI `/models` 探测；仅 Anthropic Messages 时走 `/v1/models`。

### `apps/pwa/src/pages/ModelAccessPage.vue`

- 新增 API Key 表单在 Provider 之后、Base URL 预设之前增加“接口类型”；
- Base URL 预设下拉按当前接口类型过滤；
- Provider 在 Base URL 为空时自动匹配已知预设；
- 已有 Route 编辑面板增加接口类型、预设过滤、历史协议/认证元数据补齐和刷新策略提示；
- 保留接口协议多选，并在手动勾选变化时同步接口类型与预设状态；
- 接口切换导致已知预设不兼容时，清理匹配的旧预设 URL。

### `apps/pwa/src/pages/SandboxesPage.vue`

- egress-proxy 说明改为“由宿主按 Provider Route 的认证头模式注入 `Authorization: Bearer` 或 `x-api-key`”。

### `apps/pwa/tests/model-proxy-presets.spec.ts`

- 覆盖：
  - 三类接口与默认协议/认证映射；
  - 按接口类型过滤预设并始终保留自定义项与当前选中项；
  - 从 URL / Provider 匹配预设补齐缺失协议与认证，显式值不被覆盖；
  - 接口切换与协议手选导致的预设/URL/认证联动；
  - 混合协议与 Anthropic 刷新提示。

## 5. 验证结果

- `pnpm build`：通过
- `pnpm typecheck`：通过
- `pnpm test`：207 个测试文件、1050 个用例全部通过
- `pnpm --filter @she/pwa build`：通过
- `pnpm notices:check`：通过
- `pnpm security:check`：通过
- `pnpm release:check-versions`：通过

## 6. 兼容性与未决事项

- 不修改 Route / capability 数据契约；历史无 `apiProtocols` / `authMode` 的 credential 与 sandbox 继续可用；
- 已有显式协议的 Route 不受界面默认值影响；
- OpenCode Anthropic-compatible Base URL 仍需按以下顺序实测后才能新增正式预设：
  1. 官方 Base URL 精确路径；
  2. 认证头是 `bearer` 还是 `x-api-key`；
  3. 是否需要额外 session 请求头；
  4. 是否支持 `/v1/models`；
  5. 与 `claude-code-acp` 的端到端请求是否通过。
- 真实 Anthropic / OpenAI / GLM 账号及 Claude Code / Codex 模型切换仍由用户在真实环境验收。
