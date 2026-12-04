# SHE core 0.4.0 发布说明

> Release：`v0.4.0-core.1`
> 日期：2026-12-04
> 通道：stable

## Provider Route 与模型切换

- Model Access Provider Route 元数据贯通到 broker / sandbox / sidecar / agent config；
- Sandbox `modelProxy.routes[]` 多 route 支持；
- sidecar route capability 多路复用；
- DSH/OpenCode 多 provider 配置与显式 models；
- DSH per-model `reasoningEfforts`；
- Agent diagnostics routeId/efforts enrichment；
- `/model` 命令与 `PATCH /v1/sessions/:id/model`；
- DSH web session live model switch；
- PWA Chat session 模型选择和 Agent 默认模型分离。

## DingTalk / Connector 稳定性

- Connector 普通消息热路径只 inspect 目标 Agent；
- `@she/client` 0.1.3 长 NDJSON event stream 不再继承 30 秒请求超时；
- 修复 `SHE error: aborted` 重连循环。

## Capability 生命周期

- egress-proxy 参与 JIT capability renewal；
- destroy revoke 全部 route capabilities；
- multi-route rotate/token repair 原子更新所有 tokens/routes file。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.4.0-core.1
packages: https://github.com/pancong0711/she/releases/tag/v0.1.3-packages.1
```

## 发布产物

```text
file:   she-core-0.4.0.tar.gz
bytes:  194331
sha256: b4cb5bb504f53e0cb6f6be7961d077b5ba5e0ce1d65e5a98db63c8822ca03001
```

## Verification

```text
tsc -b                                      ✓
Vitest                                      ✓ 81 files / 403 tests
core bundle real control-plane+broker smoke ✓
```
