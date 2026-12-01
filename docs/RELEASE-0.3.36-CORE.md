# SHE core 0.3.36 发布说明

> Release：`v0.3.36-core.1`
> 日期：2026-12-01

## 集中 Model Proxy Audit API

Broker 新增：

```text
GET /v1/model-proxy/audit?limit=100
```

- 只返回当前 registry 中 model-proxy sandbox 的 lifecycle metadata；
- 事件类型：created / rotated / rotate_failed / credential_assigned；
- 不返回 capability token、provider key、prompt、完整 body；
- limit 范围 1–500。

`@she/client` 新增：

```ts
SandboxBrokerClient.modelProxyAuditAll(limit)
```

单 sandbox endpoint 与集中 endpoint 使用相同的安全事件映射；集中 feed 适合 PWA 跨 sandbox 观察近期轮换和凭据切换。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.3.36-core.1
target:  2d769c57243ec4eb3df8ec937c0ee9a9e2160ebc
Pages:   deployed / online SHA verified
```

## 发布产物

```text
file:   she-core-0.3.36.tar.gz
bytes:  96192
sha256: 93d2fe321f76b38b73b59929309d92a43f796c35bcc06964b74ad7fd5773b3e0
```

## 验证

```text
tsc -b                                      ✓
vitest                                      ✓ 64 files / 284 tests
build:core                                  ✓
real rootless Docker E2E                    ✓
```

E2E 已验证集中 feed 与单 sandbox audit 事件一致：

```text
sandbox.created
sandbox.model_proxy_rotated
sandbox.model_proxy_credential_assigned
```
