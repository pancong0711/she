# 审核记录：dsh ACP 多 Session 并发与 Team MCP 归属

> 日期：2026-12-11
> 范围：
> - `packages/adapters/agent-dsh/src/backend.ts`
> - `packages/adapters/agent-dsh/src/mcp-server.ts`
> - `packages/adapters/agent-dsh/src/runtime-sidecar.ts`
> - `packages/adapters/agent-dsh/src/bin.ts`
> - dsh ACP sidecar 诊断与 recipe 环境
> 关联：`docs/20261211-实施-dsh-ACP多Session并行.md`

## 1. 结论

多 session 并发的主要安全风险不是 ACP 的 prompt 流，而是 **Team MCP 工具调用的
actor 归属**。本次通过 session-scoped token 消除了全局串行依赖。

未发现新增的 provider secret 泄漏、跨 session 工具调用或未授权 Team 工具执行路径。

## 2. 已处理风险

### HIGH：多 active prompt 时 Team 工具 actor 可能串线

旧实现依赖：

```text
同一 sidecar 只允许一个 active prompt
```

若直接删除锁，`callTeamTool(toolName, input)` 无法区分是哪个 session 发出。

修复：

- 每个 ACP session 注入独立 Bearer token；
- MCP server 校验 token 并把 token 传入 backend；
- backend 通过 token 找到对应 dsh session 和 active prompt context；
- 无 token、伪造 token、pending token 未绑定 session、或 session 无 active prompt 时 fail closed。

### MEDIUM：session 初始化阶段的 MCP 工具发现会被误拒

如果只在 `session/new` 返回后才注册 token，dsh 在 session 初始化阶段执行
`initialize` / `tools/list` 时会 401。

修复：

- 发 `session/new` / `session/resume` 前先登记 pending token；
- pending token 仅能通过认证和工具发现；
- session id 返回后才绑定到具体 session；
- 未绑定 token 调用 tools/call 时返回 conflict。

### MEDIUM：resume / close / process exit 后旧 token 残留

修复：

- session resume 时轮换 token；
- session dispose 撤销 token；
- sidecar close 和 ACP 进程退出时清空 token map。

### MEDIUM：并发信号量可能出现超限

并发槽采用“释放时直接移交下一个 waiter”的语义；未移交时才递减计数，避免
release 与新 acquire 竞争导致 `maxConcurrentPrompts` 被突破。

### MEDIUM：同一 Session 并发 prompt

全局锁移除后，同一 Session 仍保留 activePrompt 检查：

- acquire 并发槽前检查一次；
- acquire 后再次检查；
- 同一 session 第二个 prompt 返回 conflict。

## 3. 当前安全属性

| 属性 | 状态 |
|---|---|
| 每个 ACP session 有独立 MCP token | ✓ |
| 无 token / 伪造 token 拒绝 | ✓ |
| pending token 不能执行 Team tools | ✓ |
| resume 轮换 token | ✓ |
| dispose/close 撤销 token | ✓ |
| 跨 session 工具调用按 token 归属 | ✓ |
| 同一 session 保持单 active prompt | ✓ |
| 不同 session 可并行 | ✓ |
| 并发上限 1..32 clamp | ✓ |
| `prompt.concurrent` capability 只在并发开启时声明 | ✓ |

## 4. 剩余风险

### HIGH：尚未完成真实 dsh ACP Docker E2E

仍需确认实际 dsh ACP 进程是否支持两个 `session/prompt` 同时执行，以及：

- 并发 tool call 不串；
- cancel 只影响目标 session；
- model-proxy 并发下 key 边界不退化；
- resume 后旧 token 不复活。

### MEDIUM：SHE 调度层未自动为 leader 打开并发

sidecar 默认允许 2 路 session prompt，但端到端并行仍需要：

- Agent `concurrencyLimit >= 2`；
- Topic policy = `per-session`；
- 多个任务确实落在不同 AgentSession。

## 5. 验证

```text
tsc -b                                      ✓
vitest run                               ✓ 161 files / 790 tests
并发 Team token 归属测试                    ✓
伪造 token 401 测试                         ✓
token 轮换测试                              ✓
runtime-worker Dockerfile env 断言           ✓
```
