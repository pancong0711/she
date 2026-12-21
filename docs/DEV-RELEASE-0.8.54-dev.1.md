# SHE dev release 0.8.54-dev.1 / core 0.4.51-dev.1

> Channel: `dev`
> Companion: `0.8.54-dev.1`
> Core: `0.4.51-dev.1`
> 主题：修复 DSH /outbox 写入与 Team 文件交付，完善 PWA 失败提示
> 状态：构建与发布准备中。

## 发布内容

本版解决 Team Agent 文件交付依赖文本消息分片的问题，并修复 DSH sandbox 写 `/outbox` 被 Landlock/bwrap 拒绝的根因。

### 1. DSH `/outbox` 写入修复

- DSH 的 `workspace-write` 文件沙箱默认只允许写 session workspace；
- 新增 ACP overlay，把 `/outbox` 写入 `@deepseek-ai/dsh-sandbox-policy` 的 `additionalWritableRoots`；
- `dsh-acp` / `dsh-acp-minimal` launcher 默认传入 overlay，headless command runtime 使用 `--add-dir /outbox`；
- 已通过真实 `dsh --profile acp --patch ... --dump-config` 验证组合后的 sandbox-policy 包含 `/outbox`。

### 2. Team 文件交付 `team_send_file`

- broker 新增可信 outbox→inbox 复制接口，校验源 sandbox、路径逃逸、symlink、大小与 SHA-256 并写 audit；
- Team MCP 新增 `team_send_file`：发送方先把文件写到 `/outbox`，一次最多传 32 个文件；
- 文件落到收件人只读 `/inbox/team-files/<transferId>/<relative-path>`；
- 系统只发送一条含 inbox 路径、字节数与 SHA-256 的协调消息，不再把文件内容 base64 或分片塞进消息正文；
- worker→coordinator 与 coordinator→workers 均支持，worker→worker 仍拒绝。

### 3. 备份源与 PWA 文案修复

- `team_backup_preview` 现在按 `agent.sandboxName` 关联 Team 托管 sandbox 与注册 Agent，修复新团队返回“备份范围为空”；
- PWA Chat 任务失败提示按当前 Agent 的 runtime/authMode 显示对应排查入口，不再固定显示 OpenCode。

### 4. 文档与待开发任务

- `docs/20261221-待开发-同Session并发Prompt冲突.md`（TASKS MX3.3）：记录 Task 与 mailbox turn 并发撞上同一 AgentSession 的根因与规避方式；
- `docs/20261221-需求-model-proxy配额运行中调整.md`（TASKS T8.16）：记录运行中调整 capability 配额、保留 usage/token 与审计的需求；
- 更新 `docs/SANDBOX-BROKER.md` 的 outbox-transfer API 与 Team 文件交付流程。

## 验证

待构建完成后补充。

## 产物校验值

待构建完成后补充。

## 安装与更新

Dev manifests：

```text
https://github.com/pancong0711/she/releases/download/dev/core-release-manifest.json
https://github.com/pancong0711/she/releases/download/dev/companion-release-manifest.json
```

Pages dev channel：

```text
https://pancong0711.github.io/she/dev/core-release-manifest.json
https://pancong0711.github.io/she/dev/companion-release-manifest.json
```

Release URL：

```text
https://github.com/pancong0711/she/releases/tag/dev
```

## 兼容性

- 不修改 SQLite schema、gateway.v1 既有必填字段、model-proxy capability/token 持久化格式或 connector pin；
- companion `0.8.54-dev.1`、core `0.4.51-dev.1`；
- DSH ACP worker 镜像需要重新构建后才会带上新的 `/outbox` overlay；已有 sandbox 需要重启到新镜像；
- Team 文件交付需要 control-plane、broker 与 sidecar 同时升级到本版本。

## 已知限制

- 未新增跨 sandbox 团队共享挂载；文件交付统一走 broker 复制到只读 `/inbox`；
- 单次 `team_send_file` 最多 32 个文件，单文件上限沿用 broker `SHE_ATTACHMENT_MAX_BYTES`（默认 10 MiB）；
- 真实 Docker 环境下“DSH 写 `/outbox` + `team_send_file` 收件人读取”的完整 smoke 仍需在重建 worker 镜像后复验；
- 同 AgentSession Task/mailbox 并发冲突（MX3.3）与 model-proxy 配额运行中编辑（T8.16）仅登记需求，本版未实现。
