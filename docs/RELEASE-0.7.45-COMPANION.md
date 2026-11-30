# SHE companion 0.7.45（SHE App Shell）发布说明

> Release：`v0.7.45-companion.1`
> 日期：2026-11-30

## dsh 可路由

- dsh recipe 从 `install-only` 升级为 `chat-routable`。
- 使用：

```text
@deepseek-ai/dsh@0.2.2-rc.5
dsh --profile headless "<job>"
```

- PWA 能力标签显示：
  - Chat/Task routable ✓；
  - model discovery ✗；
  - session resume ✗。
- dsh 当前为 one-shot session，不保留原生会话上下文。

## Hermes 边界

Hermes 使用 ACP stdio server，需要双向长连接。当前 broker exec 不支持该 transport，因此 Hermes 仍为 `install-only`。

## 验证

```text
tsc -b                         ✓
vue-tsc --noEmit               ✓
Vitest                         ✓ 57 files / 241 tests
PWA production build           ✓
Companion bundle               ✓
```
