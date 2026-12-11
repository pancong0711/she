# Code Audit — Qwen Code 0 ACP 并行与 Session-scoped Team MCP

> 日期：2026-12-11
> 范围：`@she/agent-qwen-code` ACP backend、Qwen Team MCP server、Companion worker recipe、control-plane diagnostics、E2E probe。

## 1. 结论

本轮改动将 Qwen Code 0 生产 runtime 从 workspace 级 MCP + 全局 prompt 串行，切换为：

```text
长驻 qwen --acp
  + 每 Session 独立 MCP token
  + token → Session → active prompt 路由
  + 跨 Session 并发槽（默认 2）
  + 同 Session 单 active prompt 不变量
```

未发现新的高危凭据泄漏、跨 Session 工具调用串线或宿主机任意命令执行路径。

## 2. 并发正确性

### 2.1 跨 Session

- `maxConcurrentPrompts` 默认 2，可配 1..32；
- `acquirePromptSlot()` 使用 FIFO 等待队列；
- 不同 Session 可以同时执行 `session/prompt`；
- E2E 实测两个 prompts 重叠执行。

### 2.2 同 Session

- prompt 入口在拿槽前后各检查一次 `session.activePrompt`；
- 同 Session 第二个并发 prompt 返回 `conflict`；
- 不依赖 Qwen 内部队列来满足 SHE 的同 Session 串行语义。

### 2.3 取消隔离

- `cancel(sessionId)` 只标记并通知该 Session；
- E2E/单测确认取消 A 不结束 B；
- pending permission 只取消该 Session 的请求。

## 3. Team MCP 归属

- token 由 `randomUUID()` 生成，每个 Session 独立；
- create/load 完成前为 pending token，完成绑定；
- Team MCP server 仅接受已登记 token；
- `callTeamTool(token, ...)` 先验证 token，再查绑定 Session 与 active prompt；
- 无 active prompt 返回 `conflict`，不退回其他 Session；
- token 在 dispose/close/进程退出时撤销；
- resume 轮换 token，旧 token 不会继续生效；
- 跨 Session E2E 中两个 prompt 的 team_context 均返回各自 host 回调结果。

## 4. 认证与凭据

- Team MCP token 是进程内随机短期 token，不写入磁盘；
- ACP sidecar 仍通过 `SHE_MODEL_PROXY_API_KEY` 占位符使用宿主侧模型代理；
- 真实 provider key 不进入 sandbox；
- MCP token 通过 ACP `mcpServers.headers.Authorization` 传递，不记录到持久配置；
- `daemon-http` 兼容路径继续使用原有静态 token 和 URL query 行为。

## 5. 进程与生命周期

- ACP 子进程由 sidecar lazy spawn；
- 初始化失败或进程退出时清理 pending requests 和 token；
- prompt 流在进程退出时收到 error + turn-end；
- close 会关闭 active queue、撤销 token 并 SIGTERM 子进程；
- session resume 使用 `session/load`，E2E 侧 sidecar restart 后恢复成功。

## 6. 兼容性

- 旧 `QwenCode0DaemonBackend` / `QwenCode0RuntimeSidecar` 保留；
- `SHE_QWEN_CODE0_BACKEND=daemon-http` 可回退；
- `QwenTeamMcpServer` 旧静态 `authToken` 与动态 `authenticate` 兼容；
- Gateway、control-plane API、dsh runtime、OpenCode runtime 未改动协议。

## 7. 剩余风险

1. Qwen ACP 进程内部的非 prompt 全局状态未做逐个 API 压测；
2. `listModels()` 在无现有 Session 时会创建一个辅助 ACP Session，后端 close 时清理，但长期高频 diagnostics 需要观察资源；
3. 真实 provider / model-proxy 下的并发限流与 provider 429 行为未做容量测试；
4. qwen daemon-http 兼容路径仍是串行，能力声明会给出 `prompt-concurrency` warn；
5. Qwen Code 0.29.5 版本升级需重新验证 ACP `mcpServers` 与 permission 协议兼容性。

## 8. 门禁证据

```text
tsc -b                              ✓
vitest run                          162 files / 796 tests ✓
apps/pwa vue-tsc                    ✓
qwen-code0 sidecar asset build      ✓
git diff --check                    ✓
Docker qwen E2E + concurrency       ✓
Docker qwen E2E + restart           ✓
```
