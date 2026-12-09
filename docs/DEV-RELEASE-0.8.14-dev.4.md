# SHE dev release 0.8.14-dev.4 / core 0.4.11-dev.4

> Channel: `dev`（固定 GitHub Release tag：`dev`）
> Date: 2026-12-09
> Companion: `0.8.14-dev.4`
> Core: `0.4.11-dev.4`

## 问题

PWA 给 Qwen Code 0 发任务时出现：

```text
任务已完成，但没有收到 agent 文本，也没有可读取的任务报告。
```

实际 Qwen worker 没有报错，任务被标记为 completed，但只有：

```json
{"kind":"turn-end","reason":"completed"}
```

## 根因

真实 `qwen serve` 的 SSE `session_update` 结构是：

```json
{
  "type": "session_update",
  "data": {
    "sessionId": "...",
    "update": {
      "sessionUpdate": "agent_message_chunk",
      "content": { "type": "text", "text": "..." }
    }
  }
}
```

sidecar 之前只读取 `data`，没有读取 `data.update`，因此 `agent_message_chunk`、工具调用等事件全部被忽略，只剩下独立的 `turn_complete` 事件。

旧 E2E 只断言 `turn-end=completed`，没有断言必须收到非空文本，因此没有发现这个问题。

## 修复

- Qwen Code 0 backend 同时兼容：
  - 真实结构：`data.update.sessionUpdate`
  - 旧/mock 结构：`data.sessionUpdate`
- Docker runtime E2E 新增断言：prompt 和 restart-resume 都必须收到非空 `text-delta`。
- 新增 Vitest 回归用例，覆盖真实嵌套结构和 legacy direct 结构。
- Qwen Code 0 worker 镜像需重建，旧镜像中的 sidecar 仍是旧解析逻辑。

## 验证

```text
pnpm typecheck                         ✓
pnpm test                              ✓ 107 files / 542 tests
Qwen Code 0 worker image rebuild       ✓
Qwen 0 prompt with non-empty text      ✓
Qwen 0 Team MCP bridge                 ✓
Qwen 0 cancel                          ✓
Qwen 0 restart + resume with text      ✓
```

## 升级说明

更新 Companion/Core 后，必须重新构建 Qwen Code 0 worker 镜像，并停止/重建旧 sandbox 容器，否则仍在用旧 sidecar。
