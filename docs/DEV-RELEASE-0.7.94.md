# SHE dev release 0.7.94-dev.1 / core 0.3.69-dev.1

> Channel: `dev`（固定 GitHub Release tag：`dev`）
> Date: 2026-12-12
> Companion: `0.7.94-dev.1`
> Core: `0.3.69-dev.1`
> 状态：已发布到 GitHub Release `dev`；资产下载 SHA-256 已复核

## 主要内容

- 修复 Qwen Code 0 模型策略未实际下发的问题；
- 修复 Sidecar pending tool request 跨 session 互相取消的问题；
- 修复 dsh/Qwen Team MCP 在并发 session 下可能串用 Agent/Topic/Task 上下文的问题；
- OpenCode/Qwen Sidecar 重启后可恢复持久化 session 元数据并重新 resume；
- 修复 TaskRunner 未向 adapter 传递取消 signal、TaskWorker 停止顺序导致的优雅关闭阻塞；
- child-result wake 不再错误合并，mailbox 增加 unread/ack 语义；
- `team_send_message` 增加当前 Topic/Team 归属校验。

## 兼容性与行为变化

- dsh/Qwen 同一 sidecar 的 prompt 目前串行执行，以避免 Team MCP 上下文歧义；
- OpenCode client-MCP 工具调用必须带 session id，缺失时 fail closed；
- Qwen 配置模型时要求 daemon 支持 `POST /session/:id/model`；不支持时任务会在创建 session 阶段明确失败，而不是静默使用默认模型；
- 新增 Team MCP 工具 `team_ack_messages`，并支持 `team_list_messages(unreadOnly=true)`；
- Sidecar session 状态文件只包含非 secret 会话元数据。

## 新增环境变量

```text
SHE_OPENCODE_SESSION_STATE=/home/agent/.local/state/she/opencode-sessions.json
SHE_QWEN_CODE0_SESSION_STATE=/home/agent/.local/state/she/qwen-code0-sessions.json
```

## 验证

```text
pnpm typecheck                         ✓
Vitest: 83 files / 402 tests           ✓
runtime sidecar E2E                    ✓ (OpenCode / Qwen Code 0 / dsh；Qoder skipped)
OpenCode restart -> resume             ✓ 200
core bundle install smoke              ✓
companion bundle verify                ✓
```

## Runtime images

| Image | Image ID |
|---|---|
| `she-opencode-worker:0.1.0` | `sha256:e5282c3bdc71fd34ac28d38a7f80992dc7cd6b16b8c8cf55379604bea8b146c6` |
| `she-qwen-code0-worker:0.1.0` | `sha256:b3d12403514dabda746106e20ab7b9b285ccbc53b2e9b8f11c61f7db2ae59f7b` |
| `she-dsh-worker:0.1.0` | `sha256:fcf627e589044c7e869eb6927b0f8ba5364222736cf8427092411d40f1e5c1e1` |
| `she-qoder-worker:0.1.0` | pending（本环境无镜像且网络无法拉取基础镜像） |

## Bundle

```text
she-core-0.3.69-dev.1.tar.gz
sha256:4a869a4260eb1344cd6e80828c09ccbee0f7fd30db1bace7abe1341cc18b36c2
bytes:212477

she-companion-0.7.94-dev.1.tar.gz
sha256:bb78208d48ac05dc28cef19b9adc4efc13140d020456164f7db660294d71020a
bytes:814641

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

Release tag `dev` 已指向发布代码提交 `6bbb3b870dc4c3453d34a6ce28f886bc318d34e7`。

## Known limits

- Cross-team federation 仍待实现；
- `maxCreditsPerTask` 是 soft token-credit guard；
- mailbox ack 依赖 Agent 主动调用；
- Qoder runtime image 仍需单独构建，未包含在本次 Companion/Core bundle 中。
