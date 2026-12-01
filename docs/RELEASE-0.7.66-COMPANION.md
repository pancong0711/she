# SHE companion 0.7.66（SHE App Shell）发布说明

> Release：`v0.7.66-companion.1`
> Core：`0.3.45`（无变更）
> 日期：2026-12-01

## Unified Operational Health API

新增：

```http
GET /api/operational-health
```

由本地 companion 统一聚合：

- companion 版本/supervisor；
- control-plane health、worker、scheduler；
- broker 可达性与 sandbox 列表；
- host model proxy 状态与 active capabilities；
- 宿主 credential metadata 数量（不返回 secret）；
- capability 数量；
- sandbox 状态与 degraded sidecar；
- Agent registration health；
- Task running/attention 汇总。

每个 check 返回：

```text
id / label / status / detail / remediation / target / route
```

组件探测使用 `Promise.allSettled`，单个组件离线不会让 API 整体异常。失败项提供安全修复建议，并映射到 PWA 深链：

```text
#/setup
#/model-access
#/sandboxes
#/agents
#/tasks
```

## PWA Dashboard

- 优先使用统一 API；
- 旧 companion 或接口不可用时自动回退到本地 `buildOperationalReadiness()`；
- 显示 `unified API` / `local fallback` 来源；
- 非 `ok` check 显示 remediation 文本；
- 点击 check 跳转到对应页面。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.7.66-companion.1
code:    d3139fc
CI:      success
Pages:   success / online manifest + bundle SHA verified
```

## 发布产物

```text
file:   she-companion-0.7.66.tar.gz
bytes:  800610
sha256: ed9020429d6b0c2b02d6c6b80574aed1a68b45ccddcb52e04c861624cac0a555
```

```text
file:   she-launcher.mjs
bytes:  32660
sha256: 16fd7b8f5f90dff4652b6a7349c8c5b95e6e6ee85b0c6db49da63f7cf79e0bd9
```

## Verification

```text
tsc -b                                      ✓
vue-tsc --noEmit                            ✓
Vitest                                      ✓ 67 files / 309 tests
build:companion + bundle verify             ✓
companion missing-socket integration test   ✓
```

文档：`docs/OPERATIONAL-HEALTH.md`。
