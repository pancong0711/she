# 2026-12-11 代码优化与细节审核（第二轮）

## 范围

基于上一轮全项目审核的建议，按优先级推进：

1. 消除 dsh/Qwen/OpenCode 三套 Team MCP server 的重复实现；
2. 提取 dsh/Qwen 两套 ACP JSON-RPC/NDJSON transport、事件队列和并发门限；
3. PWA 路由级 code splitting；
4. 版本一致性门禁；
5. 继续审核大文件、资源生命周期和错误处理细节。

本轮不改变 Gateway、control-plane、Agent Runtime 对外协议，也不改变 dev 发布版本号。

## 1. 共享 Team MCP server

新增 `packages/agent-runtime/src/team-mcp-server.ts`，统一：

- JSON-RPC 请求解析与响应；
- `initialize`、`ping`、`prompts/list`、`resources/list`、`resources/templates/list`、`tools/list`、`tools/call`；
- bearer token、固定 token、query token 兼容；
- `DELETE` 会话关闭能力；
- `params._meta` 透传；
- 请求体上限、错误 JSON、未知 tool、tool 异常。

dsh、Qwen、OpenCode 的 MCP server 改为薄适配层，仅保留各自鉴权和 tool context 语义：

| Adapter | 鉴权语义 | Tool context |
| --- | --- | --- |
| dsh | 必须携带 session-scoped bearer token | session token |
| Qwen | 固定 token 或动态 token；兼容 `?token=` | session token |
| OpenCode | 可选固定 token | `ai.opencode/sessionID` metadata |

细节修复：

- 非法 JSON 从 HTTP 500 改为 JSON-RPC `-32700` / HTTP 400；
- 超过 1 MiB 的请求返回 HTTP 413；
- 鉴权失败、未知路由、method not found 等路径统一附带 MCP session header；
- 共享 server 直接覆盖 query token、metadata、tool error 等行为测试。

## 2. 共享 ACP transport / event queue / concurrency limiter

新增：

- `packages/agent-runtime/src/acp-transport.ts`
  - child spawn；
  - initialize 握手；
  - JSON-RPC request id、超时和 pending request；
  - NDJSON stdout 拆包；
  - child notification / request 分发；
  - process exit 错误传播；
  - stderr/token 脱敏；
  - SIGTERM close。
- `packages/agent-runtime/src/event-queue.ts`
  - `AgentEventQueue<T>`；
  - `PromptConcurrencyLimiter`。
- `packages/agent-runtime/src/acp-protocol.ts`
  - 共享 value guards；
  - stop reason mapping；
  - session update mapping；
  - permission option mapping；
  - `sameModel`。

dsh/Qwen ACP backend 只保留各自差异：

- dsh 使用 `session/resume` / `session/close`；
- Qwen 使用 `session/load`，并在 `session/new` 后缓存 model catalog；
- Qwen 的 permission event 使用 `inferQwenPermissionAction`；
- 两者继续遵守“同一 Session 串行、跨 Session 按配置并行”。

细节修复：

- 删除 Qwen 中从未被读取的 `auxiliarySessionIds` 死状态；
- Qwen `listModels` 的辅助 `session/new` 如果没有返回 `sessionId`，现在报 `unavailable`，不再静默返回空模型列表；
- dsh usage update 现在也识别 `inputTokens` / `outputTokens` 字段，与 Qwen 共用一致的映射逻辑。

## 3. PWA 路由级 code splitting

`apps/pwa/src/App.vue` 的页面和重面板改为 `defineAsyncComponent`：

- Dashboard / Topics / History / Agents / Teams / Packages / Chat / Group Backups / Approvals / Grants / Work Tasks / Sandboxes / Model Access / Setup / Settings；
- Help、Gateway、Schedule、Workspace Authorization、Agent Migration。

构建结果：

```text
index entry JS:        ~57 KiB
http/API shared chunk: ~63 KiB
largest page chunk:    ~74 KiB (SandboxesPage)
```

入口不再包含所有页面代码。页面 chunk 在首次访问对应 hash 路由时加载，Service Worker 按已有 fetch 逻辑缓存。

同时修复两个加载竞争：

- 深链在初始状态请求前先应用 hash route，慢 API 不再把用户短暂留在 Dashboard；
- 5 秒 live refresh 在手动全量 refresh 期间跳过，避免重复并发请求。

同时从 `TeamsPage.vue` 拆出 `TeamMessageTimeline.vue`：

- TeamsPage: 1049 → 920 行；
- 消息详情、重试、状态筛选与时间线渲染独立；
- 保留 retry 后父页面刷新与 notice 提示。

## 4. 版本一致性门禁

新增 `scripts/check-version-consistency.mjs` 与：

```sh
pnpm release:check-versions
```

检查：

- `apps/companion/package.json`；
- `apps/pwa/src/api/constants.ts` 的 `COMPANION_RELEASE_VERSION` / `PWA_BUILD_VERSION`；
- `apps/pwa/public/dev/companion-release-manifest.json`；
- `apps/control-plane/package.json`；
- `apps/pwa/public/dev/core-release-manifest.json`；
- `README.md` 当前 dev 通道版本；
- `CHANGELOG.md` 首条版本。

CI 在 release hygiene 后执行该门禁；`scripts/build-dev-release.sh` 在构建任何 release 产物前也会执行。

## 5. 验证

```text
tsc -b                              ✓
vitest                              ✓ 166 files / 811 tests
apps/pwa vue-tsc                    ✓
vite production build               ✓
PWA browser layout smoke            ✓ 120 / 120
version consistency                 ✓
git diff --check                    ✓
```

## 6. 剩余建议

按优先级继续：

1. 拆分 `GatewayPanel.vue`、`SandboxesPage.vue`、`ChatPage.vue`，优先提取纯展示卡片与 modal；
2. PWA layout smoke 增加 mock API 数据与 screenshot baseline，覆盖长 ID、长错误文本和宽表格；
3. 统一 worker image Dockerfile/start script 单一模板；
4. 评估 Qwen `daemon-http` 路径的最终维护策略；
5. 抽共享 `PageHeader` / `DataTable` / `FieldGrid`；
6. 增加 PWA query cache / refresh coordinator，消除全局轮询与页面自身刷新重复请求。
