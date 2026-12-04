# 修复：DingTalk agent 消息 aborted 与事件流超时

> 日期：2026-12-04
> 状态：代码修复完成，待发布新 core / client 后真机复验
> 现场：DingTalk `/help` 正常，但普通 Agent 消息失败，日志出现周期约 30 秒的 `SHE error: aborted`

## 1. 结论

这不是钉钉 Stream 连接问题，而是两个独立的 30 秒超时问题：

1. **普通消息热路径做了全量 Agent 发现**
   - `/help` 不解析 Connector→Agent 路由，所以正常返回；
   - 普通消息会调用 `resolveMessageRoute()`；
   - 该路径调用 `AgentRuntimeManager.get(agentId)`；
   - 旧实现里的 `get()` 直接调用 `list()`；
   - `list()` 会 `broker.list()` 并对所有 sandbox Agent 逐个做 health 检查；
   - sandbox 较多或某个 Agent 健康检查慢时，整个 `/v1/messages` 请求会超过 gateway 的 30 秒 HTTP timeout，connector 侧表现为消息失败。

2. **事件流错误地继承了普通 HTTP 请求的 30 秒 timeout**
   - `@she/client.events()` 复用 `openRequest()`，而 `openRequest()` 对所有请求设置 `AbortSignal.timeout(timeoutMs)`；
   - NDJSON 事件流是长连接，不应该有总时长 timeout；
   - 因此 connector 每约 30 秒收到一次 `aborted`，触发重连和大量 `SHE error: aborted` 日志；
   - 重连/重放时旧任务的 artifact 找不到当前进程内的 RenderTarget，又产生 “has no correlated RenderTarget” 噪声。

## 2. 修复内容

### 2.1 单 Agent 精确查找

`AgentRuntimeManager.get(agentId)` 改为：

- host agent：只检查 host；
- sandbox agent：解析 `sandbox:<name>:<kind>`，只 `broker.inspect(<name>)` 并检查目标 sandbox；
- 不再调用 `broker.list()`；
- 不再对无关 sandbox 逐个 health check；
- 保留 registration 中的 displayName、userDisabled、model 覆盖；
- sandbox 不存在或不可用时返回已注册但 unhealthy 的视图，保持原有 fail-closed 语义。

这使 Connector 普通消息的 Agent 路由从 O(所有 sandbox) 降为 O(1) 目标 sandbox，避免 30 秒 HTTP timeout。

### 2.2 事件流不再使用总超时

`@she/client` 的 `openRequest()` 新增内部选项 `timeoutMs?: number | false`：

- 普通 health/hello/command/message/interaction/snapshot 请求继续使用配置的 timeout；
- `events()` 传入 `timeoutMs: false`，长连接只由调用方 `AbortSignal` 控制生命周期；
- 不再每 30 秒主动 abort event stream。

同时：

```text
@she/client 0.1.2 -> 0.1.3
SHE_CLIENT_VERSION -> 0.1.3
```

## 3. 回归测试

新增：

- `AgentRuntimeManager.get()` 只 inspect 目标 sandbox，不调用 `broker.list()`；
- `@she/client.events()` 在 `timeoutMs=10` 时仍能接收 40ms 后才写入的 NDJSON heartbeat。

验证：

```text
tsc -b                         ✓
vue-tsc --noEmit               ✓
vitest run                     ✓ 80 files / 389 tests
```

## 4. 发布与部署

本次修复需要发布两层：

- SHE core：更新 `@she/control-plane`，使消息路由使用精确 Agent 查找；
- SHE public packages：发布 `@she/client 0.1.3`，去除事件流 30 秒 abort。

feishu4dsh connector 需要切到新的 `@she/client 0.1.3` tarball/Release，否则事件流 `aborted` 日志仍会在旧 client 中出现，但 core 修复后普通 Agent 消息不应再因全量 Agent 发现而超时失败。

## 5. 复验要点

- [ ] 普通 DingTalk 消息返回 `accepted=true`，响应时间不再接近 30 秒；
- [ ] `/help` 与普通消息都正常；
- [ ] connector 日志不再每 30 秒出现 `SHE error: aborted`；
- [ ] 任务事件能持续接收，最终回复只发一次；
- [ ] 旧历史 artifact replay 不再因无 RenderTarget 刷错误日志；
- [ ] 多 sandbox 环境下消息响应时间不随 sandbox 数量线性增长。
