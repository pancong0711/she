# 实现：Provider Route 模型目录与 Session 模型切换

> 日期：2026-12-04
> 状态：已实现，待真实 provider / DSH / OpenCode 端到端复验

## 1. 分层模型

模型相关状态拆为三层：

```text
Model Access API Key / Provider Route
  -> Sandbox 绑定 1..N 个 routes
  -> AgentSession 选择 route/provider/model/effort
```

### 1.1 Provider Route

每条宿主 API Key 同时保存非 secret 的 Provider Route：

- `baseUrl`；
- `upstreamHeaders`；
- 完整模型目录 `models[]`；
- 允许使用的模型子集 `allowedModels[]`；
- 每个模型的 `efforts[]`。

Secret 仍只保存在宿主 `0600` credential 文件中。

### 1.2 Sandbox routes

Sandbox 的 `modelProxy.routes[]` 可以绑定多个 credential route。每个 route 有独立 capability：

```text
Sandbox -> one sidecar -> /__she/routes/<routeId>/... -> capability token -> host model proxy -> provider
```

sidecar 根据路径前缀选择 capability token；provider secret 始终不进入 sandbox。

### 1.3 AgentSession 模型选择

`/model` 由 SHE 控制：

```text
/model
/model <provider>/<model>
/model effort <level>
/model effort default
```

SHE 负责：

- 从当前 Connector 绑定的 Agent 查询模型目录；
- 校验 provider/model；
- 更新 Agent 默认模型；
- DSH web runtime 通过 `PUT /api/v1/sessions/:id` 切换当前 session 模型；
- 不支持 live switch 的 runtime 只保存下一 session 默认值，并明确告知用户。

PWA 的 Agent 模型选择器使用同一套 `routeId/providerId/modelId/effort` 语义。

## 2. DSH 适配

DSH `llm-pi-ai` 需要显式模型列表，SHE 为每条 route 生成独立 provider：

```yaml
- id: llm-pi-ai
  config:
    providers:
      she-proxy-openai-main:
        apiKeyEnv: SHE_MODEL_PROXY_API_KEY
        api: openai-completions
        baseURL: http://she-<sandbox>-model-proxy:8080/__she/routes/openai-main/v1
        models:
          - id: gpt-5.1
            name: gpt-5.1
      she-proxy-deepseek-main:
        ...
- id: agent-default-model
  config:
    provider: she-proxy-openai-main
    model: gpt-5.1
```

`dsh` 自身仍可切换模型；但 `/model` 的用户入口和校验由 SHE 负责。  
OpenCode 使用相同的多 provider 生成方式；其 runtime 是否支持已有 session 的 live switch 取决于 OpenCode 能力，不支持时 SHE 会退化为下一 session 默认模型。

## 3. Model Access 操作

PWA Model Access API Key 卡片增加：

- Base URL；
- 上游请求头；
- 从上游刷新模型；
- 全选/清空模型 allowlist；
- 手工添加模型；
- 每个模型的 effort 列表。

模型目录属于 API Key / Provider Route，而不是某个 Agent 或 Sandbox。

## 4. 兼容性

- 旧单 route `SandboxModelProxySpec` 仍可解析；
- 新 Sandbox 使用 `routes[]`；
- 旧 `/api/credentials` 创建 API Key 仍可用；
- `PATCH /api/credentials/:id` 支持只更新非 secret 模型元数据；
- `POST /api/credentials/:id/models/refresh` 使用宿主 secret 访问 provider `/models`，secret 不回显。
