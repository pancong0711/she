# 修复记录：MCode model-proxy 第三方 OpenAI 兼容参数

> 日期：2026-12-21
> 范围：Broker model-proxy writer / MCode 0.8.8

## 现象

MCode sandbox 配置阿里云 DashScope OpenAI-compatible 路由
（`.../compatible-mode/v1`）后，调用模型报：

```text
Internal error: MiniMax Code Runtime failed: BYOK provider custom_provider:she-model-proxy upstream error: 400 status code (no body) (unavailable)
```

此时 sandbox 内 `~/.minimax/config.yaml` 已正确包含 `custom_provider.she-model-proxy`、
`apiKey: "${SHE_MODEL_PROXY_API_KEY}"` 和模型列表，模型选择也已通过；错误发生在真正向
上游发出 Chat Completions 请求时。

## 根因

MCode 0.8.8 的 `openai-completions` 请求体默认会发送：

```json
{
  "model": "...",
  "messages": [...],
  "stream": true,
  "stream_options": { "include_usage": true },
  "store": false,
  "max_completion_tokens": 16384,
  "tools": [
    { "type": "function", "function": { "name": "...", "parameters": {}, "strict": false } }
  ]
}
```

MCode 正常会根据 `baseURL` 推断上游兼容性，但 SHE model-proxy 模式下 MCode 看到的是
sandbox 内代理地址，而非真实上游，因此落回通用 OpenAI 默认。阿里云 DashScope
OpenAI-compatible 接口使用 `max_tokens`，不支持 `max_completion_tokens`、`store`
以及工具函数上的 `strict` 字段，严格校验时返回 HTTP 400（部分情况下响应体为空），
MCode 将其包装为上面的 `400 status code (no body)`。

## 修复

- broker 内部 writer 输入增加可选 `upstreamBaseUrl`，在 sandbox 创建、转换、重新分配
  Route 时把真实上游 Base URL 传给 writer；
- `apps/broker/src/model-proxy-writers/mcode.ts` 为第三方 OpenAI-compatible 上游的
  每个托管模型写入 MCode 0.8.8 支持的 `compat`：
  ```yaml
  compat:
    supportsStore: false
    supportsDeveloperRole: false
    supportsReasoningEffort: false
    supportsStrictMode: false
    maxTokensField: max_tokens
  ```
- 第一方 `api.openai.com` / Azure OpenAI 上游不写该 `compat`，保持 MCode 默认值；
- `stream_options` 保留，阿里云兼容接口明确支持流式 usage 统计。

## 验证

- `apps/broker/tests/agent-model-proxy-config.spec.ts` 新增第三方、错误标注 Provider
  名称及第一方 OpenAI 路由的 compat 写入断言；
- 使用修复后 writer 生成配置并启动真实 `mcode acp` 0.8.8，抓取到的
  `/chat/completions` 请求体字段为：
  ```text
  model, messages, stream, stream_options, max_tokens, tools
  ```
  工具函数仅含 `name/description/parameters`，不再包含 `strict`；
- 真实 MCode prompt 正常完成并返回 `turn-end completed`。

## 兼容性

- 不修改 `@she/protocol` / `@she/client`、SQLite schema、model-proxy 持久化格式与
  capability/token 协议；
- 已存在的 MCode sandbox 不会自动重写 `~/.minimax/config.yaml`；如需更新 writer 的
  `compat` 元数据，仍应重建 sandbox 或在 Model Access 重新分配 Route。后续追加的宿主
  model-proxy 运行时归一化可让未重建的旧 sandbox 在升级 core 后直接兼容纯文本
  content 结构。


## 追加修复：纯文本模型 content 数组与多轮 assistant content

### 仍报 400 的原因

上一轮 compat 写入解决了顶层 `store` / `max_completion_tokens` / `tools[].strict`
字段问题，但真实 MCode 0.8.8 **ACP** 链路还会生成两类纯文本模型不接受的
messages 结构：

1. MCode 的 ACP prompt 常把用户输入编码为 OpenAI 多模态 content block：
   ```json
   {"role":"user","content":[{"type":"text","text":"..."}]}
   ```
   阿里云百炼对纯文本模型明确要求 `content` 必须是字符串（错误码文档：
   `input content must be a string`，示例正是 `[{"type":"text","text":"你是谁？"}]`），
   否则返回 HTTP 400；`MiniMax/MiniMax-M4` 属于文本生成模型，因此仍会出现
   `400 status code (no body)`。
