# Model Proxy 价格表与费用预算

> 日期：2026-12-01
> 状态：estimated-cost accounting / soft USD budget 已实现
> 关联：`docs/MODEL-CREDENTIAL-PROXY.md`

## 1. 范围

SHE 的 model proxy 已支持 token 用量记录与 `maxTotalTokens` 软预算。费用预算是在此基础上的可选扩展：

- 价格表按 provider/model 配置每百万 input/output token 的美元价格；
- proxy 从 provider 返回的 JSON/SSE `usage` 中估算每次请求的费用；
- capability 持久化累计 `estimatedCostUsd`；
- `maxEstimatedCostUsd` 达到后，后续请求返回 429；
- 价格表缺失、模型未匹配或 provider 未返回 usage 时，不会伪造费用。

这是**估算**，不是 provider 账单。缓存折扣、批处理、长上下文阶梯价、reasoning token 计费差异、币种和税费都可能使实际账单不同。

## 2. 价格表位置

默认：

```text
$SHE_STATE_HOME/model-proxy/prices.json
或
$SHE_HOME/state/model-proxy/prices.json
```

可覆盖：

```sh
export SHE_MODEL_PROXY_PRICES=/absolute/path/prices.json
```

文件权限建议 0600；SHE 只读取，不会自动修改价格表。

## 3. 文件格式

```json
{
  "schema": 1,
  "prices": [
    {
      "provider": "openai",
      "model": "gpt-5.1",
      "inputUsdPerMillionTokens": 1.25,
      "outputUsdPerMillionTokens": 10
    },
    {
      "provider": "openrouter",
      "model": "openrouter/test-model",
      "inputUsdPerMillionTokens": 0.5,
      "outputUsdPerMillionTokens": 1.5
    }
  ]
}
```

字段：

- `provider`：可省略，省略等价于 `*`；
- `model`：必填，`*` 表示同一 provider 的兜底；
- `inputUsdPerMillionTokens`：非负有限数字；
- `outputUsdPerMillionTokens`：非负有限数字；
- 重复的 `provider/model` key 会导致价格表加载失败。

匹配顺序：

```text
provider:model
provider:*
*:model
*:*
```

## 4. 估算公式

```text
estimatedCostUsd =
  promptTokens / 1_000_000 * inputUsdPerMillionTokens
  + completionTokens / 1_000_000 * outputUsdPerMillionTokens
```

费用保留到小数点后 8 位。累计费用保存在 capability metadata 中，不包含 prompt、响应正文或 secret。

## 5. 软预算

capability 可以设置：

```json
{
  "maxTotalTokens": 100000,
  "maxEstimatedCostUsd": 0.25
}
```

行为：

- 请求开始前检查当前已累计费用；
- 已达到 `maxEstimatedCostUsd` 时返回 429；
- 单次请求可能使累计费用超过上限，这是软预算；
- 后续请求会被拒绝；
- token 与费用预算可以同时设置，任一达到上限都会拒绝后续请求。

## 6. PWA / API / CLI

- PWA Sandboxes 创建 model-proxy sandbox 时可设置 `Max estimated cost USD`；
- PWA Model Access 展示 capability 的 request/token/estimated cost；
- `GET /v1/admin/model-proxy/status` 返回 `priceTablePath`、`priceTableEntries`、`priceTableError`；
- `GET /v1/admin/model-proxy/capabilities` 返回 `estimatedCostUsd` 和 `lastCostUsd`；
- CLI：

```sh
she proxy issue \
  --sandbox sbx-main \
  --provider openai \
  --credential-id openai-main \
  --upstream https://api.openai.com \
  --models gpt-5.1 \
  --max-total-tokens 100000 \
  --max-estimated-cost-usd 0.25
```

## 7. 边界

- price table 只保存公开价格，不保存 provider secret；
- 每次请求的 usage 解析是 best-effort；
- 没有 usage 的 provider 响应不会产生估算费用；
- 达到费用软预算不会中断正在进行的流式响应；
- 真实费用以 provider 账单为准。
