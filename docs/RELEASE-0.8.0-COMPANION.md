# SHE companion 0.8.0（SHE App Shell）发布说明

> Release：`v0.8.0-companion.1`
> Core：`0.4.0`
> 日期：2026-12-04
> 通道：stable

本版本完成 Provider Route / 多 Provider / Session 模型切换的最终审核修正，并整合 DingTalk 稳定性修复。

## Provider Route

- 每条 Model Access API Key 保存非 secret Provider Route：
  - Base URL；
  - 请求头；
  - 完整模型目录；
  - allowed subset；
  - per-model name/efforts；
- 支持从上游 `/models` 刷新、手工添加、全选/清空；
- Secret 仍只保存在宿主 0600 credential 文件。

## 多 Provider Sandbox

- Sandbox 创建和 egress→model-proxy 转换都支持选择多个 Provider Route；
- 一个 sidecar 通过 `/__she/routes/<routeId>/...` 选择 capability；
- 每个 route 独立 quota / token / provider；
- DSH/OpenCode 为每个 route 生成独立 provider；
- DSH models 带 `reasoningEfforts`；
- single-route 与 multi-route 的 routeId 映射一致。

## 模型控制

- `/model`、`/model <provider>/<model>`、`/model effort <level|default>`；
- PWA Chat 对已有 session 使用 `PATCH /v1/sessions/:id/model`；
- Agents 页面维护 Agent 默认模型；
- DSH web live switch 当前 session；其他 runtime 持久化到 session，下个 session 生效并明确提示；
- Agent diagnostics 合并 routeId 与 effort 元数据。

## DingTalk 修复

- Connector 普通消息只 inspect 目标 Agent，不再全量 discovery；
- `@she/client` 0.1.3 长 NDJSON event stream 不再 30 秒 aborted；
- 消除约 30 秒一次 `SHE error: aborted` 重连循环。

## Capability 修复

- destroy revoke 所有 route capabilities；
- multi-route rotate/token repair 更新全部 tokens 与 routes file；
- egress-proxy 纳入 JIT capability renewal；
- Agent ID recipe 固定语义与真实路由 ID 展示。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.8.0-companion.1
core:    https://github.com/pancong0711/she/releases/tag/v0.4.0-core.1
packages: https://github.com/pancong0711/she/releases/tag/v0.1.3-packages.1
```

## 发布产物

```text
file:   she-companion-0.8.0.tar.gz
bytes:  906813
sha256: 5d3240199066e4f5b6ddf8dced995e82ec686c2c309cee88677b6ddc2063521d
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
PWA session model route test                ✓
```
