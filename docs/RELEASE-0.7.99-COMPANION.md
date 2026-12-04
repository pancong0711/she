# SHE companion 0.7.99（SHE App Shell）发布说明

> Release：`v0.7.99-companion.1`
> Core：`0.3.69`
> 日期：2026-12-04
> 通道：stable

本次补齐 `0.7.98` 审核中仍缺少的 PWA session 级模型选择和 route effort 展示。

## Session 级模型选择

- Chat 页模型选择器现在在已有 AgentSession 上调用：

```http
PATCH /v1/sessions/:id/model
```

- 不再只更新 Agent 默认模型；
- DSH web runtime 会 live switch 当前 session；
- 不支持 live switch 的 runtime 保存 session 模型选择并在后续 session 生效；
- Agents 页面仍用于设置 Agent 默认模型；
- PWA 和 `/model` 命令共享同一套模型选择语义。

## Provider Route 模型元数据

- route `models[]` 中的 name/efforts 从 Model Access 贯通到：
  - sandbox spec；
  - sidecar route；
  - DSH `reasoningEfforts`；
  - agent diagnostics；
  - PWA model selector；
- 单 route 与多 route 都能正确映射 routeId；
- refresh 模型时保留已有 effort 配置；
- 模型列表移除后同步清理 allowedModels 中不存在的条目。

## Capability 生命周期

- sandbox destroy 会 revoke 所有 route capability；
- multi-route rotate/token repair 原子更新全部 tokens 和 routes file；
- egress-proxy 与 model-proxy 共用 JIT capability renewal。

## DingTalk 修复

已整合：

- connector 普通消息只 inspect 目标 Agent；
- `@she/client` 0.1.3 长事件流不再 30 秒 aborted；
- 消除 `SHE error: aborted` 重连循环。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.7.99-companion.1
core:    https://github.com/pancong0711/she/releases/tag/v0.3.69-core.1
packages: https://github.com/pancong0711/she/releases/tag/v0.1.3-packages.1
```

## 发布产物

```text
file:   she-companion-0.7.99.tar.gz
bytes:  907155
sha256: 0e4a07be52e99990751752aac2e20516aac4a37d048cf83331fafaca5d0fab49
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
multi-route effort / DSH provider tests     ✓
multi-route capability lifecycle tests      ✓
```
