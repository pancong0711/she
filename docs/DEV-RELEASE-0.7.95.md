# SHE dev release 0.7.95-dev.1 / core 0.3.70-dev.1

> Channel: `dev`（固定 GitHub Release tag：`dev`）
> Date: 2026-12-13
> Companion: `0.7.95-dev.1`
> Core: `0.3.70-dev.1`
> 状态：已发布到 GitHub Release `dev`；下载资产 SHA-256 已复核

## 主要内容

- 修复 runtime P0：
  - prompt 流不再继承 60 秒控制请求超时；
  - OpenCode Unix-socket transport 改为真正流式，避免 Team MCP tool-request 在响应结束前不可见导致死锁；
  - Qwen Team MCP 注册成功后才声明 `tools.host-mediated`，不再伪报 ready。
- 模型与会话恢复：
  - OpenCode / Qwen Code 0 / dsh 支持每个 prompt turn 应用模型覆盖；
  - dsh 新增非 secret session state，sidecar/ACP 进程重启后恢复 workspace/sessionKey/model 并显式 `session/resume`；
  - 各 runtime capability 与 `supportsModelOverride` 对齐。
- Flat Team 可靠性：
  - `team_send_message` 支持 `idempotencyKey`；
  - `team_list_messages` 支持稳定 cursor 分页；
  - `unreadOnly` 明确为未确认 inbox 语义；
  - child-result reconciliation 增加周期补偿；
  - message event 补齐 `createdAt`，修正 mailbox 时间排序。
- 安全边界：
  - Qwen/dsh 本地 Team MCP endpoint 增加 per-sidecar bearer token；
  - Qwen 通过 workspace MCP config headers 注入；
  - dsh 通过 ACP `mcpServers[].headers` 注入。
- 文档：
  - 新增 `docs/20261213-修复-运行时P0与FlatTeam可靠性.md`；
  - 新增 `docs/ADR-0009-pwa-authority-and-remote-user-boundary.md`，明确 PWA 是管理/审批 UI，不是权限权威来源；远程连接需要 scoped principal + topic grant，而不是单一粗粒度用户权限。

## 兼容性与行为变化

- `RuntimeHttpClient.prompt()` 与事件订阅不再受 60 秒控制请求超时限制；
- OpenCode 模型覆盖使用 `POST /api/session/:id/model`；
- Qwen 模型覆盖使用 `POST /session/:id/model`；
- dsh 模型覆盖使用 ACP `session/set_config_option`；
- Qwen 未成功注册 Team MCP 时会缺少 `tools.host-mediated` capability；
- dsh 新增 sidecar session state 文件：
  `SHE_DSH_SESSION_STATE` 默认 `/home/agent/.local/state/she/dsh-sessions.json`；
- mailbox 发送幂等键、cursor 分页和周期 reconciliation 新增；
- `SHE_TEAM_RECONCILE_INTERVAL_MS` 默认 60000，<=0 可关闭周期补偿；
- Qwen/dsh Team MCP endpoint token 只在 sidecar 进程内生成，不写入 session state。

## 验证

已在当前源码执行：

```text
pnpm typecheck                         ✓
pnpm test                              ✓ 84 files / 412 tests
core bundle install smoke              ✓
companion bundle verify                ✓
OpenCode runtime image build           ✓（未运行真实 prompt/Team MCP）
Qwen Code 0 runtime image build        ✓（未运行真实 prompt/Team MCP）
dsh runtime image build                ✓（未运行真实 prompt/Team MCP）
```

本轮按用户要求**未在本机执行真实 Docker prompt / Team MCP / restart 实机测试**。下一步应使用以下命令验证：

```bash
SHE_E2E_PROMPT=1 node scripts/e2e-runtime-sidecars.mjs
```

## Runtime images

| Image | Image ID |
|---|---|
| `she-opencode-worker:0.1.0` | `sha256:0a1873282795cf96ac3d3b9686f813442c8641dd34c42d64d2e5988cdf420179` |
| `she-qwen-code0-worker:0.1.0` | `sha256:3b231d11ea46cc2bd976475e38fb5ff2d9aadc21603013146f759eab480122e3` |
| `she-dsh-worker:0.1.0` | `sha256:0a105ad17a23ea509089acfb08a94674187387d422f915b58eabb74b47c4f6ba` |
| `she-qoder-worker:0.1.0` | pending（本环境未构建；需访问 Qoder 静态安装源） |

完整 manifest：

```text
artifacts/runtime-images/runtime-image-manifest.json
```

## Bundle

```text
she-core-0.3.70-dev.1.tar.gz
sha256:2b8ee892ef93b53056633ef08c1da71c4c7810357f9c7a8bc99480a7e584b445
bytes:213474

she-companion-0.7.95-dev.1.tar.gz
sha256:cf54b503813febf892bff6db4b7d49557c8691fa16484e93b03a55c074db1a1d
bytes:814525

she-launcher.mjs
sha256:c870fcbd60945308cab801314289253b2f717b0bbeebabd5409e18e95dc20b00
bytes:33777
```

## 安装

Dev manifests：

```text
https://github.com/pancong0711/she/releases/download/dev/core-release-manifest.json
https://github.com/pancong0711/she/releases/download/dev/companion-release-manifest.json
```

Release tag `dev` 已指向发布代码提交 `a50e48da746a992abcd4d1f9d6d3b5fb12598eb4`。
Release URL：

```text
https://github.com/pancong0711/she/releases/tag/dev
```

## Known limits

- Qoder runtime image 仍需单独构建；
- Qwen/dsh Team MCP 仍依赖 sidecar 内单 active prompt 路由，牺牲跨 session 并发；
- mailbox 只扫描最近 2000 个 team event，长期归档仍需要专用 mailbox store；
- 周期 reconciliation 是进程内定时器，多控制面实例部署需要 lease/outbox；
- `maxCreditsPerTask` 仍是 streamed usage 的 soft token-credit guard；
- 跨 team federation、远程用户 scope/approval 尚未实现，方案见 ADR-0009。
