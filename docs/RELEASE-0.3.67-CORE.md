# SHE core 0.3.67 发布说明

> Release：`v0.3.67-core.1`
> 日期：2026-12-04
> 通道：stable

## 模型路由与 `/model`

- Provider Route 模型目录、allowed subset 和 per-model effort 元数据；
- Sandbox `modelProxy.routes[]` 多 Provider Route 支持；
- 每 route 独立 opaque capability，sidecar 按路径前缀选择；
- DSH/OpenCode 多 provider 配置写入；
- SHE 控制 `/model`、`/model <provider>/<model>`、`/model effort`；
- DSH web 当前 session live model switch；
- Agent 模型诊断携带 routeId/effort。

## DingTalk 稳定性与事件流

- Connector 普通消息热路径只解析目标 Agent，不再 list/health-check 所有 sandbox；
- `@she/client` 0.1.3 长连接 NDJSON event stream 不再每 30 秒 aborted；
- 修复 DingTalk 普通 Agent 消息约 30 秒超时与重连噪声。

## 其他修复

- egress-proxy model-proxy capability 纳入 JIT 续期；
- Agent ID 的 recipe 固定语义与真实路由 ID 展示。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.3.67-core.1
packages: https://github.com/pancong0711/she/releases/tag/v0.1.3-packages.1
```

## 发布产物

```text
file:   she-core-0.3.67.tar.gz
bytes:  193778
sha256: 110e2796482fd2e949372f882c9ed3b064fc509317b6357f21f817b0befdfc96
```

## Verification

```text
tsc -b                                      ✓
Vitest                                      ✓ 81 files / 402 tests
core bundle real control-plane+broker smoke ✓
real UDS health: control-plane + broker     ✓
```
