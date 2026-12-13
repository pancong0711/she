# 实施记录：dsh ACP 多 Session 并行

> 日期：2026-12-11
> 状态：已实现，等待真实 dsh ACP Docker E2E
> 关联：
> - `docs/20261211-实施-dsh-ACP优先与dsh-web定位.md`
> - `docs/20261211-需求-dsh-web-Team-MCP桥接.md`
> - `docs/CODE-AUDIT-2026-12-11-DSH-ACP.md`

## 1. 原问题

旧实现中，dsh ACP sidecar 只有一个全局 prompt lock：

```text
session-A prompt
  -> 获取全局锁
  -> 执行
  -> 释放锁
session-B prompt
  -> 等待
```

因此虽然可以创建多个 AgentSession，但同一个 dsh ACP sidecar 内只能串行执行，
leader Agent 无法同时处理多个 session。

根因是 host-mediated Team MCP 工具调用没有携带 session id：

```text
tools/call(team_context)
```

如果多个 prompt 同时存在，host 无法确定应使用哪个：

- agentId
- SHE sessionId
- taskId
- topicId
- requestTool 回调

因此旧实现用“全局只允许一个 active prompt”来保证 actor 归属安全。

## 2. 新设计：Session 级 MCP capability token

每个 dsh ACP session 创建/恢复时生成一个 opaque token，并注入到该 session 的
`mcpServers` Authorization header：

```text
ACP session-1 -> token-A -> SHE session-1 -> task/topic-A
ACP session-2 -> token-B -> SHE session-2 -> task/topic-B
```

MCP server 收到工具调用后：

```text
Authorization: Bearer token-A
  -> backend.toolTokens[token-A] = dsh session-1
  -> activePrompts[session-1].context.requestTool()
```

这样即使多个 session 同时执行，也不会把 Team 工具调用归到错误的 task/topic/session。

### 2.1 实现细节

- `DshTeamMcpServer`
  - 必须校验 Authorization；
  - 通过 `authenticate(sessionToken)` 验证 token；
  - 将 token 传给 `callTool(sessionToken, toolName, input)`。
- `DshAcpBackend`
  - 维护 `toolTokens: Map<token, dshSessionId | undefined>`；
  - `session/new` / `session/resume` 前先生成 pending token，允许 dsh 在 session
    初始化阶段完成 MCP `initialize` / `tools/list`；
  - session id 返回后绑定 token；
  - `resumeSession` 轮换 token，旧 token 失效；
  - `disposeSession` / sidecar close / ACP 进程退出时撤销 token。
- `DshRuntimeSidecar`
  - 不再维护全局静态 MCP bearer token；
  - 所有 session 共享一个本地 MCP endpoint，但各自使用独立 session token。

## 3. 并行执行

### 3.1 Backend 并发槽

`DshAcpBackend` 新增：

```ts
maxConcurrentPrompts?: number
```

默认 `1`，可配置为 `2..32`。通过全局计数信号量控制 sidecar 内同时运行的 prompt 数：

```text
maxConcurrentPrompts=2

session-A prompt -> 立即执行
session-B prompt -> 立即执行
session-C prompt -> 等待 A/B 中的任意一个结束
```

移除旧 `promptTail` 全局 lock。

同一 Session 仍保持单 prompt：

```text
session-A 已有 active prompt
  -> 再次 prompt session-A
  -> conflict
```

不同 Session 可以并行。

### 3.2 Runtime capability

当 `maxConcurrentPrompts > 1` 时声明：

```text
prompt.concurrent
```

Control-plane dsh ACP 诊断新增：

```text
prompt-concurrency: ok | warn
info.promptConcurrency: concurrent | serial
```

### 3.3 默认开启值

dsh ACP runtime-worker 镜像：

```text
ENV SHE_DSH_MAX_CONCURRENT_PROMPTS=2
```

即默认允许同一 sidecar 内 2 个不同 session 并行。

