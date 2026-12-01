# SHE core 0.3.32 发布说明

> Release：`v0.3.32-core.1`
> 日期：2026-11-30

## Model credential / proxy admin API

新增：

```text
GET    /v1/admin/model-credentials
GET    /v1/admin/model-proxy/capabilities
POST   /v1/admin/model-proxy/capabilities
DELETE /v1/admin/model-proxy/capabilities/:id
```

- credential list 只返回宿主 store metadata；
- proxy capability list 不返回 token；
- issue 返回一次性 opaque token；
- revoke 按 capability id；
- 所有 admin 路由继续走本地控制面认证。

## Client / CLI

Client 新增：

```ts
modelCredentials()
modelProxyCapabilities()
issueModelProxyCapability()
revokeModelProxyCapability()
```

CLI 新增：

```sh
she proxy credentials
she proxy list
she proxy issue --sandbox ... --provider ... --credential-id ... --upstream ...
she proxy revoke <capability-id>
```

## 边界

proxy 仍未接入 sandbox 内部 Docker network；当前只完成 capability 管理与 host-side proxy MVP。

## 验证

```text
tsc -b                         ✓
Vitest                         ✓ 60 files / 251 tests
core bundle build              ✓
```
