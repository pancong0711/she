# SHE core 0.3.35 发布说明

> Release：`v0.3.35-core.1`
> 日期：2026-12-01

## Model Proxy 生命周期审计

Broker 新增：

```text
GET /v1/sandboxes/:name/model-proxy/audit?limit=50
```

返回最近的安全生命周期事件：

```text
sandbox.created
sandbox.model_proxy_rotated
sandbox.model_proxy_rotate_failed
sandbox.model_proxy_credential_assigned
```

事件字段仅包含时间、类型、capability id、provider、credential id、错误/agent config 状态，
不包含 capability token、provider key、完整请求 body 或 prompt。

`@she/client` 新增 `SandboxBrokerClient.modelProxyAudit()`。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.3.35-core.1
target:  a67ba4463850259e114b669d468ac75895b312c0
Pages:   deployed / online SHA verified
```

## 发布产物

```text
file:   she-core-0.3.35.tar.gz
bytes:  95970
sha256: eee0d25050e3aadd6384509ba8e645835a6b819436b648031c85553c23efd917
```

## 验证

```text
tsc -b                                      ✓
vitest                                      ✓ 64 files / 284 tests
build:core                                  ✓
real rootless Docker E2E                    ✓
```

E2E 已验证 audit 事件：

```text
sandbox.created
sandbox.model_proxy_rotated
sandbox.model_proxy_credential_assigned
```
