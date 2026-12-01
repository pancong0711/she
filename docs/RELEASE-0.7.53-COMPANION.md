# SHE companion 0.7.53（SHE App Shell）发布说明

> Release：`v0.7.53-companion.1`
> Core：`v0.3.38-core.1`
> 日期：2026-12-01

## Provider Base URL 下拉预设

Sandbox 创建表单新增 Base URL 预设，同时保留手动输入：

```text
OpenCode Zen:  https://opencode.ai/zen/v1
DeepSeek:      https://api.deepseek.com/v1
Aliyun:        https://dashscope.aliyuncs.com/compatible-mode/v1
Zhipu GLM:     https://open.bigmodel.cn/api/paas/v4
Kimi/Moonshot: https://api.moonshot.cn/v1
OpenAI:        https://api.openai.com/v1
自定义:        手动输入
```

选择预设后仍可直接编辑 Base URL；手动编辑会切换为自定义模式。

## Provider 路径保留

修复 provider API 的路径前缀被丢弃的问题。

例如 Aliyun：

```text
upstreamBaseUrl:
https://dashscope.aliyuncs.com/compatible-mode/v1

sandbox sidecar endpoint:
http://she-<sandbox>-model-proxy:8080/compatible-mode/v1

实际转发:
https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions
```

同样支持：

```text
https://open.bigmodel.cn/api/paas/v4
https://api.moonshot.cn/v1
https://opencode.ai/zen/v1
```

OpenCode/Qwen 自动配置会使用包含 provider path 的 sidecar endpoint。capability 默认
allowed path prefix 也会从 upstream pathname 推导，不再固定为 `/v1/`。

## 发布状态

```text
companion release: https://github.com/pancong0711/she/releases/tag/v0.7.53-companion.1
core release:      https://github.com/pancong0711/she/releases/tag/v0.3.38-core.1
target commit:     28dd2d6846924827d80095285d9a24dbccd56073
Pages manifests:   deployed
online SHA:        companion/core verified
PWA presets:       OpenCode Zen / DeepSeek / Aliyun / Zhipu / Kimi / custom verified
```

## 发布产物

```text
companion file:   she-companion-0.7.53.tar.gz
companion bytes:  786463
companion sha256: 7be22b197c5133d243c700929372fb6a71473820f93548ba8ebfb6c4aee12c5e

core file:        she-core-0.3.38.tar.gz
core bytes:       97489
core sha256:      1655a3c2edddee418335666043f032cd2237717e8acd2658b7887c784ae6b9b4
```

## 验证

```text
tsc -b                                      ✓
vue-tsc --noEmit                            ✓
Vitest                                      ✓ 64 files / 288 tests
build:core                                  ✓
build:companion + bundle verify             ✓
real rootless Docker E2E                    ✓
  providerPath=/compatible-mode/v1          ✓
  OpenCode config path preserved            ✓
  upstream request path preserved           ✓
```
