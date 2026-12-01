# SHE core 0.3.43 发布说明

> Release：`v0.3.43-core.1`
> 日期：2026-12-01

## Sandbox Diagnostics / Repair API

新增：

```text
GET  /v1/sandboxes/:name/diagnostics
POST /v1/sandboxes/:name/repair
```

诊断覆盖 container / image / home / network / sidecar / capability / token。

安全 repair：

- start stopped container；
- start stopped sidecar；
- missing token 时 rotate capability 并原子写 token；
- missing sidecar 时检查 network 与 sidecar image 后重建；
- 无法安全恢复时返回明确 unavailable 错误，不删除持久数据。

`@she/client` 新增 `diagnostics()` 与 `repair()`。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.3.43-core.1
target:  44f3820
Pages:   deployed / online SHA verified
```

## 发布产物

```text
file:   she-core-0.3.43.tar.gz
bytes:  100906
sha256: 7bebb4e476080e301c5fe5d5b428352a43377b9b41e067788c8e5a39813f5b75
```

## Verification

```text
tsc -b                                      ✓
vitest                                      ✓ 65 files / 297 tests
build:core                                  ✓
real rootless Docker E2E                    ✓
```
