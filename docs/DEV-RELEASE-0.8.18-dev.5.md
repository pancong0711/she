# SHE dev release 0.8.18-dev.5 / core 0.4.15-dev.5

> Channel: `dev`（固定 GitHub Release tag：`dev`）
> Date: 2026-12-11
> Companion: `0.8.18-dev.5`
> Core: `0.4.15-dev.5`
> 主题：共享 Agent transport、PWA 版式压力门禁与构建模板统一

## 本版重点

### 1. 共享 Agent runtime / Team MCP

- 提取共享 `TeamMcpServer`，统一 dsh / Qwen / OpenCode 的 MCP JSON-RPC、鉴权、`tools/list`、`tools/call` 和 `_meta` 透传；
- 提取共享 ACP `AcpProcessTransport`、`AgentEventQueue`、`PromptConcurrencyLimiter`、permission 与 session-update 映射；
- 非法 MCP JSON 返回 HTTP 400 + JSON-RPC `-32700`，超限 body 返回 HTTP 413；
- 保留 dsh/Qwen 同一 Session 串行、跨 Session 并行的语义。

### 2. PWA 版式压力门禁

- layout smoke 默认使用 mock API 数据，覆盖长 ID、长路径、长错误、长 Team message 和 sandbox model-proxy route；
- 增加 renderer `Runtime.exceptionThrown` 检查；
- 修复 Teams 长错误、Workspace 授权卡、长 sandbox pill 在窄屏下撑宽页面；
- CI 上传 PWA layout screenshots artifact。

### 3. PWA 代码结构

- 页面改为路由级动态加载；
- `TeamsPage` 拆出 `TeamMessageTimeline.vue`；
- `ChatPage` 拆出 `ChatMessageItem.vue` 和共享 `chat-message.ts`；
- 全局 App 轮询与页面刷新增加 in-flight GET 去重，减少重复 API 请求；
- 深链先应用 hash route，再加载状态 API。

### 4. Worker image 构建统一

- 新增 `scripts/build-runtime-worker-image.mjs`；
- `build-dsh-worker-image.sh` 和 `build-qwen-code0-worker-image.sh` 复用 Companion canonical recipe；
- 修复旧 dsh 独立脚本 sidecar 路径、launcher 名称、并发 env 和镜像用户与 Companion 不一致的问题；
- 新增测试确保独立构建 Dockerfile 与 canonical Dockerfile 完全一致。

### 5. Qwen daemon-http 维护策略

- ACP 继续作为默认和推荐 backend；
- `SHE_QWEN_CODE0_BACKEND=daemon-http` 标记为 compatibility-only，并在启动时输出结构化 deprecated warning；
- 未知 backend 启动 fail closed；
- 删除条件和 breaking change 流程记录在：
  - `docs/20261211-决策-QwenCode0-daemon-http维护策略.md`。

## 验证

```text
tsc -b                              ✓
vitest                              ✓ 170 files / 824 tests
apps/pwa vue-tsc                    ✓
vite production build               ✓
PWA mock layout smoke               ✓ 120 / 120
renderer runtime exceptions         ✓ 0
core bundle install smoke           ✓
companion bundle install smoke      ✓
release hygiene scan                ✓ 1157 files
third-party notices check           ✓
version consistency                 ✓
git diff --check                    ✓
```

## 升级说明

- Companion/Core 可通过 dev 通道直接更新；
- 本版不改变 Gateway、control-plane API 或 Agent runtime 对外协议；
- dsh/Qwen worker 镜像需要重新构建后才会包含新的共享 transport/sidecar 实现；
- 旧 sandbox 不会自动更新 sidecar；
- daemon-http 仍可用，但建议尽快切回 ACP backend。

## 产物

```text
she-core-0.4.15-dev.5.tar.gz
she-companion-0.8.18-dev.5.tar.gz
she-launcher.mjs
core/core-release-manifest.json
companion/companion-release-manifest.json
```

## 校验值

```text
sha256 core:      161f6ce27f8a7d42139ecc2bf8036a6bc714fcacccc3b8af629eb3915274005a  she-core-0.4.15-dev.5.tar.gz
sha256 companion: 1844175e496855336b1efd7a00d9b79ba494058208f0a747079901fa6568d38d  she-companion-0.8.18-dev.5.tar.gz
sha256 launcher:  ce8f843be06cc54919ef03b1794254a29243203a83e8d89c50307da8e3b286ef  she-launcher.mjs
buildId:          20261211144605
source commit:    6dcc2471ff896a0835bbe646a66bdee4968309d6
```

## 发布记录

- GitHub fixed Release：`dev`
- Pages dev channel：`https://pancong0711.github.io/she/dev/`
- Companion manifest：`https://pancong0711.github.io/she/dev/companion-release-manifest.json`
- Core manifest：`https://pancong0711.github.io/she/dev/core-release-manifest.json`
