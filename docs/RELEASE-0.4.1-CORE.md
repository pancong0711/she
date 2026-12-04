# SHE core 0.4.1 发布说明

> Release：`v0.4.1-core.1`
> 日期：2026-12-04
> 通道：stable

- Provider Route Base URL/header/model catalog 作为 Sandbox 的唯一配置来源；
- Sandbox create/convert 多 Provider Route 继承 API Key 配置；
- Model Access 刷新模型保留 per-model effort；
- 修正刷新模型缺少 Base URL 的错误提示；
- 保留 DSH/OpenCode 多 provider、DSH `reasoningEfforts`、SHE `/model`、session 级模型切换和 egress-proxy JIT renewal；
- 保留 DingTalk 精确 Agent 路由与 `@she/client` 0.1.3 长事件流修复。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.4.1-core.1
packages: https://github.com/pancong0711/she/releases/tag/v0.1.3-packages.1
```

## 发布产物

```text
file:   she-core-0.4.1.tar.gz
bytes:  194328
sha256: eb6faa7dda86bea6b8e058e16554a1940a481f9e7139692621cfbeec0e13a936
```

## Verification

```text
tsc -b                                      ✓
Vitest                                      ✓ 81 files / 403 tests
core bundle real control-plane+broker smoke ✓
```