2. 工具调用后的 assistant 消息没有文本时，MCode 会发 `content: null`；百炼函数
   调用示例要求 materialize 为字符串（`content: ""`），同时保留
   `reasoning_content` 与 `tool_calls`。

### 修复位置

该结构由 MCode ACP 运行时直接生成，无法通过 MCode `config.yaml` 的 `compat`
字段关闭，因此在宿主 model-proxy 转发层做**窄范围 OpenAI Chat 兼容归一化**
（`packages/model-proxy/src/index.ts`）：

- 所有 `POST .../chat/completions` JSON 请求：
  - 若 `content` 是非空纯文本 block 数组，合并为字符串（含图片等非文本 block 时原样保留）；
  - 空数组或 `null` 的 message `content` 归一化为空字符串。
- 仅对阿里云/DashScope 系列上游（`*.aliyuncs.com`、`*.maas.aliyuncs.com`、
  `*.maas.qianwenaiapi.com`、`*.maas.qwencloudapi.com`，或 provider 为
  `aliyun` / `dashscope` / `qianwen*`）额外：
  - 删除顶层 `store`；
  - `max_completion_tokens` 改写为 `max_tokens`；
  - `developer` 角色改写为 `system`；
  - 删除 `tools[].function.strict`。
- 非 JSON、非 `/chat/completions` 请求及未知结构保持原样转发；不改动
  `reasoning_content`、`tool_calls`、白名单和审计。

此归一化在宿主侧执行，因此**既有 MCode sandbox 升级 core 后无需重建即可生效**；
writer 的 `compat` 仍保留，二者形成双重保险。

## 托管 Sandbox 模型列表设计

### 结论

当 sandbox 通过 SHE Provider Route 使用宿主保存的上游 API Key 时，Agent 可选择的
模型列表应只来自这些 Route 的 `allowedModels`（单 Route 显示为 `she-proxy`，多 Route
显示为 `she-proxy-<route-id>`），不显示 harness 内置官方 Provider/默认模型。该规则
统一适用于 OpenCode、Qwen Code 0、dsh、Kimi、MCode、Claude Code、Codex 等 agent，
避免用户误选“官方默认模型”后因 sandbox 内没有 API Key 或 route allowlist 拒绝而失败。

### 控制面实现

`AgentRuntimeManager.sandboxDiagnostics` 在合并 runtime 模型发现结果后调用
`reconcileModelProxyOptions`：

1. 若 sandbox 没有 model-proxy routes，或所有 route 都没有有限模型目录（unbounded），
   保持原有 harness 模型列表不变，兼容 sandbox-native auth / 自定义凭据场景；
2. 只要存在至少一个有 `allowedModels`（或 `models`）目录的 route：
   - 将 harness 上报的模型按 `routeId`、`she-proxy*` 前缀、模型 ID 匹配到 route；
   - 保留 harness 的 `name` / `variants` / `efforts` 元数据，并把 `providerId`
     归一化为 route 对应的 `she-proxy` / `she-proxy-<route-id>`；
   - 不在任何 route 目录中的 harness 模型（例如 MCode 的 `minimax/*` 内置模型、
     Codex 内置 GPT 模型）从可选列表隐藏；
   - 同一 route/model 的重复发现结果去重并合并 variants/efforts；
   - diagnostics `models` check 改为 `N SHE-managed model(s) are available`，
     detail 说明隐藏了多少 sandbox-native/default 模型；`info` 写入
     `modelCatalog: "managed-routes"` 与 `hiddenSandboxModels`。
3. `AgentModelCatalogView`、PWA `AgentModelSelector`、Chat/Teams 模型选择、
   Gateway `/model` 全部复用 diagnostics 结果，因此服务器端保存/校验与界面展示
   天然一致；renderer 无需各自维护过滤规则。
4. 已保存但不再可用的旧模型会在 `configured_model` 检查中以
   `configured model is not listed` 明确告警，任务 readiness 会阻止执行，而不是让
   用户点击后才在远端得到 400。
