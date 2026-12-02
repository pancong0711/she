# SHE core 0.3.51 发布说明

> Release：`v0.3.51-core.1`
> 日期：2026-12-02

## Unix socket 长路径加固

- Agent HTTP tunnel 增加 100-byte socket 安全预算；
- 长路径使用 deterministic
  `<shortRoot>/<sha256(sandboxRoot)[:20]>/agent.sock`；
- Broker/Core runtime socket 目录在过长时选择短路径；
- sidecar 固定 `/run/she-agent/agent.sock` 与 host fallback basename 一致；
- `SHE_AGENT_SOCKET_DIR` 显式 override；
- destroy 清理外部 socket 和唯一目录；
- fallback 仍超长时在创建容器前拒绝。

## model-proxy path prefix 边界

自定义 allowed path prefix 改为边界匹配，阻止 `/v1` 匹配 `/v1evil`。

## 审核记录

完整结论、剩余风险与优先级见 `docs/CODE-AUDIT-2026-12-02.md`。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.3.51-core.1
code:    fd8e085
CI:      success
Pages:   success / online manifest + bundle SHA verified
```

## 发布产物

```text
file:   she-core-0.3.51.tar.gz
bytes:  163391
sha256: 4f22c87b537b9597afe132145fbe52030f3d30ffa65d130d9e64e03c50d6de09
```

## Verification

```text
tsc -b                                      ✓
vitest                                      ✓ 69 files / 329 tests
build:core                                  ✓
real Docker model-proxy / recreate E2E      ✓
real Docker long-dataRoot UDS fallback E2E  ✓
real Docker dsh headless model-proxy E2E    ✓
```
