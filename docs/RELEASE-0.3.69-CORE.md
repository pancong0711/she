# SHE core 0.3.69 发布说明

> Release：`v0.3.69-core.1`
> 日期：2026-12-04
> 通道：stable

本次补齐多 Provider Route 模型元数据和 session 模型选择链路。

## Session 模型 API

- 新增：

```http
PATCH /v1/sessions/:id/model
```

- DSH web runtime 使用 adapter live switch；
- session metadata 持久化 `modelRouteId/modelProvider/modelId/modelEffort`；
- `/model` 命令和 PWA Chat 共用该链路；
- Agents 页面继续维护 Agent 默认模型。

## Provider Route 元数据

- route model name/efforts 从 Model Access 贯通到 broker、sidecar、DSH provider 配置和 agent diagnostics；
- 单/多 route 的 routeId 映射修正；
- `reasoningEfforts` 写入 DSH `llm-pi-ai` models；
- refresh 模型时保留 effort 配置。

## Capability 修正

- destroy revoke 全部 route capabilities；
- multi-route rotate/token repair 原子更新所有 token 和 routes file；
- egress-proxy 参与 JIT capability renewal。

## DingTalk 修复

- connector 普通消息只解析目标 Agent；
- `@she/client` 0.1.3 长 NDJSON event stream 保持连接；
- 消除约 30 秒一轮的 `SHE error: aborted`。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.3.69-core.1
packages: https://github.com/pancong0711/she/releases/tag/v0.1.3-packages.1
```

## 发布产物

```text
file:   she-core-0.3.69.tar.gz
bytes:  194328
sha256: 4e89dd8f8c661a488c14654741f67308e3718cbcdbf9fc6accf6355c1de03709
```

## Verification

```text
tsc -b                                      ✓
Vitest                                      ✓ 81 files / 403 tests
core bundle real control-plane+broker smoke ✓
```