回退串行：

```text
SHE_DSH_MAX_CONCURRENT_PROMPTS=1
```

上限由 backend clamp 到 `1..32`。

### 3.4 SHE 调度层

dsh ACP 并行需要 SHE 同时允许同一 Agent 的多个 Task 运行：

- Agent `concurrencyLimit` 必须 >= 2；
- Topic 推荐使用 `per-session` concurrency policy；
- 不同 AgentSession 使用不同 lane；
- 同一 AgentSession 的 Task 仍由 TopicQueue/AgentTurnCoordinator 串行。

仅开启 sidecar 并发、但 SHE Agent concurrency 仍为 1，不会出现真正的并行 Task。

## 4. 安全边界

- token 是随机 UUID，不包含 provider secret 或 control-plane token；
- token 只能用于该 sidecar 的本地 MCP endpoint；
- token 只能触发绑定 session 的 host-mediated Team tool callback；
- 无 token / 伪造 token 返回 401；
- pending token 在 session 尚未绑定时只能完成 MCP 初始化/工具发现，不能执行 Team 工具；
- token 在 session dispose、resume 轮换、sidecar close 或进程退出时撤销；
- TeamToolService 继续执行原有 membership、rate limit、approval、audit 权限检查。

## 5. 测试

新增/更新测试：

- 两个不同 session 的 prompt 可以在同一个 backend 内同时 active；
- 两个 session 各自调用 Team 工具时，通过 session token 分配到自己的
  `requestTool` callback；
- 伪造 token 被拒绝；
- prompt 结束后 token 仍有效但无 active prompt 时 fail closed；
- 同一 session 并发 prompt 被拒绝；
- session resume 后 token 轮换；
- MCP 无 Authorization / 伪造 Authorization 返回 401；
- dsh runtime-worker Dockerfile 带 `SHE_DSH_MAX_CONCURRENT_PROMPTS=2`；
- capability 声明 `prompt.concurrent`。

## 6. 文件清单

- `packages/adapters/agent-dsh/src/backend.ts`
- `packages/adapters/agent-dsh/src/mcp-server.ts`
- `packages/adapters/agent-dsh/src/runtime-sidecar.ts`
- `packages/adapters/agent-dsh/src/bin.ts`
- `packages/adapters/agent-dsh/tests/acp-backend.spec.ts`
- `packages/adapters/agent-dsh/tests/runtime-sidecar.spec.ts`
- `apps/control-plane/src/agent-runtime/dsh-driver.ts`
- `apps/companion/sandbox-agent-image-build.mjs`
- `apps/companion/tests/sandbox-agent-image-build.spec.ts`
- `apps/companion/sandbox-agent-recipes.mjs`
- `docs/20261211-实施-dsh-ACP多Session并行.md`

## 7. 剩余验收

- [ ] 真实 `dsh --profile acp` 进程同时创建 2 个 session 并并行 prompt；
- [ ] 两个 session 分别调用 `team_context` / `team_send_message`，验证 actor 不串；
- [ ] 一个 session cancel 不影响另一个；
- [ ] model-proxy 下两个并行 session 的 provider key 均不进入 sandbox；
- [ ] rootless Docker + UDS tunnel 下运行；
- [ ] 检查 dsh ACP 进程自身是否有不可并行的全局状态；
- [ ] 如果 dsh 内部实际串行，则评估多 sidecar shard 方案。

## 8. 本地验证结果

```text
tsc -b                                      ✓
vitest run                                  ✓ 161 files / 790 tests
apps/pwa vue-tsc                            ✓
scripts/build-dsh-acp-runtime-asset.sh      ✓
node --check dsh-acp-sidecar.mjs            ✓
git diff --check                            ✓
```

默认 sidecar 并发为 2；若目标 dsh ACP 进程实测不能安全并发，可通过
`SHE_DSH_MAX_CONCURRENT_PROMPTS=1` 回退。
