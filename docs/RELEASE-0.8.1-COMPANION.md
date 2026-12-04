# SHE companion 0.8.1（SHE App Shell）发布说明

> Release：`v0.8.1-companion.1`
> Core：`0.4.1`
> 日期：2026-12-04
> 通道：stable

本版本修正 Model Access Provider Route 的 Base URL / 请求头配置体验，并让 Sandbox 完全继承 API Key 的 Provider Route。

## Model Access Provider Route

- Base URL 使用与 Sandbox 相同的上游预设下拉菜单；
- 支持 OpenCode Go、OpenCode Zen、DeepSeek、DashScope、智谱、Kimi、OpenAI 和自定义；
- 选择 OpenCode Go 时自动生成稳定的 `x-opencode-session` 请求头；
- 请求头改为可增删的行编辑，并提供常见 header 名称 datalist；
- Base URL 可修改；
- “保存模型设置”会把 Base URL、请求头和模型目录写回对应 API Key；
- 刷新模型前如果缺少 Base URL，会优先根据 Provider 预设自动填充；仍为空时给出明确中文提示；
- 刷新模型会保留已有 per-model effort。

## Sandbox 配置简化

- Sandbox 创建和 egress→model-proxy 转换不再要求填写 Base URL、请求头或模型目录；
- 这些设置统一从选中的 Model Access Provider Route 继承；
- Sandbox 只保留：
  - Provider Route 多选；
  - max requests / tokens / cost；
  - auto-configure Agent；
- 创建和转换都支持选择多个 Provider Route。

## 已包含的模型与 Connector 能力

- DSH/OpenCode 多 provider 显式模型列表；
- DSH per-model `reasoningEfforts`；
- SHE `/model`、`/model <provider>/<model>`、`/model effort`；
- PWA session 级模型切换与 Agent 默认模型分离；
- egress-proxy JIT capability renewal；
- 多 route capability rotate/destroy 完整生命周期；
- DingTalk 精确 Agent 路由与 `@she/client` 0.1.3 长事件流修复。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.8.1-companion.1
core:    https://github.com/pancong0711/she/releases/tag/v0.4.1-core.1
packages: https://github.com/pancong0711/she/releases/tag/v0.1.3-packages.1
```

## 发布产物

```text
file:   she-companion-0.8.1.tar.gz
bytes:  906716
sha256: ef012806d54c423021d889d489286d59ddb6be7f5b0d5212f7f0cdc540bec5f1
```

```text
file:   she-launcher.mjs
bytes:  34777
sha256: 75d0a79127c7379e8d4e3d22ea54228834c7833d3fa8a9583e94d1a05c4ca978
```

## Verification

```text
tsc -b                                      ✓
vue-tsc --noEmit                            ✓
Vitest                                      ✓ 81 files / 403 tests
PWA production build                        ✓
companion bundle verify + launcher checksum ✓
```
