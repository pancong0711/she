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
- 已存在的 MCode sandbox 不会自动重写 `~/.minimax/config.yaml`；升级后需要重建
  sandbox，或在 Model Access 中重新保存/分配 Route 触发 writer 重写。
