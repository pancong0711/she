# SHE core 0.3.48 发布说明

> Release：`v0.3.48-core.1`
> 日期：2026-12-01

## Agent HTTP UDS Tunnel

- `SandboxAgentRuntimeView` 新增 `transport: 'tcp'|'unix'` 与 `socketPath`；
- model-proxy + HTTP Agent 使用 sidecar `0.2.0` host UDS tunnel；
- sidecar 挂载 `<sandbox>/agent-runtime` 到 `/run/she-agent`，并在 internal network 内转发到 `she-<sandbox>:<port>`；
- control-plane OpenCode client 支持 Unix-socket fetch transport；
- broker diagnostics 新增 `Agent HTTP tunnel`；
- repair/recreate 会重建缺少 tunnel 的 sidecar，并保留 capability/token。

## Agent 状态语义

- 新增 `AgentInstanceView.disabledByUser`；
- health-derived not-routable 与用户禁用分离；
- 诊断文案和 PWA 操作按钮按真实原因显示。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.3.48-core.1
```

## 发布状态补充

```text
code:    07e855b
CI:      success
Pages:   success / online manifest + bundle SHA verified
```

## 发布产物

```text
file:   she-core-0.3.48.tar.gz
bytes:  106994
sha256: 2f11752d8a49d3ad68295a7e0788d542ae157eeafdbe27fd7bf3f6fb4040316b
```

## Verification

```text
tsc -b                                      ✓
vitest                                      ✓ 67 files / 315 tests
build:core                                  ✓
real Docker Agent UDS tunnel E2E            ✓
```
