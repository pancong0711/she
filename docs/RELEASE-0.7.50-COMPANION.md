# SHE companion 0.7.50（SHE App Shell）发布说明

> Release：`v0.7.50-companion.1`
> Core：`v0.3.35-core.1`
> 日期：2026-12-01

## Model Proxy 可观测性

- Sandboxes 页面在可见时每 30 秒自动刷新所有 model-proxy sandbox 的 sidecar/host proxy health；
- 手动“检查 Proxy 健康”仍保留；
- Sandbox 卡片新增“查看变更记录”面板，展示最近 model-proxy 生命周期事件：
  - capability 创建；
  - token 轮换成功/失败；
  - 宿主 credential 切换；
- 记录仅含 metadata：时间、事件类型、capability id、provider、credential id、错误/配置状态；
- 不包含 provider key、capability token、完整 body 或 prompt。

## Broker / Client

新增：

```text
GET /v1/sandboxes/:name/model-proxy/audit?limit=50
```

`SandboxBrokerClient.modelProxyAudit()` 与 PWA API 已接入。

## 发布状态

```text
companion release: https://github.com/pancong0711/she/releases/tag/v0.7.50-companion.1
core release:      https://github.com/pancong0711/she/releases/tag/v0.3.35-core.1
target commit:     a67ba4463850259e114b669d468ac75895b312c0
Pages manifests:   deployed
online SHA:        companion/core verified
```

## 发布产物

```text
companion file:   she-companion-0.7.50.tar.gz
companion bytes:  784524
companion sha256: 8a5cf6b66cc675d3ac45bac22a2a5febd3d0ef41ea52e5b56009ee4851a2a52e

core file:        she-core-0.3.35.tar.gz
core bytes:       95970
core sha256:      eee0d25050e3aadd6384509ba8e645835a6b819436b648031c85553c23efd917
```

## 验证

```text
tsc -b                                      ✓
vue-tsc --noEmit                            ✓
Vitest                                      ✓ 64 files / 284 tests
build:core                                  ✓
build:companion + bundle verify             ✓
real rootless Docker E2E                    ✓
  audit events: created/rotated/assigned    ✓
```
