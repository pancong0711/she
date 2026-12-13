# Qwen Code 0 ACP 多 Session 并行实施记录

> 日期：2026-12-11
> 目标：让 Qwen Code 0 与 dsh ACP 一样支持不同 AgentSession 并行，同时保留同一 Session 串行和串行回退。
> 状态：已实现并通过真实 Docker smoke。

## 1. 背景与根因

原 Qwen Code 0 runtime 使用：

```text
she-agent-runtime sidecar
  → Qwen daemon HTTP/SSE（qwen serve）
  → workspace 级 MCP 配置
  → 静态 Team MCP token
```

该路径存在三个并发阻塞点：

1. `QwenCode0DaemonBackend` 有全局 `promptTail`，所有 Session 的 prompt 串行；
2. Team MCP 使用静态 token / workspace 级注册，工具调用无法归属到具体 Session；
3. `callTeamTool()` 要求全局恰好一个 active prompt，否则 fail closed。

因此不能只移除全局锁；必须同时建立 **Session → MCP token → active prompt** 的路由。

## 2. 采用方案：长驻 `qwen --acp`

Qwen Code 0.29.5 的 ACP 模式 `qwen --acp` 原生支持：

- `session/new` / `session/load` 的 `mcpServers` 参数；
- 每个 Session 独立的 MCP client 配置；
- `session/prompt`、`session/cancel`、`session/request_permission`；
- `session/set_config_option` 模型切换；
- 多 Session 同时存在 active prompt。

因此新增 `QwenCode0AcpBackend`，生产 sidecar 默认切换为 ACP transport：

```text
she-qwen-code0-start
  → node qwen-code0-sidecar.mjs
  → qwen --acp（由 sidecar lazy spawn）
```

保留旧的 `daemon-http` 路径用于兼容：

```sh
SHE_QWEN_CODE0_BACKEND=daemon-http
```

旧路径仍为串行；需要并行时必须使用 ACP（默认）。

## 3. Session-scoped Team MCP token

每个 ACP Session 创建时：

1. 生成独立随机 token；
2. 先登记为 pending token；
3. 在 `session/new` / `session/load` 的 `mcpServers` 中注入：

```json
{
  "name": "she_team",
  "type": "http",
  "url": "http://127.0.0.1:<port>/mcp",
  "headers": [{ "name": "Authorization", "value": "Bearer <session-token>" }]
}
```

4. Session id 返回后，将 token 绑定到 Session；
5. prompt 期间 token → Session → active prompt → `requestTool` 路由；
6. resume 时轮换 token；
7. dispose / close / ACP 进程退出时撤销 token；
8. 非法 token、未绑定 token、无 active prompt 均 fail closed。

`QwenTeamMcpServer` 同时支持：

- 旧静态 `authToken`（daemon-http 兼容）；
- 动态 `authenticate(token)`（ACP Session-scoped）；
- 工具回调携带已验证 token。

## 4. 并发模型

新增 `SHE_QWEN_CODE0_MAX_CONCURRENT_PROMPTS`：

- 默认 `2`；
- 设为 `1` 时完全回退旧版串行行为；
- 不同 Session 可同时运行 prompt；
- 同一 Session 仍只允许一个 active prompt，第二个请求返回 `conflict`；
- 并发开启时 capabilities 声明 `prompt.concurrent`；
- 并发槽在 prompt 结束时释放，等待者按 FIFO 唤醒。

## 5. 改动文件

```text
packages/adapters/agent-qwen-code/src/acp-backend.ts            新增 ACP backend
packages/adapters/agent-qwen-code/src/acp-runtime-sidecar.ts    新增 ACP sidecar
packages/adapters/agent-qwen-code/src/mcp-server.ts             动态 token 认证
packages/adapters/agent-qwen-code/src/bin.ts                    默认 ACP，保留 daemon-http
packages/adapters/agent-qwen-code/src/index.ts                  导出新 backend
packages/adapters/agent-qwen-code/tests/acp-backend.spec.ts     并行/路由/resume/permission 测试
apps/companion/sandbox-agent-image-build.mjs                    ACP 启动脚本与环境
apps/companion/sandbox-agent-recipes.mjs                        recipe 文案与并发能力
apps/control-plane/src/agent-runtime/qwen-code0-driver.ts       prompt-concurrency 诊断
scripts/build-qwen-code0-worker-image.sh                        ACP sidecar 启动脚本
scripts/e2e-runtime-sidecars.mjs                                并发 E2E probe
docs/AGENT-RUNTIME-RECIPES.md                                   runtime 口径
```

## 6. 验证

本地门禁：

```text
tsc -b                              ✓
vitest run                          ✓ 162 files / 796 tests
apps/pwa vue-tsc                    ✓
qwen-code0 sidecar asset build      ✓
git diff --check                    ✓
```

真实 Docker E2E（qwen-code-0 worker）：

```text
session create/resume               ✓
prompt + Team MCP tool bridge       ✓
cancel probe                        ✓
sidecar restart + session resume    ✓
Team MCP after restart              ✓
two concurrent Session prompts      ✓
concurrency ratio                   ✓ baseline 6160ms / concurrent 6334ms = 1.03
```

说明：两个并发 prompt 各自包含两次 mock provider 调用；串行应接近 baseline 的 2 倍，实测约 1.03 倍，证明不同 ACP Session 的 prompt 确实重叠执行。

## 7. 使用与回退

默认：

```sh
SHE_QWEN_CODE0_BACKEND=acp
SHE_QWEN_CODE0_MAX_CONCURRENT_PROMPTS=2
```

完全串行：

```sh
SHE_QWEN_CODE0_MAX_CONCURRENT_PROMPTS=1
```

兼容旧 HTTP daemon runtime：

```sh
SHE_QWEN_CODE0_BACKEND=daemon-http
QWEN_DAEMON_URL=http://127.0.0.1:4170
```

端到端并行仍需：

- Agent `concurrencyLimit >= 2`；
- Topic policy 推荐 `per-session`；
- Task 位于不同 AgentSession；
- 重建 qwen-code-0 worker 镜像并重新创建 Sandbox。
