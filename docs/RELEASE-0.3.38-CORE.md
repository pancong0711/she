# SHE core 0.3.38 发布说明

> Release：`v0.3.38-core.1`
> 日期：2026-12-01

## Provider API 路径保留

Model proxy 之前默认只允许 `/v1/`，sandbox sidecar endpoint 也固定为 `/v1`。这对
OpenAI/DeepSeek/Kimi 的 `/v1` 路径可用，但会丢失以下 provider 路径：

```text
Aliyun:  /compatible-mode/v1
Zhipu:   /api/paas/v4
OpenCode Zen: /zen/v1
```

现在：

- `ModelProxyCapabilityManager` 默认从 `upstreamBaseUrl.pathname` 推导 allowed path prefix；
- broker 生成 sidecar endpoint 时同步追加 provider pathname；
- OpenCode/Qwen provider 配置自动使用正确 endpoint；
- host proxy 转发时保留同一请求路径；
- 没有 pathname 时继续回退 `/v1`。

示例：

```text
upstream: https://dashscope.aliyuncs.com/compatible-mode/v1
sidecar:  http://she-sbx-model-proxy:8080/compatible-mode/v1
request:  /compatible-mode/v1/chat/completions
target:   https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions
```

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.3.38-core.1
target:  28dd2d6846924827d80095285d9a24dbccd56073
Pages:   deployed / online SHA verified
```

## 发布产物

```text
file:   she-core-0.3.38.tar.gz
bytes:  97489
sha256: 1655a3c2edddee418335666043f032cd2237717e8acd2658b7887c784ae6b9b4
```

## 验证

```text
tsc -b                                      ✓
vitest                                      ✓ 64 files / 288 tests
build:core                                  ✓
real rootless Docker E2E                    ✓
```

新增单测覆盖 provider path allowlist 与转发路径；真实 Docker E2E 使用
`providerPath=/compatible-mode/v1` 验证 OpenCode 配置、upstream path 和完整 model-proxy 流程。
