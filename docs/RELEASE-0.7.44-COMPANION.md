# SHE companion 0.7.44（SHE App Shell）发布说明

> Release：`v0.7.44-companion.1`
> 日期：2026-11-30

## Qwen Code command runtime

- Qwen Code recipe 从 `install-only` 升级为 `chat-routable`。
- 使用官方 npm 包 `@qwen-code/qwen-code@0.29.1`，binary `qwen`。
- sandbox 运行模式：

```text
agentRuntime.mode = command
```

- 不需要发布 loopback HTTP 端口，SHE 通过 broker exec 调用 headless Qwen Code。

## Exec stdin

- `SandboxExecRequest` 新增可选 `stdin`；
- broker 限制最大 1 MiB；
- `docker exec -i` 写入 stdin；
- audit metadata 不记录 stdin 内容；
- PWA 不接触 prompt staging 内容。

## Agent capability UI

- Sandboxes recipe 选择器显示真实能力：
  - Chat/Task routable；
  - model discovery；
  - session resume。
- Qwen Code 显示：
  - Chat/Task routable ✓；
  - session resume ✓；
  - model discovery ✗。
- 其他 install-only / bridge-only recipe 仍明确标记。

## 文档

- 更新 `docs/AGENT-RUNTIME-RECIPES.md`；
- 更新 `docs/ADR-0007-agent-runtime-driver.md`；
- 更新 `docs/SANDBOX-AGENT-CONFIG.md`；
- 更新 `docs/SANDBOX-BROKER.md`。

## 验证

```text
tsc -b                         ✓
vue-tsc --noEmit               ✓
Vitest                         ✓ 56 files / 238 tests
PWA production build           ✓
Companion bundle               ✓
```
