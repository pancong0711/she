# SHE companion 0.7.72（SHE App Shell）发布说明

> Release：`v0.7.72-companion.1`
> Core：`0.3.51`
> 日期：2026-12-02

## 全局审核与运行时加固

本版本包含 `docs/CODE-AUDIT-2026-12-02.md` 中的可靠性修复。

### Unix socket 长路径 fallback

修复长 `SHE_HOME` / sandbox dataRoot 下 socket 路径超过
`sockaddr_un.sun_path` 限制的问题：

- Companion/Core/Broker 在 runtimeDir 过长时选择短 runtime 目录：
  `XDG_RUNTIME_DIR`、`/run/user/<uid>/she` 或用户短 runtime；
- Agent HTTP tunnel 使用
  `<shortRoot>/<sha256(sandboxRoot)[:20]>/agent.sock`；
- sidecar 固定容器路径 `/run/she-agent/agent.sock` 与 host basename 保持一致；
- `SHE_AGENT_SOCKET_DIR` 可显式指定短 Agent socket 目录；
- sandbox destroy 清理外部 socket 和唯一 fallback 目录；
- 即使 fallback 仍超长，在创建容器前 fail closed 并给修复指引。

### model-proxy path prefix 边界

`allowedPathPrefixes: ['/v1']` 不再错误匹配 `/v1evil`，只允许 `/v1` 或其子路径。

### 文档与结构审核

- 新增 `docs/CODE-AUDIT-2026-12-02.md`；
- 更新 Agent tunnel、Architecture、Roadmap、Tasks、README 当前状态；
- 记录剩余重点：runtime E2E 进 CI、credential store 去重、OS keychain、
  大文件拆分、浏览器 E2E 和跨平台验收。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.7.72-companion.1
code:    fd8e085
CI:      success
Pages:   success / online manifest + bundle SHA verified
```

## 发布产物

```text
file:   she-companion-0.7.72.tar.gz
bytes:  805036
sha256: 542e9e0758748bc08ea2cf22aeeababb40f570de3adc019e4a16c375e2b10e79
```

```text
file:   she-launcher.mjs
bytes:  33777
sha256: c870fcbd60945308cab801314289253b2f717b0bbeebabd5409e18e95dc20b00
```

## Verification

```text
tsc -b                                      ✓
vue-tsc --noEmit                            ✓
Vitest                                      ✓ 69 files / 329 tests
build:companion + bundle verify             ✓
real Docker model-proxy / recreate E2E      ✓
real Docker long-dataRoot UDS fallback E2E  ✓
real Docker dsh headless model-proxy E2E    ✓
```
