# SHE core 0.3.42 发布说明

> Release：`v0.3.42-core.1`
> 日期：2026-12-01

## Sandbox Log Diagnostics

新增：

```text
GET /v1/sandboxes/:name/logs?tail=200
```

- tail 范围 1–1000；
- 读取容器 stdout/stderr；
- 最多返回 2 MiB 后由 broker 截断；
- 日志不写入 event/artifact/audit；
- `@she/client` 新增 `SandboxBrokerClient.logs()`。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.3.42-core.1
target:  70f89fb3aa19261c3d734e79ade794fa5b623809
Pages:   deployed / online SHA verified
```

## 发布产物

```text
file:   she-core-0.3.42.tar.gz
bytes:  99865
sha256: 646a3f05d9dae2dd44fd409c0aba6a3461646f96a05daba672bec2dc9d1dec86
```

## 验证

```text
tsc -b                                      ✓
vitest                                      ✓ 65 files / 297 tests
build:core                                  ✓
real rootless Docker E2E                    ✓
```
