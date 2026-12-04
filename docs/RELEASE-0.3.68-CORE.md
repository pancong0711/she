# SHE core 0.3.68 发布说明

> Release：`v0.3.68-core.1`
> 日期：2026-12-04
> 通道：stable

`0.3.67` 的审核修正版。

## 模型路由修正

- 多 Provider Route 的 model name / efforts 元数据贯通：
  - protocol；
  - broker sandbox spec；
  - sidecar route；
  - DSH `reasoningEfforts`；
  - agent diagnostics；
- 单 route 的 routeId 映射正确；
- `/model effort` 可以使用 route catalog 的 effort 列表。

## Capability 修正

- Sandbox destroy revoke 所有 route capabilities；
- 多 route rotate/fix 更新全部 tokens 和 routes file；
- egress-proxy 继续参与 JIT model-proxy capability renewal。

## DingTalk 修复

- Connector 普通消息只解析目标 Agent；
- `@she/client` 0.1.3 长 NDJSON event stream 保持连接；
- 消除约 30 秒一轮的 `SHE error: aborted`。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.3.68-core.1
packages: https://github.com/pancong0711/she/releases/tag/v0.1.3-packages.1
```

## 发布产物

```text
file:   she-core-0.3.68.tar.gz
bytes:  194121
sha256: a31dfe239b95c74794fcd17bf5e02d153c9203c0e71ae4cb88819350081645e1
```

## Verification

```text
tsc -b                                      ✓
Vitest                                      ✓ 81 files / 403 tests
core bundle real control-plane+broker smoke ✓
```
