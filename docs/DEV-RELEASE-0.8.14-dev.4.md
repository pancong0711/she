# SHE dev release 0.8.14-dev.4 / core 0.4.11-dev.4

> Channel: `dev`（固定 GitHub Release tag：`dev`）
> Date: 2026-12-09
> Companion: `0.8.14-dev.4`
> Core: `0.4.11-dev.4`
> 状态：已发布到 GitHub Release `dev`；Pages dev 通道已更新并完成 SHA-256 复核。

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

## Release assets

```text
Build ID: 20261209231134
Release commit: 9ebec8c1e9056d84bccf4638f3570c8a8d97de73

she-core-0.4.11-dev.4.tar.gz
sha256: bcb96baa6008ce4503e44aa403c475711185ee2c1187769efe19a6566373fcb2
bytes: 275542

she-companion-0.8.14-dev.4.tar.gz
sha256: aaeeaeb7e106b08ad73f6fe18933e702fad4e92e4fa7b7d5e298b75cef0d8728
bytes: 945592

she-launcher.mjs
sha256: ce8f843be06cc54919ef03b1794254a29243203a83e8d89c50307da8e3b286ef

runtime-image-manifest.json
sha256: e60ab7019c2fb51c6f0bdee282fc58fe94899426daa4252f94a71cc0d7cd110e
```

Qwen Code 0 worker image（必须重建到该镜像）：

```text
image: she-qwen-code0-worker:0.1.0
imageId: sha256:8b9a7fa2797e0200180e783b9b1902697c23dce44b17773916c92798a60f054f
port: 4102
```

## 升级说明

更新 Companion/Core 后，必须重新构建 Qwen Code 0 worker 镜像，并停止/重建旧 sandbox 容器，否则仍在用旧 sidecar。
