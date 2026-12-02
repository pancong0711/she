# SHE core 0.3.52 发布说明

> Release：`v0.3.52-core.1`
> 日期：2026-12-02

## Model-proxy capability 自动续期

- 默认 capability TTL：30 天；
- capability rotate 同时 renew expiry；
- broker 新增 `inspect` capability 生命周期检查；
- start/restart/health/repair 自动 reissue 缺失、过期或近过期 capability；
- control-plane resolve sandbox Agent 前触发 model-proxy health renewal；
- 新 token 原子写入 sidecar-only 文件，旧 capability 随后 revoke；
- registry 持久化 capability expiry；
- diagnostics 与 audit 覆盖 reissue；
- PWA `SandboxView.modelProxy.expiresAt` 显示到期时间。

## Recovery semantics

旧 capability 已过期时无需 recreate sandbox。更新 Core 后，一次 health/repair 或下一次
Chat/Task resolve 会触发 reissue，sidecar 下一请求自动读取新 token。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.3.52-core.1
code:    ee51a2f
CI:      success
Pages:   success / online manifest + bundle SHA verified
```

## 发布产物

```text
file:   she-core-0.3.52.tar.gz
bytes:  164907
sha256: 8b936a8dd6afadf52ee79c36c5f51701ff4a8683685be9ed601134098cd23279
```

## Verification

```text
tsc -b                                      ✓
vitest                                      ✓ 69 files / 331 tests
build:core                                  ✓
real Docker capability reissue E2E          ✓
real Docker model-proxy / recreate E2E      ✓
real Docker long-dataRoot UDS fallback E2E  ✓
real Docker dsh headless model-proxy E2E    ✓
```
