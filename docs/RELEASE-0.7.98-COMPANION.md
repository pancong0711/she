# SHE companion 0.7.98（SHE App Shell）发布说明

> Release：`v0.7.98-companion.1`
> Core：`0.3.68`
> 日期：2026-12-04
> 通道：stable

本次是 `0.7.97` 的审核修正版，补齐多 Provider Route 模型生命周期和 effort 元数据。

## Provider Route / 多模型修正

- Sandbox route 现在携带完整且非 secret 的模型元数据：
  - model id；
  - display name；
  - supported efforts；
- DSH 生成的 `she-proxy-<routeId>.models[]` 会写入 `reasoningEfforts`；
- Agent diagnostics 会把 route 模型目录中的 `routeId` / `efforts` 合并回可用模型列表；
- 单 route 与多 route 的 routeId 映射均已处理；
- `/model effort` 可以基于 Provider Route 声明的 effort 使用。

## Capability 生命周期修正

- Destroy sandbox 时会 revoke 全部 Provider Route capability，而不是只 revoke 第一个；
- 多 route rotate 会轮换全部 route token，并原子更新 routes file；
- token/routes file 修复会保持两边一致；
- egress-proxy 继续与 model-proxy 共用 JIT capability 续期。

## 已整合的 DingTalk 修复

- Connector 热路径只解析目标 Agent；
- `@she/client` 0.1.3 长连接 NDJSON event stream 不再 30 秒 aborted；
- DingTalk 普通 Agent 消息不再进入全量 sandbox discovery。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.7.98-companion.1
core:    https://github.com/pancong0711/she/releases/tag/v0.3.68-core.1
packages: https://github.com/pancong0711/she/releases/tag/v0.1.3-packages.1
```

## 发布产物

```text
file:   she-companion-0.7.98.tar.gz
bytes:  907101
sha256: e4d18616c71fbcdf4bd910d182de68465f49881a066272813579c6d9369593e4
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
multi-route capability destroy/rotate tests ✓
```
