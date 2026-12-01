# SHE core 0.3.46 发布说明

> Release：`v0.3.46-core.1`
> 日期：2026-12-01

## Agent image check 模拟 sandbox home mount

broker `checkImageBinary` / PWA `agent-check` 现在使用：

```text
--tmpfs /home/agent:rw,exec,nosuid,size=16m
```

模拟 sandbox 创建时持久 home 对 `/home/agent` 的 bind mount。

这可以防止将只存在于镜像 `/home/agent` 层的 Agent binary 误判为可用。有效预构建镜像必须将 Agent 放在 rootfs 路径，例如：

```text
/opt/she/agents/opencode/2.4.2
/usr/local/bin/opencode
```

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.3.46-core.1
```

## 发布状态补充

```text
code:    820e302
CI:      success
Pages:   success / online manifest + bundle SHA verified
```

## 发布产物

```text
file:   she-core-0.3.46.tar.gz
bytes:  103635
sha256: 1a11a3e43ebd37baec583f7ca80c3c5c5ffa2905db07375e079c519c055b515e
```

## Verification

```text
tsc -b                                      ✓
vitest                                      ✓ 67 files / 309 tests
build:core                                  ✓
real Docker old/new agent image check       ✓
real rootless Docker model-proxy E2E        ✓
```
