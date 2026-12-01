# SHE companion 0.7.51（SHE App Shell）发布说明

> Release：`v0.7.51-companion.1`
> Core：`v0.3.36-core.1`
> 日期：2026-12-01

## 集中 Model Proxy 活动视图

- PWA Model Access 页面新增“最近 Proxy 活动”表；
- 跨所有当前 model-proxy sandbox 展示最近 lifecycle 事件；
- 支持手动刷新；
- 展示 sandbox、事件类型、时间、capability id、provider、credential id 与 detail；
- 不展示 provider key、capability token、prompt、完整请求/响应 body。

事件覆盖：

```text
sandbox.created
sandbox.model_proxy_rotated
sandbox.model_proxy_rotate_failed
sandbox.model_proxy_credential_assigned
```

## API / Client

新增 broker：

```text
GET /v1/model-proxy/audit?limit=100
```

新增：

```ts
SandboxBrokerClient.modelProxyAuditAll(limit)
```

只汇总当前 broker registry 中 `networkMode = model-proxy` 的 sandbox，不读取或暴露其他 audit 记录。

## 发布状态

```text
companion release: https://github.com/pancong0711/she/releases/tag/v0.7.51-companion.1
core release:      https://github.com/pancong0711/she/releases/tag/v0.3.36-core.1
target commit:     2d769c57243ec4eb3df8ec937c0ee9a9e2160ebc
Pages manifests:   deployed
online SHA:        companion/core verified
PWA asset:         0.7.51 / centralized activity verified
```

## 发布产物

```text
companion file:   she-companion-0.7.51.tar.gz
companion bytes:  784967
companion sha256: 3a0b25e9c428e8864dee6dbd7800a42731a25d8d003e10a60b12a1165736ec70

core file:        she-core-0.3.36.tar.gz
core bytes:       96192
core sha256:      93d2fe321f76b38b73b59929309d92a43f796c35bcc06964b74ad7fd5773b3e0
```

## 验证

```text
tsc -b                                      ✓
vue-tsc --noEmit                            ✓
Vitest                                      ✓ 64 files / 284 tests
build:core                                  ✓
build:companion + bundle verify             ✓
real rootless Docker E2E                    ✓
  single-sandbox audit                      ✓
  central audit feed                        ✓
```
