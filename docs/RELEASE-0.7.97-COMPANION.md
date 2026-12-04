# SHE companion 0.7.97（SHE App Shell）发布说明

> Release：`v0.7.97-companion.1`
> Core：`0.3.67`
> 日期：2026-12-04
> 通道：stable

## Provider Route 与模型切换

- Model Access 的每条 API Key 现在同时是 Provider Route，可配置：
  - Base URL；
  - 非 secret 上游请求头；
  - 完整模型目录；
  - allowed model 子集；
  - 每个模型的 effort 列表；
- 支持从上游 `/models` 刷新模型、全选/清空 allowlist、手工添加模型；
- Provider secret 仍只保存在宿主 0600 credential 文件，不进入 PWA、sandbox、registry、event 或 agent prompt。

## 多 Provider Sandbox

- 一个 Sandbox 可以绑定多个 Provider Route；
- 一个 model-proxy sidecar 通过 `/__she/routes/<routeId>/...` 按路径注入不同 opaque capability；
- DSH 为每个 route 生成独立 provider 和显式 models 列表；
- OpenCode 为每个 route 生成独立 provider；
- 现有单 route / 旧 Registry 配置继续兼容。

## SHE 控制 `/model`

新增：

```text
/model
/model <provider>/<model>
/model effort <level>
/model effort default
```

- 模型目录来自当前 Connector 绑定的 Secretary Agent；
- 支持跨 Provider Route 切换；
- DSH web runtime 通过 `PUT /api/v1/sessions/:id` 切换当前 session 模型；
- 不支持 live switch 的 runtime 保存下一 session 默认值，并明确提示；
- PWA Agent 模型选择器使用相同的 `routeId/providerId/modelId/effort` 语义。

## DingTalk 稳定性修复

- Connector 普通消息不再执行全量 Agent 发现，只解析目标 sandbox；
- `@she/client` 0.1.3 的 NDJSON 事件流不再继承 30 秒请求超时；
- 修复约 30 秒一次的 `SHE error: aborted` 重连循环。

## 其他修复

- egress-proxy sandbox 现在与 model-proxy 一样参与 model-proxy capability 的 JIT 过期续期；
- 选择一个 Agent recipe 时，Agent ID 字段改为只读，卡片额外显示真实可路由 ID `sandbox:<name>:<runtime>`。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.7.97-companion.1
core:    https://github.com/pancong0711/she/releases/tag/v0.3.67-core.1
packages: https://github.com/pancong0711/she/releases/tag/v0.1.3-packages.1
```

## 发布产物

```text
file:   she-companion-0.7.97.tar.gz
bytes:  906902
sha256: 8c4f5f62c043accdf49a400e4c2666981328fee80c5072df78cce1ddc3b66e4e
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
Vitest                                      ✓ 81 files / 402 tests
PWA production build                        ✓
companion bundle verify + launcher checksum ✓
multi-route DSH/OpenCode config tests       ✓
sidecar multi-route token test              ✓
/model command tests                        ✓
```
